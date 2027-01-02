import { t } from '../../i18n'
import { Plus as AddItem } from '../../icons'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Files,
  Inbox,
  CircleAlert,
  BookOpen,
  ChevronRight,
  Copy,
  FileText,
  File,
  FileImage,
  FileSpreadsheet,
  SlidersHorizontal,
  FolderPlus,
  MapPin,
  RefreshCw,
  Search,
  Star,
  X,
} from '../../icons'
import { createPortal } from 'react-dom'
import { Modal } from '../../shared'
import { useLibraryDialog } from './dialog'
import { hasSourceDigest } from './source.ts'
import type { LabelDraft, LabelEditor, Execute, FileRef, Matter, ReaderProps } from '../../types'

type Item = {
  path: string
  name: string
  isDir: boolean
  extension: string
  size: number | null
  modified: number
  version: string | null
  favorite: boolean
  tags: string[]
  groups: string[]
  note: string
  state: 'ok' | 'missing' | 'changed' | 'unverified'
  linkedVersion: string | null
  revision: number
  suggestedPath?: string
}
type Filter = {
  query: string
  tag: string
  group: string
  extension: string
  favorite: boolean
  scope: string
}
type View = { name: string; filter: Filter; revision: number }
type Scan = { items: Item[]; views: View[]; skipped: number; truncated: boolean }
type Hit = {
  path: string
  page: number | null
  quote: string
  version: string | null
  matchType: 'name' | 'text'
}
type SearchResult = { hits: Hit[]; total: number; skipped: number; truncated: boolean }
type PlanItem = { path: string; target: string; version: string; problem: string }
const selectionLimit = 500
const blank = (): Filter => ({ query: '', tag: '', group: '', extension: '', favorite: false, scope: '' })
const parent = (path: string) => path.split('/').slice(0, -1).join('/')
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const parts = (value: string) => [
  ...new Set(
    value
      .split(/[,，\n]/)
      .map((x) => x.trim())
      .filter(Boolean),
  ),
]
const size = (n: number | null) =>
  n === null
    ? ''
    : n < 1024
      ? `${n} B`
      : n < 1048576
        ? `${Math.round(n / 1024)} KB`
        : `${(n / 1048576).toFixed(1)} MB`

export default function Library({
  matter,
  execute,
  notify,
  onFiles,
  open,
  current,
  opened,
  citationReadVersion,
  collapsed,
  lockedDoc,
  drafts,
  onLabels,
  refreshLabels,
  labelsPending: applying,
  setLabelsPending: setApplying,
  children,
}: LabelEditor & {
  matter: Matter
  execute: Execute
  notify: ReaderProps['notify']
  onFiles?: () => void
  open: (ref: FileRef) => Promise<void>
  current?: string
  opened?: FileRef
  citationReadVersion?: string | null
  collapsed?: boolean
  lockedDoc?: string

  children: ReactNode
}) {
  const [scan, setScan] = useState<Scan | null>(null)
  const [loading, setLoading] = useState(false)
  const navRef = useRef<HTMLElement>(null)
  const deepRef = useRef(false)
  const scanSequence = useRef(0)
  const [confirmedScan, setConfirmedScan] = useState<number | null>(null)
  const scanFresh = scan !== null && confirmedScan === scanSequence.current
  const selectionAvailable = () => scanFresh && confirmedScan === scanSequence.current && !loading
  const matterRef = useRef(matter.id)
  matterRef.current = matter.id
  const [deep, setDeep] = useState(false)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState<Filter>(blank)
  const [filtering, filterNow] = useState(false)
  const [mode, setMode] = useState('all')
  const [sort, setSort] = useState('name')
  const [selected, setSelected] = useState<string[]>([])
  const selectionEpoch = useRef(0)
  const busyOwner = useRef<symbol | null>(null)
  const beginWrite = () => {
    if (busyOwner.current || applying) return null
    const owner = Symbol('library-write')
    busyOwner.current = owner
    setApplying(true)
    return owner
  }
  const endWrite = (owner: symbol) => {
    if (busyOwner.current !== owner) return
    busyOwner.current = null
    setApplying(false)
  }
  const [inspector, setInspector] = useState(() => window.innerWidth > 1220)
  const { dialog, ask } = useLibraryDialog()
  const rowsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const media = window.matchMedia('(max-width:1220px)')
    function sync() {
      setInspector(!media.matches)
    }
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])
  const [expanded, setExpanded] = useState<string[]>([''])
  const [searchResult, setHits] = useState<(SearchResult & { scanSequence: number }) | null>(null)
  const searchSequence = useRef(0)
  const searchLoadingOwner = useRef<{ sequence: number; scan: number } | null>(null)
  const hits = searchResult?.scanSequence === scanSequence.current ? searchResult : null
  const [searched, setSearched] = useState('')
  const [searchOffset, setSearchOffset] = useState(0)

  const [, redraw] = useState(0)
  const [hidden, setHidden] = useState(false)
  const scanNow = useCallback(async () => {
    const seq = ++scanSequence.current
    setConfirmedScan(null)
    setLoading(true)
    setError('')
    try {
      const result = await execute<Scan>('library.scan', {
        id: matter.id,
        ...(deepRef.current ? { deep: true } : {}),
      })
      if (seq === scanSequence.current) {
        setScan(result)
        setSelected([])
        setConfirmedScan(seq)
      }
    } catch (e) {
      if (seq === scanSequence.current) setError(t('扫描案卷失败：{error}', { error: message(e) }))
    } finally {
      if (seq === scanSequence.current) setLoading(false)
    }
  }, [execute, matter.id])
  useLayoutEffect(() => {
    refreshLabels.current = scanNow
    return () => {
      if (refreshLabels.current === scanNow) refreshLabels.current = undefined
    }
  }, [refreshLabels, scanNow])
  useEffect(() => {
    deepRef.current = false
    setDeep(false)
    setScan(null)
    setConfirmedScan(null)
    setFilter(blank())
    setMode('all')
    setSelected([])
    setHits(null)
    void scanNow()
    return () => {
      scanSequence.current++
    }
  }, [scanNow])
  // Case keeps the reader mounted while another section is visible.
  useEffect(() => {
    const container = navRef.current?.closest<HTMLElement>('.sa-read')
    if (!container) return
    const observer = new MutationObserver(() => {
      if (container.hidden || container.closest<HTMLElement>('.sa-view')?.hidden) {
        deepRef.current = false
        setDeep(false)
        scanSequence.current++
        setConfirmedScan(null)
        setLoading(false)
      } else {
        void scanNow()
      }
    })
    observer.observe(container, { attributes: true, attributeFilter: ['hidden'] })
    const tab = container.closest('.sa-view')
    if (tab) observer.observe(tab, { attributes: true, attributeFilter: ['hidden'] })
    return () => observer.disconnect()
  }, [scanNow])
  const item = scan?.items.find((x) => x.path === current)
  const stale = !!(
    opened?.version &&
    item?.version &&
    opened.path === item.path &&
    opened.version !== item.version
  )
  useEffect(() => {
    searchSequence.current++
    if (searchLoadingOwner.current?.scan === scanSequence.current) {
      searchLoadingOwner.current = null
      setLoading(false)
    }
    selectionEpoch.current++
    setSelected([])
    setHits(null)
  }, [filter, mode])
  useEffect(() => {
    selectionEpoch.current++
  }, [selected])
  useEffect(() => {
    if (rowsRef.current) rowsRef.current.scrollTop = 0
  }, [filter, mode, hits, sort])
  const draft = current ? drafts.get(current) : undefined
  const original: LabelDraft = {
    tags: item?.tags.join('，') || '',
    groups: item?.groups.join('，') || '',
    note: item?.note || '',
    favorite: !!item?.favorite,
    revision: item?.revision || 0,
    version: item?.version || null,
  }
  const fields = draft || original
  const { tags, groups, note, favorite, revision } = fields
  const conflict =
    !!draft && (item?.revision !== revision || draft.version !== item?.version || item?.state !== 'ok')
  useEffect(() => {
    if (current && drafts.has(current)) setInspector(true)
  }, [current, drafts])
  function updateDraft(next?: Partial<LabelDraft>) {
    if (!current) return
    const modified = { ...fields, ...next }
    if (!next || JSON.stringify(modified) === JSON.stringify(original)) drafts.delete(current)
    else drafts.set(current, modified)
    redraw((n) => n + 1)
    onLabels(drafts.keys().next().value)
  }
  const discard = draft && (
    <button
      disabled={applying}
      className="sr-discard"
      onClick={async () => {
        if (
          await ask({
            title: t('放弃未保存的标注'),
            description: t('仅清除本次对 {path} 的输入。已保存的内容将保留。', { path: current || '' }),
            confirm: t('放弃修改'),
          })
        )
          updateDraft()
      }}
    >
      {t('放弃本次修改')}
    </button>
  )

  const duplicates = useMemo(() => {
    const counts = new Map<string, number>()
    for (const x of scan?.items || [])
      if (!x.isDir && x.state === 'ok' && x.version) counts.set(x.version, (counts.get(x.version) || 0) + 1)
    return new Set([...counts].filter(([, n]) => n > 1).map(([v]) => v))
  }, [scan])
  const items = useMemo(
    () =>
      (scan?.items || [])
        .filter((x) => {
          const f = filter
          if (x.isDir) return false
          if (mode === 'review' && !['changed', 'missing', 'unverified'].includes(x.state)) return false
          if (mode === 'duplicates' && (!x.version || !duplicates.has(x.version) || x.state !== 'ok'))
            return false
          if (mode === 'inbox' && !(x.path === '00 收件' || x.path.startsWith('00 收件/'))) return false
          if (f.scope && !x.path.startsWith(f.scope + '/')) return false
          if ((f.tag || f.group || f.favorite) && x.state !== 'ok') return false
          if (
            (f.favorite && !x.favorite) ||
            (f.tag && !x.tags.includes(f.tag)) ||
            (f.group && !x.groups.includes(f.group))
          )
            return false
          if (f.extension && x.extension.toLowerCase() !== f.extension.toLowerCase().replace(/^\./, ''))
            return false
          return (
            !f.query ||
            [x.name, x.path, x.note, ...x.tags, ...x.groups]
              .join(' ')
              .toLowerCase()
              .includes(f.query.toLowerCase())
          )
        })
        .sort((a, b) =>
          mode === 'duplicates' && a.version !== b.version
            ? (a.version || '').localeCompare(b.version || '')
            : sort === 'modified'
              ? b.modified - a.modified
              : sort === 'size'
                ? (b.size || 0) - (a.size || 0)
                : Number(b.isDir) - Number(a.isDir) || a.path.localeCompare(b.path, 'zh-CN'),
        ),
    [scan, filter, mode, sort, duplicates],
  )
  const tagsAll = [
    ...new Set((scan?.items || []).filter((x) => x.state === 'ok').flatMap((x) => x.tags)),
  ].sort()
  const groupsAll = [
    ...new Set((scan?.items || []).filter((x) => x.state === 'ok').flatMap((x) => x.groups)),
  ].sort()
  const dirs = (scan?.items || []).filter((x) => x.isDir && x.state === 'ok')
  const counts: Record<string, number> = { all: 0, inbox: 0, favorite: 0, duplicates: 0, review: 0 }
  for (const x of scan?.items || []) {
    if (x.isDir) continue
    counts.all++
    if (x.path.startsWith('00 收件/')) counts.inbox++
    if (x.state !== 'ok') counts.review++
    else {
      if (x.favorite) counts.favorite++
      if (x.version && duplicates.has(x.version)) counts.duplicates++
    }
  }
  const references = matter.records.filter((r) => r.reference?.path).slice(0, 3)
  const recent = (scan?.items || [])
    .filter((x) => !x.isDir && x.state !== 'missing')
    .sort((a, b) => b.modified - a.modified)
    .slice(0, references.length ? 3 : 6)
  useEffect(() => {
    if (!hidden || collapsed) return
    function restore(e: KeyboardEvent) {
      if (
        e.key !== 'Escape' ||
        document.querySelector('dialog[open]') ||
        navRef.current?.closest('.sa-view[hidden],.sa-read[hidden]')
      )
        return
      e.preventDefault()
      setHidden(false)
      requestAnimationFrame(() =>
        rowsRef.current?.querySelector<HTMLButtonElement>('.active .sr-file-open')?.focus(),
      )
    }
    document.addEventListener('keydown', restore)
    return () => document.removeEventListener('keydown', restore)
  }, [hidden, collapsed])
  const cited = matter.records.filter((r) => current && r.reference?.path === current)
  const scannedCitationVersion =
    item && ['ok', 'changed'].includes(item.state) && hasSourceDigest({ version: item.version || undefined })
      ? item.version
      : undefined
  function citationVersionLabel(version?: string) {
    if (!hasSourceDigest({ version })) return t('引文缺少版本摘要')
    if (citationReadVersion === null) return t('引文版本待核')
    if (
      (citationReadVersion && citationReadVersion !== version) ||
      (scannedCitationVersion && scannedCitationVersion !== version)
    )
      return t('版本有差异，请重核')
    if (citationReadVersion) return t('最近读取时同版')
    return scannedCitationVersion ? t('上次扫描时同版') : t('引文版本待核')
  }
  const citations = cited.length > 0 && (
    <section className="sr-citations">
      <strong>{t('工作记录中的引用 · {n}', { n: cited.length })}</strong>
      {cited.map((r) => (
        <button key={r.id} title={r.note} onClick={() => void open(r.reference!)}>
          {r.review?.subject || r.note}
          <small>
            {citationVersionLabel(r.reference?.version)}
            {r.reference?.page ? t(' · 第 {page} 页', { page: r.reference.page }) : ''}
          </small>
        </button>
      ))}
    </section>
  )
  const activeCriteria = [
    filter.scope,
    filter.tag && t('标签 {name}', { name: filter.tag }),
    filter.group && t('分组 {name}', { name: filter.group }),
    filter.extension,
    filter.favorite && t('星标'),
  ]
    .filter(Boolean)
    .join(' · ')
  const selectReady = items.filter((x) => x.state === 'ok').slice(0, selectionLimit)
  const hasChildren = new Set(dirs.map((x) => parent(x.path)))
  const selectMode = (next: string, patch: Partial<Filter> = {}) => {
    setMode(next)
    setFilter({ ...blank(), ...patch })
    setHits(null)
    setSelected([])
  }
  const action = async (
    fn: () => Promise<void>,
    success: string,
    valid: () => boolean = () => true,
    onSuccess?: () => void,
    inheritedOwner?: symbol,
  ) => {
    const owner = inheritedOwner ?? beginWrite()
    if (!owner || busyOwner.current !== owner) return
    setError('')
    try {
      await fn()
      const current = valid()
      if (current) {
        onSuccess?.()
        await refreshLabels.current?.()
      }
      notify(current ? success : `${matter.name} · ${success}`, 'success')
    } catch (e) {
      if (valid()) {
        await refreshLabels.current?.()
        setError(message(e))
      }
      notify(valid() ? message(e) : `${matter.name} · ${message(e)}`, 'error')
    } finally {
      if (!inheritedOwner) endWrite(owner)
    }
  }
  const currentVersion = async (x: Item) =>
    x.version || (await execute<{ version: string }>('file.read', { id: matter.id, path: x.path })).version
  const annotate = async (
    targets: Item[],
    patch: (x: Item) => { favorite: boolean; tags: string[]; groups: string[]; note: string },
    valid: () => boolean = () => true,
  ) => {
    if (targets.length > selectionLimit)
      throw new Error(t('已选 {n} 份', { n: selectionLimit }) + t('，已达到上限'))
    if (stale && targets.some((x) => x.path === current))
      throw new Error(t('当前原件与预览版本不同，请重新打开。'))
    if (targets.some((x) => x.isDir || x.state !== 'ok'))
      throw new Error(t('只能标注状态正常的文件；待核材料请先确认版本。'))
    const rows = await Promise.all(
      targets.map(async (x) => ({
        path: x.path,
        version: await currentVersion(x),
        revision: x.revision,
        ...patch(x),
      })),
    )
    if (!valid()) throw new Error(t('案卷当前不可用，请刷新。'))
    await execute('library.annotate', { id: matter.id, items: rows })
  }
  const selectedItems = (scan?.items || []).filter((x) => selected.includes(x.path))
  const relink = async (x: Item) => {
    const target =
      (
        await ask({
          title: t('重连原件与标注'),
          description: t('原位置　{path}', { path: x.path }),
          label: t('当前文件的案卷相对路径'),
          value: x.suggestedPath || x.path,
          confirm: t('核对版本'),
        })
      )?.value ?? null
    if (target === null || !target.trim()) return
    const owner = beginWrite()
    if (!owner) return
    try {
      const candidate = scan?.items.find((y) => y.path === target.trim() && !y.isDir)
      const version =
        candidate?.version ||
        (await execute<{ version: string }>('file.read', { id: matter.id, path: target.trim() })).version
      if (
        !(await ask({
          title: t('确认标注关联'),
          description: (
            <>
              <p>
                {x.path} → {target}
              </p>
              <p>{t('原标注将跟随这个版本。工作记录中的历史引用保持原样。')}</p>
              <code>{version}</code>
            </>
          ),
          confirm: t('确认关联'),
        }))
      )
        return
      await action(
        async () => {
          await execute('library.relink', {
            id: matter.id,
            path: x.path,
            target: target.trim(),
            version,
            revision: x.revision,
          })
          if (current === x.path) await open({ path: target, version })
        },
        t('已确认关联，请重新核对'),
        undefined,
        undefined,
        owner,
      )
    } catch (e) {
      setError(t('无法核验目标版本：{error}', { error: message(e) }))
    } finally {
      endWrite(owner)
    }
  }
  const batchAdd = async (kind: 'tags' | 'groups') => {
    if (!selectionAvailable()) return
    const seq = scanSequence.current
    const epoch = selectionEpoch.current
    const valid = () =>
      confirmedScan === seq &&
      seq === scanSequence.current &&
      epoch === selectionEpoch.current &&
      matterRef.current === matter.id
    if (selectedItems.some((x) => drafts.has(x.path))) {
      setError(t('所选材料尚有未保存标注，请先保存或放弃修改。'))
      return
    }
    const value = (
      await ask({
        title: kind === 'tags' ? t('批量加标签') : t('加入证据分组'),
        description: t('已选 {n} 份材料。使用逗号分隔多项，保留原有标注。', { n: selectedItems.length }),
        label: kind === 'tags' ? t('添加标签') : t('添加分组'),
        confirm: t('保存标注'),
      })
    )?.value
    if (!value || !parts(value).length || !valid()) return
    void action(
      () =>
        annotate(
          selectedItems,
          (x) => ({
            favorite: x.favorite,
            tags: kind === 'tags' ? [...new Set([...x.tags, ...parts(value)])] : x.tags,
            groups: kind === 'groups' ? [...new Set([...x.groups, ...parts(value)])] : x.groups,
            note: x.note,
          }),
          valid,
        ),
      t('批量标注已保存'),
      valid,
    )
  }
  const makePlan = async () => {
    if (!selectionAvailable()) return
    const seq = scanSequence.current
    const epoch = selectionEpoch.current
    const valid = () =>
      confirmedScan === seq &&
      seq === scanSequence.current &&
      epoch === selectionEpoch.current &&
      matterRef.current === matter.id &&
      !navRef.current?.closest<HTMLElement>('.sa-read')?.hidden &&
      !navRef.current?.closest<HTMLElement>('.sa-view')?.hidden
    if (selectedItems.length > selectionLimit) {
      setError(t('已选 {n} 份', { n: selectionLimit }) + t('，已达到上限'))
      return
    }
    if (selectedItems.some((x) => drafts.has(x.path))) {
      setError(t('请先处理所选材料的未保存标注，再移动原件。'))
      return
    }
    if (
      !selectedItems.length ||
      selectedItems.some((x) => x.isDir || x.state !== 'ok' || x.path === lockedDoc)
    ) {
      setError(t('请选择状态正常且未在编辑的文件；文件夹暂不支持移动。'))
      return
    }
    if (stale && selectedItems.some((x) => x.path === current)) {
      setError(t('预览版本有变化，请先重新打开。'))
      return
    }
    const single = selectedItems.length === 1
    const answer = await ask({
      title: single ? t('移动或改名') : t('移动 {n} 份材料', { n: selectedItems.length }),
      description: single ? selectedItems[0].path : t('同名文件不会被覆盖。确认预览后才会移动原件。'),
      folders: dirs.map((x) => x.path),
      directory: single ? parent(selectedItems[0].path) : filter.scope,
      label: single ? t('文件名') : undefined,
      value: single ? selectedItems[0].name : undefined,
      confirm: t('预览移动'),
    })
    if (!answer || !valid()) return
    const targetDir = answer.directory
    const name = single ? answer.value : null
    const owner = beginWrite()
    if (!owner) return
    try {
      setError('')
      const rows = await Promise.all(
        selectedItems.map(async (x) => ({
          path: x.path,
          target: [targetDir.trim().replace(/\/$/, ''), name === null ? x.name : name.trim()]
            .filter(Boolean)
            .join('/'),
          version: await currentVersion(x),
        })),
      )
      if (!valid()) return
      const result = await execute<{ items: PlanItem[]; canApply: boolean }>('file.plan', {
        id: matter.id,
        items: rows,
      })
      if (!valid()) return
      const ok = result.canApply && result.items.every((x) => !x.problem)
      const confirm = await ask({
        title: ok ? t('确认移动原件') : t('无法移动'),
        description: (
          <>
            {result.items.map((x) => (
              <p key={x.path}>
                {x.path} → {x.target}
                {x.problem && <strong className="sa-error">　{x.problem}</strong>}
              </p>
            ))}
            <p>
              {ok
                ? t('仅移动核对过的版本。已有标注随文件移动，历史引用保留。')
                : t('整批未执行。请检查目标位置、文件版本和已有引用。')}
            </p>
          </>
        ),
        confirm: ok ? t('确认执行') : t('知道了'),
      })
      if (!ok || !confirm || !valid()) return
      let movedItems: (PlanItem & { moved: boolean })[] = []
      await action(
        async () => {
          const moved = await execute<{ items: (PlanItem & { moved: boolean })[] }>('file.relocate', {
            id: matter.id,
            items: rows,
          })
          movedItems = moved.items
          const failed = moved.items.filter((x) => !x.moved || x.problem)
          if (failed.length)
            throw new Error(t('请检查整理结果。') + failed.map((x) => x.path + ' ' + x.problem).join('；'))
        },
        t('已移动到 {path}', { path: targetDir || t('案卷根目录') }),
        valid,
        () => {
          const active = movedItems.find((x) => x.moved && x.path === current)
          if (active)
            void open({ ...opened, path: active.target, version: active.version }).catch((e) =>
              notify(`${matter.name} · ${message(e)}`, 'error'),
            )
          selectMode('directory', { scope: targetDir })
        },
        owner,
      )
    } catch (e) {
      setError(t('无法预览移动：{error}', { error: message(e) }))
    } finally {
      endWrite(owner)
    }
  }
  const search = async (offset = 0, query = filter.query.trim()) => {
    if (!query || loading) return
    const seq = ++searchSequence.current
    const scannedAtStart = scanSequence.current
    searchLoadingOwner.current = { sequence: seq, scan: scannedAtStart }
    const valid = () =>
      seq === searchSequence.current &&
      scannedAtStart === scanSequence.current &&
      !navRef.current?.closest<HTMLElement>('.sa-read')?.hidden &&
      !navRef.current?.closest<HTMLElement>('.sa-view')?.hidden
    setSelected([])
    try {
      setLoading(true)
      setError('')
      const result = await execute<SearchResult>('file.search', {
        id: matter.id,
        query,
        offset,
        limit: 50,
      })
      if (!valid()) return
      setHits({ ...result, scanSequence: scannedAtStart })
      setSearched(query)
      setSearchOffset(offset)
    } catch (e) {
      if (valid()) setError(t('正文检索失败：{error}', { error: message(e) }))
    } finally {
      if (searchLoadingOwner.current?.sequence === seq && scannedAtStart === scanSequence.current) {
        searchLoadingOwner.current = null
        setLoading(false)
      }
    }
  }
  return (
    <>
      {dialog}
      {filtering &&
        createPortal(
          <Modal
            title={t('组合筛选')}
            subtitle={t('按以下条件同时匹配本案材料。可将结果保存为动态筛选。')}
            close={() => filterNow(false)}
          >
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const data = new FormData(e.currentTarget)
                const v = (key: string) => String(data.get(key) || '').trim()
                selectMode('custom', {
                  query: v('query'),
                  scope: v('scope'),
                  extension: v('extension'),
                  tag: v('tag'),
                  group: v('group'),
                  favorite: data.has('favorite'),
                })
                filterNow(false)
              }}
            >
              <div className="sa-stack sa-modal-body sr-prompt">
                <label className="sa-field">
                  {t('名称、路径或标注')}
                  <input name="query" defaultValue={filter.query} data-focus />
                </label>
                <label className="sa-field">
                  {t('目录范围')}
                  <select name="scope" defaultValue={filter.scope}>
                    <option value="">{t('全部目录')}</option>
                    {dirs.map((x) => (
                      <option key={x.path} value={x.path}>
                        {x.path}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="sr-pair">
                  <label className="sa-field">
                    {t('标签')}
                    <select name="tag" defaultValue={filter.tag}>
                      <option value="">{t('全部标签')}</option>
                      {tagsAll.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                  </label>
                  <label className="sa-field">
                    {t('证据分组')}
                    <select name="group" defaultValue={filter.group}>
                      <option value="">{t('全部分组')}</option>
                      {groupsAll.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="sr-pair">
                  <label className="sa-field">
                    {t('扩展名')}
                    <input name="extension" defaultValue={filter.extension} placeholder={t('如 pdf')} />
                  </label>
                  <label className="sr-fav-filter">
                    <input name="favorite" type="checkbox" defaultChecked={filter.favorite} />
                    {t('仅看星标')}
                  </label>
                </div>
              </div>
              <footer className="sa-actions">
                <button
                  type="button"
                  className="sa-btn"
                  onClick={() => {
                    selectMode('all')
                    filterNow(false)
                  }}
                >
                  {t('清空筛选')}
                </button>
                <button type="submit" className="sa-btn primary">
                  {t('应用筛选')}
                </button>
              </footer>
            </form>
          </Modal>,
          document.body,
        )}
      <aside ref={navRef} className="sr-library-nav" hidden={collapsed || hidden}>
        <div className="sr-library-heading">
          <div>
            <small>{t('阅卷与办理')}</small>
            <strong>{t('案卷资料')}</strong>
          </div>
          <button
            title={t('重新扫描目录')}
            aria-label={t('重新扫描目录')}
            onClick={() => void scanNow()}
            disabled={loading}
          >
            <RefreshCw size={16} />
          </button>
        </div>
        <nav aria-label={t('资料快捷入口')}>
          {(
            [
              ['all', '所有材料'],
              ['inbox', '收件'],
              ['favorite', '星标'],
              ['duplicates', '重复'],
              ['review', '待核'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              className={mode === key ? 'active' : ''}
              onClick={() => selectMode(key, key === 'favorite' ? { favorite: true } : {})}
            >
              {key === 'all' ? (
                <Files size={15} />
              ) : key === 'inbox' ? (
                <Inbox size={15} />
              ) : key === 'favorite' ? (
                <Star size={15} />
              ) : key === 'duplicates' ? (
                <Copy size={15} />
              ) : (
                <CircleAlert size={15} />
              )}{' '}
              {t(label)}
              <small className="sr-count">{scan ? counts[key] : '…'}</small>
            </button>
          ))}
          <details open>
            <summary>{t('案卷目录')}</summary>
            <button
              className={filter.scope === '' && mode === 'directory' ? 'active' : ''}
              onClick={() => selectMode('directory')}
            >
              {t('全部目录')}
            </button>
            {dirs
              .sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'))
              .map((x) => (
                <div
                  key={x.path}
                  hidden={
                    !x.path
                      .split('/')
                      .slice(0, -1)
                      .every((_, i) =>
                        expanded.includes(
                          x.path
                            .split('/')
                            .slice(0, i + 1)
                            .join('/'),
                        ),
                      )
                  }
                  className="sr-tree-row"
                  style={{ paddingLeft: `${Math.min(4, x.path.split('/').length - 1) * 12}px` }}
                >
                  <button
                    disabled={!hasChildren.has(x.path)}
                    style={{ visibility: hasChildren.has(x.path) ? 'visible' : 'hidden' }}
                    aria-label={
                      expanded.includes(x.path)
                        ? t('收起 {name}', { name: x.name })
                        : t('展开 {name}', { name: x.name })
                    }
                    onClick={() =>
                      setExpanded((v) =>
                        v.includes(x.path) ? v.filter((p) => p !== x.path) : [...v, x.path],
                      )
                    }
                  >
                    <ChevronRight size={13} className={expanded.includes(x.path) ? 'expanded' : ''} />
                  </button>
                  <button
                    className={filter.scope === x.path ? 'active' : ''}
                    onClick={() => selectMode('directory', { scope: x.path })}
                  >
                    {x.name}
                  </button>
                </div>
              ))}
          </details>
          <details>
            <summary>
              {t('标签')} <small>{tagsAll.length}</small>
            </summary>
            {tagsAll.map((x) => (
              <button key={x} onClick={() => selectMode('tag', { tag: x })}>
                {x}
              </button>
            ))}
            {!tagsAll.length && <small className="sr-nav-empty">{t('尚无标签')}</small>}
          </details>
          <details>
            <summary>
              {t('证据分组')} <small>{groupsAll.length}</small>
            </summary>
            {groupsAll.map((x) => (
              <button key={x} onClick={() => selectMode('group', { group: x })}>
                {x}
              </button>
            ))}
            {!groupsAll.length && <small className="sr-nav-empty">{t('尚无分组')}</small>}
          </details>
          <details>
            <summary>
              {t('已保存筛选')} <small>{scan?.views.length || 0}</small>
            </summary>
            {scan?.views.map((v) => (
              <div className="sr-saved" key={v.name}>
                <button
                  onClick={() => {
                    setMode('saved')
                    setFilter(v.filter)
                    setHits(null)
                  }}
                >
                  {v.name}
                </button>
                <button
                  title={t('删除 {name}', { name: v.name })}
                  disabled={!matter.writable || applying}
                  onClick={async () => {
                    if (
                      await ask({
                        title: t('删除筛选'),
                        description: t('删除“{name}”？保留所有材料与标注。', { name: v.name }),
                        confirm: t('删除筛选'),
                      })
                    )
                      void action(async () => {
                        await execute('library.view.delete', {
                          id: matter.id,
                          name: v.name,
                          revision: v.revision,
                        })
                      }, t('筛选已删除'))
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </details>
        </nav>
        {matter.writable && onFiles && (
          <button className="sr-add-material" onClick={onFiles}>
            <AddItem size={14} /> {t('添加材料')}
          </button>
        )}
      </aside>
      <section className="sr-library-list" hidden={collapsed || hidden} aria-label={t('材料列表')}>
        <div className="sr-library-top">
          <div>
            <small>
              {t('案卷')} / {filter.scope || t('全部资料')}
            </small>
            <h2>
              {mode === 'review'
                ? t('待核材料')
                : mode === 'duplicates'
                  ? t('重复材料')
                  : mode === 'inbox'
                    ? t('收件')
                    : filter.tag || filter.group || (filter.favorite ? t('星标材料') : t('材料列表'))}
            </h2>
          </div>
          <button
            title={t('组合筛选')}
            aria-label={t('组合筛选')}
            className="sr-filter-more"
            onClick={() => filterNow(true)}
          >
            <SlidersHorizontal size={15} />
          </button>
          <button title={t('隐藏资料栏')} onClick={() => setHidden(true)}>
            {t('收起')}
          </button>
        </div>
        <form
          className="sr-filter"
          onSubmit={(e) => {
            e.preventDefault()
            void search()
          }}
        >
          <Search size={15} />
          <input
            aria-label={t('筛选文件名、路径或标注')}
            placeholder={t('名称、标注或正文')}
            value={filter.query}
            onChange={(e) => setFilter({ ...filter, query: e.target.value })}
          />
          {hits ? (
            <button
              type="button"
              onClick={() => {
                setHits(null)
                setFilter({ ...filter, query: '' })
              }}
            >
              {t('返回列表')}
            </button>
          ) : (
            <button
              type="submit"
              title={t('检索全案正文与文件名')}
              disabled={!filter.query.trim() || loading}
            >
              {t('查全文')}
            </button>
          )}
        </form>
        <div className="sr-list-options">
          <span>
            {hits ? (
              t('全文 {n} 条', { n: hits.total })
            ) : (
              <button
                className="sr-select-batch"
                title={t('按当前排列选择前 500 份可标注材料')}
                disabled={!selectReady.length || !matter.writable || loading || !scanFresh}
                onClick={() => {
                  if (selectionAvailable()) setSelected(selected.length ? [] : selectReady.map((x) => x.path))
                }}
              >
                {selected.length
                  ? t('取消全选')
                  : selectReady.length === 500 && items.filter((x) => x.state === 'ok').length > 500
                    ? t('选前 500')
                    : t('{n} 项 · 全选', { n: selectReady.length })}
              </button>
            )}
          </span>
          <select
            disabled={!!hits}
            aria-label={t('排序')}
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            <option value="name">{t('名称')}</option>
            <option value="modified">{t('最近修改')}</option>
            <option value="size">{t('大小')}</option>
          </select>
          <input
            aria-label={t('扩展名筛选')}
            disabled={!!hits}
            placeholder={t('类型')}
            value={filter.extension}
            onChange={(e) => setFilter({ ...filter, extension: e.target.value })}
          />
          <button
            disabled={
              !matter.writable || applying || !!hits || ['duplicates', 'review', 'inbox'].includes(mode)
            }
            title={
              ['duplicates', 'review', 'inbox'].includes(mode)
                ? t('此快捷视图不能保存为筛选')
                : t('保存当前筛选')
            }
            onClick={async () => {
              const name = (
                await ask({
                  title: t('保存筛选'),
                  description: t('新入卷并符合这些条件的材料会自动出现在此视图。'),
                  label: t('筛选名称'),
                  confirm: t('保存筛选'),
                })
              )?.value
              if (!name) return
              const old = scan?.views.find((v) => v.name === name)
              if (
                old &&
                !(await ask({
                  title: t('更新已保存筛选'),
                  description: t('要覆盖同名筛选“{name}”吗？', { name }),
                  confirm: t('更新筛选'),
                }))
              )
                return
              void action(async () => {
                await execute('library.view.save', {
                  id: matter.id,
                  name: name.trim(),
                  filter,
                  revision: old?.revision || 0,
                })
              }, t('筛选已保存'))
            }}
          >
            {t('保存筛选')}
          </button>
        </div>
        {!hits && activeCriteria && (
          <button
            type="button"
            title={t('修改组合条件')}
            className="sr-criteria"
            onClick={() => filterNow(true)}
          >
            {activeCriteria}
          </button>
        )}
        <div className="sr-library-scroll" ref={rowsRef}>
          {hits && (
            <>
              <p className="sr-note">
                {t('正在全案中检索“{query}”。结果不受目录和标签筛选限制。', { query: searched })}
              </p>
              <p className="sr-note">{t('只搜索可提取的文字，图片内文字可能未检索。')}</p>
            </>
          )}
          {error && (
            <div className="sr-error" role="alert">
              {error}
            </div>
          )}
          {loading && !scan && <p className="sr-empty">{t('正在扫描案卷…')}</p>}
          {scan && !scanFresh && (
            <p className="sr-note" role="status">
              {t('显示上次扫描的目录，成功重新扫描后才能选择材料和批量操作。')}
            </p>
          )}
          {scan && (scan.skipped > 0 || scan.truncated) && (
            <p className="sr-note">
              {t('扫描不完整：跳过 {n} 项', { n: scan.skipped })}
              {scan.truncated ? t('，已达到上限') : ''}。
            </p>
          )}
          {scan &&
            (deep ||
              scan.skipped > 0 ||
              scan.truncated ||
              scan.items.some((x) => x.state === 'unverified')) && (
              <div className="sr-deep-check">
                <strong>{deep ? t('深度核验模式已开启') : t('有材料尚未完整核验')}</strong>
                <p>
                  {t(
                    '单件不超过 300 MiB，合计不超过 1 GiB。核验仅用于整理标注和查重；预览仍限 24 MiB。本次离开页面前，刷新会继续深度核验。',
                  )}
                </p>
                {!deep && (
                  <button
                    disabled={loading}
                    onClick={() => {
                      deepRef.current = true
                      setDeep(true)
                      void scanNow()
                    }}
                  >
                    {t('深度核验')}
                  </button>
                )}
              </div>
            )}
          {hits ? (
            <>
              {hits.hits.map((hit, i) => (
                <button
                  className="sr-hit"
                  key={`${hit.path}-${hit.page}-${i}`}
                  onClick={() =>
                    void open({
                      path: hit.path,
                      page: hit.page || undefined,
                      highlight: hit.matchType === 'text' && !hit.page ? hit.quote : undefined,
                      version: hit.version || undefined,
                    })
                  }
                >
                  <span>
                    {hit.path}
                    {hit.page ? t(' · 第 {page} 页', { page: hit.page }) : ''}
                  </span>
                  <small>{hit.matchType === 'name' ? t('文件名') : hit.quote}</small>
                </button>
              ))}
              {!hits.total && (
                <p className="sr-empty">
                  {hits.truncated || hits.skipped > 0
                    ? t('已检索范围内没有找到匹配内容。')
                    : t('没有找到匹配内容。')}
                </p>
              )}
              {hits.truncated && <p className="sr-note">{t('检索达到上限，结果可能不完整。')}</p>}
              {hits.skipped > 0 && (
                <p className="sr-note">{t('部分文件可能未检索。跳过 {n} 项。', { n: hits.skipped })}</p>
              )}
              {hits.total > 50 && (
                <div className="sr-pagination">
                  <button
                    disabled={!searchOffset || loading}
                    onClick={() => void search(Math.max(0, searchOffset - 50), searched)}
                  >
                    {t('上一页')}
                  </button>
                  <span>
                    {searchOffset + 1}–{Math.min(searchOffset + 50, hits.total)} / {hits.total}
                  </span>
                  <button
                    disabled={searchOffset + 50 >= hits.total || loading}
                    onClick={() => void search(searchOffset + 50, searched)}
                  >
                    {t('下一页')}
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              {items.map((x) => (
                <div className={`sr-file-row ${current === x.path ? 'active' : ''}`} key={x.path}>
                  <input
                    type="checkbox"
                    disabled={
                      x.state !== 'ok' ||
                      applying ||
                      loading ||
                      !scanFresh ||
                      (!selected.includes(x.path) && selected.length >= selectionLimit)
                    }
                    aria-label={t('选择 {name}', { name: x.path })}
                    checked={selected.includes(x.path)}
                    onChange={(e) => {
                      if (!selectionAvailable()) return
                      setSelected((v) =>
                        e.target.checked
                          ? v.length < selectionLimit
                            ? [...v, x.path]
                            : v
                          : v.filter((p) => p !== x.path),
                      )
                    }}
                  />
                  <button
                    className="sr-file-open"
                    title={x.path}
                    onClick={() => {
                      if (x.state !== 'ok') setInspector(true)
                      void open({ path: x.path, version: x.version || undefined })
                    }}
                    onKeyDown={(e) => {
                      if (e.key === ' ') {
                        e.preventDefault()
                        setHidden(true)
                        void open({ path: x.path, version: x.version || undefined })
                        return
                      }
                      if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
                      e.preventDefault()
                      const all = Array.from(
                        rowsRef.current?.querySelectorAll<HTMLButtonElement>('.sr-file-open') || [],
                      )
                      const next = all[all.indexOf(e.currentTarget) + (e.key === 'ArrowUp' ? -1 : 1)]
                      if (next) {
                        next.focus()
                        next.click()
                      }
                    }}
                  >
                    {x.extension === 'pdf' ? (
                      <FileText size={18} style={{ color: '#b35444' }} />
                    ) : x.extension === 'docx' ? (
                      <FileText size={18} style={{ color: '#406ca1' }} />
                    ) : /^(png|jpg|jpeg|gif|webp)$/.test(x.extension) ? (
                      <FileImage size={18} />
                    ) : /^(xlsx|csv|xls)$/.test(x.extension) ? (
                      <FileSpreadsheet size={18} />
                    ) : x.extension ? (
                      <FileText size={18} />
                    ) : (
                      <File size={18} />
                    )}
                    <span>
                      <strong>
                        {x.name}
                        {x.favorite && (
                          <span role="img" aria-label={t('已收藏')} className="dm-favorite">
                            {' '}
                            <Star size={14} fill="currentColor" />
                          </span>
                        )}
                        {drafts.has(x.path) && (
                          <em className="sr-dot" title={t('标注未保存')}>
                            {' '}
                            ●
                          </em>
                        )}
                      </strong>
                      <small>
                        {parent(x.path) || t('根目录')} · {size(x.size) || x.extension || t('文件')}
                        {x.state !== 'ok'
                          ? ` · ${x.state === 'missing' ? t('缺失') : x.state === 'changed' ? t('版本变化') : t('待核')}`
                          : ''}
                      </small>
                      {mode === 'duplicates' && x.version && (
                        <small className="sr-labels">
                          {t('内容编号 {id}', { id: x.version.slice(7, 15) })}
                        </small>
                      )}
                      {(x.groups.length > 0 || x.tags.length > 0) && (
                        <small className="sr-labels">
                          {[...x.tags.map((v) => '#' + v), ...x.groups].join(' · ')}
                        </small>
                      )}
                    </span>
                  </button>
                </div>
              ))}
              {scan && !items.length && (
                <p className="sr-empty">
                  {t('没有符合条件的材料。')}
                  {onFiles && matter.writable && <button onClick={onFiles}>{t('添加材料')}</button>}
                </p>
              )}
            </>
          )}
        </div>
        {selected.length > 0 && (
          <div className="sr-selection">
            <span>{t('已选 {n} 份', { n: selected.length })}</span>
            {selected.length >= selectionLimit && (
              <span role="status">
                {t('已选 {n} 份', { n: selectionLimit })}
                {t('，已达到上限')} · {t('清空选择')}
              </span>
            )}
            <details>
              <summary>{t('已选 {n} 份', { n: selectedItems.length })}</summary>
              {selectedItems.map((x) => (
                <div key={x.path}>{x.path}</div>
              ))}
            </details>
            <button onClick={() => setSelected([])}>{t('清空选择')}</button>
          </div>
        )}
        <div className="sr-list-actions">
          <button
            disabled={!matter.writable || applying}
            onClick={async () => {
              const name = (
                await ask({
                  title: t('新建目录'),
                  description: t('创建位置　{path}', { path: filter.scope || t('案卷根目录') }),
                  label: t('新目录名称'),
                  confirm: t('创建目录'),
                })
              )?.value
              if (!name) return
              void action(async () => {
                await execute('file.mkdir', {
                  id: matter.id,
                  path: [filter.scope, name.trim()].filter(Boolean).join('/'),
                })
              }, t('目录已创建'))
            }}
          >
            <FolderPlus size={15} /> {t('新建目录')}
          </button>
          <button
            disabled={!selected.length || !matter.writable || applying || loading || !scanFresh}
            onClick={() => batchAdd('tags')}
          >
            {t('加标签')}
          </button>
          <button
            disabled={!selected.length || !matter.writable || applying || loading || !scanFresh}
            onClick={() => batchAdd('groups')}
          >
            {t('加分组')}
          </button>
          <button
            disabled={!selected.length || !matter.writable || applying || loading || !scanFresh}
            onClick={() => void makePlan()}
          >
            {t('移动 / 改名')}
          </button>
        </div>
      </section>
      {!current && !collapsed ? (
        <main className="sr-start">
          <section>
            <div className="sr-start-title">
              <BookOpen size={22} />
              <span>{t('案卷概览')}</span>
            </div>
            <h2>{matter.name}</h2>
            {scan && (
              <div className="sr-start-stats">
                <span>{t('{n} 份材料', { n: counts.all })}</span>
                <button
                  onClick={() => {
                    selectMode('inbox')
                    setHidden(false)
                  }}
                >
                  {t('{n} 份收件', { n: counts.inbox })}
                </button>
                <button
                  onClick={() => {
                    selectMode('review')
                    setHidden(false)
                  }}
                >
                  {t('{n} 份待核', { n: counts.review })}
                </button>
              </div>
            )}
            {references.length > 0 && (
              <>
                <h3>{t('从工作记录接着读')}</h3>
                {references.map((r) => (
                  <button className="sr-start-row" key={r.id} onClick={() => void open(r.reference!)}>
                    <BookOpen size={18} />
                    <span>
                      <b>{r.review?.subject || r.note}</b>
                      <small>
                        {r.reference!.path}
                        {r.reference?.page ? t(' · 第 {page} 页', { page: r.reference.page }) : ''}
                      </small>
                    </span>
                    <ChevronRight size={15} />
                  </button>
                ))}
              </>
            )}
            {recent.length > 0 && (
              <>
                <h3>{t('最近修改')}</h3>
                {recent.map((x) => (
                  <button
                    className="sr-start-row"
                    key={x.path}
                    onClick={() => void open({ path: x.path, version: x.version || undefined })}
                  >
                    <FileText size={17} />
                    <span>
                      <b>{x.name}</b>
                      <small>{parent(x.path) || t('根目录')}</small>
                    </span>
                    <ChevronRight size={15} />
                  </button>
                ))}
              </>
            )}
            {scan && !counts.all && (
              <p>
                {t('案卷还没有可显示的材料。')}
                {onFiles && matter.writable && <button onClick={onFiles}>{t('添加材料')}</button>}
              </p>
            )}
            <p>{t('在列表中用 ↑ ↓ 逐份浏览，按空格专注阅读，按 Esc 返回列表。')}</p>
          </section>
        </main>
      ) : (
        children
      )}
      {hidden && !collapsed && (
        <button className="sr-show-library" onClick={() => setHidden(false)}>
          {t('显示资料栏')}
        </button>
      )}
      {!collapsed && current && (item || draft || cited.length > 0) && (
        <aside className={`sr-inspector ${inspector ? '' : 'closed'}`}>
          <button className="sr-inspector-toggle" onClick={() => setInspector(!inspector)}>
            {inspector ? t('收起标注') : t('整理标注')}
            {draft && ' ●'}
          </button>
          {inspector && draft && !item && (
            <div className="sr-inspector-body">
              <p className="sr-inspector-path">{current}</p>
              <p>{t('暂未找到原件。请恢复文件后刷新，或复制输入再放弃修改。')}</p>
              <textarea readOnly value={[tags, groups, note].join('\n')} rows={6} />
              {discard}
              {citations}
            </div>
          )}
          {inspector && !item && !draft && citations && <div className="sr-inspector-body">{citations}</div>}
          {inspector && item && (
            <div className="sr-inspector-body">
              <h3>
                {t('整理标注')} {draft && <small className="sr-dot">{t('未保存')}</small>}
              </h3>
              <p className="sr-inspector-path">{item.path}</p>
              <p className="sr-state">
                {item.state === 'ok'
                  ? t('当前版本')
                  : item.state === 'changed'
                    ? t('版本变化 · 标注待核')
                    : item.state === 'missing'
                      ? t('文件缺失 · 标注待核')
                      : t('版本待核')}
              </p>
              {stale && (
                <button className="sr-warning" onClick={() => void open({ path: item.path })}>
                  {t('预览已过期，重新打开')}
                </button>
              )}
              {conflict && (
                <p className="sr-error" role="alert">
                  {t('原件或标注已变化，请保留本次输入，核对后重新编辑。')}
                </p>
              )}
              <fieldset
                className="sr-fields"
                disabled={!matter.writable || applying || item.state !== 'ok' || stale || conflict}
              >
                <label className="sr-favorite">
                  <input
                    type="checkbox"
                    checked={favorite}
                    onChange={(e) => updateDraft({ favorite: e.target.checked })}
                  />{' '}
                  {t('星标')}
                </label>
                <label>
                  {t('标签')}
                  <input
                    value={tags}
                    onChange={(e) => updateDraft({ tags: e.target.value })}
                    placeholder={t('逗号分隔')}
                  />
                </label>
                <label>
                  {t('证据分组')}
                  <input
                    value={groups}
                    onChange={(e) => updateDraft({ groups: e.target.value })}
                    placeholder={t('可加入多个分组')}
                  />
                </label>
                <label>
                  {t('说明')}
                  <textarea value={note} onChange={(e) => updateDraft({ note: e.target.value })} rows={3} />
                </label>
                <button
                  className="sr-save"
                  disabled={
                    !draft ||
                    conflict ||
                    !matter.writable ||
                    applying ||
                    item.state !== 'ok' ||
                    item.isDir ||
                    stale
                  }
                  onClick={() =>
                    void action(async () => {
                      if (item.revision !== revision) throw new Error(t('标注已变化，请刷新后重试'))
                      await annotate([item], () => ({
                        favorite,
                        tags: parts(tags),
                        groups: parts(groups),
                        note,
                      }))
                      if (drafts.get(item.path) === draft) updateDraft()
                    }, t('标注已保存'))
                  }
                >
                  {t('保存标注')}
                </button>
              </fieldset>
              {discard}
              {!draft && ['missing', 'changed'].includes(item.state) && (
                <button disabled={!matter.writable || applying} onClick={() => void relink(item)}>
                  {t('确认重定位 / 接受新版')}
                </button>
              )}
              {citations}
              <div className="sr-inspector-actions">
                <button
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(item.path)
                      .then(() => notify(t('路径已复制'), 'success'))
                      .catch(() => setError(t('复制失败，请检查剪贴板权限')))
                  }}
                >
                  <Copy size={14} /> {t('复制路径')}
                </button>
                <button
                  onClick={() =>
                    void execute('workspace.revealFile', { id: matter.id, path: item.path })
                      .then(() => notify(t('已在系统中显示'), 'success'))
                      .catch((e) => notify(message(e), 'error'))
                  }
                >
                  <MapPin size={14} /> {t('系统定位')}
                </button>
              </div>
            </div>
          )}
        </aside>
      )}
    </>
  )
}
