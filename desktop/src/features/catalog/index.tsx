import { t, locale } from '../../i18n'
import Intake from './Intake'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpRight,
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  File,
  FileText,
  Files,
  FolderOpen,
  Inbox,
  LoaderCircle,
  Search,
  Star,
  RefreshCw,
  Image as ImageIcon,
  Sheet,
  Tags,
  X,
} from '../../icons'
import type { Matter, Features, FileRef } from '../../types'
import { errorText, stamp } from '../../model'
import './catalog.css'

type Info = {
  path: string
  name: string
  isDir: boolean
  size: number | null
  extension: string
  modified: number
  state: 'ok' | 'missing' | 'changed' | 'unverified'
  version: string | null
  favorite: boolean
  tags: string[]
  groups: string[]
  note: string
  revision: number
}
type Scan = { items: Info[]; skipped: number; truncated: boolean }
type Hit = {
  path: string
  page: number | null
  quote: string
  version: string | null
  matchType: 'text' | 'name'
}
type SearchResponse = { hits: Hit[]; total: number; truncated: boolean; skipped: number }
type Row = { id: string; file: Info; key: string; matches: Hit[] }
type Issue = { key: string; values?: Record<string, string | number>; raw?: boolean; parts?: Issue[] }
type Found = { rows: Row[]; issues: Issue[] }
type Props = Features & {
  matters: Matter[]
  active: boolean
  onOpen: (id: string, ref?: FileRef) => void
  onPeek: (id: string) => void
  onNew: () => void
}
const chips = [
  ['all', '全部文件', Files],
  ['inbox', '待整理收件', Inbox],
  ['stars', '星标', Star],
  ['same', '内容相同', Copy],
  ['check', '待核对', CircleAlert],
] as const
type Filter = (typeof chips)[number][0]
const perBatch = 8
const pageSize = 80
const isInbox = (path: string) => /^(?:00[ _-]*收件|收件箱?|来件|待整理)(?:\/|$)/.test(path)
const readableSize = (size: number | null) =>
  size == null
    ? '—'
    : size < 1024
      ? size + ' B'
      : size < 1048576
        ? Math.ceil(size / 1024) + ' KB'
        : (size / 1048576).toFixed(1) + ' MB'
const status = { unverified: '未核验', missing: '原件缺失', changed: '原件已换版', ok: '' }
const parent = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '案卷根目录')
const icon = (ext: string) =>
  /^(png|gif|jpg|jpeg|heic|webp)$/.test(ext)
    ? ImageIcon
    : /^(xls|xlsx|csv)$/.test(ext)
      ? Sheet
      : /^(pdf|doc|docx|md|txt|rtf)$/.test(ext)
        ? FileText
        : File
function refFor(row: Row, hit?: Hit): FileRef {
  const ref: FileRef = { path: row.file.path }
  const v = hit?.version || row.file.version
  if (v) ref.version = v
  if (hit?.page) ref.page = hit.page
  if (hit?.matchType === 'text' && hit.version && !hit.page) ref.highlight = hit.quote
  return ref
}
function category(file: Info) {
  const ext = file.extension
  return ext === 'pdf'
    ? 'PDF'
    : /^(docx|doc|odt|rtf)$/.test(ext)
      ? 'Word'
      : /^(md|txt|markdown)$/.test(ext)
        ? '文本'
        : /^(xls|xlsx|csv)$/.test(ext)
          ? '表格'
          : icon(ext) === ImageIcon
            ? '图片'
            : '其他'
}

/** Search only when the owner explicitly enters this page. No background/global crawler. */
export default function Catalog({ matters, active, onOpen, onPeek, onNew, execute, notify }: Props) {
  const [scope, pick] = useState('')
  const [group, choose] = useState<Filter>('all')
  const [term, query] = useState('')
  const [body, searchBody] = useState('')
  const [format, kind] = useState('')
  const [amount, more] = useState(perBatch)
  const [count, show] = useState(pageSize)
  const [selected, select] = useState('')
  const [sort, order] = useState<'modified' | 'name' | 'matter' | 'size'>('modified')
  const [direction, reverse] = useState(1)
  const [reload, update] = useState(0)
  const [issues, toggle] = useState(false)
  const [pending, start] = useState(false)
  const [all, collect] = useState<Record<string, Found>>({})
  const [dirty, mark] = useState('')
  const rowsRef = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const ids = useMemo(() => new Map(matters.map((m) => [m.id, m])), [matters])
  const scopeList = useMemo(
    () =>
      scope
        ? matters.filter((m) => m.id === scope)
        : [...matters].sort(
            (a, b) =>
              Number(a.status === 'archived') - Number(b.status === 'archived') ||
              b.updatedAt.localeCompare(a.updatedAt),
          ),
    [matters, scope],
  )
  // A stale folder is never searched or counted as an empty folder.
  const signature = JSON.stringify(
    scopeList.slice(0, amount).map((m) => [m.id, m.revision, m.path, m.error || '']),
  )
  useEffect(() => {
    if (!active) return
    let stop = false
    const subset = scopeList.slice(0, amount)
    let i = 0
    start(true)
    collect({})
    async function next() {
      while (!stop && i < subset.length) {
        const m = subset[i++]
        const out: Found = { rows: [], issues: [] }
        try {
          if (m.revision > 0 && m.error && m.error !== '案卷目录或台账只读') throw Error(m.error)
          const scan = await execute<Scan>('library.scan', { id: m.id })
          if (stop) return
          if (scan.skipped || scan.truncated) {
            const parts: Issue[] = []
            if (scan.skipped) parts.push({ key: '{n} 项未能列出', values: { n: scan.skipped } })
            if (scan.truncated) parts.push({ key: '清点达到上限' })
            out.issues.push({ key: '', parts })
          }
          const byPath = new Map<string, Hit[]>()
          if (body) {
            const result = await execute<SearchResponse>('file.search', { id: m.id, query: body, limit: 200 })
            if (stop) return
            if (result.skipped) out.issues.push({ key: '{n} 项未能检索正文', values: { n: result.skipped } })
            if (result.truncated || result.total > result.hits.length)
              out.issues.push({ key: '命中数量达到上限，进案可继续检索' })
            for (const hit of result.hits) {
              if (!byPath.has(hit.path)) byPath.set(hit.path, [])
              byPath.get(hit.path)!.push(hit)
            }
          }
          for (const file of scan.items) {
            if (file.isDir) continue
            const matches = byPath.get(file.path) || []
            byPath.delete(file.path)
            if (body && !matches.length) continue
            matches.sort((a, b) => Number(a.matchType === 'name') - Number(b.matchType === 'name'))
            if (matches.some((h) => h.version && file.version && h.version !== file.version))
              out.issues.push({ key: '{name} 在检索时发生变化，请刷新', values: { name: file.name } })
            out.rows.push({ id: m.id, file, key: m.id + '|' + file.path, matches })
          }
          if (byPath.size)
            out.issues.push({ key: '有 {n} 项不在当前清点范围，需进案核对', values: { n: byPath.size } })
        } catch (e) {
          out.issues.push({ key: errorText(e), raw: true })
        }
        if (!stop) collect((prev) => ({ ...prev, [m.id]: out }))
      }
    }
    void Promise.all([next(), next()]).then(() => {
      if (!stop) start(false)
    })
    return () => {
      stop = true
    }
  }, [signature, active, body, execute, reload])
  useEffect(() => {
    if (!active) return
    const key = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'f' &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        search.current?.focus()
        search.current?.select()
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [active])
  const found = useMemo(() => scopeList.flatMap((m) => all[m.id]?.rows || []), [scopeList, all])
  const warnings = scopeList.flatMap((m) => all[m.id]?.issues.map((note) => ({ m, note })) || [])
  const dupes = useMemo(() => {
    const map = new Map<string, Row[]>()
    for (const row of found) {
      const f = row.file
      if (f.state !== 'ok' || !f.version) continue
      if (!map.has(f.version)) map.set(f.version, [])
      map.get(f.version)!.push(row)
    }
    return map
  }, [found])
  const results = useMemo(() => {
    const filter = term.trim().toLocaleLowerCase()
    const groups: Record<Filter, Row[]> = { all: [], inbox: [], stars: [], same: [], check: [] }
    for (const row of found) {
      const f = row.file
      if (format && format !== category(f)) continue
      const m = ids.get(row.id)
      if (
        !body &&
        filter &&
        ![f.path, m?.name, m?.client, ...(f.state === 'ok' ? [f.note, ...f.tags, ...f.groups] : [])].some(
          (s) => s?.toLocaleLowerCase().includes(filter),
        )
      )
        continue
      groups.all.push(row)
      if (f.state !== 'ok') groups.check.push(row)
      if (f.state === 'ok' && f.favorite) groups.stars.push(row)
      if (isInbox(f.path) && f.state !== 'missing') groups.inbox.push(row)
      if (f.state === 'ok' && f.version && (dupes.get(f.version)?.length ?? 0) > 1) groups.same.push(row)
    }
    const getKey = (v: Row) => (sort === 'name' ? v.file.name : ids.get(v.id)?.name || '')
    groups[group].sort((a, b) => {
      if (group === 'same' && a.file.version !== b.file.version)
        return (a.file.version || '').localeCompare(b.file.version || '')
      const cmp =
        sort === 'modified'
          ? b.file.modified - a.file.modified
          : sort === 'size'
            ? (b.file.size ?? -1) - (a.file.size ?? -1)
            : getKey(a).localeCompare(getKey(b), 'zh-CN', { numeric: true })
      return direction * cmp || a.file.path.localeCompare(b.file.path, 'zh-CN', { numeric: true })
    })
    return groups
  }, [term, found, format, group, sort, direction, ids, body, dupes])
  const rows = results[group]
  const shown = rows.slice(0, count)
  const focus = shown.find((r) => r.key === selected) ?? shown[0]
  const current = focus && ids.get(focus.id)
  const f = focus?.file
  const copies =
    f?.version && f.state === 'ok' ? (dupes.get(f.version) || []).filter((r) => r.key !== focus.key) : []
  const references = current?.records.filter((r) => r.reference?.path === f?.path) || []
  const hasMore = amount < scopeList.length
  const done = Object.keys(all).filter((id) => scopeList.some((m) => m.id === id)).length
  const reset = () => {
    show(pageSize)
    select('')
    rowsRef.current?.scrollTo({ top: 0 })
  }
  function setScope(id: string) {
    pick(id)
    more(perBatch)
    reset()
    toggle(false)
  }
  const go = (row: Row, hit?: Hit) =>
    onOpen(row.id, row.file.state === 'missing' ? undefined : refFor(row, hit || row.matches[0]))
  async function star(row: Row) {
    const { file, id } = row
    if (dirty || file.state !== 'ok' || !file.version) return
    mark(row.key)
    try {
      await execute('library.annotate', {
        id,
        items: [
          {
            path: file.path,
            version: file.version,
            revision: file.revision,
            favorite: !file.favorite,
            note: file.note,
            tags: file.tags,
            groups: file.groups,
          },
        ],
      })
      collect((old) => {
        const prev = old[id]
        if (!prev) return old
        return {
          ...old,
          [id]: {
            ...prev,
            rows: prev.rows.map((r) =>
              r.key === row.key && r.file.revision === file.revision
                ? { ...r, file: { ...r.file, favorite: !file.favorite, revision: file.revision + 1 } }
                : r,
            ),
          },
        }
      })
    } catch (e) {
      notify(errorText(e), 'error')
      update((v) => v + 1)
    } finally {
      mark('')
    }
  }
  function viewFolder(row: Row) {
    execute('workspace.revealFile', { id: row.id, path: row.file.path }).catch((e) =>
      notify(errorText(e), 'error'),
    )
  }
  const titleFor = (key: typeof sort, label: string) => (
    <button
      onClick={() => {
        reverse(sort === key ? -direction : 1)
        order(key)
        reset()
      }}
    >
      {t(label)}
      {sort === key &&
        ((direction === 1 && ['modified', 'size'].includes(key)) ||
        (direction === -1 && !['modified', 'size'].includes(key)) ? (
          <ArrowDown size={12} />
        ) : (
          <ArrowUp size={12} />
        ))}
    </button>
  )
  return (
    <section className="sa-catalog" aria-label={t('跨案文件查找')}>
      <header className="ct-title">
        <div>
          <h1>{t('案卷文件')}</h1>
          <span>
            {scope ? t('单案范围') : t('跨案查找')} ·{' '}
            {t('已查看 {done} / {total} 宗', { done, total: scopeList.length })}
          </span>
        </div>
        <button className="sa-btn" onClick={() => update((v) => v + 1)} disabled={pending}>
          {pending ? <LoaderCircle size={14} className="ct-loading" /> : <RefreshCw size={14} />}{' '}
          {pending ? t('正在查找') : t('重新扫描')}
        </button>
      </header>
      <Intake matters={matters} active={active} />
      <div className="ct-controls">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            searchBody(term.trim())
            reset()
            update((v) => v + 1)
          }}
          className="ct-search"
        >
          <Search size={16} />
          <input
            ref={search}
            type="text"
            aria-label={t('跨案查找文件')}
            maxLength={200}
            value={term}
            placeholder={t('文件名、案名、标签或批注，回车搜索正文')}
            onChange={(e) => {
              query(e.target.value)
              if (body) searchBody('')
              reset()
            }}
          />
          {term && (
            <button
              type="button"
              aria-label={t('清空文件搜索')}
              onClick={() => {
                query('')
                searchBody('')
                reset()
                search.current?.focus()
              }}
            >
              <X size={14} />
            </button>
          )}
          <button type="submit" disabled={!term.trim()} className={body ? 'ct-on' : ''}>
            {body ? t('已查正文') : t('搜索正文')}
          </button>
        </form>
        <select
          value={scope}
          onChange={(e) => setScope(e.currentTarget.value)}
          aria-label={t('限定查找案件')}
        >
          <option value="">{t('全部案件')}</option>
          {matters.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} · {m.client || m.kind}
            </option>
          ))}
        </select>
        <select
          value={format}
          onChange={(e) => {
            kind(e.target.value)
            reset()
          }}
          aria-label={t('限定文件类型')}
        >
          <option value="">{t('全部类型')}</option>
          {['PDF', 'Word', '图片', '文本', '表格', '其他'].map((s) => (
            <option key={s} value={s}>
              {t(s)}
            </option>
          ))}
        </select>
      </div>
      <div className="ct-sections">
        <nav aria-label={t('文件范围')}>
          {chips.map(([key, label, Icon]) => (
            <button
              key={key}
              aria-pressed={group === key}
              onClick={() => {
                choose(key)
                reset()
              }}
            >
              <Icon size={14} />
              {t(label)}
              <span>{results[key].length}</span>
            </button>
          ))}
        </nav>
        {warnings.length > 0 && (
          <button className="ct-warn" onClick={() => toggle(!issues)}>
            <CircleAlert size={13} /> {t('{n} 项提示', { n: warnings.length })}
          </button>
        )}
      </div>
      {issues && warnings.length > 0 && (
        <div className="ct-issues">
          {warnings.map(({ m, note }, i) => (
            <button key={i} onClick={() => onOpen(m.id)}>
              {m.name} ·{' '}
              {note.parts
                ? note.parts.map((part) => t(part.key, part.values)).join(locale() === 'zh-CN' ? '，' : ', ')
                : note.raw
                  ? note.key
                  : t(note.key, note.values)}
            </button>
          ))}
        </div>
      )}
      <div className="ct-grid">
        <div className="ct-left">
          <div className="ct-head ct-columns">
            {titleFor('name', '文件')}
            {titleFor('matter', '所属案件')}
            {titleFor('modified', '更新')}
            {titleFor('size', '大小')}
            <span />
          </div>
          <div
            className="ct-rows"
            ref={rowsRef}
            onKeyDown={(e) => {
              if (!['ArrowUp', 'ArrowDown'].includes(e.key) || !focus) return
              e.preventDefault()
              const i = shown.findIndex((r) => r.key === focus.key) + (e.key === 'ArrowDown' ? 1 : -1)
              if (shown[i]) {
                select(shown[i].key)
                rowsRef.current?.querySelectorAll<HTMLElement>('.ct-row')[i]?.focus()
              }
            }}
          >
            {shown.map((row) => {
              const { file, id } = row
              const Icon = icon(file.extension)
              const matter = ids.get(id)!
              return (
                <div key={row.key} className={'ct-line' + (focus?.key === row.key ? ' is-current' : '')}>
                  <button
                    type="button"
                    className="ct-row ct-columns"
                    onClick={() => select(row.key)}
                    onDoubleClick={() => go(row)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        go(row)
                      }
                    }}
                    aria-pressed={focus?.key === row.key}
                    title={matter.name + ' / ' + file.path}
                  >
                    <span className="ct-name">
                      <span className={'ct-icon ct-' + category(file)}>
                        <Icon size={19} />
                      </span>
                      <span>
                        <strong>{file.name}</strong>
                        <small>
                          {file.state !== 'ok' ? t(status[file.state]) + ' · ' : ''}
                          {row.matches[0]?.quote ||
                            (file.path.includes('/') ? parent(file.path) : t('案卷根目录'))}
                        </small>
                      </span>
                    </span>
                    <span className="ct-owner">{matter.name}</span>
                    <span className="ct-time">
                      {file.modified
                        ? locale() === 'zh-CN'
                          ? stamp(new Date(file.modified).toISOString())
                          : new Intl.DateTimeFormat(locale(), {
                              dateStyle: 'short',
                              timeStyle: 'short',
                            }).format(file.modified)
                        : '—'}
                    </span>
                    <span className="ct-size">{readableSize(file.size)}</span>
                  </button>
                  <button
                    className={'ct-star' + (file.state === 'ok' && file.favorite ? ' marked' : '')}
                    title={file.favorite ? t('取消星标') : t('加星标')}
                    aria-label={
                      file.favorite
                        ? t('取消星标 {path}', { path: file.path })
                        : t('加星标 {path}', { path: file.path })
                    }
                    disabled={!matter.writable || !!dirty || file.state !== 'ok' || !file.version}
                    onClick={() => star(row)}
                  >
                    <Star size={15} fill={file.state === 'ok' && file.favorite ? 'currentColor' : 'none'} />
                  </button>
                </div>
              )
            })}
            {!shown.length && (
              <div className="ct-empty">
                <Files size={29} />
                <strong>
                  {pending
                    ? t('正在清点案卷…')
                    : !matters.length
                      ? t('先新建或连接案卷')
                      : group === 'stars'
                        ? t('这里收纳你标过星的材料')
                        : group === 'check'
                          ? t('当前结果没有待核文件')
                          : group === 'same'
                            ? t('当前范围没发现相同内容')
                            : t('当前范围没有匹配的文件')}
                </strong>
                {!matters.length ? (
                  <button className="sa-link" onClick={onNew}>
                    {t('新建事项')}
                  </button>
                ) : (
                  !pending && (
                    <button
                      className="sa-link"
                      onClick={() => {
                        setScope('')
                        choose('all')
                        query('')
                        searchBody('')
                        kind('')
                      }}
                    >
                      {t('查看全部文件')}
                    </button>
                  )
                )}
              </div>
            )}
            {count < rows.length && (
              <button className="ct-more" onClick={() => show((n) => n + pageSize)}>
                {t('再显示 {n} 份', { n: Math.min(pageSize, rows.length - count) })}
              </button>
            )}
          </div>
          <footer>
            <span>
              {body ? t('文件名与正文') : t('位置与标注')} · {t('{n} 份', { n: rows.length })}
              {hasMore ? t(' · 尚未查完') : ''}
            </span>
            {hasMore ? (
              <button className="sa-link" disabled={pending} onClick={() => more((n) => n + perBatch)}>
                {t('继续查看后 {n} 宗', { n: Math.min(perBatch, scopeList.length - amount) })}{' '}
                <ChevronRight size={14} />
              </button>
            ) : (
              <span>{t('双击文件或按回车进入原案')}</span>
            )}
          </footer>
        </div>
        {current && f && focus ? (
          <aside className="ct-details" key={focus.key}>
            <div className="ct-eyebrow">
              <span>{t('文件信息')}</span>
              <button onClick={() => onPeek(current.id)}>
                {t('案件快看')} <ArrowUpRight size={14} />
              </button>
            </div>
            <h2>{f.name}</h2>
            <p>
              {t(category(f))} · {readableSize(f.size)}{' '}
              {f.state === 'ok' ? (
                <span className="ct-trust">
                  <Check size={12} />
                  {t('摘要已核')}
                </span>
              ) : (
                <strong className="ct-warn">{t(status[f.state])}</strong>
              )}
            </p>
            <button className="sa-btn primary" onClick={() => go(focus)}>
              <BookOpen size={15} />
              {f.state === 'missing' ? t('进案核对位置') : t('进入原案阅卷')}
            </button>
            <div className="ct-section">
              <small>{t('所属事项')}</small>
              <strong>{current.name}</strong>
              <p>{current.client || t('客户待补充')}</p>
              <button
                className="ct-path"
                disabled={f.state === 'missing'}
                title={t('在系统文件夹中显示')}
                onClick={() => viewFolder(focus)}
              >
                <FolderOpen size={15} />
                {f.path.includes('/') ? parent(f.path) : t('案卷根目录')}
              </button>
            </div>
            {focus.matches.some((h) => h.matchType === 'text') && (
              <div className="ct-section">
                <small>{t('命中正文')}</small>
                {focus.matches
                  .filter((h) => h.matchType === 'text')
                  .map((h, i) => (
                    <button className="ct-match" key={i} onClick={() => go(focus, h)}>
                      {h.page ? t('第 {page} 页 · ', { page: h.page }) : ''}
                      {h.quote}
                    </button>
                  ))}
              </div>
            )}
            {f.state === 'ok' && !!(f.tags.length || f.groups.length || f.note) && (
              <div className="ct-section">
                <small>
                  <Tags size={13} /> {t('整理信息')}
                </small>
                <div className="ct-tags">
                  {[...f.tags, ...f.groups].map((tag, i) => (
                    <span key={i}>
                      {i >= f.tags.length ? t('组 · ') : ''}
                      {tag}
                    </span>
                  ))}
                </div>
                {f.note && <p className="ct-note">{f.note}</p>}
              </div>
            )}
            {copies.length > 0 && (
              <div className="ct-section">
                <small>{t('相同内容的其他文件')}</small>
                {copies.map((c) => (
                  <button className="ct-match" key={c.key} onClick={() => go(c)}>
                    {ids.get(c.id)?.name} / {c.file.path}
                  </button>
                ))}
              </div>
            )}
            <div className="ct-section">
              <small>{t('案内引用 · {n}', { n: references.length })}</small>
              {references.length ? (
                references.map((r) => (
                  <button className="ct-match" key={r.id} onClick={() => onOpen(current.id, r.reference)}>
                    {r.reference?.version !== f.version ? t('引用版本待核 · ') : ''}
                    {r.reference?.page ? t('第 {page} 页 · ', { page: r.reference.page }) : ''}
                    {r.review?.subject || r.note}
                  </button>
                ))
              ) : (
                <p>{t('这份文件还没有登记在案内工作记录中。')}</p>
              )}
            </div>
          </aside>
        ) : (
          <aside className="ct-details">
            <div className="ct-empty">
              <FileText size={26} />
              <span>{t('选择文件查看原案和引用')}</span>
            </div>
          </aside>
        )}
      </div>
    </section>
  )
}
