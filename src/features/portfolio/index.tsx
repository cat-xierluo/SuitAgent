import { isSelfOwner } from '../../assignee.ts'
import { t } from '../../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Branch, Matter, PortfolioProps } from '../../types'
import {
  Table2,
  Bookmark,
  Check,
  Columns3,
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Link2,
  Search,
  SlidersHorizontal,
  X,
} from '../../icons'
import { branchAction } from '../../model'
import { branchMatches, caseMatchesQuery } from './matching'
import { Modal } from '../../shared'
import './portfolio.css'

type Filter = 'active' | 'all' | 'attention' | 'watching' | 'archived' | 'mine'
type View = 'matter' | 'followup'
type SortKey = 'name' | 'stage' | 'blocker' | 'next' | 'owner' | 'date'
type Sort = { key: SortKey; direction: 1 | -1 }
type Row = { matter: Matter; branch?: Branch }
const filters: { value: Filter; label: string }[] = [
  { value: 'active', label: '办理中' },
  { value: 'all', label: '全部事项' },
  { value: 'mine', label: '待我处理' },
  { value: 'attention', label: '需要关注' },
  { value: 'watching', label: '继续关注' },
  { value: 'archived', label: '已归档' },
]
const statusLabel: Record<Matter['status'], string> = {
  active: '办理中',
  watching: '继续关注',
  archived: '已归档',
}
const isReadable = (m: Matter) => !m.error
const isMine = (b: Branch) => isSelfOwner(b.owner)
const openBranches = (m: Matter) => m.branches.filter((b) => !b.done)
const hasIssue = (m: Matter) =>
  Boolean(m.error) ||
  (m.status !== 'archived' && openBranches(m).some((b) => branchAction(b).reasons.length > 0))
const mine = (m: Matter) =>
  m.writable && isReadable(m) && m.status !== 'archived' && openBranches(m).some(isMine)
const dateValue = (b?: Branch) => [b?.due, b?.reviewAt].filter(Boolean).sort()[0] || ''
const dateText = (value: string) => (value ? value.replace('T', ' ').slice(0, 16) : t('未定日期'))
const validFilter = (value?: string): value is Filter => filters.some((f) => f.value === value)
type Column = Exclude<SortKey, 'name'>
const columnLabels: Record<Column, string> = {
  stage: '程序 / 进展',
  blocker: '卡点',
  next: '下一步',
  owner: '负责人',
  date: '日期',
}
const allColumns = Object.keys(columnLabels) as Column[]
type Config = {
  filter: Filter
  view: View
  query: string
  owner: string
  kind: string
  issue: string
  sort: Sort[]
  columns: Column[]
}
type SavedView = { id: string; name: string; config: Config }
type Store = { revision: number; views: SavedView[]; defaultId: string | null }
function matchesFilter(m: Matter, filter: Filter): boolean {
  if (filter === 'all') return true
  if (filter === 'attention') return hasIssue(m)
  if (filter === 'mine') return mine(m)
  return m.status === filter
}
function SortButton({
  label,
  column,
  sort,
  onSort,
}: {
  label: string
  column: SortKey
  sort: Sort[]
  onSort: (key: SortKey, append: boolean) => void
}) {
  const index = sort.findIndex((item) => item.key === column)
  const Icon = index < 0 ? ArrowUpDown : sort[index].direction === 1 ? ArrowUp : ArrowDown
  return (
    <button
      className="pf-sort"
      onClick={(event) => onSort(column, event.shiftKey)}
      title={t('点击排序，按住 Shift 可追加排序')}
    >
      <span>{label}</span>
      <Icon size={13} aria-hidden="true" />
      {sort.length > 1 && index >= 0 && <sup>{index + 1}</sup>}
    </button>
  )
}
function BranchDate({ branch, onDate }: { branch?: Branch; onDate?: (value: string) => void }) {
  const entries = branch
    ? (
        [
          [t('待办'), branch.due],
          [t('内部回看'), branch.reviewAt],
        ] as const
      ).filter(([, value]) => value)
    : []
  if (!entries.length) return <span className="pf-muted">{t('未定日期')}</span>
  return (
    <span className="pf-dates">
      {entries.map(([label, value]) => (
        <span key={label}>
          <small>{label}</small>
          {onDate ? (
            <button className="pf-date-link" onClick={() => onDate(value)}>
              {dateText(value)}
            </button>
          ) : (
            <span>{dateText(value)}</span>
          )}
        </span>
      ))}
    </span>
  )
}
function BranchContent({
  branch,
  matter,
  onOpen,
  onLog,
  onDate,
}: {
  branch: Branch
  matter: Matter
  onOpen: PortfolioProps['onOpen']
  onLog: PortfolioProps['onLog']
  onDate?: PortfolioProps['onDate']
}) {
  return (
    <div className="pf-branch-detail">
      <div>
        <strong>{branch.name || t('未命名程序')}</strong>
        <span className="pf-detail-stage">{branch.done ? t('已完成') : branch.stage || t('进展待补充')}</span>
      </div>
      <div>
        <span className="pf-detail-label">{t('卡点')}</span>
        {branch.blocker || t('暂无记录')}
      </div>
      <div>
        <span className="pf-detail-label">{t('下一步')}</span>
        {branch.next || t('待补充')}
      </div>
      <div>
        <span className="pf-detail-label">{t('负责人')}</span>
        {branch.owner || t('未分派')}
      </div>
      <div>
        <BranchDate branch={branch} onDate={(v) => onDate?.(v, matter.id)} />
      </div>
      <div className="pf-detail-actions">
        <button onClick={() => onOpen(matter.id, branch.id)}>{t('打开程序')}</button>
        {matter.writable && !matter.error && (
          <button onClick={() => onLog(matter.id, branch.id)}>{t('记工作')}</button>
        )}
      </div>
    </div>
  )
}
export default function Portfolio(props: PortfolioProps) {
  const { matters, onPeek, onOpen, onLog, onNew, onConnect, onDate, onFilter } = props
  const { execute, notify } = props
  const [filter, setFilter] = useState<Filter>(
    validFilter(props.initialFilter) ? props.initialFilter : 'active',
  )
  const [view, setView] = useState<View>('matter')
  const [query, setQuery] = useState('')
  const [owner, setOwner] = useState('')
  const [kind, setKind] = useState('')
  const [issue, setIssue] = useState('')
  const [sort, setSort] = useState<Sort[]>([])
  const [columns, setColumns] = useState<Column[]>(allColumns)
  const [expanded, setExpanded] = useState<string[]>([])
  const [manage, setManage] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [removing, setRemoving] = useState(false)
  const [showFilters, setShowFilters] = useState(false)
  const [store, setStore] = useState<Store | null>(null)
  const [selected, setSelected] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const touched = useRef(false)
  const current: Config = { filter, view, query, owner, kind, issue, sort, columns }
  const selectedView = store?.views.find((v) => v.id === selected)
  const dirty =
    selectedView &&
    (name !== selectedView.name ||
      (['filter', 'view', 'query', 'owner', 'kind', 'issue'] as const).some(
        (key) => current[key] !== selectedView.config[key],
      ) ||
      JSON.stringify(current.columns) !== JSON.stringify(selectedView.config.columns) ||
      current.sort.length !== selectedView.config.sort.length ||
      current.sort.some(
        (item, index) =>
          item.key !== selectedView.config.sort[index]?.key ||
          item.direction !== selectedView.config.sort[index]?.direction,
      ))
  function note(text: string, type: 'success' | 'info' | 'error') {
    if (manage) setFeedback(text)
    else notify(text, type)
  }
  const apply = (item: SavedView) => {
    setRemoving(false)
    setFeedback('')
    const c = item.config
    setFilter(c.filter)
    setView(c.view)
    setQuery(c.query)
    setOwner(c.owner)
    setKind(c.kind)
    setIssue(c.issue)
    setSort(c.sort)
    setColumns(c.columns)
    setExpanded([])
    setSelected(item.id)
    setName(item.name)
    onFilter?.(c.filter)
  }
  useEffect(() => {
    let cancelled = false
    execute<Store>('settings.portfolio.get')
      .then((data) => {
        if (cancelled) return
        setStore(data)
        const initial = data.views.find((v) => v.id === data.defaultId)
        if (initial && !touched.current && !props.initialFilter) apply(initial)
      })
      .catch((e) => {
        if (!cancelled) note(t('无法读取个人视图：{error}', { error: String(e) }), 'error')
      })
    return () => {
      cancelled = true
    }
    // The workspace remounts this component when its execute binding changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [execute])
  const writeStore = async (next: Store, after?: (saved: Store) => void) => {
    if (busy || !store) return
    setBusy(true)
    try {
      const saved = await execute<Store>('settings.portfolio.update', next)
      setStore(saved)
      after?.(saved)
      note(t('个人视图已保存'), 'success')
    } catch (e) {
      note(t('未保存个人视图：{error}。请重新读取后核对。', { error: String(e) }), 'error')
    } finally {
      setBusy(false)
    }
  }
  const reload = async () => {
    setBusy(true)
    try {
      setStore(await execute<Store>('settings.portfolio.get'))
      note(t('已读取最新视图，当前筛选未改变'), 'info')
    } catch (e) {
      note(t('无法读取个人视图：{error}', { error: String(e) }), 'error')
    } finally {
      setBusy(false)
    }
  }
  const saveNew = () => {
    if (!store) return
    const title = name.trim()
    if (!title || store.views.some((v) => v.name.trim() === title)) {
      note(t('请填写不重复的视图名称'), 'error')
      return
    }
    const item = { id: crypto.randomUUID(), name: title, config: current }
    void writeStore({ ...store, views: [...store.views, item] }, () => {
      setSelected(item.id)
      setName((value) => (value === name ? title : value))
    })
  }
  const changeFilter = (value: Filter) => {
    setFilter(value)

    onFilter?.(value)
  }
  const changeSort = (key: SortKey, append: boolean) => {
    const existing = sort.find((s) => s.key === key)
    const item: Sort = { key, direction: existing?.direction === 1 ? -1 : 1 }
    const next = append ? [...sort.filter((s) => s.key !== key), item] : [item]
    setSort(next)
  }
  const toggleExpanded = (id: string) => {
    const next = expanded.includes(id) ? expanded.filter((x) => x !== id) : [...expanded, id]
    setExpanded(next)
  }
  const owners = useMemo(
    () =>
      Array.from(
        new Set(
          matters.flatMap((m) =>
            isReadable(m) ? m.branches.map((b) => b.owner.trim()).filter(Boolean) : [],
          ),
        ),
      ).sort((a, b) => a.localeCompare(b, 'zh-CN')),
    [matters],
  )
  // Portfolio and Today advance together when a deadline is crossed.
  const minute = Math.floor(Date.now() / 60000)
  const filtered = useMemo(
    () =>
      matters.filter((m) => {
        if (!matchesFilter(m, filter) || (kind && m.kind !== kind)) return false
        if (issue === 'error' && !m.error) return false
        if (issue === 'unaccepted' && (m.error || m.accepted)) return false
        const caseMatch = caseMatchesQuery(m, query)
        const branchMatch = (b: Branch) =>
          branchMatches(
            m,
            b,
            { owner, issue, filter, query },
            (candidate) => branchAction(candidate).reasons.length > 0,
          )
        const needsBranch = Boolean(
          owner || issue === 'blocked' || filter === 'mine' || (filter === 'attention' && !m.error),
        )
        if (needsBranch || !caseMatch) return isReadable(m) && openBranches(m).some(branchMatch)
        return true
      }),
    [matters, filter, kind, issue, owner, query, minute],
  )
  const rows = useMemo(() => {
    const result: Row[] = filtered.flatMap((m) => {
      if (!isReadable(m)) return [{ matter: m }]
      const relevant = openBranches(m).filter((b) =>
        branchMatches(
          m,
          b,
          { owner, issue, filter, query },
          (candidate) => branchAction(candidate).reasons.length > 0,
        ),
      )
      // Show the most urgent matching procedure.
      const needle = query.trim().toLocaleLowerCase()
      const relevantToQuery = (b: Branch) =>
        !!needle &&
        [b.name, b.stage, b.blocker, b.next, b.owner].some((x) => x.toLocaleLowerCase().includes(needle))
      relevant.sort(
        (a, b) =>
          Number(relevantToQuery(b)) - Number(relevantToQuery(a)) ||
          branchAction(a).priority - branchAction(b).priority ||
          (dateValue(a) || '~').localeCompare(dateValue(b) || '~', 'en', { numeric: true }),
      )
      if (view === 'matter') return [{ matter: m, branch: relevant[0] || m.branches[0] }]
      return relevant.length ? relevant.map((branch) => ({ matter: m, branch })) : [{ matter: m }]
    })
    const textFor = (row: Row, key: SortKey) =>
      key === 'name' ? row.matter.name : key === 'date' ? dateValue(row.branch) : row.branch?.[key] || ''
    if (sort.length)
      result.sort((a, b) => {
        for (const s of sort) {
          const av = textFor(a, s.key)
          const bv = textFor(b, s.key)
          if (!av && bv) return 1
          if (av && !bv) return -1
          const cmp = av.localeCompare(bv, 'zh-CN', { numeric: true })
          if (cmp) return cmp * s.direction
        }
        return (
          a.matter.name.localeCompare(b.matter.name, 'zh-CN') ||
          (a.branch?.name || '').localeCompare(b.branch?.name || '', 'zh-CN')
        )
      })
    return result
  }, [filtered, view, sort, owner, filter, issue, query, minute])
  const unread = matters.filter((m) => Boolean(m.error)).length
  const count = (f: Filter) => matters.filter((m) => matchesFilter(m, f)).length
  const reset = () => {
    setQuery('')
    setOwner('')
    setKind('')
    setIssue('')
  }
  const hasExtra = Boolean(query || owner || kind || issue)
  return (
    <section
      className="pf-root"
      aria-label={t('案件总表')}
      onClickCapture={() => {
        touched.current = true
      }}
      onChangeCapture={() => {
        touched.current = true
      }}
    >
      <header className="pf-header">
        <div>
          <div className="pf-eyebrow">
            {t('工作台')} <span>/</span> {t('案件与事项')}
          </div>
          <h1>
            {t('案件总表')} <span>{matters.length}</span>
          </h1>
          <p>{t('按案件查看进展，或切换到跟进逐项处理')}</p>
        </div>
        <div className="pf-header-actions">
          <button className="pf-button pf-project" onClick={() => props.onProject()}>
            <Table2 size={15} />
            {t('专项管理台')}
          </button>
          <button className="pf-button" onClick={onConnect}>
            <Link2 size={15} />
            {t('连接已有案卷')}
          </button>
          <button className="pf-button pf-primary" onClick={onNew}>
            <FolderPlus size={15} />
            {t('新建事项')}
          </button>
        </div>
      </header>
      {hasExtra && filtered.length > 0 && (
        <div className="pf-special">
          <span>{t('当前筛选命中 {n} 件，可另设字段和办理节点。', { n: filtered.length })}</span>
          <button
            onClick={() => {
              const ms = filtered.filter((m) => !m.error && m.writable)
              props.onProject(
                ms.map((m) => m.id),
                new Set(ms.map((m) => m.client)).size === 1 ? ms[0].client : '',
                kind === '诉讼' || kind === '非诉' ? kind : '',
              )
            }}
          >
            {t('用筛选结果建专项')} <ArrowUp size={13} />
          </button>
        </div>
      )}
      {unread > 0 && (
        <div className="pf-alert" role="status">
          <AlertCircle size={16} />
          <span>{t('{n} 个事项读取异常，进展和统计可能不完整。请检查来源后再判断。', { n: unread })}</span>
        </div>
      )}
      {manage && (
        <Modal
          title={t('我的视图')}
          subtitle={t('选择显示列，或把当前的筛选和排序留到下次使用。')}
          wide
          blocked={busy}
          close={() => setManage(false)}
        >
          <div className="pf-saved sa-modal-body sa-scroll" aria-label={t('个人视图')}>
            {store && store.views.length > 0 && (
              <div className="pf-presets sa-scroll" role="group" aria-label={t('切换视图')}>
                {store.views.map((item) => (
                  <button
                    key={item.id}
                    disabled={busy}
                    aria-pressed={selected === item.id}
                    onClick={() => apply(item)}
                  >
                    <Bookmark size={15} />
                    <span>{item.name}</span>
                    {item.id === store.defaultId && <small>{t('默认')}</small>}
                    {item.id === selected && <Check size={14} />}
                  </button>
                ))}
              </div>
            )}
            <div className="pf-columns">
              <div>
                <Columns3 size={15} />
                <strong>{t('显示列')}</strong>
                <small>{t('案名与操作固定显示')}</small>
                <button
                  className="sa-link"
                  disabled={busy || columns.length === allColumns.length}
                  onClick={() => setColumns(allColumns)}
                >
                  {t('全选')}
                </button>
              </div>
              {allColumns.map((key) => (
                <label key={key}>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={columns.includes(key)}
                    onChange={(e) =>
                      setColumns(
                        allColumns.filter((c) => (c === key ? e.target.checked : columns.includes(c))),
                      )
                    }
                  />
                  {t(columnLabels[key])}
                </label>
              ))}
            </div>
            <div className="pf-view-info">
              <span role="status">
                {selectedView
                  ? `${selectedView.name} · ${dirty ? t('已修改，未保存') : t('已保存')}${store?.defaultId === selected ? t(' · 默认') : ''}`
                  : t('当前条件 · 临时视图')}
              </span>
              <small>
                {t(filters.find((f) => f.value === filter)?.label || '')} ·{' '}
                {view === 'matter' ? t('按事项') : t('按跟进')} · {t('{n} 件', { n: filtered.length })}
                {query ? t(' · 搜索 “{query}”', { query }) : ''}
              </small>
            </div>
            <label className="sa-field">
              {t('视图名称')}
              <input
                data-focus
                type="text"
                value={name}
                disabled={busy}
                maxLength={80}
                placeholder={t('例如，待复核的诉讼案件')}
                onChange={(e) => {
                  setName(e.target.value)
                  setFeedback('')
                  setRemoving(false)
                }}
              />
            </label>
            <div className="pf-manage-actions">
              {' '}
              <button
                className={'pf-button' + (!selected ? ' pf-primary' : '')}
                disabled={
                  !store || busy || !name.trim() || store.views.some((v) => v.name.trim() === name.trim())
                }
                onClick={saveNew}
              >
                {t('另存新视图')}
              </button>
              <button
                className={'pf-button' + (selected ? ' pf-primary' : '')}
                disabled={!selectedView || busy || !dirty}
                onClick={() => {
                  if (!store || !selectedView) return
                  const title = name.trim()
                  if (!title || store.views.some((v) => v.id !== selected && v.name.trim() === title)) {
                    note(t('请填写不重复的视图名称'), 'error')
                    return
                  }
                  void writeStore(
                    {
                      ...store,
                      views: store.views.map((v) =>
                        v.id === selected ? { ...v, name: title, config: current } : v,
                      ),
                    },
                    () => setName((value) => (value === name ? title : value)),
                  )
                }}
              >
                {t('更新视图')}
              </button>
              <button
                className="pf-button"
                disabled={!selectedView || busy}
                onClick={() => {
                  if (store && selectedView)
                    void writeStore({ ...store, defaultId: store.defaultId === selected ? null : selected })
                }}
              >
                {store?.defaultId === selected && selected ? t('取消默认') : t('设为默认')}
              </button>
              <button
                className="pf-button"
                disabled={!selectedView || busy}
                onClick={() => {
                  if (!removing) {
                    setRemoving(true)
                    return
                  }
                  setRemoving(false)
                  if (store && selectedView)
                    void writeStore(
                      {
                        ...store,
                        views: store.views.filter((v) => v.id !== selected),
                        defaultId: store.defaultId === selected ? null : store.defaultId,
                      },
                      () => {
                        setSelected('')
                        setName('')
                      },
                    )
                }}
              >
                {removing ? t('确认移除') : t('移除视图')}
              </button>
              <button className="pf-text-button" disabled={busy} onClick={() => void reload()}>
                {t('重新读取')}
              </button>
            </div>
            <small>{t('仅本人可见。保存时包含搜索词。临时调整立即生效，只有保存后才会更新视图。')}</small>
          </div>
          <div className="sa-actions pf-save-foot">
            <span role="status">
              {busy ? t('保存中…') : removing ? t('只移除这个视图，案卷不变。') : feedback}
            </span>
            <button className="sa-btn primary" disabled={busy} onClick={() => setManage(false)}>
              {t('返回总表')}
            </button>
          </div>
        </Modal>
      )}
      <nav className="pf-tabs" aria-label={t('事项状态')}>
        {filters.map((f) => (
          <button
            key={f.value}
            className={filter === f.value ? 'pf-tab pf-tab-active' : 'pf-tab'}
            aria-pressed={filter === f.value}
            onClick={() => changeFilter(f.value)}
          >
            {t(f.label)}
            <span>{count(f.value)}</span>
          </button>
        ))}
      </nav>
      <div className="pf-toolbar">
        <label className="pf-search">
          <Search size={16} aria-hidden="true" />
          <span className="pf-sr">{t('搜索案件、客户或程序')}</span>
          <input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
            }}
            placeholder={t('搜索案名、客户、进展或负责人')}
          />
          {query && (
            <button
              aria-label={t('清除搜索')}
              onClick={() => {
                setQuery('')
              }}
            >
              <X size={14} />
            </button>
          )}
        </label>
        <button
          className={
            'pf-button pf-filter-button' + (showFilters || owner || kind || issue ? ' pf-selected' : '')
          }
          onClick={() => setShowFilters(!showFilters)}
          aria-expanded={showFilters}
        >
          <SlidersHorizontal size={15} />
          {t('筛选')}
          {(owner || kind || issue) && <span className="pf-filter-dot" />}
        </button>
        <button
          className={'pf-button pf-manage' + (selectedView ? ' pf-selected' : '')}
          aria-label={t('我的视图')}
          aria-haspopup="dialog"
          title={selectedView?.name || t('我的视图与自选列')}
          onClick={() => {
            setFeedback('')
            setRemoving(false)
            setManage(true)
          }}
        >
          <Bookmark size={15} />
          <span>{selectedView?.name || t('我的视图')}</span>
          {dirty && <i aria-label={t('未保存')} className="pf-filter-dot" />}
        </button>
        <div className="pf-view" aria-label={t('显示方式')}>
          <button
            aria-pressed={view === 'matter'}
            onClick={() => {
              setView('matter')
            }}
          >
            {t('按事项')}
          </button>
          <button
            aria-pressed={view === 'followup'}
            onClick={() => {
              setView('followup')
            }}
          >
            {t('按跟进')}
          </button>
        </div>
      </div>
      {showFilters && (
        <div className="pf-filters">
          <label>
            {t('事项类型')}
            <select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value)
              }}
            >
              <option value="">{t('全部类型')}</option>
              <option value="诉讼">{t('诉讼')}</option>
              <option value="非诉">{t('非诉')}</option>
            </select>
          </label>
          <label>
            {t('负责人')}
            <select
              value={owner}
              onChange={(e) => {
                setOwner(e.target.value)
              }}
            >
              <option value="">{t('全部负责人')}</option>
              {owner && !owners.includes(owner) && (
                <option value={owner}>{t('{owner}（当前无匹配）', { owner })}</option>
              )}
              {owners.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          </label>
          <label>
            {t('关注原因')}
            <select
              value={issue}
              onChange={(e) => {
                setIssue(e.target.value)
              }}
            >
              <option value="">{t('全部原因')}</option>
              <option value="blocked">{t('有卡点')}</option>
              <option value="unaccepted">{t('接谈中')}</option>
              <option value="error">{t('读取异常')}</option>
            </select>
          </label>
          <button className="pf-text-button" onClick={reset}>
            {t('清除筛选')}
          </button>
        </div>
      )}
      <div className="pf-result">
        <span>
          {t(filters.find((f) => f.value === filter)?.label || '')}{' '}
          <strong>{t('{n} 个事项', { n: filtered.length })}</strong>
          {view === 'followup' && <>{t(' · {n} 行', { n: rows.length })}</>}
        </span>
        <span>{t('点击列名排序，Shift 可多列排序')}</span>
        <span className="pf-scroll-hint">{t('横向滚动查看日期与操作')}</span>
      </div>
      {rows.length === 0 ? (
        <div className="pf-empty">
          <strong>{matters.length === 0 ? t('还没有案件或事项') : t('没有符合条件的事项')}</strong>
          <p>
            {matters.length === 0
              ? t('连接已有案卷，或新建一个事项开始。')
              : t('试试调整状态、搜索词或筛选条件。')}
          </p>
          {matters.length === 0 ? (
            <button className="pf-button" onClick={onConnect}>
              {t('连接已有案卷')}
            </button>
          ) : hasExtra ? (
            <button className="pf-button" onClick={reset}>
              {t('清除筛选')}
            </button>
          ) : (
            <button className="pf-button" onClick={() => changeFilter('all')}>
              {t('查看全部事项')}
            </button>
          )}
        </div>
      ) : (
        <div className="pf-table-wrap">
          <table className="pf-table">
            <colgroup>
              <col className="pf-col-case" />
              {columns.includes('stage') && <col className="pf-col-stage" />}
              {columns.includes('blocker') && <col className="pf-col-blocker" />}
              {columns.includes('next') && <col className="pf-col-next" />}
              {columns.includes('owner') && <col className="pf-col-owner" />}
              {columns.includes('date') && <col className="pf-col-date" />}
              <col className="pf-col-actions" />
            </colgroup>
            <thead>
              <tr>
                <th>
                  <SortButton label={t('案名 / 客户')} column="name" sort={sort} onSort={changeSort} />
                </th>
                {columns.includes('stage') && (
                  <th>
                    <SortButton label={t('程序 / 进展')} column="stage" sort={sort} onSort={changeSort} />
                  </th>
                )}
                {columns.includes('blocker') && (
                  <th>
                    <SortButton label={t('卡点')} column="blocker" sort={sort} onSort={changeSort} />
                  </th>
                )}
                {columns.includes('next') && (
                  <th>
                    <SortButton label={t('下一步')} column="next" sort={sort} onSort={changeSort} />
                  </th>
                )}
                {columns.includes('owner') && (
                  <th>
                    <SortButton label={t('负责人')} column="owner" sort={sort} onSort={changeSort} />
                  </th>
                )}
                {columns.includes('date') && (
                  <th>
                    <SortButton label={t('日期')} column="date" sort={sort} onSort={changeSort} />
                  </th>
                )}
                <th>
                  <span className="pf-sr">{t('操作')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ matter: m, branch: b }, index) => {
                const isExpanded = expanded.includes(m.id)
                const other = Math.max(0, openBranches(m).length - (b && !b.done ? 1 : 0))
                return (
                  <FragmentRow
                    key={`${m.id}-${b?.id || 'none'}-${index}`}
                    matter={m}
                    branch={b}
                    view={view}
                    columns={columns}
                    expanded={isExpanded}
                    other={other}
                    onToggle={() => toggleExpanded(m.id)}
                    onPeek={onPeek}
                    onOpen={onOpen}
                    onLog={onLog}
                    onDate={onDate}
                  />
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="pf-footnote">
        {view === 'matter'
          ? t('每个事项计一次，优先显示紧急程序，展开可查看全部。')
          : t('未完成程序逐行显示，没有未完成程序的事项保留一行。')}{' '}
        {t('日期按较早的期限或回看日排序，未定日期排在最后。')}
      </div>
    </section>
  )
}
function FragmentRow({
  matter: m,
  branch: b,
  view,
  columns,
  expanded,
  other,
  onToggle,
  onPeek,
  onOpen,
  onLog,
  onDate,
}: {
  matter: Matter
  branch?: Branch
  view: View
  columns: Column[]
  expanded: boolean
  other: number
  onToggle: () => void
  onPeek: PortfolioProps['onPeek']
  onOpen: PortfolioProps['onOpen']
  onLog: PortfolioProps['onLog']
  onDate?: PortfolioProps['onDate']
}) {
  const issueText =
    m.revision === 0
      ? t('未接管')
      : m.error
        ? t('读取异常')
        : !m.writable
          ? t('只读')
          : !m.accepted
            ? t('接谈中')
            : ''
  return (
    <>
      <tr className="pf-row">
        <td>
          <div className="pf-case">
            {view === 'matter' && (
              <button
                className="pf-expand"
                onClick={onToggle}
                aria-label={t(expanded ? '收起{name}的程序' : '展开{name}的程序', { name: m.name })}
                aria-expanded={expanded}
                disabled={view !== 'matter' || !!m.error || m.branches.length === 0}
              >
                {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              </button>
            )}
            <div>
              <button className="pf-case-link" onClick={() => onPeek(m.id)}>
                {m.name || t('未命名事项')}
              </button>
              <div className="pf-subline">
                {m.client || t('客户待补充')} <span>·</span>{' '}
                {m.kind === '诉讼' || m.kind === '非诉' ? t(m.kind) : m.kind}
              </div>
              <div className="pf-badges">
                <span className="pf-status">{t(statusLabel[m.status])}</span>
                {issueText && <span className="pf-issue">{issueText}</span>}
                {b && !m.error && m.status !== 'archived' && branchAction(b).reasons[0] && (
                  <span className="pf-issue">{t(branchAction(b).reasons[0])}</span>
                )}
              </div>
            </div>
          </div>
        </td>
        {columns.includes('stage') && (
          <td>
            {m.error ? (
              <span className="pf-warning">{t('进展不可读取')}</span>
            ) : b ? (
              <>
                <strong className="pf-cell-strong">{b.name || t('未命名程序')}</strong>
                <span className="pf-cell-sub">{b.done ? t('已完成') : b.stage || t('进展待补充')}</span>
                {view === 'matter' && other > 0 && (
                  <span className="pf-more">{t('另有 {n} 条未结', { n: other })}</span>
                )}
              </>
            ) : (
              <span className="pf-muted">{t('暂无程序')}</span>
            )}
          </td>
        )}
        {columns.includes('blocker') && (
          <td>
            {m.error ? (
              '—'
            ) : b?.blocker ? (
              <span className="pf-blocker">{b.blocker}</span>
            ) : (
              <span className="pf-muted">{t('暂无记录')}</span>
            )}
          </td>
        )}
        {columns.includes('next') && (
          <td>{m.error ? '—' : b?.next || <span className="pf-muted">{t('待补充')}</span>}</td>
        )}
        {columns.includes('owner') && (
          <td>{m.error ? '—' : b?.owner || <span className="pf-muted">{t('未分派')}</span>}</td>
        )}
        {columns.includes('date') && (
          <td>{m.error ? '—' : <BranchDate branch={b} onDate={(v) => onDate?.(v, m.id)} />}</td>
        )}
        <td>
          <div className="pf-row-actions">
            <button onClick={() => onOpen(m.id, view === 'followup' ? b?.id : undefined)}>
              {t(view === 'followup' && b ? '打开程序' : '打开全案')}
            </button>
            {m.writable && !m.error && (
              <button onClick={() => onLog(m.id, view === 'followup' ? b?.id : undefined)}>
                {t('记工作')}
              </button>
            )}
          </div>
        </td>
      </tr>
      {expanded && view === 'matter' && !m.error && (
        <tr className="pf-expanded">
          <td colSpan={columns.length + 2}>
            <div className="pf-expanded-inner">
              <div className="pf-expanded-heading">
                {t('程序与跟进')} <span>{t('{n} 条', { n: m.branches.length })}</span>
              </div>
              {m.branches.map((branch) => (
                <BranchContent
                  key={branch.id}
                  branch={branch}
                  matter={m}
                  onOpen={onOpen}
                  onLog={onLog}
                  onDate={onDate}
                />
              ))}
            </div>
          </td>
        </tr>
      )}
    </>
  )
}
