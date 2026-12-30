import { roleLabel, roleHint } from '../../i18n/roles'
import { t as tr, locale } from '../../i18n'
import { Adoption } from './Adoption'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, Clipboard, FileText, FolderPlus, History, RefreshCw, Search, X } from '../../icons'
import type { Features, FileRef, Matter } from '../../types'
import { RunConnection } from '../connections/RunConnection'
import { useWorkspaceScope } from '../connections/WorkspaceScope'
import type { ConnectionOptions } from '../connections/types'
import './agents.css'
import { SourceVersion, TaskOutput } from './TaskOutput'
import { taskIdentity } from './taskIdentity'
import { TaskEvidence } from './TaskEvidence'

export type Role = {
  roleId: 'manager' | 'research' | 'writer'
  name: string
  instruction: string
  revision: number
}
type EditProof = {
  stamp: string
  before: FileRef
  after: FileRef
  recordId?: string
  sources: FileRef[]
  needsSourceConfirmation?: boolean
  observedSourceVersion?: string | null
  fileIdentityChanged?: boolean
}
export type Task = {
  correctionReceipt?: EditProof
  taskId: string
  id: string
  branchId: string
  roleId: Role['roleId']
  roleName: string
  prompt: string
  status: 'queued' | 'review' | 'accepted' | 'returned' | 'cancelled'
  revision: number
  matterRevision: number
  createdAt: string
  updatedAt: string
  output: string
  sources: FileRef[]
  engine: string
  connection?: {
    id: string
    name: string
    kind: 'api' | 'harness'
    revision: number
    model: string
    protocol: string
    reportedModel?: string | null
    host?: string | null
    harnessId?: string
  }
  feedback: string
  parentId?: string
  requestId: string
  correction?: FileRef
  reference?: FileRef
  recordId?: string
}
type Props = Features & {
  connections: ConnectionOptions
  matters: Matter[]
  active: boolean
  target?: { id: string; branchId?: string; reference?: FileRef; taskId?: string; seq: number }
  onOpen: (
    id: string,
    branchId?: string,
    section?: 'overview' | 'read' | 'write' | 'records',
    reference?: FileRef,
  ) => void
  onPeek: (id: string) => void
  onNew: () => void
  onGrants: (id?: string) => void
  onManageRoles?: () => void
  signature: string
}
type Draft = {
  branchId: string
  prompt: string
  roleIds: Role['roleId'][]
  reference?: FileRef
  correction?: FileRef
  parentId?: string
}
type DeskCache = {
  drafts: Record<string, Draft>
  id: string
  selected: string
  feedback: string
  requests: Record<string, string>
}
type Entry = { path: string; name: string; isDir: boolean }
type Listing = { entries: Entry[]; total: number; offset: number; limit: number }
type Event = { at: string; action: string; detail: string }
const localTime = (iso: string) => {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  if (locale() !== 'zh-CN') return date.toLocaleString(locale(), { hour12: false })
  const n = (v: number) => String(v).padStart(2, '0')
  return `${date.getFullYear()}-${n(date.getMonth() + 1)}-${n(date.getDate())} ${n(date.getHours())}:${n(date.getMinutes())}`
}
const blank = (): Draft => ({ branchId: '', prompt: '', roleIds: [] })
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const labels: Record<Task['status'], string> = {
  queued: '待执行',
  review: '待我复核',
  accepted: '已采用',
  returned: '已退回',
  cancelled: '已取消',
}
const taskLabel = (t: Task) =>
  t.status === 'accepted' && t.correction
    ? t.correctionReceipt
      ? tr('已登记改稿')
      : tr('已认可建议')
    : tr(labels[t.status])
const pathParent = (path: string) => path.split('/').slice(0, -1).join('/')

export default function AgentDesk({
  connections,
  matters,
  active,
  target,
  execute: originalExecute,
  refresh,
  notify,
  onOpen,
  onPeek,
  onNew,
  onGrants,
  onManageRoles,
  signature,
}: Props) {
  const workspaceScope = useWorkspaceScope()
  const execute = workspaceScope?.execute ?? originalExecute
  const workspaceKey = workspaceScope?.key ?? 'standalone'
  const cached = workspaceScope?.getDesk() as DeskCache | undefined
  const [shownWorkspace, setShownWorkspace] = useState(workspaceKey)
  const [rolesByWorkspace, setRolesByWorkspace] = useState<Record<string, Role[]>>({})
  const roles = rolesByWorkspace[workspaceKey] ?? []
  const setRoles = (value: Role[]) => setRolesByWorkspace((all) => ({ ...all, [workspaceKey]: value }))
  const [tasksByWorkspace, setTasksByWorkspace] = useState<Record<string, Task[]>>({})
  const tasks = tasksByWorkspace[workspaceKey] ?? []
  const setTasks = (value: Task[]) => setTasksByWorkspace((all) => ({ ...all, [workspaceKey]: value }))
  const [query, setQuery] = useState('')
  const [id, setId] = useState(cached?.id ?? '')
  const [draftsByWorkspace, setDraftsByWorkspace] = useState<Record<string, Record<string, Draft>>>(() =>
    cached ? { [workspaceKey]: cached.drafts } : {},
  )
  const drafts = draftsByWorkspace[workspaceKey] ?? {}
  const setDrafts = (update: (old: Record<string, Draft>) => Record<string, Draft>) =>
    setDraftsByWorkspace((all) => ({ ...all, [workspaceKey]: update(all[workspaceKey] ?? {}) }))
  const [scope, setScope] = useState<'all' | 'case'>('all')
  const [filter, setFilter] = useState<'open' | 'review' | 'history'>('open')
  const [selected, setSelected] = useState(cached?.selected ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState(cached?.feedback ?? '')
  const [wordName, nameWord] = useState<string | null>(null)
  const [created, setCreated] = useState<Record<string, string>>({})
  const [confirm, setConfirm] = useState<'accept' | 'cancel' | null>(null)
  const [history, setHistory] = useState<{
    taskId: string
    revision: number
    events: Event[]
    runs: Task[]
  } | null>(null)
  const [models, setModels] = useState<{ models: string[]; digests: Record<string, string> } | null>(null)
  const [model, setModel] = useState('')
  const [modelConfirm, setModelConfirm] = useState<{
    taskId: string
    revision: number
    model: string
    digest: string
    prompt: string
    system: string
    sourceStamp: string
  } | null>(null)
  const composeRef = useRef<HTMLDivElement>(null)
  const errorRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (active && error) errorRef.current?.scrollIntoView({ block: 'nearest' })
  }, [error, active])
  const detailRef = useRef<HTMLDivElement>(null)
  const latest = useRef({ id, selected })
  latest.current = { id, selected }
  const goTo = (where: 'compose' | 'detail') =>
    requestAnimationFrame(() =>
      (where === 'compose' ? composeRef : detailRef).current?.scrollIntoView({ block: 'start' }),
    )
  const [picker, setPicker] = useState(false)
  const [directory, setDirectory] = useState('')
  const [offset, setOffset] = useState(0)
  const [listing, setListing] = useState<Listing | null>(null)
  const feedbackRef = useRef<HTMLTextAreaElement>(null)
  const intents = useRef(new Map<string, Record<string, string>>())
  if (!intents.current.has(workspaceKey)) intents.current.set(workspaceKey, cached?.requests ?? {})
  const intent = useRef<Record<string, string>>(intents.current.get(workspaceKey)!)
  intent.current = intents.current.get(workspaceKey)!
  const loadSeq = useRef(0)
  const [evidenceEpoch, setEvidenceEpoch] = useState(0)
  const targetSeq = useRef<number | undefined>(undefined)
  const targetOwner = useRef({ target, key: workspaceKey })
  if (targetOwner.current.target !== target) targetOwner.current = { target, key: workspaceKey }
  const deskStates = useRef(new Map<string, { id: string; selected: string; feedback: string }>())
  if (shownWorkspace === workspaceKey)
    workspaceScope?.putDesk({ drafts, id, selected, feedback, requests: intent.current } satisfies DeskCache)
  useLayoutEffect(() => {
    if (shownWorkspace === workspaceKey) return
    deskStates.current.set(shownWorkspace, { id, selected, feedback })
    const previous = deskStates.current.get(workspaceKey) ?? cached
    setId(previous?.id ?? '')
    setSelected(previous?.selected ?? '')
    setFeedback(previous?.feedback ?? '')
    setConfirm(null)
    setHistory(null)
    setModelConfirm(null)
    setError('')
    setPicker(false)
    setBusy(false)
    setShownWorkspace(workspaceKey)
  }, [workspaceKey, shownWorkspace])

  const matter = matters.find((m) => m.id === id)
  const empty = (m?: Matter): Draft => {
    const open = m?.branches.filter((b) => !b.done)
    return { ...blank(), branchId: open?.length === 1 ? open[0].id : '' }
  }
  const draft = drafts[id] ?? empty(matter)
  const task = tasks.find((t) => t.taskId === selected && (scope === 'all' || t.id === id))
  const taskPending = task ? workspaceScope?.sendPending(task.taskId) : undefined
  const pending = tasks.filter((t) => t.status === 'review')
  const branch = matter?.branches.find((b) => b.id === draft.branchId && !b.done)
  const events =
    history?.taskId === task?.taskId && history?.revision === task?.revision ? history?.events : null
  const runs = events ? history?.runs : undefined
  const selectedMatter = task && matters.find((m) => m.id === task.id)
  const identityLabel = (item: Task) => {
    const identity = taskIdentity(item, tasks, matters)
    return identity
      ? tr('案件标识 {case} · 任务标识 {task}', { case: identity.matterMark, task: identity.taskMark })
      : tr('无法可靠区分，请回原案核对。')
  }
  const validMatter = !!matter && !matter.error && matter.status !== 'archived' && matter.writable
  const updateDraft = (patch: Partial<Draft>) =>
    setDrafts((old) => ({ ...old, [id]: { ...(old[id] ?? empty(matter)), ...patch } }))
  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    setEvidenceEpoch((epoch) => epoch + 1)
    let data: { roles: Role[]; tasks: Task[] }
    try {
      data = await execute<{ roles: Role[]; tasks: Task[] }>('agent.list', {})
    } catch (e) {
      if (seq === loadSeq.current && (!workspaceScope || workspaceScope.isCurrent())) {
        setRoles([])
        setTasks([])
      }
      throw e
    }
    if (seq !== loadSeq.current || (workspaceScope && !workspaceScope.isCurrent())) return
    setRoles(data.roles)
    setTasks(data.tasks)
  }, [execute, workspaceKey])
  useEffect(() => {
    if (!active) return
    void load().catch((e) => {
      if (!workspaceScope || workspaceScope.isCurrent())
        setError(tr('读取任务失败：{error}', { error: message(e) }))
    })
  }, [active, load, signature])
  useEffect(() => {
    if (!active || !target || targetOwner.current.key !== workspaceKey || targetSeq.current === target.seq)
      return
    targetSeq.current = target.seq
    setId(target.id)
    setPicker(false)
    setDirectory('')
    setOffset(0)
    setFilter('open')
    setQuery('')
    setError('')
    setScope('case')
    setSelected(target.taskId ?? '')
    if (!target.taskId) {
      const m = matters.find((m) => m.id === target.id)
      setDrafts((old) => {
        const prior = old[target.id] ?? empty(m)
        // A fresh case/reader action doesn't silently carry over a previous attachment or handoff.
        const fresh = {
          ...prior,
          branchId: target.branchId ?? empty(m).branchId,
          reference: (target.reference as (FileRef & { correctionTarget?: boolean }) | undefined)
            ?.correctionTarget
            ? undefined
            : target.reference,
          correction: (target.reference as (FileRef & { correctionTarget?: boolean }) | undefined)
            ?.correctionTarget
            ? {
                path: target.reference!.path,
                version: target.reference!.version,
                quote: target.reference!.quote,
              }
            : undefined,
          ...((target.reference as (FileRef & { correctionTarget?: boolean }) | undefined)?.correctionTarget
            ? {
                roleIds: ['research' as const],
                prompt: '请对照所选依据原页核对工作稿选段，指出需本人判断的差异。',
              }
            : {}),
          parentId: undefined,
        }
        return { ...old, [target.id]: fresh }
      })
    }
    goTo(target.taskId ? 'detail' : 'compose')
  }, [target, active, matters])
  useEffect(() => {
    setFeedback('')
    setConfirm(null)
    setHistory(null)
    nameWord(null)
    setModelConfirm(null)
    setModel('')
  }, [selected, task?.revision])
  useEffect(() => {
    if (!active) {
      setModelConfirm(null)
      setConfirm(null)
    }
  }, [active])
  useEffect(() => {
    if (selected && task && active) {
      if (task.status === 'accepted' || task.status === 'cancelled') setFilter('history')
      goTo('detail')
    }
  }, [selected, task?.taskId])
  useEffect(() => {
    if (!picker || !id) return
    let live = true
    setListing(null)
    void execute<Listing>('file.list', { id, path: directory, offset, limit: 100 })
      .then((v) => {
        if (live) setListing(v)
      })
      .catch((e) => {
        if (live) setError(tr('读取材料目录失败：{error}', { error: message(e) }))
      })
    return () => {
      live = false
    }
  }, [picker, id, directory, offset, execute])
  const changeCase = (next: string) => {
    setId(next)
    setScope('case')
    setFilter('open')
    setSelected('')
    setError('')
    goTo('compose')
    setPicker(false)
    setDirectory('')
    setOffset(0)
  }
  const perform = async (fn: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      if (workspaceScope && !workspaceScope.isCurrent()) return
      setError(message(e))
    } finally {
      if (!workspaceScope || workspaceScope.isCurrent()) setBusy(false)
    }
  }
  const reload = async () => {
    try {
      await Promise.all([load(), refresh()])
    } catch (e) {
      throw new Error(tr('状态刷新失败，请核对本次操作后再重试。 {error}', { error: message(e) }))
    }
  }
  const submit = (run: boolean) =>
    perform(async () => {
      if (!validMatter || !matter) throw new Error(tr('请先选择可写且可读取的未归档案件'))
      if (!branch) throw new Error(tr('请选择本案程序'))
      if (!draft.prompt.trim() || !draft.roleIds.length)
        throw new Error(tr('请填写工作目标并至少选择一个岗位'))
      if (
        draft.correction &&
        (!draft.reference?.page || draft.roleIds.length !== 1 || draft.roleIds[0] !== 'research')
      )
        throw new Error(tr('选段复核须指定 PDF 原页，仅交研究岗位'))
      const bound = targetSeq.current
      const requestIds = intent.current
      const started: Task[] = []
      const keys: string[] = []
      const outcomes = await Promise.allSettled(
        draft.roleIds.map(async (roleId) => {
          const args = {
            id,
            branchId: draft.branchId,
            roleId,
            prompt: draft.prompt.trim(),
            ...(draft.reference ? { reference: draft.reference } : {}),
            ...(draft.correction ? { correction: draft.correction } : {}),
            ...(draft.parentId ? { parentId: draft.parentId } : {}),
          }
          const key = JSON.stringify(args)
          const requestId = requestIds[key] ?? (requestIds[key] = crypto.randomUUID())
          keys.push(key)
          const created = await execute<Task>('agent.assign', { ...args, requestId })
          started.push(created)
          if (run && created.status === 'queued') {
            try {
              return await execute<Task>('agent.run', {
                id: created.id,
                taskId: created.taskId,
                revision: created.revision,
              })
            } catch (e) {
              throw new Error(
                tr('{role}已入队，执行失败。 {error}。请在任务详情重试。', {
                  role: created.roleName,
                  error: message(e),
                }),
              )
            }
          }
          return created
        }),
      )
      const failures = outcomes.flatMap((r) => (r.status === 'rejected' ? [message(r.reason)] : []))
      // If any assignment failed, remember every request ID so the same draft can be retried.
      if (started.length === draft.roleIds.length) {
        keys.forEach((k) => delete requestIds[k])
        setDrafts((old) => (old[id] === draft ? { ...old, [id]: empty(matter) } : old))
      }
      await reload()
      if (started.length && latest.current.id === id && bound === targetSeq.current) {
        setScope('case')
        setFilter('open')
        setPicker(false)
        setSelected(outcomes.find((r) => r.status === 'fulfilled')?.value.taskId ?? started[0].taskId)
        goTo('detail')
      }
      if (failures.length) throw new Error(failures.join(' · '))
      notify(run ? tr('交办完成，请复核结果') : tr('任务已入队'), 'success')
    })
  const action = (t: Task, op: 'run' | 'accept' | 'return' | 'cancel') =>
    perform(async () => {
      if (op === 'return' && !feedback.trim()) throw new Error(tr('请填写退回意见'))
      if (op === 'run') await execute<Task>('agent.run', { id: t.id, taskId: t.taskId, revision: t.revision })
      else
        await execute<Task>('agent.review', {
          id: t.id,
          taskId: t.taskId,
          revision: t.revision,
          action: op,
          ...(op === 'return' ? { feedback: feedback.trim() } : {}),
        })
      setConfirm(null)
      setFeedback('')
      await reload()
      if ((op === 'accept' || op === 'cancel') && latest.current.selected === t.taskId) {
        setFilter('history')
      } else if (op === 'return' && latest.current.selected === t.taskId) {
        setFilter('open')
      }
      notify(
        op === 'accept'
          ? t.correction
            ? tr('已记录本段建议，工作稿尚未修改')
            : tr('已写入原案工作记录')
          : op === 'run'
            ? tr('执行完成，请复核')
            : op === 'return'
              ? tr('已退回，可重新执行')
              : tr('已取消'),
        'success',
      )
    })
  const createWord = (t: Task) =>
    perform(async () => {
      const value = wordName?.trim()
      if (!value) throw Error(tr('请填写工作稿的文件名。'))
      const path = /\.docx$/i.test(value) ? value : value + '.docx'
      const file = await execute<{ path: string }>('agent.export', {
        id: t.id,
        taskId: t.taskId,
        revision: t.revision,
        path,
      })
      setCreated((prev) => ({ ...prev, [t.taskId]: file.path }))
      if (latest.current.selected === t.taskId) nameWord(null)
      notify(tr('已另建工作稿 · {path}', { path: file.path }), 'success')
    })
  const chooseFile = (entry: Entry) =>
    perform(async () => {
      if (entry.isDir) {
        setDirectory(entry.path)
        setOffset(0)
        return
      }
      if (draft.correction && !/\.pdf$/i.test(entry.path)) throw new Error(tr('选段更正请指定 PDF 原页'))
      const bound = targetSeq.current
      const data = await execute<{ version: string }>('file.read', { id, path: entry.path })
      if (latest.current.id !== id || bound !== targetSeq.current) return
      if (!data.version) throw new Error(tr('无法确认材料版本，请从阅卷页面选择来源'))
      updateDraft({ reference: { path: entry.path, version: data.version } })
      setPicker(false)
    })
  const visible = tasks
    .filter(
      (t) =>
        (scope === 'all' || t.id === id) &&
        (filter === 'review'
          ? t.status === 'review'
          : filter === 'history'
            ? ['accepted', 'cancelled'].includes(t.status)
            : ['queued', 'review', 'returned'].includes(t.status)),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const selectedButton = useRef<HTMLButtonElement>(null)
  const row = selected ? visible.findIndex((t) => t.taskId === selected) : -1
  useLayoutEffect(() => {
    const button = selectedButton.current
    const list = button?.parentElement
    if (!active || row < 0 || !button || !list) return
    // Reveal an older handoff inside the task list without scrolling the detail away.
    const reveal = () => {
      const bounds = list.getBoundingClientRect()
      const item = button.getBoundingClientRect()
      if (item.top < bounds.top + 3) list.scrollTop -= bounds.top + 3 - item.top
      else if (item.bottom > bounds.bottom - 3) list.scrollTop += item.bottom - bounds.bottom + 3
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(list)
    return () => observer.disconnect()
  }, [active, row, selected, target?.seq])
  const recent = matters
    .filter(
      (m) =>
        !m.error &&
        m.status !== 'archived' &&
        `${m.name} ${m.client} ${m.branches.map((b) => b.name).join(' ')}`
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, query ? 30 : 5)
  if (shownWorkspace !== workspaceKey) return <div role="status">{tr('正在切换工作区…')}</div>
  return (
    <section className="ag-desk" aria-label={tr('岗位助理')}>
      <header className="ag-header">
        <div>
          <h1>{tr('岗位助理')}</h1>
          <p>{tr('按案交给固定岗位，结果由你复核后登记。')}</p>
        </div>
        <div className="ag-actions">
          {pending.length > 0 && (
            <button
              onClick={() => {
                setScope('all')
                setFilter('review')
                setSelected(pending[0].taskId)
                goTo('detail')
              }}
            >
              {tr('待我复核 · {n}', { n: pending.length })}
            </button>
          )}
          <button onClick={() => onGrants(id || undefined)}>{tr('授权管理')}</button>
        </div>
      </header>
      {error && (
        <div className="ag-error" role="alert" ref={errorRef}>
          {error}
          <button aria-label={tr('关闭错误')} onClick={() => setError('')}>
            <X size={15} />
          </button>
          <button disabled={busy} onClick={() => void perform(reload)}>
            {tr('刷新核对')}
          </button>
        </div>
      )}
      <div className="ag-layout">
        <aside className="ag-sidebar">
          <div className="ag-section-title">
            <h2>{tr('选择案件')}</h2>
            <button onClick={onNew}>
              <FolderPlus size={15} /> {tr('新建')}
            </button>
          </div>
          <label className="ag-search">
            <Search size={16} />
            <span className="ag-sr">{tr('搜索案件')}</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr('搜索案件、客户或程序')}
            />
          </label>
          <p className="ag-muted">
            {query ? tr('搜索结果') : tr('最近案件')} · {tr('选择后交办')}
          </p>
          <div className="ag-cases">
            {recent.map((m) => (
              <div className={'ag-case' + (id === m.id ? ' ag-case-active' : '')} key={m.id}>
                <button className="ag-case-name" aria-pressed={id === m.id} onClick={() => changeCase(m.id)}>
                  <strong>{m.name}</strong>
                  <span>{m.client || tr('客户待补充')}</span>
                </button>
                <div>
                  <button onClick={() => onPeek(m.id)}>{tr('快看')}</button>
                  <button onClick={() => onOpen(m.id)}>{tr('进入')}</button>
                </div>
              </div>
            ))}
            {!recent.length && <p className="ag-muted">{tr('没有符合条件的案件')}</p>}
          </div>
          <div className="ag-roles">
            <div className="ag-section-title">
              <h2>{tr('岗位')}</h2>
              {onManageRoles && <button onClick={onManageRoles}>{tr('管理岗位')}</button>}
            </div>
            {roles.map((r) => (
              <div className="ag-role" key={r.roleId}>
                <div>
                  <strong>{roleLabel(r, r.roleId)}</strong>
                  <span>{roleHint(r) || tr('尚未设置偏好')}</span>
                </div>
              </div>
            ))}
          </div>
        </aside>
        <main className="ag-main">
          <div className="ag-compose" ref={composeRef}>
            <div className="ag-section-title">
              <div>
                <h2>{tr('新交办')}</h2>
                <p>
                  {matter
                    ? `${matter.name} · ${matter.client || tr('客户待补充')}`
                    : tr('请先从左侧明确选择案件')}
                </p>
              </div>
              {matter && (
                <button onClick={() => onOpen(matter.id, draft.branchId || undefined)}>
                  {tr('打开原案')} <ArrowRight size={14} />
                </button>
              )}
            </div>
            {matter && !validMatter && (
              <p className="ag-error">{tr('案件不可写或读取异常，不能交办。请先核对原案及授权。')}</p>
            )}
            <div className="ag-form-row">
              <label>
                {tr('程序')}
                <select
                  aria-label={tr('交办程序')}
                  value={draft.branchId}
                  disabled={!validMatter}
                  onChange={(e) => updateDraft({ branchId: e.target.value, parentId: undefined })}
                >
                  <option value="">{tr('选择本案程序')}</option>
                  {matter?.branches.map((b) => (
                    <option key={b.id} value={b.id} disabled={b.done}>
                      {b.name}
                      {b.done ? tr('（已完成）') : ''}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset disabled={!validMatter || !!draft.correction}>
                <legend>{draft.correction ? tr('选段核对 · 研究岗位') : tr('交办岗位（可多选）')}</legend>
                <div className="ag-role-options">
                  {roles.map((r) => (
                    <label key={r.roleId}>
                      <input
                        type="checkbox"
                        checked={draft.roleIds.includes(r.roleId)}
                        onChange={(e) =>
                          updateDraft({
                            roleIds: e.target.checked
                              ? [...draft.roleIds, r.roleId]
                              : draft.roleIds.filter((x) => x !== r.roleId),
                          })
                        }
                      />
                      {roleLabel(r, r.roleId)}
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
            {branch && (
              <p className="ag-context">
                {[
                  branch.stage,
                  branch.next && tr('下一步 · {value}', { value: branch.next }),
                  branch.blocker && tr('卡点 · {value}', { value: branch.blocker }),
                ]
                  .filter(Boolean)
                  .join('　')}
              </p>
            )}
            {!draft.prompt.trim() && (
              <div className="ag-quick">
                <span>{tr('快速交办')}</span>
                {(
                  [
                    [tr('梳理进度'), 'manager', tr('请列出当前进度、最近期限、卡点和需要我确认的下一步。')],
                    [
                      tr('核对材料'),
                      'research',
                      tr('核对材料中的关键事实和出处，整理争点、证据缺口和待核问题。'),
                    ],
                    [tr('准备提纲'), 'writer', tr('请按事实、依据和待补证据整理一份可复核的文书提纲。')],
                  ] as const
                ).map(([title, key, goal]) => (
                  <button
                    key={key}
                    disabled={!validMatter || busy}
                    onClick={() =>
                      updateDraft({ prompt: goal, roleIds: draft.roleIds.length ? draft.roleIds : [key] })
                    }
                  >
                    {title}
                  </button>
                ))}
              </div>
            )}
            <label className="ag-block">
              {tr('工作目标')}
              <textarea
                aria-label={tr('工作目标')}
                disabled={!validMatter}
                value={draft.prompt}
                onChange={(e) => updateDraft({ prompt: e.target.value })}
                placeholder={tr('说明要解决的问题、预期结果和需要特别核对的事项')}
                rows={3}
              />
            </label>
            {draft.parentId && (
              <div className="ag-reference">
                {tr('接续 {role} 的「{prompt}」', {
                  role: tasks.find((t) => t.taskId === draft.parentId)?.roleName || '',
                  prompt: tasks.find((t) => t.taskId === draft.parentId)?.prompt || tr('已选结果'),
                })}{' '}
                <button onClick={() => updateDraft({ parentId: undefined })}>{tr('取消接力')}</button>
              </div>
            )}
            {draft.correction && (
              <div className="ag-reference">
                <span>
                  {tr('工作稿选段 · {path}', { path: draft.correction.path })}{' '}
                  {draft.correction.version && <SourceVersion value={draft.correction.version} />}
                  <br />
                  {draft.correction.quote}
                </span>
                <button onClick={() => updateDraft({ correction: undefined })}>{tr('移除选段')}</button>
              </div>
            )}
            <div className="ag-reference">
              <FileText size={15} />
              {draft.reference ? (
                <>
                  <span title={draft.reference.path}>
                    {draft.reference.path}
                    {draft.reference.page ? tr(' · 第 {page} 页', { page: draft.reference.page }) : ''}
                    {draft.reference.version ? (
                      <>
                        {' '}
                        {tr(' · 版本').trimStart()}{' '}
                        <SourceVersion key={draft.reference.version} value={draft.reference.version} />
                      </>
                    ) : (
                      tr(' · 版本待核')
                    )}
                    {draft.reference.quote && (
                      <small>{tr('所选文字 · {text}', { text: draft.reference.quote })}</small>
                    )}
                  </span>
                  <button
                    onClick={() => {
                      updateDraft({ reference: undefined })
                    }}
                  >
                    {tr('移除材料')}
                  </button>
                </>
              ) : (
                <span>
                  {draft.correction
                    ? tr('请选择一份 PDF 依据并填写原页页码')
                    : tr('可附一份原件，或从阅卷页带入选文')}
                </span>
              )}
              <button
                disabled={!validMatter}
                onClick={() => {
                  setDirectory('')
                  setOffset(0)
                  setPicker(!picker)
                }}
              >
                {picker ? tr('收起材料') : tr('选择材料')}
              </button>
            </div>
            {draft.reference && /\.pdf$/i.test(draft.reference.path) && (
              <label className="ag-page">
                {draft.correction ? tr('依据页码（必填）') : tr('页码（可选）')}
                <input
                  type="number"
                  min="1"
                  value={draft.reference.page ?? ''}
                  onChange={(e) => {
                    const n = Number(e.target.value)
                    updateDraft({
                      reference: {
                        ...draft.reference!,
                        quote: undefined,
                        page: Number.isInteger(n) && n > 0 ? n : undefined,
                      },
                    })
                  }}
                />
              </label>
            )}
            {picker && (
              <div className="ag-picker">
                <div>
                  <strong>{tr('原卷目录：{path}', { path: directory || tr('根目录') })}</strong>{' '}
                  {directory && (
                    <button
                      onClick={() => {
                        setDirectory(pathParent(directory))
                        setOffset(0)
                      }}
                    >
                      {tr('上一级')}
                    </button>
                  )}
                  <button onClick={() => setPicker(false)}>{tr('关闭')}</button>
                </div>
                {listing ? (
                  <>
                    <ul>
                      {listing.entries.map((entry) => (
                        <li key={entry.path}>
                          <button disabled={busy} onClick={() => void chooseFile(entry)}>
                            {entry.isDir ? tr('文件夹 · ') : tr('材料 · ')}
                            {entry.name}
                          </button>
                        </li>
                      ))}
                    </ul>
                    <div>
                      {offset > 0 && (
                        <button onClick={() => setOffset(Math.max(0, offset - 100))}>{tr('上一页')}</button>
                      )}
                      {offset + listing.entries.length < listing.total && (
                        <button onClick={() => setOffset(offset + 100)}>{tr('下一页')}</button>
                      )}
                    </div>
                  </>
                ) : (
                  <p>{tr('正在读取目录…')}</p>
                )}
              </div>
            )}
            <p className="ag-note">
              {tr(
                '所选岗位各自交回结果。内置工具按规则整理。要用本机模型，请先排队，在任务里预览后单次授权。',
              )}
            </p>
            <div className="ag-actions">
              <button disabled={busy || !validMatter} onClick={() => void submit(false)}>
                {tr('仅排队')}
              </button>
              <button
                className="ag-primary"
                disabled={busy || !validMatter}
                onClick={() => void submit(true)}
              >
                {tr('交办并用本地工具执行')}
              </button>
            </div>
          </div>
          <div className="ag-task-head">
            <div>
              <h2>{tr('任务与复核')}</h2>
              <p>{tr('各任务独立推进，切换案件后仍可查看。')}</p>
            </div>
            <button disabled={busy} onClick={() => void perform(reload)}>
              <RefreshCw size={15} /> {tr('刷新')}
            </button>
          </div>
          <div className="ag-toolbar">
            <div aria-label={tr('任务范围')}>
              <button
                aria-pressed={scope === 'all'}
                onClick={() => {
                  setScope('all')
                  setSelected('')
                }}
              >
                {tr('全部案件')}
              </button>
              <button
                aria-pressed={scope === 'case'}
                disabled={!id}
                onClick={() => {
                  setScope('case')
                  setSelected('')
                }}
              >
                {tr('当前案件')}
              </button>
            </div>
            <div aria-label={tr('任务状态')}>
              <button
                aria-pressed={filter === 'open'}
                onClick={() => {
                  setFilter('open')
                  setSelected('')
                }}
              >
                {tr('进行中')}
              </button>
              <button
                aria-pressed={filter === 'review'}
                onClick={() => {
                  setFilter('review')
                  setSelected('')
                }}
              >
                {tr('待我复核')}
              </button>
              <button
                aria-pressed={filter === 'history'}
                onClick={() => {
                  setFilter('history')
                  setSelected('')
                }}
              >
                {tr('已结束')}
              </button>
            </div>
          </div>
          <div className="ag-task-layout">
            <div className="ag-task-list" aria-label={tr('任务列表')}>
              {visible.map((t) => (
                <button
                  key={t.taskId}
                  ref={selected === t.taskId ? selectedButton : undefined}
                  aria-current={selected === t.taskId ? 'true' : undefined}
                  className={selected === t.taskId ? 'ag-task ag-task-selected' : 'ag-task'}
                  onClick={() => {
                    setSelected(t.taskId)
                    goTo('detail')
                  }}
                >
                  <span>
                    <strong>{t.roleName}</strong>
                    <em data-status={t.status}>{taskLabel(t)}</em>
                  </span>
                  <span>
                    {matters.find((m) => m.id === t.id)?.name ?? tr('案件不可用')} ·{' '}
                    {matters.find((m) => m.id === t.id)?.branches.find((b) => b.id === t.branchId)?.name ??
                      tr('程序待核')}
                  </span>
                  <span className="ag-task-prompt">{t.prompt}</span>
                  <small data-task-identity>{identityLabel(t)}</small>
                  <small>
                    <time dateTime={t.updatedAt} title={t.updatedAt}>
                      {localTime(t.updatedAt)}
                    </time>
                  </small>
                </button>
              ))}
              {!visible.length && <p className="ag-muted">{tr('此范围暂无任务')}</p>}
            </div>
            <div className="ag-detail" aria-label={tr('任务详情')} ref={detailRef}>
              {task ? (
                <>
                  <div className="ag-section-title">
                    <div>
                      <h3>
                        {task.roleName} · {taskLabel(task)}
                      </h3>
                      <p>
                        {selectedMatter?.name ?? tr('案件不可用')} ·{' '}
                        {selectedMatter?.branches.find((b) => b.id === task.branchId)?.name ?? tr('程序待核')}
                      </p>
                      <p data-task-identity>{identityLabel(task)}</p>
                    </div>
                    <button onClick={() => onOpen(task.id, task.branchId)}>{tr('原案')}</button>
                  </div>
                  <p className="ag-detail-label">{tr('工作目标')}</p>
                  <div className="ag-output">{task.prompt}</div>
                  <p className="ag-detail-label">
                    {tr('执行方式 · ')}
                    {task.status === 'queued'
                      ? tr('等待执行，或上次发送结果待核')
                      : task.engine === 'local'
                        ? tr('本地规则工具')
                        : task.engine?.startsWith('ollama/')
                          ? tr('本机模型 {model}', { model: task.engine.slice(7) })
                          : task.engine || tr('等待执行，或上次发送结果待核')}
                  </p>
                  {workspaceScope && taskPending && (
                    <p role="status">
                      {tr(
                        taskPending.stage === 'pending'
                          ? '等待答复…'
                          : taskPending.stage === 'not-issued'
                            ? '来源核对未通过，本次发送未发出。'
                            : '上次发送结果待核，请核对原任务与服务记录，系统不会自动重发。',
                      )}{' '}
                      {taskPending.requestId} · {task.taskId} · {taskPending.approvalId}{' '}
                      <button
                        type="button"
                        disabled={taskPending.stage === 'pending'}
                        onClick={() =>
                          workspaceScope.acknowledgeSend(
                            task.taskId,
                            taskPending.attemptId,
                            taskPending.approvalId,
                          )
                        }
                      >
                        {tr('我已核对发送记录')}
                      </button>
                    </p>
                  )}
                  {task.output && (
                    <>
                      <p className="ag-detail-label">{tr('实际产出')}</p>
                      <div className="ag-output ag-rendered">
                        <TaskOutput task={task} />
                      </div>
                      <button
                        onClick={() =>
                          void navigator.clipboard
                            .writeText(task.output)
                            .then(() => notify(tr('已复制结果'), 'success'))
                            .catch((e) => setError(tr('复制失败：{error}', { error: message(e) })))
                        }
                      >
                        <Clipboard size={14} /> {tr('复制结果')}
                      </button>
                      {task.status === 'accepted' && !task.correction && (
                        <div className="ag-word">
                          {created[task.taskId] && (
                            <button
                              title={created[task.taskId]}
                              onClick={() =>
                                onOpen(task.id, task.branchId, 'write', { path: created[task.taskId] })
                              }
                            >
                              <FileText size={14} /> {tr('打开工作稿')}
                            </button>
                          )}
                          {wordName !== null ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault()
                                void createWord(task)
                              }}
                            >
                              <label>
                                {tr('保存到「{name}」', { name: selectedMatter?.name || '' })}
                                <input
                                  aria-label={tr('工作稿文件名')}
                                  disabled={busy}
                                  value={wordName}
                                  onChange={(e) => nameWord(e.currentTarget.value)}
                                />
                              </label>
                              <p>
                                {tr(
                                  '写入已采用的内容、交办目标和材料出处。生成一份内部 Word 工作稿，保留已有文件。',
                                )}
                              </p>
                              <button
                                type="submit"
                                className="ag-primary"
                                disabled={busy || !wordName.trim()}
                              >
                                {tr('确认新建')}
                              </button>
                              <button type="button" disabled={busy} onClick={() => nameWord(null)}>
                                {tr('取消')}
                              </button>
                            </form>
                          ) : (
                            <button
                              disabled={busy}
                              onClick={() => nameWord('内部工作稿-' + task.taskId.slice(0, 8) + '.docx')}
                            >
                              {tr('另建 Word 工作稿')}
                            </button>
                          )}
                        </div>
                      )}
                    </>
                  )}
                  {task.feedback && (
                    <>
                      <p className="ag-detail-label">{tr('退回意见')}</p>
                      <div className="ag-output">{task.feedback}</div>
                    </>
                  )}
                  {task.parentId && (
                    <p className="ag-detail-label">
                      {tr('由 {role} 转交 · ', {
                        role: tasks.find((t) => t.taskId === task.parentId)?.roleName || tr('上游岗位'),
                      })}
                      {tasks.find((t) => t.taskId === task.parentId)?.prompt}
                    </p>
                  )}
                  {task.correction && (
                    <div className="ag-reference">
                      <span>
                        {tr('工作稿选段 · {path}', { path: task.correction.path })}{' '}
                        {task.correction.version && <SourceVersion value={task.correction.version} />}
                        <br />
                        {task.correction.quote}
                      </span>
                      <button
                        disabled={busy}
                        onClick={() =>
                          void perform(async () => {
                            const ref = task.correctionReceipt?.after ?? task.correction!
                            const seq = targetSeq.current
                            const actual = await execute<{ sha256: string }>('doc.stat', {
                              id: task.id,
                              path: ref.path,
                            })
                            if (ref.version !== 'sha256:' + actual.sha256)
                              throw Error(
                                task.status === 'accepted' && !task.correctionReceipt
                                  ? tr('工作稿已变化，请核对已保存的改稿。')
                                  : tr('工作稿已换版，请从原案重新选段。'),
                              )
                            if (seq === targetSeq.current && latest.current.selected === task.taskId)
                              onOpen(task.id, task.branchId, 'write', ref)
                          })
                        }
                      >
                        <FileText size={14} />{' '}
                        {task.correctionReceipt ? tr('定位改后选段') : tr('定位原稿选段')}
                      </button>
                    </div>
                  )}
                  {task.correction && task.status === 'accepted' && (
                    <CorrectionProof
                      key={task.taskId + '-' + task.revision}
                      task={task}
                      execute={execute}
                      busy={busy}
                      perform={perform}
                      reload={reload}
                      notify={notify}
                    />
                  )}
                  {task.correction && (task.status === 'review' || task.status === 'returned') && (
                    <CorrectionRebind
                      key={`${task.taskId}-${task.revision}`}
                      task={task}
                      execute={execute}
                      busy={busy}
                      perform={perform}
                      reload={reload}
                      notify={notify}
                    />
                  )}
                  <p className="ag-detail-label">
                    {task.status === 'queued' ? tr('待核材料') : tr('实际来源')}
                  </p>
                  {task.parentId && (
                    <div>
                      <p>
                        {typeof task.reference?.path === 'string' &&
                        task.reference.path.trim() &&
                        typeof task.reference.version === 'string' &&
                        task.reference.version.trim()
                          ? tr('本次记录显示新增材料，请核对下方记录。')
                          : task.reference
                            ? tr('本次附加材料信息不完整，请核对。')
                            : tr('本次记录未显示新增材料。')}
                      </p>
                      <p>{tr('接力可能继承材料；请在可用时通过预览核对。')}</p>
                    </div>
                  )}
                  {task.reference && task.status === 'queued' && (
                    <button onClick={() => onOpen(task.id, task.branchId, 'read', task.reference)}>
                      {task.reference.path}{' '}
                      {task.reference.page ? tr('· 第 {page} 页', { page: task.reference.page }) : ''}
                    </button>
                  )}
                  {task.sources?.length ? (
                    <ul className="ag-sources">
                      {task.sources.map((ref, i) => (
                        <li key={`${ref.path}-${i}`}>
                          <button onClick={() => onOpen(task.id, task.branchId, 'read', ref)}>
                            {ref.path}
                            {ref.page ? tr(' · 第 {page} 页', { page: ref.page }) : ''}
                          </button>
                          <span>
                            {ref.version ? (
                              <>
                                {tr('版本')} <SourceVersion key={ref.version} value={ref.version} />
                              </>
                            ) : (
                              tr('版本待核')
                            )}
                            {ref.quote ? ` · ${ref.quote}` : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : task.parentId || (task.status === 'queued' && task.reference) ? null : (
                    <p className="ag-muted">{tr('本次未附原件')}</p>
                  )}
                  <div className="ag-actions ag-detail-actions" aria-busy={busy}>
                    {(task.status === 'queued' || task.status === 'returned') && (
                      <button disabled={busy} onClick={() => void action(task, 'run')}>
                        {tr('本地执行')}
                        {task.status === 'returned' ? tr(' / 重跑') : ''}
                      </button>
                    )}
                    {task.status === 'review' && (
                      <>
                        <button
                          className="ag-primary"
                          disabled={busy}
                          onClick={() => {
                            setError('')
                            setConfirm('accept')
                          }}
                        >
                          {task.correction ? tr('认可本段建议') : tr('确认采用')}
                        </button>
                        <button
                          disabled={busy}
                          onClick={() => {
                            setConfirm(null)
                            feedbackRef.current?.focus()
                          }}
                        >
                          {tr('填写退回意见')}
                        </button>
                      </>
                    )}
                    {['queued', 'review', 'returned'].includes(task.status) && (
                      <button disabled={busy} onClick={() => setConfirm('cancel')}>
                        {tr('取消任务')}
                      </button>
                    )}
                    {task.output && !task.correction && task.status !== 'cancelled' && (
                      <button
                        disabled={busy}
                        onClick={() => {
                          changeCase(task.id)
                          setDrafts((old) => ({
                            ...old,
                            [task.id]: {
                              ...(old[task.id] ?? blank()),
                              reference: undefined,
                              branchId: task.branchId,
                              parentId: task.taskId,
                            },
                          }))
                          goTo('compose')
                        }}
                      >
                        {tr('接力交办')}
                      </button>
                    )}
                    <button
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          const h = await execute<{ events: Event[]; runs: Task[] }>('agent.history', {
                            id: task.id,
                            taskId: task.taskId,
                          })
                          setHistory({ ...h, taskId: task.taskId, revision: task.revision })
                        })
                      }
                    >
                      <History size={14} /> {tr('历史')}
                    </button>
                  </div>
                  {task.status === 'review' && (
                    <div className="ag-return">
                      <label>
                        {tr('退回意见')}
                        <textarea
                          ref={feedbackRef}
                          value={feedback}
                          onChange={(e) => setFeedback(e.target.value)}
                          placeholder={tr('指出需要补充或重核的问题')}
                          rows={2}
                        />
                      </label>
                      <button disabled={busy || !feedback.trim()} onClick={() => void action(task, 'return')}>
                        {tr('退回并保留结果')}
                      </button>
                    </div>
                  )}
                  {confirm === 'accept' ? (
                    <Adoption
                      selection={task.correction}
                      output={task.output}
                      name={selectedMatter?.name}
                      branch={selectedMatter?.branches.find((b) => b.id === task.branchId)?.name}
                      role={task.roleName}
                      sources={task.sources ?? []}
                      busy={busy}
                      error={error}
                      back={() => setConfirm(null)}
                      accept={() => void action(task, 'accept')}
                    />
                  ) : (
                    confirm && (
                      <div className="ag-confirm" role="alert">
                        <strong>{tr('确认取消该任务？')}</strong>
                        <p>{tr('取消后不修改案卷。')}</p>
                        <button
                          disabled={busy}
                          className="ag-primary"
                          onClick={() => void action(task, confirm)}
                        >
                          {tr('确认取消')}
                        </button>
                        <button onClick={() => setConfirm(null)}>{tr('返回')}</button>
                      </div>
                    )
                  )}
                  {(task.status === 'queued' || task.status === 'returned') && (
                    <RunConnection
                      key={task.taskId + ':' + task.revision}
                      {...connections}
                      task={task}
                      matter={selectedMatter}
                      execute={execute}
                      disabled={busy}
                      onResult={async () => {
                        notify(tr('答复已交回，等待你复核。'))
                        await reload()
                      }}
                      onRecheck={reload}
                    />
                  )}
                  {(task.status === 'queued' || task.status === 'returned') && (
                    <div className="ag-model">
                      <strong>{tr('可选本机模型')}</strong>
                      <p>
                        {tr(
                          '只连接 127.0.0.1 上的 Ollama。请确认该服务可信，并关闭云端功能。读取模型列表不会发送案卷。',
                        )}
                      </p>
                      <button
                        disabled={busy}
                        onClick={() =>
                          void perform(async () => {
                            setModels(null)
                            setModel('')
                            setModelConfirm(null)
                            const result = await execute<{
                              models: string[]
                              digests: Record<string, string>
                            }>('agent.models', {})
                            setModels(result)
                          })
                        }
                      >
                        {tr('连接并查询本机模型')}
                      </button>
                      {models && (
                        <>
                          <label>
                            {tr('模型')}
                            <select
                              value={model}
                              disabled={busy}
                              onChange={(e) => {
                                setModel(e.target.value)
                                setModelConfirm(null)
                              }}
                            >
                              <option value="">
                                {models.models.length ? tr('选择模型') : tr('未发现可用的本地模型')}
                              </option>
                              {models.models.map((m) => (
                                <option key={m}>{m}</option>
                              ))}
                            </select>
                          </label>
                          <button
                            disabled={busy || !model}
                            onClick={() =>
                              void perform(async () => {
                                setModelConfirm(null)
                                const preview = await execute<{
                                  prompt: string
                                  sourceStamp: string
                                  system: string
                                }>('agent.preview', {
                                  id: task.id,
                                  taskId: task.taskId,
                                  revision: task.revision,
                                })
                                setModelConfirm({
                                  ...preview,
                                  taskId: task.taskId,
                                  revision: task.revision,
                                  model,
                                  digest: models.digests[model],
                                })
                              })
                            }
                          >
                            {tr('预览本次输入')}
                          </button>
                          {modelConfirm &&
                            task.taskId === modelConfirm.taskId &&
                            task.revision === modelConfirm.revision &&
                            modelConfirm.model === model &&
                            models.digests[model] === modelConfirm.digest && (
                              <div className="ag-confirm">
                                <h4>{tr('本次仅发送以下文字')}</h4>
                                <div className="ag-output">
                                  {modelConfirm.system}
                                  {'\n\n'}
                                  {modelConfirm.prompt}
                                </div>
                                <p>
                                  {tr('确认交给 {model} 处理一次？模型无权写入案卷或调用工具。', { model })}
                                </p>
                                <button
                                  className="ag-primary"
                                  disabled={busy}
                                  onClick={() =>
                                    void perform(async () => {
                                      const { sourceStamp, digest } = modelConfirm
                                      setModelConfirm(null)
                                      await execute<Task>('agent.generate', {
                                        id: task.id,
                                        taskId: task.taskId,
                                        revision: task.revision,
                                        model,
                                        modelDigest: digest,
                                        sourceStamp,
                                        confirm: true,
                                      })
                                      await reload()
                                      notify(tr('模型执行完成，请复核'), 'success')
                                    })
                                  }
                                >
                                  {tr('确认单次执行')}
                                </button>
                                <button disabled={busy} onClick={() => setModelConfirm(null)}>
                                  {tr('返回')}
                                </button>
                              </div>
                            )}
                        </>
                      )}
                    </div>
                  )}
                  {active &&
                    shownWorkspace === workspaceKey &&
                    selectedMatter?.writable &&
                    !selectedMatter.error && (
                      <TaskEvidence
                        key={JSON.stringify([
                          workspaceKey,
                          task.id,
                          task.taskId,
                          task.revision,
                          selectedMatter.revision,
                          signature,
                          evidenceEpoch,
                        ])}
                        binding={{
                          id: task.id,
                          taskId: task.taskId,
                          taskRevision: task.revision,
                          matterRevision: selectedMatter.revision,
                        }}
                        execute={execute}
                      />
                    )}
                  {events && (
                    <div className="ag-history">
                      <h4>{tr('任务历史')}</h4>
                      {runs?.map((v, i) => (
                        <details key={v.revision}>
                          <summary>
                            {tr('第 {n} 次 · {engine} · 案卷版本 {version}', {
                              n: runs.length - i,
                              engine: v.engine === 'local' ? tr('本地规则工具') : v.engine,
                              version: v.matterRevision,
                            })}
                          </summary>
                          <div className="ag-output">{v.output}</div>
                          {v.sources?.map((ref, j) => (
                            <p key={j}>
                              <button
                                onClick={() =>
                                  void perform(async () => {
                                    await execute('file.excerpt', {
                                      id: task.id,
                                      path: ref.path,
                                      version: ref.version,
                                      page: ref.page,
                                    })
                                    onOpen(task.id, task.branchId, 'read', ref)
                                  })
                                }
                              >
                                {ref.path} {ref.page ? tr('第 {page} 页', { page: ref.page }) : ''}
                              </button>{' '}
                              · {ref.version && <SourceVersion key={ref.version} value={ref.version} />}
                            </p>
                          ))}
                        </details>
                      ))}
                      {events.length ? (
                        events.map((event, i) => (
                          <p key={i}>
                            <time dateTime={event.at} title={event.at}>
                              {localTime(event.at)}
                            </time>{' '}
                            ·{' '}
                            {(
                              {
                                assign: tr('交办'),
                                run: tr('执行'),
                                accept: tr('采用'),
                                return: tr('退回'),
                                cancel: tr('取消'),
                                rebind: tr('本人更换依据'),
                              } as Record<string, string>
                            )[event.action] || event.action}{' '}
                            · {event.detail}
                          </p>
                        ))
                      ) : (
                        <p>{tr('暂无事件')}</p>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <p className="ag-muted">{tr('选择一项任务查看结果、来源和操作。')}</p>
              )}
            </div>
          </div>
        </main>
      </div>
    </section>
  )
}

function CorrectionRebind({
  task,
  execute,
  busy,
  perform,
  reload,
  notify,
}: {
  task: Task
  execute: Features['execute']
  busy: boolean
  perform: (fn: () => Promise<void>) => void
  reload: () => Promise<void>
  notify: Features['notify']
}) {
  const [path, setPath] = useState(task.reference?.path || '')
  const [page, setPage] = useState(String(task.reference?.page || ''))
  const [candidate, setCandidate] = useState<FileRef & { text: string; pages: number }>()
  return (
    <details>
      <summary>{tr('本人确认更换依据')}</summary>
      <div className="ag-rebind">
        <p>{tr('输入本案 PDF 的相对路径与物理页。更换只影响本次选段，旧结果留在历史中。')}</p>
        <label>
          {tr('依据路径')}{' '}
          <input
            value={path}
            disabled={busy}
            aria-label={tr('更正依据路径')}
            onChange={(e) => {
              setPath(e.target.value)
              setCandidate(undefined)
            }}
          />
        </label>
        <label>
          {tr('物理页')}{' '}
          <input
            type="number"
            min="1"
            value={page}
            disabled={busy}
            aria-label={tr('更正依据页码')}
            onChange={(e) => {
              setPage(e.target.value)
              setCandidate(undefined)
            }}
          />
        </label>
        <button
          disabled={busy || !path.trim() || !Number.isInteger(Number(page)) || Number(page) < 1}
          onClick={() =>
            perform(async () => {
              setCandidate(undefined)
              const file = await execute<{
                version: string
                text: string
                kind: string
                page: number
                pages: number
              }>('file.excerpt', {
                id: task.id,
                path: path.trim(),
                page: Number(page),
              })
              if (file.kind !== 'pdf' || file.page !== Number(page))
                throw Error(tr('请选择 PDF 原件的有效物理页'))
              setCandidate({
                path: path.trim(),
                page: Number(page),
                version: file.version,
                text: file.text,
                pages: file.pages,
              })
            })
          }
        >
          {tr('读取并核对版本')}
        </button>
        {candidate && (
          <div>
            <p>
              {tr('拟采用 {path} · 第 {page} / {pages} 页', {
                path: candidate.path,
                page: candidate.page ?? '—',
                pages: candidate.pages,
              })}{' '}
              {candidate.version && <SourceVersion value={candidate.version} />}
            </p>
            <blockquote className="ag-quote" tabIndex={0} aria-label={tr('依据原页文字')}>
              {candidate.text}
            </blockquote>
            <button
              disabled={busy}
              onClick={() =>
                perform(async () => {
                  setCandidate(undefined)
                  await execute('agent.correction.rebind', {
                    id: task.id,
                    taskId: task.taskId,
                    revision: task.revision,
                    reference: { path: candidate.path, version: candidate.version, page: candidate.page },
                    confirm: true,
                  })
                  setCandidate(undefined)
                  await reload()
                  notify(tr('已更换依据，请重新执行并复核'), 'success')
                })
              }
            >
              {tr('确认换依据')}
            </button>
          </div>
        )}
      </div>
    </details>
  )
}

function CorrectionProof({
  task,
  execute,
  busy,
  perform,
  reload,
  notify,
}: {
  task: Task
  execute: Features['execute']
  busy: boolean
  perform: (fn: () => Promise<void>) => void
  reload: () => Promise<void>
  notify: Features['notify']
}) {
  const [inspection, setInspection] = useState<EditProof>()
  const [priorConfirmed, setPriorConfirmed] = useState(false)
  const target = { id: task.id, taskId: task.taskId, revision: task.revision }
  const receipt = task.correctionReceipt
  const viewed = receipt || inspection
  const mustConfirmSource = !!viewed?.needsSourceConfirmation && !viewed?.recordId
  return (
    <section aria-label={tr('本段改稿核对')} className="ag-correction-proof">
      <b>{receipt ? tr('本人已登记改稿') : tr('建议已认可 · 尚未登记改稿')}</b>
      {viewed ? (
        <>
          {viewed.fileIdentityChanged && (
            <p className="sa-muted">
              {tr('原路径的文件标识已变化，另存或替换都可能造成这种变化。请核对案名和文稿身份。')}
            </p>
          )}
          {viewed.needsSourceConfirmation && (
            <div className="ag-source-change">
              <strong>
                {viewed.recordId ? tr('本次仅按原决定登记') : tr('认可建议后，原依据已换版或不可读')}
              </strong>
              <p>
                {tr('原依据为 {path} 第 {page} 页', {
                  path: viewed.sources[0].path,
                  page: viewed.sources[0].page || '',
                })}{' '}
                {viewed.sources[0].version && <SourceVersion value={viewed.sources[0].version} />}
              </p>
              <p>
                {viewed.observedSourceVersion ? (
                  <>
                    {tr('核对时原路径的版本为')} <SourceVersion value={viewed.observedSourceVersion} />
                  </>
                ) : (
                  tr('核对时原路径无法读取')
                )}
                {tr('。本次不引用新版，不代表已复核新版。')}
              </p>
              {mustConfirmSource && (
                <label>
                  <input
                    type="checkbox"
                    checked={priorConfirmed}
                    disabled={busy}
                    onChange={(event) => setPriorConfirmed(event.target.checked)}
                  />
                  {tr('我已核对原决定与旧版本，仅按原决定登记这次改稿')}
                </label>
              )}
            </div>
          )}
          <div>
            {tr('改后选段')} {viewed.after.version && <SourceVersion value={viewed.after.version} />}
          </div>
          <blockquote className="ag-quote">{viewed.after.quote}</blockquote>
          {receipt ? (
            <small>{tr('记录编号 {id}', { id: receipt.recordId ?? '—' })}</small>
          ) : (
            <div className="ag-actions">
              <button disabled={busy} onClick={() => setInspection(undefined)}>
                {tr('返回')}
              </button>
              <button
                className="ag-primary"
                disabled={busy || (mustConfirmSource && !priorConfirmed)}
                onClick={() =>
                  perform(async () => {
                    setInspection(undefined)
                    setPriorConfirmed(false)
                    await execute('agent.correction.record', {
                      ...target,
                      stamp: viewed.stamp,
                      confirm: true,
                      ...(mustConfirmSource && priorConfirmed ? { acknowledgePriorSource: true } : {}),
                    })
                    await reload()
                    notify(tr('本人已核定这处改稿，前后文字和依据已登记到原案'), 'success')
                  })
                }
              >
                {viewed.recordId ? tr('按原回执补齐状态') : tr('确认登记改稿')}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <p>
            {tr(
              '定位原稿选段，在原文件中只修改这一处并保存。再回来核对两版文字，确认后记入原案。不会替你修改文书。',
            )}
          </p>
          <button
            disabled={busy}
            onClick={() =>
              perform(async () => {
                setPriorConfirmed(false)
                setInspection(await execute<EditProof>('agent.correction.inspect', target))
              })
            }
          >
            {tr('核对已保存的改稿')}
          </button>
        </>
      )}
    </section>
  )
}
