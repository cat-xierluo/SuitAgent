import { t } from '../../i18n'
import { ArrowUpRight as GoOut } from '../../icons'
import { Plus as AddItem } from '../../icons'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Matter } from '../../types'
import { fieldLabels } from './types'
import type { Field, FieldType, Intake, Project, ProjectProps, Row, Summary } from './types'
import { Modal } from '../../shared'
import Sheet from './Sheet'
import Batch, { type Payload as BatchPayload } from './Batch'
import Reports from './Reports'
import { save as saveDialog } from '@tauri-apps/plugin-dialog'
import {
  ChevronLeft,
  ArrowUp,
  ArrowDown,
  FileSpreadsheet,
  Landmark,
  ListChecks,
  PanelsTopLeft,
  ArrowUpRight,
  ArrowRight,
} from '../../icons'
import './projects.css'

const PAGE = 30
type Confirm = { title: string; note: string; next: () => void }
const uid = () => crypto.randomUUID()

const template = (): Field[] => [
  { id: uid(), name: '委托金额', type: 'money' },
  { id: uid(), name: '承办人', type: 'text' },
  { id: uid(), name: '立案', type: 'node', required: true },
  { id: uid(), name: '核对回单', type: 'node', required: false },
]
const missingNodes = (p: Project, row: Row) =>
  p.fields.filter((f) => f.type === 'node' && f.required && row.values[f.id] !== 'done')
const nextCode = (rows: Row[]) => {
  let n = rows.length + 1
  while (rows.some((r) => r.code === String(n).padStart(3, '0'))) n++
  return String(n).padStart(3, '0')
}
const newRow = (rows: Row[], matter?: Matter): Row => ({
  id: uid(),
  code: nextCode(rows),
  name: matter?.name || '',
  matterId: matter?.id || '',
  values: {},
  closed: false,
})
const errorText = (e: unknown) =>
  e instanceof Error ? e.message : typeof e === 'string' ? e : JSON.stringify(e)
function validate(p: Project): string {
  if (!p.name.trim()) return t('请填写专项名称。')
  if (p.fields.some((f) => !f.name.trim())) return t('字段名称不能为空。')
  if (
    p.fields.some(
      (f) =>
        f.type === 'select' &&
        (!f.options?.length ||
          f.options.some((o) => !o.trim()) ||
          new Set(f.options).size !== f.options.length),
    )
  )
    return t('选项字段须填写不重复的选项。')
  if (new Set(p.fields.map((f) => f.name.trim())).size !== p.fields.length)
    return t('字段名重复，请给不同字段起不同的名称。')
  const codes = new Set<string>()
  for (const row of p.rows) {
    if (!row.code.trim() || !row.name.trim()) return t('每行都需要填写编号和标题。')
    if (codes.has(row.code.trim())) return t('编号“{code}”重复。', { code: row.code })
    codes.add(row.code.trim())
    for (const f of p.fields) {
      const v = row.values[f.id] || ''
      if (!v) continue
      if (f.type === 'number' && !/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(v))
        return t('“{code}”的“{field}”须为十进制数字。', { code: row.code, field: f.name })
      if (f.type === 'money' && !/^-?(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(v))
        return t('“{code}”的“{field}”须为最多两位小数的金额。', { code: row.code, field: f.name })
      if (f.type === 'date') {
        const d = new Date(`${v}T00:00:00Z`)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(d.valueOf()) || d.toISOString().slice(0, 10) !== v)
          return t('“{code}”的“{field}”日期无效。', { code: row.code, field: f.name })
      }
      if (f.type === 'select' && !f.options?.includes(v))
        return t('“{code}”的“{field}”不在选项中。', { code: row.code, field: f.name })
      if (f.type === 'node' && v !== 'done')
        return t('“{code}”的“{field}”节点值无效。', { code: row.code, field: f.name })
    }
    if (row.closed && missingNodes(p, row).length)
      return t('“{code}”尚有必经节点未完成，请先重开。', { code: row.code })
  }
  return ''
}

export default function Projects(props: ProjectProps) {
  const { execute, matters, active, target, onList, onOpen, onPeek, onAgent, onNew, notify } = props
  const [list, setList] = useState<Summary[]>([])
  const [project, setProject] = useState<Project | null>(null)
  const [saved, setSaved] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [mode, setMode] = useState<'list' | 'create' | 'project'>('list')
  const [config, setConfig] = useState(false)
  const [sheet, setSheet] = useState(false)
  const [batch, setBatch] = useState(false)
  const [reports, setReports] = useState(false)
  const [question, ask] = useState<Confirm>()
  const [pageNumber, setPageNumber] = useState(0)
  const [query, setQuery] = useState('')
  const [pickerQuery, searchPicker] = useState('')
  const [linkSearch, setLinkSearch] = useState('')
  const [linkRow, pickLink] = useState<Row>()
  const byId = useMemo(() => new Map(matters.map((m) => [m.id, m])), [matters])

  const [filter, setFilter] = useState('all')
  const [clientFilter, setClientFilter] = useState('')
  const [kindFilter, setKindFilter] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const selectedIds = useMemo(() => new Set(picked), [picked])
  const [adding, setAdding] = useState(false)
  const [reuse, setReuse] = useState<Pick<Project, 'id' | 'name' | 'fields'>>()
  const [form, setForm] = useState({
    name: '',
    client: '',
    kind: '' as Project['kind'],
    category: '',
    template: false,
  })
  const attempt = useRef<{ body: string; id: string } | null>(null)
  const createAttempt = useRef<{ body: string; id: string } | null>(null)
  const seenTarget = useRef<number | undefined>(undefined)
  const dirty = mode === 'project' && !!project && JSON.stringify(project) !== saved
  const persisted = useMemo(() => (saved ? (JSON.parse(saved) as Project) : null), [saved])
  const closedIds = useMemo(
    () => new Set(persisted?.rows.filter((r) => r.closed).map((r) => r.id)),
    [persisted],
  )
  const persistedClosed = (id: string) => closedIds.has(id)
  const closedRulesLocked = !!project?.rows.some((r) => r.closed || persistedClosed(r.id))
  const busyRef = useRef(false)
  const lock = () => {
    if (busyRef.current) return false
    busyRef.current = true
    setBusy(true)
    return true
  }
  const unlock = () => {
    busyRef.current = false
    setBusy(false)
  }
  const keyFor = (ref: typeof attempt, body: string) => {
    if (ref.current?.body !== body) ref.current = { body, id: uid() }
    return ref.current.id
  }
  const latestList = useRef(0)
  const listError = useRef('')
  const newer =
    mode === 'project' && project
      ? list.find((s) => s.id === project.id && s.revision > project.revision)
      : undefined
  const refreshList = async () => {
    const seq = ++latestList.current
    try {
      const rows = await execute<Summary[]>('project.list', {})
      if (seq !== latestList.current) return
      setList(rows)
      const previousListError = listError.current
      setError((old) => (old === previousListError ? '' : old))
      listError.current = ''
    } catch (e) {
      if (seq === latestList.current) {
        listError.current = t('专项列表读取失败，修订待核对。{error}', { error: errorText(e) })
        setError(listError.current)
      }
    }
  }
  useEffect(() => {
    if (!active) return
    const check = () => void refreshList()
    check()
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [active, execute, props.refreshSeq])
  const unsaved =
    dirty ||
    (mode === 'create' && !!(form.name || form.client || form.kind || form.category || picked.length))
  const protectedPage = !!(unsaved || busy || sheet || reports)
  useEffect(() => {
    props.onDirty(protectedPage)
  }, [protectedPage])
  const leave = (next: () => void) => {
    if (busyRef.current) return
    if (!unsaved) return next()
    ask({
      title: t('放弃未保存的专项修改？'),
      note: t('当前页有未保存的内容。取消后可以先保存或继续编辑。'),
      next,
    })
  }
  const open = async (id: string) => {
    if (!lock()) return
    setError('')
    try {
      const p = await execute<Project>('project.get', { id })
      setProject(p)
      setSaved(JSON.stringify(p))
      attempt.current = null
      setMode('project')
      setConfig(false)
      setSheet(false)
      setAdding(false)
      setQuery('')
      setFilter('all')
      setPageNumber(0)
    } catch (e) {
      setError(t('读取专项失败：{error}', { error: errorText(e) }))
    } finally {
      unlock()
    }
  }
  useEffect(() => {
    if (!active || !target || target.seq === seenTarget.current) return
    seenTarget.current = target.seq
    leave(() => {
      if (target.projectId) {
        void open(target.projectId)
        return
      }
      setAdding(false)
      setQuery('')
      searchPicker('')
      setError('')
      setReuse(undefined)
      setClientFilter(target.client || '')
      setKindFilter(target.kind || '')
      setForm({
        name: '',
        client: target.client || '',
        kind: target.kind || '',
        category: '',
        template: false,
      })
      setPicked(target.ids?.filter((id) => matters.some((m) => m.id === id)) || [])
      setProject(null)
      setSaved('')
      createPayload.current = null
      createAttempt.current = null
      setMode('create')
    })
    // A target sequence is an explicit navigation request, not a response to every render.
  }, [active, target?.seq])
  const beginCreate = (useTemplate: boolean, base?: Project) =>
    leave(() => {
      searchPicker('')
      setAdding(false)
      setConfig(false)
      setReuse(base ? { id: base.id, name: base.name, fields: base.fields } : undefined)
      setForm({
        name: base ? '' : useTemplate ? '银行批量专项' : '',
        client: base?.client || '',
        kind: base?.kind || '',
        category: base?.category || '',
        template: useTemplate,
      })
      setPicked([])
      setClientFilter(base?.client || '')
      setKindFilter(base?.kind || '')
      setQuery('')
      setError('')
      setProject(null)
      setSaved('')
      setMode('create')
      createPayload.current = null
      createAttempt.current = null
    })
  const mutate = (fn: (p: Project) => Project) => {
    if (!busyRef.current) setProject((p) => (p ? fn(p) : p))
  }
  const saveProject = async (p: Project): Promise<Project> => {
    const invalid = validate(p)
    if (invalid) throw new Error(invalid)
    const body = JSON.stringify(p)
    return execute<Project>('project.save', { requestId: keyFor(attempt, body), ...p })
  }
  const save = async () => {
    if (!project || !lock()) return
    setError('')
    try {
      const p = await saveProject(project)
      setProject(p)
      setSaved(JSON.stringify(p))
      attempt.current = null
      notify(t('专项已保存'), 'success')
      void refreshList()
    } catch (e) {
      setError(t('保存未完成。修改保留在本页。{error}', { error: errorText(e) }))
      void refreshList()
    } finally {
      unlock()
    }
  }
  const create = async () => {
    if (!form.name.trim() || !lock()) {
      if (!form.name.trim()) setError(t('请填写专项名称。'))
      return
    }
    setError('')
    try {
      // Keep generated identities stable when retrying exactly the same create request.
      const fingerprint = JSON.stringify({ form, picked, source: reuse?.id })
      let pending = createPayload.current
      if (!pending || pending.fingerprint !== fingerprint) {
        const rows: Row[] = []
        picked.forEach((id) => {
          const m = matters.find((x) => x.id === id)
          if (m) rows.push(newRow(rows, m))
        })
        pending = {
          fingerprint,
          data: {
            name: form.name.trim(),
            client: form.client.trim(),
            kind: form.kind,
            category: form.category.trim(),
            fields: reuse ? reuse.fields.map((f) => ({ ...f, id: uid() })) : form.template ? template() : [],
            rows,
          },
        }
        createPayload.current = pending
      }
      const body = JSON.stringify(pending.data)
      const p = await execute<Project>('project.create', {
        requestId: keyFor(createAttempt, body),
        ...pending.data,
      })
      setProject(p)
      setSaved(JSON.stringify(p))
      setMode('project')
      setConfig(false)
      setFilter('all')
      setAdding(false)
      setQuery('')
      setError('')
      createPayload.current = null
      createAttempt.current = null
      notify(t('专项已创建'), 'success')
      void refreshList()
    } catch (e) {
      setError(
        t('创建未完成：{error}。可原样重试；若结果不确定，请先核对专项列表，避免重复创建。', {
          error: errorText(e),
        }),
      )
    } finally {
      unlock()
    }
  }
  const createPayload = useRef<{
    fingerprint: string
    data: {
      name: string
      client: string
      kind: Project['kind']
      category: string
      fields: Field[]
      rows: Row[]
    }
  } | null>(null)
  const applySheet = async (patch: Intake) => {
    if (!project) throw new Error(t('请先打开专项'))
    if (dirty) throw new Error(t('请先保存专项中的修改，再导入。'))
    if (!lock()) throw new Error(t('正在保存，请稍后重试。'))
    setError('')
    try {
      const p = await saveProject({
        ...project,
        fields: [...project.fields, ...patch.fields],
        rows: [...project.rows, ...patch.rows],
      })
      setProject(p)
      setSaved(JSON.stringify(p))
      attempt.current = null
      setQuery('')
      setFilter('all')
      setPageNumber(Math.floor(project.rows.length / PAGE))
      notify(t('清册已加入专项'), 'success')
      void refreshList()
    } catch (e) {
      setError(t('导入未完成：{error}。导入内容仍可重试。', { error: errorText(e) }))
      throw e
    } finally {
      unlock()
    }
  }
  const applyBatch = async (payload: BatchPayload, previewId: string, requestId: string) => {
    if (!project || project.id !== payload.id || project.revision !== payload.revision || dirty)
      throw new Error(t('专项已变化，请保存并重新预览。'))
    if (!lock()) throw new Error(t('正在保存，请稍后重试。'))
    try {
      const p = await execute<Project>('project.batch.apply', { previewId, requestId })
      setProject(p)
      setSaved(JSON.stringify(p))
      notify(t('批量更新已保存'), 'success')
      void refreshList()
    } finally {
      unlock()
    }
  }
  const updateRow = (id: string, change: (r: Row) => Row) =>
    mutate((p) => ({ ...p, rows: p.rows.map((r) => (r.id === id ? change(r) : r)) }))
  const updateField = (id: string, change: (f: Field) => Field) =>
    mutate((p) => ({ ...p, fields: p.fields.map((f) => (f.id === id ? change(f) : f)) }))
  const selectedMatters = useMemo(
    () =>
      matters.filter(
        (m) =>
          (!clientFilter || m.client === clientFilter) &&
          (!kindFilter || m.kind === kindFilter) &&
          (!pickerQuery || `${m.name} ${m.client}`.toLowerCase().includes(pickerQuery.toLowerCase())),
      ),
    [matters, clientFilter, kindFilter, pickerQuery],
  )
  const clients = [...new Set(matters.map((m) => m.client).filter(Boolean))].sort()
  const visibleRows =
    project?.rows.filter((r) => {
      const m = byId.get(r.matterId)
      const text = [r.code, r.name, m?.name, m?.client, ...Object.values(r.values)].join(' ').toLowerCase()
      return (
        (!query || text.includes(query.toLowerCase())) &&
        (filter === 'all' ||
          (filter === 'missing' && (!r.matterId || !m || !!m.error)) ||
          (filter === 'blocked' && missingNodes(project, r).length > 0) ||
          (filter === 'closed' && r.closed) ||
          (filter === 'open' && !r.closed))
      )
    }) || []
  async function exportRows(current: Project, selected: Row[]) {
    if (!lock()) return
    setError('')
    try {
      const path = await saveDialog({
        title: t('另存专项清册'),
        defaultPath: '专项清册.xlsx',
        filters: [{ name: t('Excel 工作簿'), extensions: ['xlsx'] }],
      })
      if (!path) return
      const report = await execute<{ rowCount: number }>('project.export', {
        id: current.id,
        revision: current.revision,
        rowIds: selected.map((r) => r.id),
        path: /\.xlsx$/i.test(path) ? path : path + '.xlsx',
      })
      notify(t('已另存 {n} 行专项数据', { n: report.rowCount }), 'success')
    } catch (e) {
      setError(t('导出未完成。{error}', { error: errorText(e) }))
    } finally {
      unlock()
    }
  }
  const pageCount = Math.max(1, Math.ceil(visibleRows.length / PAGE))
  const pageIndex = Math.min(pageNumber, pageCount - 1)
  const pageRows = visibleRows.slice(pageIndex * PAGE, (pageIndex + 1) * PAGE)
  const tableWrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setPageNumber(0)
  }, [project?.id])
  useEffect(() => {
    if (tableWrap.current) tableWrap.current.scrollTop = 0
  }, [pageIndex, filter, query])
  const chooseMatter = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  const matterPicker = (
    <div className="pr-picker">
      <div className="pr-controls">
        <input
          aria-label={t('搜索案件')}
          placeholder={t('搜索案件或客户')}
          value={pickerQuery}
          onChange={(e) => searchPicker(e.target.value)}
        />
        <select
          aria-label={t('客户筛选')}
          value={clientFilter}
          onChange={(e) => setClientFilter(e.target.value)}
        >
          <option value="">{t('全部客户')}</option>
          {clients.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select
          aria-label={t('案件类型筛选')}
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value)}
        >
          <option value="">{t('全部类型')}</option>
          <option value="诉讼">{t('诉讼')}</option>
          <option value="非诉">{t('非诉')}</option>
        </select>
      </div>
      <div className="pr-picker-head">
        <span>{t('已选 {n} 件', { n: picked.length })}</span>
        <button onClick={() => setPicked((p) => [...new Set([...p, ...selectedMatters.map((m) => m.id)])])}>
          {t('全选筛选结果')}
        </button>
        <button onClick={() => setPicked((p) => p.filter((id) => !selectedMatters.some((m) => m.id === id)))}>
          {t('取消本次筛选')}
        </button>
      </div>
      <div className="pr-picker-list">
        {selectedMatters.map((m) => (
          <label key={m.id}>
            <input type="checkbox" checked={selectedIds.has(m.id)} onChange={() => chooseMatter(m.id)} />
            <span>
              <strong>{m.name}</strong>
              <small>
                {m.client || t('未填客户')} · {m.kind === '诉讼' || m.kind === '非诉' ? t(m.kind) : m.kind}
                {m.error ? ' · ' + t('案卷不可读') : ''}
              </small>
            </span>
          </label>
        ))}
        {!selectedMatters.length && <p className="pr-muted">{t('没有符合条件的案件。')}</p>}
      </div>
    </div>
  )
  const changeMode = () =>
    leave(() => {
      setMode('list')
      setProject(null)
      setSaved('')
      setError('')
      setQuery('')
      setAdding(false)
      void refreshList()
    })
  const goBack = () => {
    if (!busyRef.current) onList()
  }
  const addSelected = () => {
    mutate((p) => {
      const rows = [...p.rows]
      picked.forEach((id) => {
        const m = matters.find((x) => x.id === id)
        if (m) rows.push(newRow(rows, m))
      })
      return { ...p, rows }
    })
    setPicked([])
    setAdding(false)
    setQuery('')
    setFilter('all')
    setPageNumber(Math.floor((project?.rows.length || 0) / PAGE))
    searchPicker('')
  }
  return (
    <section className="pr-page" aria-label={t('专项管理')}>
      <header className="pr-head">
        <div className="pr-headline">
          <button className="pr-back" onClick={goBack}>
            <ChevronLeft size={15} /> {t('返回总表')}
          </button>
          <div>
            <span className="pr-eyebrow">{t('专项管理台')}</span>
            <h1>{mode === 'project' ? project?.name : mode === 'create' ? t('建立专项') : t('我的专项')}</h1>
          </div>
        </div>
        <div className="pr-actions">
          {mode !== 'list' && <button onClick={changeMode}>{t('专项列表')}</button>}
          {mode === 'project' && project ? (
            <button
              title={dirty ? t('请先保存配置') : t('仅复制字段与节点，不带入案件、清册行和进度')}
              onClick={() => beginCreate(false, project)}
              disabled={busy || dirty}
            >
              {t('新建同类专项')}
            </button>
          ) : (
            <button onClick={() => beginCreate(false)} disabled={busy}>
              {t('新建专项')}
            </button>
          )}
          {mode === 'project' && (
            <>
              <button onClick={() => setConfig((v) => !v)} disabled={busy}>
                {config ? t('返回表格') : t('配置专项')}
              </button>
              <button className="pr-primary" onClick={save} disabled={busy || !dirty}>
                {busy ? t('保存中…') : dirty ? t('保存修改') : t('已保存')}
              </button>
            </>
          )}
        </div>
      </header>
      {(error || newer) && (
        <div className={error ? 'pr-error' : 'pr-error pr-update'} role={error ? 'alert' : 'status'}>
          {error}
          {newer && (
            <span>
              {t('已有修订 {latest}，本页仍为修订 {current}。', {
                latest: newer.revision,
                current: project?.revision ?? '',
              })}
              {dirty ? t('未保存的修改已保留，请先复制需要的内容。') : t('可读取新版核对。')}
            </span>
          )}
          {mode === 'project' && project && (
            <button
              disabled={busy}
              onClick={() => {
                if (!dirty) return void open(project.id)
                ask({
                  title: t('重新读取这个专项？'),
                  note: t('将放弃本页未保存的修改，读取最新版。'),
                  next: () => void open(project.id),
                })
              }}
            >
              {dirty ? t('放弃草稿并重新读取') : t('读取新版')}
            </button>
          )}
        </div>
      )}
      <main className="pr-main">
        {mode === 'list' && (
          <>
            <div className="pr-intro">
              <div>
                <h2>{list.length ? t('正在管理的专项') : t('按客户或案型，建立自己的案件表')}</h2>
                <p>
                  {list.length
                    ? t('打开专项即可核对进度，也可以沿用它的配置承接下一批。')
                    : t('选择一批已有案件，或导入客户清册。每张表都有独立的字段和办理节点。')}
                </p>
              </div>
              <div className="pr-actions">
                <button className="pr-primary" onClick={() => beginCreate(true)}>
                  <Landmark size={15} /> {t('用银行模板开始')}
                </button>
                <button onClick={() => beginCreate(false)}>
                  <PanelsTopLeft size={15} /> {t('新建空白专项')}
                </button>
              </div>
            </div>
            {list.length ? (
              <div className="pr-cards">
                {list.map((p) => (
                  <button className="pr-card" key={p.id} onClick={() => void open(p.id)}>
                    <span className="pr-card-top">
                      <strong>{p.name}</strong>
                      <ArrowUpRight size={17} />
                    </span>
                    <span>
                      {[p.client || t('不限客户'), p.kind ? t(p.kind) : t('不限类型'), p.category]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    <div className="pr-completion" aria-label={t('已办结 {n} 行', { n: p.closedCount })}>
                      <i style={{ width: (p.rowCount ? (100 * p.closedCount) / p.rowCount : 0) + '%' }} />
                    </div>
                    <span className="pr-card-stats">
                      {t('{n} 行', { n: p.rowCount })} <i /> {t('{n} 缺卷', { n: p.missingCount })} <i />{' '}
                      {t('{n} 已办结', { n: p.closedCount })}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="pr-sample">
                <div className="pr-sample-head">
                  <span>
                    <FileSpreadsheet size={17} /> {t('银行批量清册')} <small>{t('虚构示例')}</small>
                  </span>
                  <span>{t('3 宗 · 1 宗缺卷')}</span>
                </div>
                <table>
                  <thead>
                    <tr>
                      <th>{t('清册编号')}</th>
                      <th>{t('事项')}</th>
                      <th>{t('关联案卷')}</th>
                      <th>{t('委托金额')}</th>
                      <th>{t('立案 · 必经')}</th>
                      <th>{t('核对回单 · 提醒')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[
                      ['0017', '青禾采购争议', '一审 · 待核对', '28,000', '已完成', '待核对'],
                      ['0018', '云岚许可纠纷', '一审 · 补件中', '12,000', '待完成', '已核对'],
                      ['0019', '澄江运输争议', '缺卷', '—', '待完成', '—'],
                    ].map((r) => (
                      <tr key={r[0]}>
                        {r.map((v, i) => (
                          <td
                            className={v === '缺卷' ? 'pr-gap' : v.startsWith('已') ? 'pr-matched' : ''}
                            key={i}
                          >
                            {i === 2 || i >= 4 ? t(v) : v}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="pr-sample-foot">
                  <ListChecks size={15} />
                  <span>{t('先留缺卷行，收到材料后再关联。专项办结和案卷归档分别管理。')}</span>
                  <button onClick={onList}>
                    {t('去总表选案')} <ArrowRight size={14} />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
        {mode === 'create' && (
          <div className="pr-create">
            <div className="pr-panel">
              <div className="pr-panel-title">
                <div>
                  <h2>{t('专项信息')}</h2>
                  <p>
                    {reuse
                      ? t('沿用「{name}」的字段、选项和节点。请重新选择案件，旧清册与进度均不带入。', {
                          name: reuse.name,
                        })
                      : t('客户与类型用于说明范围，案件可手动选择。')}
                  </p>
                </div>
                <span className="pr-badge">
                  {reuse
                    ? t('沿用 {n} 个字段', { n: reuse.fields.length })
                    : form.template
                      ? t('银行模板')
                      : t('空白表')}
                </span>
              </div>
              <div className="pr-form">
                <label>
                  {t('专项名称')}{' '}
                  <input
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder={t('例如：银行批量案件')}
                  />
                </label>
                <label>
                  {t('客户范围')}{' '}
                  <input
                    value={form.client}
                    onChange={(e) => setForm({ ...form, client: e.target.value })}
                    placeholder={t('可留空')}
                  />
                </label>
                <label>
                  {t('案件类型')}{' '}
                  <select
                    value={form.kind}
                    onChange={(e) => setForm({ ...form, kind: e.target.value as Project['kind'] })}
                  >
                    <option value="">{t('不限')}</option>
                    <option value="诉讼">{t('诉讼')}</option>
                    <option value="非诉">{t('非诉')}</option>
                  </select>
                </label>
                <label>
                  {t('专项类型')}{' '}
                  <input
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    placeholder={t('自定义，例如不良资产')}
                  />
                </label>
              </div>
            </div>
            <div className="pr-panel">
              <div className="pr-panel-title">
                <div>
                  <h2>{t('选择已有案件')}</h2>
                  <p>{t('可先不选；创建后可添加缺卷行或继续关联。')}</p>
                </div>
                <button
                  onClick={() => {
                    onNew()
                  }}
                >
                  {t('新建案卷')} <GoOut size={14} />
                </button>
              </div>
              {matterPicker}
            </div>
            <div className="pr-footer">
              <button onClick={changeMode}>{t('取消')}</button>
              <button className="pr-primary" disabled={busy} onClick={() => void create()}>
                {busy ? t('创建中…') : t('创建专项')}
              </button>
            </div>
          </div>
        )}
        {mode === 'project' && project && (
          <>
            <div className="pr-summary">
              <div>
                <span>{project.client || t('不限客户')}</span>
                <span>{project.kind ? t(project.kind) : t('不限类型')}</span>
                {project.category && <span>{project.category}</span>}
                <span>{t('修订 {n}', { n: project.revision })}</span>
                {dirty && <span className="pr-unsaved">{t('有未保存修改')}</span>}
              </div>
              <p>
                {t('{rows} 行 · {missing} 缺卷或案卷不可用 · {blocked} 待完成必经节点 · {closed} 已办结', {
                  rows: project.rows.length,
                  missing: project.rows.filter(
                    (r) => !r.matterId || !byId.has(r.matterId) || !!byId.get(r.matterId)?.error,
                  ).length,
                  blocked: project.rows.filter((r) => !r.closed && missingNodes(project, r).length).length,
                  closed: project.rows.filter((r) => r.closed).length,
                })}
              </p>
            </div>
            {config ? (
              <div className="pr-panel pr-config">
                <div className="pr-panel-title">
                  <div>
                    <h2>{t('专项与字段配置')}</h2>
                    <p>
                      {t(
                        '隐藏字段会保留数据。已保存的字段如需换类型，请新建字段并隐藏旧列。修改必经规则前请先重开已办结行并保存。',
                      )}
                    </p>
                  </div>
                </div>
                <div className="pr-form">
                  <label>
                    {t('专项名称')}
                    <input
                      value={project.name}
                      onChange={(e) => mutate((p) => ({ ...p, name: e.target.value }))}
                    />
                  </label>
                  <label>
                    {t('客户范围')}
                    <input
                      value={project.client}
                      onChange={(e) => mutate((p) => ({ ...p, client: e.target.value }))}
                    />
                  </label>
                  <label>
                    {t('案件类型')}
                    <select
                      value={project.kind}
                      onChange={(e) => mutate((p) => ({ ...p, kind: e.target.value as Project['kind'] }))}
                    >
                      <option value="">{t('不限')}</option>
                      <option value="诉讼">{t('诉讼')}</option>
                      <option value="非诉">{t('非诉')}</option>
                    </select>
                  </label>
                  <label>
                    {t('专项类型')}
                    <input
                      value={project.category}
                      onChange={(e) => mutate((p) => ({ ...p, category: e.target.value }))}
                    />
                  </label>
                </div>
                <div className="pr-field-list">
                  {project.fields.map((f, i) => (
                    <div className="pr-field" key={f.id}>
                      <span className="pr-field-num">{String(i + 1).padStart(2, '0')}</span>
                      <label>
                        {t('名称')}
                        <input
                          aria-label={t('字段{n}名称', { n: i + 1 })}
                          value={f.name}
                          onChange={(e) => updateField(f.id, (x) => ({ ...x, name: e.target.value }))}
                        />
                      </label>
                      <label>
                        {t('类型')}
                        <select
                          aria-label={t('{name}类型', { name: f.name })}
                          value={f.type}
                          disabled={
                            busy ||
                            !!persisted?.fields.some((x) => x.id === f.id) ||
                            project.rows.some((r) => !!r.values[f.id])
                          }
                          title={t('已保存或已填值的字段保留原类型，可新建替代字段')}
                          onChange={(e) =>
                            updateField(f.id, (x) => ({
                              ...x,
                              type: e.target.value as FieldType,
                              options: e.target.value === 'select' ? ['选项一'] : undefined,
                              required: e.target.value === 'node' ? false : undefined,
                            }))
                          }
                        >
                          {Object.entries(fieldLabels).map(([v, l]) => (
                            <option value={v} key={v}>
                              {t(l)}
                            </option>
                          ))}
                        </select>
                      </label>
                      {f.type === 'select' && (
                        <label className="pr-field-options">
                          {t('选项（每行一个）')}
                          <textarea
                            value={(f.options || []).join('\n')}
                            onChange={(e) =>
                              updateField(f.id, (x) => ({ ...x, options: e.target.value.split('\n') }))
                            }
                          />
                        </label>
                      )}
                      {f.type === 'node' && (
                        <label>
                          {t('节点要求')}
                          <select
                            value={f.required ? 'required' : 'reminder'}
                            disabled={closedRulesLocked}
                            title={t('请先重开已办结行')}
                            onChange={(e) =>
                              updateField(f.id, (x) => ({ ...x, required: e.target.value === 'required' }))
                            }
                          >
                            <option value="reminder">{t('仅提醒')}</option>
                            <option value="required">{t('必经')}</option>
                          </select>
                        </label>
                      )}
                      <div className="pr-field-actions">
                        <button
                          disabled={i === 0}
                          aria-label={t('上移{name}', { name: f.name })}
                          onClick={() =>
                            mutate((p) => {
                              const fields = [...p.fields]
                              ;[fields[i - 1], fields[i]] = [fields[i], fields[i - 1]]
                              return { ...p, fields }
                            })
                          }
                        >
                          <ArrowUp size={15} />
                        </button>
                        <button
                          disabled={i === project.fields.length - 1}
                          aria-label={t('下移{name}', { name: f.name })}
                          onClick={() =>
                            mutate((p) => {
                              const fields = [...p.fields]
                              ;[fields[i + 1], fields[i]] = [fields[i], fields[i + 1]]
                              return { ...p, fields }
                            })
                          }
                        >
                          <ArrowDown size={15} />
                        </button>
                        <button onClick={() => updateField(f.id, (x) => ({ ...x, hidden: !x.hidden }))}>
                          {f.hidden ? t('显示') : t('隐藏')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                <button
                  onClick={() =>
                    mutate((p) => ({
                      ...p,
                      fields: [...p.fields, { id: uid(), name: '新字段', type: 'text' }],
                    }))
                  }
                >
                  <AddItem size={14} /> {t('添加字段或节点')}
                </button>
              </div>
            ) : (
              <>
                <div className="pr-toolbar">
                  <div className="pr-controls">
                    <input
                      aria-label={t('搜索清册')}
                      placeholder={t('搜索编号、标题或内容')}
                      value={query}
                      onChange={(e) => {
                        setPageNumber(0)
                        setQuery(e.target.value)
                      }}
                    />
                    <select
                      aria-label={t('筛选清册')}
                      value={filter}
                      onChange={(e) => {
                        setPageNumber(0)
                        setFilter(e.target.value)
                      }}
                    >
                      <option value="all">{t('全部行')}</option>
                      <option value="missing">{t('缺卷 / 不可用')}</option>
                      <option value="blocked">{t('待完成必经节点')}</option>
                      <option value="open">{t('办理中')}</option>
                      <option value="closed">{t('已办结')}</option>
                    </select>
                    <span className="pr-muted">
                      {t('显示 {shown} / {total} 行', {
                        shown: visibleRows.length,
                        total: project.rows.length,
                      })}
                    </span>
                  </div>
                  <div className="pr-actions">
                    <button
                      onClick={() => {
                        setAdding(!adding)
                        setPicked([])
                        searchPicker('')
                        setClientFilter('')
                        setKindFilter('')
                      }}
                    >
                      {t('添加已有案件')}
                    </button>
                    <button
                      disabled={busy}
                      onClick={() => {
                        setFilter('all')
                        setQuery('')
                        setPageNumber(Math.floor(project.rows.length / PAGE))
                        mutate((p) => ({ ...p, rows: [...p.rows, newRow(p.rows)] }))
                        requestAnimationFrame(() => {
                          const all = tableWrap.current?.querySelectorAll<HTMLInputElement>(
                            'input[data-project-row-title]',
                          )
                          all?.[all.length - 1]?.focus()
                        })
                      }}
                    >
                      <AddItem size={14} /> {t('缺卷行')}
                    </button>
                    <button
                      onClick={() => setSheet(true)}
                      disabled={dirty || busy}
                      title={dirty ? t('请先保存修改') : t('导入清册')}
                    >
                      {t('导入清册')}
                    </button>
                    <button
                      onClick={() => setBatch(true)}
                      disabled={dirty || busy}
                      title={dirty ? t('请先保存修改') : t('清册换版或批量更新')}
                    >
                      {t('批量操作')}
                    </button>
                    <button
                      disabled={busy || dirty}
                      title={dirty ? t('请先保存修改') : t('查看和冻结历次报送')}
                      onClick={() => setReports(true)}
                    >
                      {t('历次报送')}
                    </button>
                    <button
                      disabled={busy || dirty || !visibleRows.length}
                      title={dirty ? t('请先保存修改') : t('将本次筛选的所有页另存为 Excel')}
                      onClick={() =>
                        ask({
                          title: t('导出 {n} 行专项数据？', { n: visibleRows.length }),
                          note: t(
                            '导出筛选结果的全部页，仅含编号、标题和可见字段。保留文本原值，完成的节点标为 done。请核对列内容，隐藏列、原案进度和路径不会导出。',
                          ),
                          next: () => void exportRows(project, visibleRows),
                        })
                      }
                    >
                      <FileSpreadsheet size={14} /> {t('导出 Excel')}
                    </button>
                  </div>
                </div>
                {adding && (
                  <div className="pr-panel pr-add">
                    <div className="pr-panel-title">
                      <div>
                        <h2>{t('添加已有案件')}</h2>
                        <p>{t('同一案卷可以在不同清册行出现。')}</p>
                      </div>
                      <button
                        onClick={() => {
                          setAdding(false)
                          setQuery('')
                        }}
                      >
                        {t('收起')}
                      </button>
                    </div>
                    {matterPicker}
                    <div className="pr-footer">
                      <button onClick={addSelected} disabled={!picked.length}>
                        {t('添加所选 {n} 件', { n: picked.length })}
                      </button>
                    </div>
                  </div>
                )}
                <div ref={tableWrap} className="pr-table-wrap">
                  <table className="pr-table">
                    <thead>
                      <tr>
                        <th>{t('编号')}</th>
                        <th>{t('清册标题')}</th>
                        <th>{t('关联案卷')}</th>
                        <th>{t('案卷进度')}</th>
                        {project.fields
                          .filter((f) => !f.hidden)
                          .map((f) => (
                            <th key={f.id}>
                              {f.name}
                              {f.type === 'node' && <small>{f.required ? t('必经') : t('提醒')}</small>}
                            </th>
                          ))}
                        <th>{t('项目行')}</th>
                        <th>{t('操作')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageRows.map((row) => {
                        const m = byId.get(row.matterId)
                        const blockers = missingNodes(project, row)
                        const reopenPending = !row.closed && persistedClosed(row.id)
                        return (
                          <tr key={row.id}>
                            <td>
                              <input
                                aria-label={t('清册编号')}
                                value={row.code}
                                disabled={row.closed || persistedClosed(row.id) || busy}
                                onChange={(e) => updateRow(row.id, (r) => ({ ...r, code: e.target.value }))}
                              />
                            </td>
                            <td>
                              <input
                                aria-label={t('清册标题')}
                                data-project-row-title
                                value={row.name}
                                disabled={row.closed || persistedClosed(row.id) || busy}
                                placeholder={t('填写标题')}
                                onChange={(e) => updateRow(row.id, (r) => ({ ...r, name: e.target.value }))}
                              />
                            </td>
                            <td>
                              {matters.length > 60 ? (
                                <button
                                  className="pr-link"
                                  disabled={row.closed || persistedClosed(row.id) || busy}
                                  aria-label={t('{code}关联案卷', { code: row.code })}
                                  onClick={() => {
                                    pickLink(row)
                                    setLinkSearch('')
                                  }}
                                >
                                  {m?.name || t('选择案卷')}
                                </button>
                              ) : (
                                <select
                                  title={
                                    m
                                      ? m.name + ' · ' + m.client
                                      : row.matterId
                                        ? t('原关联不可用')
                                        : t('未关联')
                                  }
                                  aria-label={t('{code}关联案卷', { code: row.code })}
                                  value={row.matterId}
                                  disabled={row.closed || persistedClosed(row.id) || busy}
                                  onChange={(e) =>
                                    updateRow(row.id, (r) => ({ ...r, matterId: e.target.value }))
                                  }
                                >
                                  <option value="">{t('未关联（缺卷）')}</option>
                                  {row.matterId && !m && (
                                    <option value={row.matterId}>
                                      {t('原关联不可用：{id}', { id: row.matterId })}
                                    </option>
                                  )}
                                  {matters.map((x) => (
                                    <option key={x.id} value={x.id}>
                                      {x.name} · {x.client}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </td>
                            <td className="pr-progress">
                              {m ? (
                                m.error ? (
                                  <span className="pr-warning">{t('案卷不可读')}</span>
                                ) : m.branches.length ? (
                                  m.branches.map((b) => (
                                    <div key={b.id}>
                                      <strong>{b.name}</strong> ·{' '}
                                      {b.done ? t('已完成') : b.stage || t('办理中')}
                                      {b.blocker && !b.done ? ` · ${b.blocker}` : ''}
                                    </div>
                                  ))
                                ) : (
                                  t('暂无程序进度')
                                )
                              ) : (
                                <span className="pr-warning">
                                  {row.matterId ? t('关联不可用') : t('待关联')}
                                </span>
                              )}
                            </td>
                            {project.fields
                              .filter((f) => !f.hidden)
                              .map((f) => (
                                <td key={f.id}>
                                  {f.type === 'node' ? (
                                    <label className="pr-node">
                                      <input
                                        type="checkbox"
                                        aria-label={`${row.code} ${f.name}`}
                                        checked={row.values[f.id] === 'done'}
                                        disabled={row.closed || persistedClosed(row.id) || busy}
                                        onChange={(e) =>
                                          updateRow(row.id, (r) => ({
                                            ...r,
                                            values: { ...r.values, [f.id]: e.target.checked ? 'done' : '' },
                                          }))
                                        }
                                      />
                                      {row.values[f.id] === 'done'
                                        ? t('已完成')
                                        : f.required
                                          ? t('待完成')
                                          : t('待提醒')}
                                    </label>
                                  ) : f.type === 'select' ? (
                                    <select
                                      aria-label={`${row.code} ${f.name}`}
                                      disabled={row.closed || persistedClosed(row.id) || busy}
                                      value={row.values[f.id] || ''}
                                      onChange={(e) =>
                                        updateRow(row.id, (r) => ({
                                          ...r,
                                          values: { ...r.values, [f.id]: e.target.value },
                                        }))
                                      }
                                    >
                                      <option value="">{t('未填写')}</option>
                                      {f.options?.map((o) => (
                                        <option key={o}>{o}</option>
                                      ))}
                                    </select>
                                  ) : (
                                    <input
                                      aria-label={`${row.code} ${f.name}`}
                                      type={f.type === 'date' ? 'date' : 'text'}
                                      inputMode={
                                        f.type === 'money' || f.type === 'number' ? 'decimal' : undefined
                                      }
                                      disabled={row.closed || persistedClosed(row.id) || busy}
                                      value={row.values[f.id] || ''}
                                      placeholder="—"
                                      onChange={(e) =>
                                        updateRow(row.id, (r) => ({
                                          ...r,
                                          values: { ...r.values, [f.id]: e.target.value },
                                        }))
                                      }
                                    />
                                  )}
                                </td>
                              ))}
                            <td>
                              <span
                                className={
                                  row.closed ? 'pr-done' : blockers.length ? 'pr-warning' : 'pr-ready'
                                }
                              >
                                {row.closed
                                  ? t('已办结')
                                  : reopenPending
                                    ? t('重开待保存')
                                    : blockers.length
                                      ? t('待完成 {n} 项', { n: blockers.length })
                                      : t('可办结')}
                              </span>
                              {!row.closed && blockers.length > 0 && (
                                <small className="pr-blockers">
                                  {blockers.map((f) => f.name).join('、')}
                                </small>
                              )}
                            </td>
                            <td>
                              <div className="pr-row-actions">
                                {m && (
                                  <>
                                    <button onClick={() => onPeek(m.id)}>{t('快看')}</button>
                                    <button
                                      onClick={() => {
                                        onOpen(m.id)
                                      }}
                                    >
                                      {t('打开')}
                                    </button>
                                    <button
                                      onClick={() => {
                                        onAgent(m.id)
                                      }}
                                    >
                                      {t('交办')}
                                    </button>
                                  </>
                                )}
                                <button
                                  disabled={busy || reopenPending || (!row.closed && blockers.length > 0)}
                                  title={
                                    blockers.length && !row.closed
                                      ? t('先完成：{fields}', {
                                          fields: blockers.map((f) => f.name).join('、'),
                                        })
                                      : reopenPending
                                        ? t('请先保存重开')
                                        : ''
                                  }
                                  onClick={() => {
                                    ask({
                                      title: row.closed ? t('重开这行？') : t('办结这行？'),
                                      note: t('{code} · {name}。仅改变专项状态，保存修改后生效。', {
                                        code: row.code,
                                        name: row.name,
                                      }),
                                      next: () => updateRow(row.id, (r) => ({ ...r, closed: !r.closed })),
                                    })
                                  }}
                                >
                                  {row.closed ? t('重开') : t('办结')}
                                </button>
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                  {!visibleRows.length && (
                    <div className="pr-empty">
                      {project.rows.length
                        ? t('没有符合筛选条件的行。')
                        : t('尚无清册行，添加案件或留一行缺卷。')}
                    </div>
                  )}
                </div>
                <div className="pr-pager">
                  <p className="pr-hint">{t('左右滑动查看全部字段。专项办结与案卷结案相互独立。')}</p>
                  {pageCount > 1 && (
                    <div>
                      <button disabled={!pageIndex} onClick={() => setPageNumber(pageIndex - 1)}>
                        {t('上一页')}
                      </button>
                      <span>{t('第 {page} / {total} 页', { page: pageIndex + 1, total: pageCount })}</span>
                      <button
                        disabled={pageIndex + 1 === pageCount}
                        onClick={() => setPageNumber(pageIndex + 1)}
                      >
                        {t('下一页')}
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </main>
      {question && (
        <Modal title={question.title} subtitle={question.note} close={() => ask(undefined)}>
          <footer className="pr-dialog">
            <button data-focus onClick={() => ask(undefined)}>
              {t('取消')}
            </button>
            <button
              className="pr-primary"
              onClick={() => {
                ask(undefined)
                question.next()
              }}
            >
              {t('确认')}
            </button>
          </footer>
        </Modal>
      )}
      {linkRow && (
        <Modal
          title={t('关联案卷 · {code}', { code: linkRow.code })}
          subtitle={linkRow.name}
          close={() => pickLink(undefined)}
        >
          <div className="pr-pick-link">
            <input
              data-focus
              type="search"
              aria-label={t('查找要关联的案卷')}
              placeholder={t('搜索案件或客户')}
              value={linkSearch}
              onChange={(e) => setLinkSearch(e.currentTarget.value)}
            />
            <button
              onClick={() => {
                updateRow(linkRow.id, (r) => ({ ...r, matterId: '' }))
                pickLink(undefined)
              }}
            >
              {t('保留缺卷，不关联')}
            </button>
            {matters
              .filter((m) =>
                (m.name + ' ' + m.client).toLowerCase().includes(linkSearch.trim().toLowerCase()),
              )
              .slice(0, 100)
              .map((m) => (
                <button
                  key={m.id}
                  onClick={() => {
                    updateRow(linkRow.id, (r) => ({ ...r, matterId: m.id }))
                    pickLink(undefined)
                  }}
                >
                  {m.name} · {m.client} {m.error && ' · ' + t('需核验')}
                </button>
              ))}
            <p className="pr-muted">{t('最多显示前 100 件，请输入关键词缩小范围。')}</p>
          </div>
        </Modal>
      )}
      {reports && project && (
        <Reports project={project} rows={visibleRows} execute={execute} close={() => setReports(false)} />
      )}
      {batch && project && (
        <Batch project={project} execute={execute} close={() => setBatch(false)} apply={applyBatch} />
      )}
      {sheet && project && (
        <Sheet project={project} execute={execute} close={() => setSheet(false)} apply={applySheet} />
      )}
    </section>
  )
}
