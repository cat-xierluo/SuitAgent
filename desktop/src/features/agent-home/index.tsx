import { roleLabel } from '../../i18n/roles'
import { t as tr, locale } from '../../i18n'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DotMark, HomeArt } from '../appearance'
import Desktop from './Desktop'
import SkillPicker from './SkillPicker'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { open as pick } from '@tauri-apps/plugin-dialog'
import {
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  PanelsTopLeft,
  Terminal,
  FileText,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  History,
  Layers3,
  MessageSquarePlus,
  Paperclip,
  Search,
  Sparkles,
  Table2,
  UserRound,
  X,
} from '../../icons'
import type { Features, FileRef, Matter } from '../../types'
import type { Task, Role } from '../agents'
import { RunConnection } from '../connections/RunConnection'
import { ready, type ConnectionOptions } from '../connections/types'
import {
  connectionLabel,
  connectionLabelConflict,
  connectionSnapshot,
  snapshotLabel,
  type ConnectionSnapshot,
} from '../connections/displayLabel'
import { useWorkspaceScope } from '../connections/WorkspaceScope'
import { notIssued, ScopedCallError } from '../connections/scopedInvoke'
import { TaskOutput } from '../agents/TaskOutput'
import { dayKey, errorText, makeId, title, type Action, type Snapshot } from '../../model'
import {
  branchFor,
  canWork,
  defaultJob,
  readIntent,
  isLookup,
  matches,
  mentioned,
  readable,
  sizeOf,
  type Intake,
  type Job,
  type Mode,
  type Source,
} from './intent'
import {
  matchesAssignment,
  sourceSignature,
  startWork,
  unique,
  type PendingAssignment,
  type RequestBook,
  type Result,
} from './dispatch'
import './home.css'

type Props = Features & {
  connections: ConnectionOptions
  onDraftChange?: (dirty: boolean) => void
  refreshIfCurrent?: (current: () => boolean) => Promise<void>
  homeMemory?: HomeMemory
  picked?: { id: string; revision?: number }
  rolesRevision: number
  data: Snapshot
  active: boolean
  actions: Action[]
  onCases: () => void
  onCalendar: () => void
  onAttention: (id: string, branch: string) => void
  onToday: () => void
  onDemo: () => void
  onConnect: () => void
  onTasks: (target?: { id: string; branchId: string; taskId: string }) => void
  onOpen: (id: string, bid?: string) => void
  onPeek: (id: string) => void
  onFiles: (id: string, ref?: FileRef, bid?: string) => void
  onProject: () => void
  onLibrary: () => void
}
type Turn = {
  key: string
  prompt: string
  answer: string | (() => string)
  matterId?: string
  branchId?: string
  result?: Result
  route?: 'today' | 'calendar' | 'cases' | 'projects' | 'tasks'
  taskLinks?: { id: string; taskId: string; branchId: string; label: () => string }[]
  caseIds?: string[]
  mode?: Mode
  connectionId?: string
  connectionRevision?: number
  connectionScope?: object
}
type HomeDraft = {
  prompt: string
  id: string
  branch: string
  draft: ReturnType<typeof newInfo>
  newCase: boolean
  mode: Mode
  connectionId: string
  connectionDisplay?: { id: string; snapshot: ConnectionSnapshot }
  job: Job | ''
  sources: Source[]
  page: number
  parent?: Task
}
export type HomeMemory = {
  drafts: Map<string, HomeDraft>
  turns: Map<string, Turn[]>
  requests: Map<string, RequestBook>
  assignments: Map<string, Map<string, PendingAssignment>>
}
const labels: Record<Job, string> = { manager: '案管', research: '研究', writer: '文书' }
const modes: Record<Mode, string> = {
  run: '直接开工',
  queue: '仅安排任务',
  model: '本机模型',
  external: '外部接入',
}
const newInfo = () => ({ name: '', client: '', kind: '诉讼', branchName: '接谈与分析' })
const noTarget = '请选择已有案卷，或给新业务建档。'
const pretty = (t: Task) =>
  t.roleName +
  ' · ' +
  (t.engine.startsWith('ollama/')
    ? tr('本机模型')
    : t.status === 'queued'
      ? tr('待执行')
      : t.engine === 'local'
        ? tr('内置工具')
        : t.engine)
const navLabels = {
  cases: '查看案件总表',
  today: '打开今日工作',
  calendar: '打开工作日历',
  projects: '打开专项管理台',
  tasks: '查看助理任务',
}
export default function AgentHome(props: Props) {
  const scope = useWorkspaceScope()
  const scopeKey = scope?.key ?? 'standalone'
  const [localMemory] = useState<HomeMemory>(() => ({
    drafts: new Map(),
    turns: new Map(),
    requests: new Map(),
    assignments: new Map(),
  }))
  const homeMemory = props.homeMemory ?? localMemory
  const refreshIfCurrent =
    props.refreshIfCurrent ??
    (async (current: () => boolean) => {
      if (current()) await props.refresh()
    })
  const initial = homeMemory.drafts.get(scopeKey)
  const { active, actions, data, execute, notify, onOpen, onPeek, onTasks, onProject, onFiles } = props
  const [arranging, arrange] = useState(false)
  useEffect(() => {
    if (!active) arrange(false)
  }, [active])
  const matters = data.matters
  const [prompt, setPrompt] = useState(initial?.prompt ?? '')
  const promptRef = useRef(prompt)
  promptRef.current = prompt
  const [id, setId] = useState(initial?.id ?? '')
  const [branch, setBranch] = useState(initial?.branch ?? '')
  const [draft, setDraft] = useState(initial?.draft ?? newInfo)
  const [newCase, creating] = useState(initial?.newCase ?? false)
  const [query, search] = useState('')
  const [chooser, show] = useState(false)
  const [mode, setMode] = useState<Mode>(initial?.mode ?? 'run')
  const [connectionId, chooseConnection] = useState(initial?.connectionId ?? '')
  const [shownWorkspace, setShownWorkspace] = useState(scopeKey)
  const selectionScope = useRef(scope?.identity)
  const [selectionRevision, setSelectionRevision] = useState<number>()
  const selectionDisplay = useRef(initial?.connectionDisplay)
  const profiles = props.connections.profiles
  const profileRead = props.connections.profileRead
  const listUsable = profileRead === undefined || profileRead === 'ready'
  const sameWorkspace = selectionScope.current === scope?.identity
  const listedProfile = sameWorkspace ? profiles.find((p) => p.id === connectionId) : undefined
  const connection =
    listUsable && (!scope || listedProfile?.revision === selectionRevision) ? listedProfile : undefined
  if (connection)
    selectionDisplay.current = { id: connection.id, snapshot: connectionSnapshot(connection, profiles) }
  const previousDisplay =
    shownWorkspace === scopeKey && selectionDisplay.current?.id === connectionId
      ? selectionDisplay.current.snapshot
      : undefined
  const removed = !!previousDisplay && sameWorkspace && profileRead === 'ready' && !listedProfile
  const display = removed ? { ...previousDisplay, name: '' } : previousDisplay
  const displayLabel = display ? snapshotLabel(display) : tr('接入已变更')
  const conflicts = !!connection && connectionLabelConflict(connection, profiles)
  useEffect(() => {
    if (
      scope &&
      sameWorkspace &&
      previousDisplay &&
      (profileRead === 'failed' || (listUsable && !connection))
    )
      setSelectionRevision(undefined)
  }, [scope, sameWorkspace, previousDisplay, profileRead, listUsable, connection])
  useEffect(() => {
    if (!props.picked) return
    const picked = profiles.find((p) => p.id === props.picked?.id)
    if (picked && connectionLabelConflict(picked, profiles)) {
      warn(tr('接入标记冲突，请先核对设置。'))
      return
    }
    selectionScope.current = scope?.identity
    setSelectionRevision(props.picked.revision)
    chooseConnection(props.picked.id)
    setMode('external')
    warn('')
  }, [props.picked])
  const [job, setJob] = useState<Job | ''>(initial?.job ?? '')
  const [sources, attach] = useState<Source[]>(initial?.sources ?? [])
  const [page, setPage] = useState(initial?.page ?? 1)
  const [error, warn] = useState('')
  const [dragging, glow] = useState(false)
  const [dropReady, setDropReady] = useState(false)
  const [working, progress] = useState('')
  const hasDraft =
    !!prompt.trim() ||
    sources.length > 0 ||
    !!draft.name.trim() ||
    !!draft.client.trim() ||
    draft.branchName !== '接谈与分析' ||
    !!working
  const savedDrafts = useRef(homeMemory.drafts)
  const [restoreReview, setRestoreReview] = useState(
    !!initial && !!(initial.prompt || initial.sources.length || initial.draft.name || initial.draft.client),
  )
  useEffect(() => {
    props.onDraftChange?.(hasDraft)
  }, [hasDraft, props.onDraftChange])
  const [turnsByWorkspace, setTurnsByWorkspace] = useState<Record<string, Turn[]>>(() =>
    Object.fromEntries(homeMemory.turns),
  )
  const turns = turnsByWorkspace[scopeKey] ?? []
  const setTurns = (update: Turn[] | ((turns: Turn[]) => Turn[])) =>
    setTurnsByWorkspace((all) => {
      const next = typeof update === 'function' ? update(all[scopeKey] ?? []) : update
      homeMemory.turns.set(scopeKey, next)
      return { ...all, [scopeKey]: next }
    })
  const [parent, follow] = useState<Task | undefined>(initial?.parent)
  const [roles, setRoles] = useState<Role[]>([])
  const box = useRef<HTMLTextAreaElement>(null)
  const latest = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const busy = useRef(false)
  const operation = useRef<object | undefined>(undefined)
  const [, setPendingVersion] = useState(0)
  const pendingAssignments = homeMemory.assignments
  if (!pendingAssignments.has(scopeKey)) pendingAssignments.set(scopeKey, new Map())
  const assignmentBook = pendingAssignments.get(scopeKey)!
  const requestBooks = useRef(homeMemory.requests)
  if (!requestBooks.current.has(scopeKey)) requestBooks.current.set(scopeKey, new Map())
  const requests = useRef<RequestBook>(requestBooks.current.get(scopeKey)!)
  requests.current = requestBooks.current.get(scopeKey)!
  function beginOperation() {
    const token = {}
    const owner = scope
    operation.current = token
    busy.current = true
    const current = () => operation.current === token && (!owner || owner.isCurrent())
    return {
      current,
      finish: () => {
        if (current()) {
          operation.current = undefined
          busy.current = false
          progress('')
        }
      },
    }
  }
  if (shownWorkspace === scopeKey)
    savedDrafts.current.set(scopeKey, {
      prompt,
      id,
      branch,
      draft,
      newCase,
      mode,
      connectionId,
      connectionDisplay: selectionDisplay.current,
      job,
      sources,
      page,
      parent,
    })
  useLayoutEffect(() => {
    if (shownWorkspace === scopeKey) return
    operation.current = undefined
    busy.current = false
    savedDrafts.current.set(shownWorkspace, {
      prompt,
      id,
      branch,
      draft,
      newCase,
      mode,
      connectionId,
      connectionDisplay: selectionDisplay.current,
      job,
      sources,
      page,
      parent,
    })
    const saved = savedDrafts.current.get(scopeKey)
    setPrompt(saved?.prompt ?? '')
    setId(saved?.id ?? '')
    setBranch(saved?.branch ?? '')
    setDraft(saved?.draft ?? newInfo())
    creating(saved?.newCase ?? false)
    setMode(saved?.mode ?? 'run')
    chooseConnection(saved?.connectionId ?? '')
    selectionDisplay.current = saved?.connectionDisplay
    selectionScope.current = undefined
    setSelectionRevision(undefined)
    setJob(saved?.job ?? '')
    attach(saved?.sources ?? [])
    setPage(saved?.page ?? 1)
    follow(saved?.parent)
    warn('')
    show(false)
    progress('')
    setRestoreReview(
      !!saved && !!(saved.prompt || saved.sources.length || saved.draft.name || saved.draft.client),
    )
    setShownWorkspace(scopeKey)
  }, [scopeKey, shownWorkspace])
  const isActive = useRef(active)
  isActive.current = active
  const current = matters.find((m) => m.id === id)
  const chooseJob = job || defaultJob(prompt, !!sources.length)
  const effectivePrompt = () =>
    prompt.trim() || (sources.length ? tr('请整理这批材料，列出事实和需要核对的事项。') : '')
  const sameDraft = (item: PendingAssignment) =>
    id === item.matterId &&
    branch === item.branchId &&
    effectivePrompt() === item.prompt &&
    chooseJob === item.roleId &&
    sourceSignature(sources, page, parent?.taskId) === item.sourceSignature
  const chosen = roleLabel(
    roles.find((r) => r.roleId === chooseJob),
    chooseJob,
  )
  const havePdf = sources.some((s) => /\.pdf$/i.test(s.name))
  const valid = !!current && canWork(current)
  const hot = actions.filter((a) => a.priority < 5)
  const suggestions = useMemo(
    () =>
      [...matters]
        .filter((m) => matches(m, query))
        .sort((a, b) => Number(canWork(b)) - Number(canWork(a)) || b.updatedAt.localeCompare(a.updatedAt)),
    [matters, query],
  )
  const mention = useMemo(() => mentioned(matters, prompt), [matters, prompt])
  const selected = !!current || newCase
  const enter = () => {
    const owner = scope
    requestAnimationFrame(() => {
      if (!owner || owner.isCurrent()) box.current?.focus({ preventScroll: true })
    })
  }
  const reveal = () => {
    const owner = scope
    requestAnimationFrame(() => {
      if (!owner || owner.isCurrent()) latest.current?.scrollIntoView({ block: 'nearest' })
    })
  }
  const routes = {
    cases: props.onCases,
    today: props.onToday,
    calendar: props.onCalendar,
    projects: onProject,
    tasks: () => onTasks(),
  }
  function tell(turn: Omit<Turn, 'key'>) {
    setTurns((v) => [...v, { key: makeId(), ...turn }])
    setPrompt('')
    warn('')
    show(false)
    reveal()
  }
  function select(m: Matter, next?: string) {
    if (busy.current) return
    creating(false)
    show(false)
    setId(m.id)
    setBranch(next ?? branchFor(m, prompt))
    follow(undefined)
    search('')
    warn('')
    enter()
  }
  function clearCase() {
    setId('')
    setBranch('')
    creating(false)
    follow(undefined)
    show(false)
    search('')
  }
  function reset() {
    if (busy.current) return
    clearCase()
    setTurns([])
    setMode('run')
    setPrompt('')
    attach([])
    setJob('')
    warn('')
    setPage(1)
    setDraft(newInfo())
    if (!assignmentBook.size) requests.current.clear()
    enter()
  }
  function composeNew() {
    if (busy.current) return
    clearCase()
    creating(true)
    warn('')
    const name =
      sources[0]?.name.replace(/\.[^.]+$/, '') ||
      prompt.match(/(?:新建|建档|新案)[\s：:「“]*(.{2,30}?)(?:[。，,”」]|$)/)?.[1] ||
      ''
    setDraft((d) => ({ ...d, name: d.name || name }))
  }
  useEffect(() => {
    if (!active) {
      glow(false)
      return
    }
    let live = true
    void (scope?.execute ?? execute)<{ roles: Role[] }>('agent.roles', {})
      .then((data) => {
        if (live && (!scope || scope.isCurrent())) setRoles(data.roles)
      })
      .catch(() => {})
    if (!turns.length) enter()
    return () => {
      live = false
    }
  }, [active, execute, scope?.execute, props.rolesRevision])
  useEffect(() => {
    if (active && turns.length) reveal()
  }, [active, turns.length])
  useEffect(() => {
    const input = box.current
    if (input && active) {
      input.style.height = 'auto'
      input.style.height = Math.min(Math.max(input.scrollHeight, 72), 176) + 'px'
    }
  }, [prompt, active])
  async function receive(paths: string[]) {
    if (busy.current || !isActive.current || !paths.length) return
    if (sources.length + paths.length > 100) {
      warn(tr('一次最多接收 100 份文件，请分批添加。'))
      return
    }
    const op = beginOperation()
    progress(tr('核对文件名与版本'))
    warn('')
    try {
      const r = await (scope?.execute ?? execute)<Intake>('file.intake', { sources: paths })
      if (!op.current()) return
      const all = [...sources]
      const issues = r.rejected.map((e) => e.name + ' · ' + e.reason)
      for (const item of r.items) {
        const same = all.find((x) => x.name.toLocaleLowerCase() === item.name.toLocaleLowerCase())
        if (same) {
          issues.push(
            tr(same.version === item.version ? '{name} 已添加' : '{name} 同名内容不同，请更名后重试', {
              name: item.name,
            }),
          )
          continue
        }
        if (all.reduce((a, x) => a + x.size, 0) + item.size > 512 * 1024 * 1024) {
          issues.push(tr('已超出 512 MiB 收件量，请分批添加'))
          break
        }
        all.push(item)
      }
      attach(all)
      if (issues.length) warn(issues.join('　'))
      if (all.length && !selected) show(true)
      if (all.length && newCase && !draft.name)
        setDraft((d) => ({ ...d, name: all[0].name.replace(/\.[^.]+$/, '') }))
      enter()
    } catch (e) {
      if (op.current()) warn(errorText(e))
    } finally {
      op.finish()
    }
  }
  const handleDrop = useRef(receive)
  handleDrop.current = receive
  useEffect(() => {
    // Keep the bridge across page switches. An event during re-registration would be lost.
    let stopped = false,
      off: (() => void) | undefined
    const register = async () => {
      try {
        const release = await getCurrentWebview().onDragDropEvent(({ payload }) => {
          if (stopped || !isActive.current || busy.current || document.querySelector('dialog[open]')) return
          if (payload.type === 'enter' || payload.type === 'over') glow(true)
          else {
            glow(false)
            if (payload.type === 'drop') void handleDrop.current(payload.paths)
          }
        })
        if (stopped) release()
        else {
          off = release
          setDropReady(true)
        }
      } catch {
        /* In a browser preview only the native file picker bridge may be present. */
      }
    }
    void register()
    const clear = () => glow(false)
    window.addEventListener('blur', clear)
    return () => {
      stopped = true
      off?.()
      window.removeEventListener('blur', clear)
    }
  }, [])
  async function chooseFiles() {
    if (busy.current) return
    const op = beginOperation()
    try {
      const paths = await pick({ multiple: true, title: tr('选择要交办的材料') })
      if (!op.current()) return
      op.finish()
      if (paths?.length) await receive(paths)
    } catch (e) {
      if (op.current()) warn(errorText(e))
    } finally {
      op.finish()
    }
  }
  async function checkOriginal(item: PendingAssignment) {
    if (busy.current || (scope && !scope.isCurrent())) return
    const op = beginOperation()
    progress(tr('核对原登记'))
    const owner = assignmentBook
    const stillOwned = () => op.current() && owner.get(item.requestId) === item
    try {
      if (item.kind === 'import') return
      const scoped = scope?.execute ?? execute
      let target: string | undefined
      if (item.kind === 'creation') {
        const receipt = await scoped<{ op: string; requestId: string; id: string }>('receipt.get', {
          requestId: item.requestId,
        })
        if (receipt.op === 'matter.create' && receipt.requestId === item.requestId) target = receipt.id
      } else {
        const result = await scoped<{ tasks: Task[] }>('agent.list', { id: item.matterId })
        if (!stillOwned()) return
        const sameRequest = result.tasks.find((task) => task.requestId === item.requestId)
        const found = result.tasks.find((task) => matchesAssignment(task, item))
        target =
          item.kind === 'assignment'
            ? sameRequest?.taskId
            : item.kind === 'run' && found?.status === 'queued'
              ? undefined
              : found?.taskId
      }
      if (!stillOwned()) return
      owner.set(item.requestId, {
        ...item,
        stage: target
          ? item.kind === 'assignment'
            ? 'existing'
            : 'found'
          : item.stage === 'not-issued'
            ? 'not-issued'
            : 'not-found',
        ...(item.kind === 'creation' ? { matterId: target ?? '' } : { taskId: target ?? item.taskId }),
      })
      setPendingVersion((v) => v + 1)
    } catch {
      if (stillOwned()) {
        owner.set(item.requestId, { ...item, stage: 'not-found' })
        setPendingVersion((v) => v + 1)
      }
    } finally {
      op.finish()
    }
  }
  async function clearChecked(item: PendingAssignment) {
    if (busy.current || (scope && !scope.isCurrent())) return
    if (assignmentBook.get(item.requestId) !== item) return
    if (item.stage === 'found') return
    if (item.kind === 'assignment') {
      const receipt = [...requests.current.values()].find((value) => value.id === item.requestId)
      const matter = matters.find((value) => value.id === item.matterId)
      if (
        item.stage !== 'not-issued' ||
        !receipt ||
        receipt.rebindApproved ||
        !matter ||
        matter.revision !== receipt.revision ||
        !sameDraft(item)
      )
        return
    }
    assignmentBook.delete(item.requestId)
    setPendingVersion((v) => v + 1)
  }
  function hint(s: string, role: Job | '') {
    setPrompt(s)
    setJob(role)
    warn('')
    enter()
  }
  function lookup(q: string, hits: Matter[]) {
    if (hits.length === 1 && canWork(hits[0]) && !current && !newCase && !sources.length && !parent)
      select(hits[0])
    const answer = () => {
      let value = tr('找到 {n} 个案件或事项，可以快看进度、进入全案，或选择一宗继续交办。', {
        n: hits.length,
      })
      if (hits.length === 1) {
        const m = hits[0]
        const lines = m.branches.filter((b) => !b.done)
        value = m.error
          ? tr('原卷目前需要核对，请打开案件检查。')
          : m.name +
            ' · ' +
            (m.status === 'archived'
              ? tr('已归档')
              : m.status === 'watching'
                ? tr('继续关注')
                : tr('办理中')) +
            '\n' +
            (lines.length
              ? lines
                  .map((b) =>
                    [
                      b.name,
                      b.stage || tr('阶段待补'),
                      b.blocker ? tr('卡点') + ' · ' + b.blocker : '',
                      b.due ? tr('期限') + ' · ' + b.due : '',
                      b.next ? tr('下一步') + ' · ' + b.next : '',
                    ]
                      .filter(Boolean)
                      .join('  /  '),
                  )
                  .join('\n')
              : tr('没有进行中的程序。'))
      }
      return value
    }
    tell({
      prompt: q,
      answer,
      caseIds: hits.slice(0, 8).map((m) => m.id),
      route: hits.length > 8 ? 'cases' : undefined,
    })
  }
  async function send() {
    if (shownWorkspace !== scopeKey || restoreReview) {
      warn(tr('请先恢复并核对原工作区的草稿。'))
      return
    }
    if (busy.current) return
    const q = effectivePrompt()
    if (!q) {
      warn(tr('先写下要办的事，或拖入一份材料。'))
      enter()
      return
    }
    const approved = [...requests.current.values()].flatMap((receipt) =>
      receipt.rebindApproved ? [receipt.rebindApproved] : [],
    )
    const foundForDraft = [...assignmentBook.values()].filter(
      (item) =>
        item.kind === 'assignment' &&
        item.stage === 'found' &&
        item.matterId === id &&
        item.branchId === branch &&
        item.roleId === chooseJob &&
        item.prompt === q &&
        item.sourceSignature === sourceSignature(sources, page, parent?.taskId),
    )
    const matchesRebindApproval = approved.some(
      (value) =>
        value.matterId === id &&
        value.branchId === branch &&
        value.roleId === chooseJob &&
        value.prompt === q &&
        value.sourceSignature === sourceSignature(sources, page, parent?.taskId),
    )
    const matchesApproval =
      matchesRebindApproval ||
      (foundForDraft.length > 0 && foundForDraft.every((item) => item.continuationApproved))
    if (approved.length && !matchesRebindApproval) {
      warn(tr('请保留已核对的原案、程序和材料后再重提。'))
      return
    }
    if (
      [...assignmentBook.values()].some(
        (item) =>
          (item.kind === 'creation' && newCase) ||
          (item.kind === 'import' && item.matterId === id && sources.length > 0) ||
          (item.prompt === q &&
            !newCase &&
            item.matterId === id &&
            !(matchesApproval && item.kind === 'assignment' && item.stage === 'found')),
      )
    ) {
      warn(tr('原登记仍待核对，请先查询原请求，系统不会重复登记。'))
      return
    }
    warn('')
    const intent = readIntent(q)
    if (intent === 'clarify' || (intent && newCase)) {
      warn(tr('请选择要查询的案件，或直接说明要交办的工作。尚未收件或派工。'))
      return
    }
    if (intent === 'case') {
      const hits = mention.length ? mention : current ? [current] : []
      if (hits.length) lookup(q, hits)
      else {
        show(true)
        search('')
        warn(tr('请选择要查询的案件，或直接说明要交办的工作。尚未收件或派工。'))
      }
      return
    }
    if (
      !newCase &&
      (intent === 'tasks' ||
        /^(?:看看|查一下|打开|查看)?(?:我的|所有|全部)?(?:助理任务|已交办|待复核任务|待我复核)[？?呢]?$/.test(
          q,
        ) ||
        (/(?:助理|任务|交办|之前安排|上次安排|已安排).*(?:到哪|做到哪|进度|进展|做完|完成了|交回了|情况|有哪些|哪些|待复核)/.test(
          q,
        ) &&
          isLookup(q)))
    ) {
      const all = !mention.length && /我的|所有|全部|my |all |私の|すべての|全ての/i.test(q)
      const cases = mention.length ? mention : !all && current ? [current] : []
      const tasks = (data.agentInbox || []).filter(
        (item) =>
          (!cases.length || cases.some((m) => m.id === item.id)) &&
          (!/待我?复核|reviews?|レビュー待ち/i.test(q) || item.status === 'review'),
      )
      const scope = () =>
        cases.length === 1 ? cases[0].name : cases.length ? tr('相关案件') : tr('当前工作区')
      tell({
        prompt: q,
        answer: () =>
          data.agentProblem
            ? tr('读取任务异常，请先核对助理任务页。')
            : tasks.length
              ? tr('{scope} · 还有 {n} 项助理任务待处理。', { scope: scope(), n: tasks.length }) +
                (tasks.length > 5 ? tr('先列出最近 5 项。') : '')
              : tr('{scope} · 没有符合条件的待处理任务。已采用或取消的任务可以查历史。', { scope: scope() }),
        route: 'tasks',
        taskLinks: tasks.slice(0, 5).map(({ id, branchId, taskId, status, roleName, prompt }) => ({
          id,
          branchId,
          taskId,
          label: () =>
            [
              status === 'review' ? tr('待我复核') : status === 'returned' ? tr('已退回') : tr('待执行'),
              matters.find((m) => m.id === id)?.name,
              roleName,
              prompt.slice(0, 40),
            ].join(' · '),
        })),
      })
      return
    }
    if (
      !newCase &&
      !intent &&
      isLookup(q) &&
      (mention.length > 0 ||
        !/今天.{0,8}(安排|开庭|庭审|排期)|今日安排|日程|日历|专项管理|专项台|批量案件|银行清册|多维表格/.test(
          q,
        )) &&
      (mention.length || current) &&
      !/所有案|全部案|哪些案|案件总表|我的案件|我的待办|今日工作|我的日程|我的日历/.test(q)
    ) {
      const hits = mention.length ? mention : current ? [current] : []
      lookup(q, hits)
      if (hits.length === 1 && /打开|进入/.test(q)) onOpen(hits[0].id)
      return
    }
    if (
      !newCase &&
      (!!intent ||
        (!sources.length && !job && (mode === 'run' || mode === 'external')) ||
        isLookup(q) ||
        (!mention.length &&
          /^(?:今天|今日|我的)(?:有什么|有哪些)?(?:日程|日历|安排|待办|工作)[？?吗呢]?$/.test(q)))
    ) {
      if (intent === 'projects' || /专项管理|专项台|批量案件|银行清册|多维表格/.test(q)) {
        tell({
          prompt: q,
          answer: () =>
            tr('专项管理台可以从客户、案件类型或清册开始。你可以定义字段和办理节点，再为缺卷行关联原案。'),
          route: 'projects',
        })
        return
      }
      if (
        intent === 'calendar' ||
        (/^(?:看看|请查|查看|帮我看下|查一下|今天)?(?:我的)?(?:日程|日历|庭期|今日安排)|今天.{0,8}(安排|开庭|庭审|排期)/.test(
          q,
        ) &&
          !mention.length)
      ) {
        const rows = data.events.filter((e) => e.start.slice(0, 10) === dayKey(new Date()))
        tell({
          prompt: q,
          answer: () =>
            data.calendarError
              ? tr('工作日历读取异常，完整安排需核对。')
              : rows.length
                ? tr('今日日程') + '\n' + rows.map((e) => e.start.slice(11, 16) + '　' + e.title).join('\n')
                : tr('今天没有单独登记的日程。案卷里的到期和回看请在今日工作核对。'),
          route: 'calendar',
        })
        return
      }
      if (
        intent === 'today' ||
        (!mention.length &&
          /今日工作|我的待办|今天.*(?:办|跟进|注意)|哪些案.*(?:到期|逾期)|所有.*期限/.test(q))
      ) {
        tell({
          prompt: q,
          answer: () =>
            hot.length
              ? tr('优先关注 {n} 条进展。', { n: hot.length }) +
                '\n' +
                hot
                  .slice(0, 5)
                  .map(
                    (a) =>
                      a.m.name +
                      ' · ' +
                      (a.b?.name || '') +
                      ' ' +
                      a.reasons.map((reason) => tr(reason)).join(locale() === 'en-US' ? ', ' : '、'),
                  )
                  .join('\n')
              : tr('当前没有标记为紧急或需要回看的程序。'),
          route: 'today',
        })
        return
      }
      if (intent === 'cases' || (!mention.length && /哪些案|所有案|全部案|案件总表|我的案件/.test(q))) {
        if (matters.length) lookup(q, matters)
        else
          tell({
            prompt: q,
            answer: () => tr('当前工作区还没有案件。可以选择已有案卷，或直接为来件建档。'),
            route: 'cases',
          })
        return
      }
    }
    if (!newCase && (/[?？]$/.test(q) || (isLookup(q) && !current && !mention.length))) {
      warn(tr('请选择要查询的案件，或直接说明要交办的工作。尚未收件或派工。'))
      return
    }
    if (!selected) {
      if (/新建|建档|新案/.test(q) && !mention.length) {
        composeNew()
        return
      }
      if (mention.length === 1 && canWork(mention[0])) {
        select(mention[0])
        warn(tr('已找到对应案件，请核对办理范围再开工。'))
      } else {
        show(true)
        search('')
        warn(mention.length ? tr('找到多个可能的对象，请选择要办理的案件。') : tr(noTarget))
      }
      return
    }
    if (!newCase && current && mention.some((m) => m.id !== current.id)) {
      show(true)
      search('')
      warn(tr('这句话提到了其他案件。请切换办理对象，或核对后调整交办内容。尚未收件或派工。'))
      return
    }
    if (mode === 'external' && conflicts) {
      warn(tr('接入标记冲突，请先核对设置。'))
      return
    }
    if (
      mode === 'external' &&
      (!ready(connection) ||
        (scope && connection?.kind === 'harness' && scope.status(connection) !== 'matched'))
    ) {
      warn(tr('本次选用的接入还未就绪。请检查模型与密钥，或换用内置工具。'))
      return
    }
    if (prompt.trim().length > 2000) {
      warn(tr('一次目标请控制在 2000 字内。'))
      return
    }
    if (!newCase && (!valid || !current)) {
      warn(tr('请先核对原案状态，或选择仍在办理的案件。'))
      return
    }
    if (!newCase && !current?.branches.some((b) => b.id === branch && !b.done)) {
      warn(tr('同一案件可以同时办理多条程序，请选择这次要推进的一条。'))
      return
    }
    if (newCase && (!draft.name.trim() || !draft.branchName.trim())) {
      warn(tr('请填写案件名称和第一条程序。'))
      return
    }
    if (havePdf && (!Number.isSafeInteger(page) || page <= 0)) {
      warn(tr('请填写有效的 PDF 页码。'))
      return
    }
    const executionScope = scope
    if (executionScope && !executionScope.isCurrent()) return
    const op = beginOperation()
    const ownerBook = requests.current
    const ownerAssignments = assignmentBook
    const ownedAttempts = new Map<string, string>()
    const markPending = (item: PendingAssignment) => {
      const prior = ownerAssignments.get(item.requestId)
      if (!op.current() && prior?.attemptId !== item.attemptId) return
      ownerAssignments.set(item.requestId, item)
      ownedAttempts.set(item.requestId, item.attemptId)
      if (op.current()) setPendingVersion((v) => v + 1)
    }
    const markResolved = (requestId: string, attemptId: string) => {
      if (ownerAssignments.get(requestId)?.attemptId !== attemptId) return
      ownerAssignments.delete(requestId)
      if (op.current()) setPendingVersion((v) => v + 1)
    }
    let m = current
    let bid = branch
    let createdReceipt: { id: string; key: string; attemptId: string } | undefined
    progress(tr('正在核对办理对象'))
    try {
      if (newCase) {
        const fields = {
          ...draft,
          name: draft.name.trim(),
          branchName: draft.branchName.trim(),
          client: draft.client.trim(),
        }
        const localExecute = scope?.execute ?? execute
        if (!localExecute) throw Error(tr('工作区待核，请前往设置检查。'))
        const createId = unique(ownerBook, fields)
        const pendingCreate: PendingAssignment = {
          requestId: createId,
          attemptId: makeId(),
          matterId: '',
          branchId: '',
          roleId: chooseJob,
          prompt: q,
          kind: 'creation',
          stage: 'unknown',
        }
        markPending(pendingCreate)
        try {
          m = await localExecute<Matter>('matter.create', { ...fields, requestId: createId })
        } catch (error) {
          if (notIssued(error)) markPending({ ...pendingCreate, stage: 'not-issued' })
          throw error
        }
        if (!op.current()) return
        markPending({ ...pendingCreate, stage: 'found', matterId: m.id })
        createdReceipt = { id: createId, key: JSON.stringify(fields), attemptId: pendingCreate.attemptId }
        bid = m.branches[0].id
        setId(m.id)
        setBranch(bid)
        creating(false)
        setDraft(newInfo())
        follow(undefined)
        await refreshIfCurrent(op.current)
        if (!op.current()) return
      }
      if (!m) throw Error(tr('未能确认案件，请重新选择。'))
      const result = await startWork(
        scope?.execute ?? execute,
        m,
        bid,
        { sources, role: chooseJob, mode, prompt: q, parent, page },
        ownerBook,
        (message) => {
          if (op.current()) progress(message)
        },
        op.current,
        markPending,
        markResolved,
        scope?.executeTracked,
        (requestId) => ownerAssignments.get(requestId),
      )
      if (!op.current()) return
      for (const task of result.tasks) {
        const existing = ownerAssignments.get(task.requestId)
        const attemptId =
          ownedAttempts.get(task.requestId) ??
          (existing?.continuationApproved ? existing.attemptId : undefined)
        if (attemptId && ownerAssignments.get(task.requestId)?.stage === 'found')
          markResolved(task.requestId, attemptId)
      }
      const summary = () =>
        [
          newCase ? tr('已建档，受托状态仍待本人确认。') : '',
          result.copied ? tr('已复制 {n} 份到「00 收件」。', { n: result.copied }) : '',
          result.kept ? tr('另有 {n} 份同名原件内容一致，已沿用。', { n: result.kept }) : '',
          result.tasks.length
            ? mode === 'run'
              ? result.tasks.some((t) => t.status === 'review')
                ? tr('结果已交回，等你复核。')
                : tr('已登记任务，请核对执行状态。')
              : mode === 'external'
                ? tr('已在本机登记。请逐项核对发给「{name}」的内容，确认后才会发送。', {
                    name: connection?.name || '',
                  })
                : mode === 'model'
                  ? tr('已准备任务。到任务详情选择本机模型，预览这次输入再执行。')
                  : tr('已放入任务队列。可以在助理任务页选择执行方式。')
            : tr('未运行助理。'),
        ]
          .filter(Boolean)
          .join('')
      tell({
        prompt: q,
        answer: summary,
        matterId: m.id,
        branchId: bid,
        result,
        mode,
        connectionId: mode === 'external' ? connectionId : undefined,
        connectionRevision: mode === 'external' ? connection?.revision : undefined,
        connectionScope: mode === 'external' ? scope?.identity : undefined,
      })
      const pending = sources.filter((s) => result.pending.includes(s.name))
      attach(result.retry ? sources : pending)
      if (!pending.length && !result.retry) setPage(1)
      if (pending.length || result.retry) {
        setPrompt(q)
        setJob(chooseJob)
        warn(tr('已保留需要核对的交办和材料。先处理上方提示，原样重试会核对已有任务。'))
      } else {
        if (createdReceipt) {
          markResolved(createdReceipt.id, createdReceipt.attemptId)
          ownerBook.delete(createdReceipt.key)
        }
        const ready = result.tasks.filter((t) => t.status === 'review')
        follow(ready.length === 1 ? ready[0] : undefined)
        for (const [key, item] of ownerBook) if (!ownerAssignments.has(item.id)) ownerBook.delete(key)
      }
      await refreshIfCurrent(op.current)
      if (op.current()) enter()
    } catch (e) {
      if (!op.current()) return
      warn(
        (newCase && m ? tr('案卷已经建立。') : '') +
          (e instanceof ScopedCallError
            ? tr(notIssued(e) ? '本次登记未发出。' : '原登记结果待核，请先查询原请求，系统不会重复登记。')
            : errorText(e)),
      )
    } finally {
      op.finish()
    }
  }
  const inChat = turns.length > 0
  const options = chooser || newCase || sources.length > 0
  const disabled = !!working
  const ask = (m: Matter) => {
    if (canWork(m)) {
      select(m)
      setPrompt('')
      setJob('')
      enter()
    } else onPeek(m.id)
  }
  const matched =
    mention.length && !query ? [...mention, ...suggestions.filter((m) => !mention.includes(m))] : suggestions
  const availability = (m: Matter) =>
    m.status === 'archived' ? tr('已归档') : m.error ? tr('待核对') : m.client || m.kind
  const composer = (
    <div className={'ah-compose' + (dragging ? ' is-over' : '')} data-drop-ready={dropReady} ref={latest}>
      {[...assignmentBook.values()].map((item) => (
        <div className="ah-warning" role="status" key={item.requestId}>
          {tr(
            item.stage === 'not-issued'
              ? item.kind === 'import'
                ? '本次材料收件未发出。'
                : '本次登记未发出。'
              : item.kind === 'import'
                ? '材料收件结果待核，请核对原案材料。'
                : '原登记结果待核，请先查询原请求，系统不会重复登记。',
          )}{' '}
          {item.kind !== 'import' && item.requestId}
          {item.stage === 'found' && tr('已查到原记录。')}
          {item.stage === 'existing' && tr('同请求号有记录，本次结果仍待核。')}
          {item.stage === 'not-found' && tr('暂未查到，仍需人工核对。')}
          {item.kind !== 'import' && (
            <button type="button" disabled={disabled} onClick={() => void checkOriginal(item)}>
              {tr('核对原登记')}
            </button>
          )}
          {(item.stage === 'found' || item.stage === 'existing') && item.matterId && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                if (!scope || scope.isCurrent()) {
                  if (item.kind === 'creation') onOpen(item.matterId)
                  else if (item.taskId)
                    onTasks({ id: item.matterId, branchId: item.branchId, taskId: item.taskId })
                }
              }}
            >
              {tr('查看原记录')}
            </button>
          )}
          {item.kind === 'assignment' &&
            item.stage === 'found' &&
            !item.continuationApproved &&
            sources.length > 1 && (
              <button
                type="button"
                disabled={disabled || restoreReview || !sameDraft(item)}
                onClick={() => {
                  if ((!scope || scope.isCurrent()) && assignmentBook.get(item.requestId) === item) {
                    assignmentBook.set(item.requestId, { ...item, continuationApproved: true })
                    setPendingVersion((v) => v + 1)
                  }
                }}
              >
                {tr('核对后继续未登记材料')}
              </button>
            )}
          {((item.stage === 'not-issued' && (item.kind === 'creation' || item.kind === 'assignment')) ||
            item.kind === 'import') && (
            <button
              type="button"
              disabled={disabled || (item.kind === 'assignment' && !sameDraft(item))}
              onClick={() => clearChecked(item)}
            >
              {tr('已核对，清除此提示')}
            </button>
          )}
        </div>
      ))}
      {restoreReview && (
        <div role="status">
          {tr('请先恢复并核对原工作区的草稿。')}{' '}
          <button
            type="button"
            onClick={() => {
              setRestoreReview(false)
            }}
          >
            {tr('恢复草稿并核对')}
          </button>
        </div>
      )}
      {parent && (
        <div className="ah-continue">
          <Layers3 size={14} />
          <span>
            {tr('接着办 · {role}「{prompt}」', { role: parent.roleName, prompt: title(parent.prompt, 36) })}
          </span>
          <button onClick={() => follow(undefined)} disabled={disabled} title={tr('不带上次结果')}>
            <X size={14} />
          </button>
        </div>
      )}
      <textarea
        ref={box}
        rows={3}
        aria-label={tr('向 SuitAgent 交办')}
        value={prompt}
        disabled={disabled}
        placeholder={
          parent ? tr('继续追问，或交给另一位助理接着办…') : tr('告诉我今天要办什么，或把案件材料拖到这里…')
        }
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault()
            void send()
          }
        }}
        onChange={(e) => {
          setPrompt(e.currentTarget.value)
          warn('')
        }}
      />
      {sources.length > 0 && (
        <>
          <div className="ah-files">
            {sources.map((f) => (
              <div key={f.source} title={f.name}>
                <FileText size={16} />
                <span>{f.name}</span>
                <small>
                  {sizeOf(f.size)}
                  {!readable(f) ? tr(' · 仅收件') : ''}
                </small>
                <button
                  title={tr('移除 {name}', { name: f.name })}
                  disabled={disabled}
                  onClick={() => {
                    attach((a) => a.filter((x) => x.source !== f.source))
                    if (sources.length === 1) setPage(1)
                  }}
                >
                  <X size={13} />
                </button>
              </div>
            ))}
          </div>
          <div className="ah-footnote">
            {havePdf && (
              <label>
                {tr('PDF 读取第')}{' '}
                <input
                  type="number"
                  min="1"
                  aria-label={tr('PDF 读取页码')}
                  disabled={disabled}
                  value={page || ''}
                  onChange={(e) => setPage(Number(e.target.value))}
                />{' '}
                {tr('页')}
              </label>
            )}
            <span>
              {selected
                ? tr('发送后复制到所选案卷的「00 收件」，原件留在原处。')
                : tr('材料尚未入卷。请选择去向。')}
              {sources.length > 1 ? tr('可读材料逐份交办。') : ''}
            </span>
          </div>
        </>
      )}
      {newCase && (
        <div className="ah-new">
          <div className="ah-new-title">
            <strong>{tr('新案建档')}</strong>
            <span>{tr('开工时建档，正式受托另行确认。')}</span>
            <button title={tr('取消建档')} onClick={clearCase} disabled={disabled}>
              <X size={15} />
            </button>
          </div>
          <input
            autoFocus
            aria-label={tr('新案名称')}
            placeholder={tr('案件或事项名称')}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            disabled={disabled}
          />
          <input
            aria-label={tr('新案客户')}
            placeholder={tr('客户（选填）')}
            value={draft.client}
            onChange={(e) => setDraft({ ...draft, client: e.target.value })}
            disabled={disabled}
          />
          <select
            aria-label={tr('新案类型')}
            value={draft.kind}
            disabled={disabled}
            onChange={(e) => setDraft({ ...draft, kind: e.target.value })}
          >
            <option value="诉讼">{tr('诉讼')}</option>
            <option value="非诉">{tr('非诉')}</option>
          </select>
          <input
            aria-label={tr('首条程序')}
            placeholder={tr('首条程序')}
            value={draft.branchName}
            disabled={disabled}
            onChange={(e) => setDraft({ ...draft, branchName: e.target.value })}
          />
        </div>
      )}
      {chooser && (
        <div className="ah-pick" ref={list}>
          <div className="ah-pick-head">
            <Search size={15} />
            <input
              autoFocus
              aria-label={tr('选择交办案件')}
              value={query}
              placeholder={tr('按案件、客户或程序查找')}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') show(false)
                if (
                  e.key === 'Enter' &&
                  !e.nativeEvent.isComposing &&
                  matched.length === 1 &&
                  canWork(matched[0])
                )
                  select(matched[0])
              }}
            />
            <button disabled={disabled} onClick={composeNew}>
              <FolderPlus size={15} /> {tr('新案建档')}
            </button>
          </div>
          <div className="ah-choices">
            {matched.map((m) => (
              <div className="ah-choice" key={m.id}>
                <button disabled={disabled || !canWork(m)} onClick={() => select(m)} title={m.name}>
                  <span>{m.name}</span>
                  <small>{availability(m)}</small>
                </button>
                <button onClick={() => onPeek(m.id)}>{tr('快看')}</button>
                <button onClick={() => onOpen(m.id)}>
                  {tr('进入')} <ArrowUpRight size={13} />
                </button>
              </div>
            ))}
            {!matched.length && (
              <span className="ah-empty">{tr('没有匹配的案件。可以建档，或从侧栏连接已有目录。')}</span>
            )}
          </div>
        </div>
      )}
      {current && !newCase && (
        <div className="ah-target">
          <button className="ah-tag" title={current.name} disabled={disabled} onClick={() => show(!chooser)}>
            <FolderOpen size={15} />
            <span>{current.name}</span>
            <ChevronDown size={12} />
          </button>
          <select
            aria-label={tr('办理程序')}
            disabled={disabled}
            value={branch}
            onChange={(e) => {
              setBranch(e.target.value)
              follow(undefined)
              warn('')
            }}
          >
            <option value="">{tr('选择程序')}</option>
            {current.branches.map((b) => (
              <option key={b.id} disabled={b.done} value={b.id}>
                {b.name}
                {b.done ? tr('（已办）') : ''}
              </option>
            ))}
          </select>
          <button onClick={() => onOpen(current.id, branch || undefined)} title={tr('打开原案')}>
            <ArrowUpRight size={15} /> {tr('原案')}
          </button>
          <button title={tr('解除案件关联')} disabled={disabled} onClick={clearCase}>
            <X size={14} />
          </button>
        </div>
      )}
      {error && (
        <div className="ah-warning" role="alert">
          <span>{error}</span>
          <button onClick={() => warn('')} aria-label={tr('关闭提示')}>
            <X size={14} />
          </button>
        </div>
      )}
      <SkillPicker
        key={scopeKey}
        demo={data.demo}
        execute={execute}
        active={active}
        disabled={disabled}
        prompt={prompt}
        append={(text) => {
          if (scope && !scope.isCurrent()) return false
          const current = promptRef.current
          const next = current + (current ? '\n\n' : '') + text
          if (next.trim().length > 2000 || busy.current) return false
          promptRef.current = next
          setPrompt(next)
          enter()
          return true
        }}
      />
      <div className="ah-toolbar">
        <button
          className="ah-attach"
          disabled={disabled}
          onClick={() => void chooseFiles()}
          title={tr('选择本机文件')}
          aria-label={tr('添加材料')}
        >
          <Paperclip size={18} />
        </button>
        {!selected && (
          <button
            className="ah-assign"
            disabled={disabled}
            onClick={() => show(!chooser)}
            aria-expanded={chooser}
          >
            <FolderOpen size={16} />
            {tr('选择案件')}
            <ChevronDown size={12} />
          </button>
        )}
        <label className="ah-select">
          <UserRound size={15} />
          <span>{job ? chosen : tr('自动 · {name}', { name: chosen })}</span>
          <ChevronDown size={12} />
          <select
            aria-label={tr('选择岗位')}
            value={job}
            onChange={(e) => setJob(e.target.value as Job | '')}
            disabled={disabled}
          >
            <option value="">{tr('自动选择岗位')}</option>
            {(Object.keys(labels) as Job[]).map((k) => (
              <option key={k} value={k}>
                {roleLabel(
                  roles.find((r) => r.roleId === k),
                  k,
                )}
              </option>
            ))}
          </select>
        </label>
        <span className="ah-push" />
        <label
          className="ah-select ah-method"
          title={mode === 'external' ? displayLabel : tr(modes[mode])}
          style={mode === 'external' && display ? { minWidth: 150 } : undefined}
        >
          <Terminal size={16} />
          {mode === 'external' && display ? (
            <>
              <span data-connection-marker style={{ flexShrink: 0, overflow: 'visible' }}>
                {display.marker}
              </span>
              <span style={{ minWidth: 0 }}>{display.name || tr('已保存接入')}</span>
            </>
          ) : (
            <span>{mode === 'external' ? tr('请检查接入') : tr(modes[mode])}</span>
          )}
          <ChevronDown size={12} />
          <select
            value={mode === 'external' ? (connection ? 'external:' + connectionId : 'stale-selection') : mode}
            aria-label={tr('办理方式')}
            disabled={disabled}
            onChange={(e) => {
              const value = e.target.value
              if (value === 'connect') {
                props.connections.onConnections()
                return
              }
              if (value.startsWith('external:')) {
                const id = value.slice('external:'.length)
                const chosen = profiles.find((p) => p.id === id)
                if (!listUsable || !chosen) return
                if (connectionLabelConflict(chosen, profiles)) {
                  warn(tr('接入标记冲突，请先核对设置。'))
                  return
                }
                if (
                  !ready(chosen) ||
                  (scope && chosen.kind === 'harness' && scope.status(chosen) !== 'matched')
                )
                  return
                selectionScope.current = scope?.identity
                setSelectionRevision(chosen.revision)
                chooseConnection(id)
                setMode('external')
              } else setMode(value as Mode)
              warn('')
            }}
          >
            <option value="run">{tr('直接开工 · 内置工具')}</option>
            <option value="queue">{tr('仅安排任务')}</option>
            <option value="model">{tr('本机模型 · 预览后执行')}</option>
            {mode === 'external' && !connection && (
              <option value="stale-selection" disabled>
                {removed ? tr('{name}（已移除）', { name: displayLabel }) : displayLabel}
              </option>
            )}
            {!!profiles.length && (
              <optgroup label={tr('发送前逐项预览')}>
                {profiles.map((p) => (
                  <option
                    key={p.id}
                    disabled={
                      !listUsable ||
                      !ready(p) ||
                      connectionLabelConflict(p, profiles) ||
                      (!!scope && p.kind === 'harness' && scope.status(p) !== 'matched')
                    }
                    value={'external:' + p.id}
                  >
                    {connectionLabel(p, profiles)}
                    {connectionLabelConflict(p, profiles) ? tr('（标记冲突）') : ''}
                    {ready(p) && (!scope || p.kind !== 'harness' || scope.status(p) === 'matched')
                      ? ''
                      : tr('（请检查接入）')}
                  </option>
                ))}
              </optgroup>
            )}
            <option value="connect">{tr('设置 · 模型与 Agent…')}</option>
          </select>
        </label>
        {mode === 'external' && conflicts && <span role="status">{tr('接入标记冲突，请先核对设置。')}</span>}
        {mode === 'external' && !connection && (
          <span role="status">{tr('服务可能已更改或不可用，请重新选择，或前往设置检查。')}</span>
        )}
        {mode === 'external' &&
          scope &&
          connection?.kind === 'harness' &&
          scope.status(connection) !== 'matched' && (
            <span role="status">
              {tr('程序身份需要重新核对，请主动刷新检测；若程序已变化，请重新启用。')}{' '}
              <button type="button" onClick={props.connections.onConnections}>
                {tr('设置 · 模型与 Agent…')}
              </button>
            </span>
          )}
        <button
          className="ah-send"
          disabled={disabled || (!prompt.trim() && !sources.length)}
          onClick={() => void send()}
          aria-label={tr('发送交办')}
          title={
            newCase ? tr('建档并交办') : mode === 'queue' ? tr('加入待执行任务') : tr('发送交办（回车）')
          }
        >
          {newCase ? (
            <>
              <span>{tr('建档')}</span>
              <ArrowRight size={17} />
            </>
          ) : working ? (
            <span className="ah-spinner" />
          ) : (
            <ArrowUp size={21} />
          )}
        </button>
      </div>
      {dragging && (
        <div className="ah-drop">
          <FilePlus2 size={29} />
          <strong>{tr('松开以添加材料')}</strong>
          <span>{tr('先核对文件，再选择案卷')}</span>
        </div>
      )}
    </div>
  )
  if (shownWorkspace !== scopeKey) return <div role="status">{tr('正在切换工作区…')}</div>
  return (
    <div
      className={'ah-root' + (inChat ? ' in-chat' : '') + (dragging ? ' is-dragging' : '')}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && chooser) show(false)
      }}
    >
      <div className="ah-sun" aria-hidden="true" />
      <div className="ah-page">
        <div className="ah-rail">
          <span>
            <i />{' '}
            {new Date().toLocaleDateString(locale(), { month: 'long', day: 'numeric', weekday: 'long' })}
            <span className="ah-divider" /> {tr(' {n} 个事项', { n: matters.length })}
          </span>
          <div>
            {!inChat && (
              <button
                type="button"
                className="dt-arrange"
                disabled={disabled || options}
                onClick={() => arrange(true)}
                title={options ? tr('收起材料和案件选择后可布置首页') : tr('自定义模块、位置与尺寸')}
              >
                <PanelsTopLeft size={16} />
                {tr('布置首页')}
              </button>
            )}
            <button onClick={() => onTasks()}>
              <History size={15} />
              {tr('助理任务')}
            </button>
            {inChat && (
              <button disabled={disabled} onClick={reset}>
                <MessageSquarePlus size={15} />
                {tr('新对话')}
              </button>
            )}
          </div>
        </div>
        {!inChat ? (
          <Desktop
            data={data}
            actions={actions}
            compact={!!options || !!working}
            arranging={arranging}
            close={() => arrange(false)}
            onCalendar={props.onCalendar}
            onAttention={props.onAttention}
            onToday={props.onToday}
            onCases={props.onCases}
            onOpen={onOpen}
            onFiles={onFiles}
            onTasks={onTasks}
            onLibrary={props.onLibrary}
            onProject={onProject}
            create={composeNew}
            onConnect={props.onConnect}
            onDemo={props.onDemo}
          >
            <main className={'ah-center' + (options ? ' ah-condensed' : '')}>
              <div className="ah-intro">
                <HomeArt
                  active={active}
                  dragging={dragging}
                  working={!!working}
                  editing={!!prompt || chooser || newCase}
                />
                <div>
                  <h1>{tr('今天，先办哪件事？')}</h1>
                  <p>{tr('从一份材料、一宗案件，或一句交办开始。')}</p>
                </div>
              </div>
              {composer}
              <div className="ah-ideas">
                <button
                  disabled={disabled}
                  onClick={() => {
                    hint(tr('查看案件进度'), '')
                    show(true)
                  }}
                >
                  <Search size={15} />
                  {tr('查案件进度')}
                </button>
                <button
                  disabled={disabled}
                  onClick={() => {
                    hint(tr('整理收到的材料，列出事实和待补事项。'), 'research')
                    void chooseFiles()
                  }}
                >
                  <FilePlus2 size={15} />
                  {tr('整理来件')}
                </button>
                <button
                  disabled={disabled}
                  onClick={() => {
                    hint(tr('准备一份文书提纲，标出需要补证的事实。'), 'writer')
                    if (!current && !newCase) show(true)
                  }}
                >
                  <FileText size={15} />
                  {tr('起草文书')}
                </button>
                <button disabled={disabled} onClick={onProject}>
                  <Table2 size={15} />
                  {tr('专项管理台')}
                </button>
              </div>
            </main>
          </Desktop>
        ) : (
          <>
            <div className="ah-thread" aria-live="polite">
              {turns.map((t) => {
                const m = matters.find((m) => m.id === t.matterId)
                const b = m?.branches.find((b) => b.id === t.branchId)
                return (
                  <article key={t.key} className="ah-turn">
                    <div className="ah-you">{t.prompt}</div>
                    <div className="ah-response">
                      <DotMark size={27} />
                      <div className="ah-body">
                        <div className="ah-response-top">
                          <strong>SuitAgent</strong>
                          {m && (
                            <button onClick={() => onOpen(m.id, b?.id)}>
                              {m.name} · {b?.name} <ArrowUpRight size={13} />
                            </button>
                          )}
                        </div>
                        <p>{typeof t.answer === 'function' ? t.answer() : t.answer}</p>
                        {t.taskLinks?.map((item) => (
                          <div className="ah-choice" key={item.taskId}>
                            <button onClick={() => onTasks(item)}>
                              <span>{item.label()}</span>
                            </button>
                            <button onClick={() => onTasks(item)}>
                              {tr('查看任务')} <ArrowUpRight size={13} />
                            </button>
                          </div>
                        ))}
                        {t.route && (
                          <button className="ah-link" onClick={routes[t.route]}>
                            {tr(navLabels[t.route])} <ArrowRight size={14} />
                          </button>
                        )}
                        {t.caseIds?.map((id) => {
                          const item = matters.find((x) => x.id === id)
                          return item ? (
                            <div className="ah-choice" key={id}>
                              <button onClick={() => onOpen(item.id)}>
                                <span>{item.name}</span>
                                <small>{availability(item)}</small>
                              </button>
                              <button onClick={() => onPeek(id)}>{tr('快看')}</button>
                              <button onClick={() => ask(item)} disabled={!canWork(item) || disabled}>
                                {tr('交给助理')}
                              </button>
                              <button onClick={() => onOpen(item.id)}>
                                {tr('进入')} <ArrowUpRight size={13} />
                              </button>
                            </div>
                          ) : null
                        })}
                        {t.result?.issues.map((issue, i) => (
                          <div className="ah-warning" key={i}>
                            {issue}
                          </div>
                        ))}
                        {t.result?.tasks.map((task) => {
                          const state = (data.agentInbox || []).find((v) => v.taskId === task.taskId)
                          const latest = !!state && state.revision === task.revision
                          const head = task.sources[0] ?? task.reference
                          return (
                            <section key={task.taskId} className="ah-report">
                              {scope?.sendPending(task.taskId) && (
                                <p role="status">
                                  {tr(
                                    scope.sendPending(task.taskId)?.stage === 'pending'
                                      ? '等待答复…'
                                      : scope.sendPending(task.taskId)?.stage === 'not-issued'
                                        ? '来源核对未通过，本次发送未发出。'
                                        : '上次发送结果待核，请核对原任务与服务记录，系统不会自动重发。',
                                  )}{' '}
                                  {scope.sendPending(task.taskId)?.requestId} · {task.taskId} ·{' '}
                                  {scope.sendPending(task.taskId)?.approvalId}
                                </p>
                              )}
                              <div className="ah-job">
                                <Check size={15} />
                                {pretty(task)}
                                <span>
                                  {latest && state?.status === 'review'
                                    ? tr('待我复核')
                                    : latest
                                      ? tr('已安排')
                                      : tr('历史交回')}
                                </span>
                              </div>
                              {latest && t.mode === 'external' && task.status === 'queued' && (
                                <RunConnection
                                  key={task.id + ':' + task.taskId + ':' + task.revision}
                                  {...props.connections}
                                  execute={execute}
                                  task={task}
                                  matter={m}
                                  disabled={disabled}
                                  initialId={t.connectionId}
                                  initialRevision={
                                    t.connectionScope === scope?.identity ? t.connectionRevision : undefined
                                  }
                                  onRecheck={() => refreshIfCurrent(() => !scope || scope.isCurrent())}
                                  onResult={async (answer) => {
                                    if (scope && !scope.isCurrent()) return
                                    setTurns((rows) =>
                                      rows.map((row) => {
                                        if (row.key !== t.key || !row.result) return row
                                        const tasks = row.result.tasks.map((item) =>
                                          item.taskId === answer.taskId ? answer : item,
                                        )
                                        return {
                                          ...row,
                                          answer: () =>
                                            tasks.some((item) => item.status === 'queued')
                                              ? tr('已收到部分答复。其余任务仍在本机，等你确认。')
                                              : tr('答复已交回，等你复核。'),
                                          result: { ...row.result, tasks },
                                        }
                                      }),
                                    )
                                    notify(tr('已交回助理任务，等待你复核。'))
                                    await refreshIfCurrent(() => !scope || scope.isCurrent())
                                  }}
                                />
                              )}
                              {task.output && (
                                <div className="ah-answer">
                                  <TaskOutput task={task} />
                                </div>
                              )}
                              <div className="ah-links">
                                {head && (
                                  <button onClick={() => onFiles(task.id, head, task.branchId)}>
                                    <BookOpen size={14} />
                                    {head.path.split('/').pop()}{' '}
                                    {head.page ? tr(' · 第 {n} 页', { n: head.page }) : ''}
                                  </button>
                                )}
                                {task.output && latest && m && (
                                  <button
                                    disabled={disabled}
                                    onClick={() => {
                                      select(m, task.branchId)
                                      follow(task)
                                      setJob('')
                                    }}
                                  >
                                    {tr('接着办')}
                                  </button>
                                )}
                                <button className="ah-link" onClick={() => onTasks(task)}>
                                  {!latest
                                    ? tr('查看任务')
                                    : task.output
                                      ? tr('复核结果')
                                      : t.mode === 'model'
                                        ? tr('选择模型并预览')
                                        : tr('打开任务')}
                                  <ArrowUpRight size={13} />
                                </button>
                              </div>
                            </section>
                          )
                        })}
                        {!!t.result?.saved.length && t.matterId && (
                          <button
                            className="ah-link"
                            onClick={() => onFiles(t.matterId!, t.result?.saved[0], t.branchId)}
                          >
                            {tr('查看已收件的原件')} <ChevronRight size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
            <div className="ah-bottom">{composer}</div>
          </>
        )}
        {working && (
          <div className="ah-working" role="status">
            <span className="ah-spinner" />
            {working}
          </div>
        )}
      </div>
    </div>
  )
}
