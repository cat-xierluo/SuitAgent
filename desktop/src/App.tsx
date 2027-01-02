import { t, useLanguage } from './i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import {
  Bot,
  Archive,
  ArrowRight,
  BookOpenCheck,
  BriefcaseBusiness,
  Check,
  CircleAlert,
  ChevronRight,
  Layers3,
  Inbox,
  Link2,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Settings,
  UserRound,
  X,
} from './icons'
import { actions, backend, dayKey, errorText, makeId, title, type Snapshot, type Tab } from './model'
import { markAttentionDirty, attentionDirtyBranch } from './attentionDraft'
import { EmptyStart, Modal, Peek, type CaseActions } from './shared'
import { clearReviewDrafts } from './Review'
import { useReminders, ReminderButton } from './Reminders'
import { Today } from './Today'
import Calendar from './features/calendar'
import { EventForm, type EventInput } from './Event'
import './workflow.css'
import { CaseView } from './Case'
import { useResume } from './resume'
import './resume.css'
import MatterForm, { type FormKind } from './forms'
import Portfolio from './features/portfolio'
import Catalog from './features/catalog'
import AgentDesk from './features/agents'
import Grants from './features/agents/Grants'
import type { Connections, Profile } from './features/connections'
import SettingsView, { type Section } from './features/settings'
import { destinations, SideMenu, useSidebar } from './features/settings/navigation'
import AgentHome from './features/agent-home'
import { PetPanel, PetToggle } from './features/pet'
import { createPetIntakeHandoff, intakeDialogOpen, type PetIntakeTicket } from './features/pet/handoff'
import Projects from './features/projects'
import LegalToolbox from './features/legal-toolbox'
import { QuickTools } from './features/legal-toolbox/QuickTools'
import type { ProjectProps } from './features/projects/types'
import './polish.css'
import StarBreak from './features/appearance/StarBreak'
import { AppearanceButton, AppearanceProvider, DotMark } from './features/appearance'
import type { Features, Matter, RecordEntry, CalendarEntry, FileRef } from './types'

const mainKeys: string[] = [...destinations.map((d) => d.key), 'settings']
type Notice = { message: string; type?: string }
export default function App({ initialDemo }: { initialDemo: boolean }) {
  useLanguage()
  const [demo, setDemo] = useState(initialDemo)
  function change(next: boolean) {
    clearReviewDrafts()
    localStorage.setItem('sa.mode', next ? 'demo' : 'personal')
    sessionStorage.removeItem('suitagent.portfolio.view.v1')
    setDemo(next)
  }
  return (
    <AppearanceProvider>
      <Workspace key={String(demo)} demo={demo} change={change} />
    </AppearanceProvider>
  )
}
function Workspace({ demo, change }: { demo: boolean; change: (demo: boolean) => void }) {
  const { locale: language } = useLanguage()
  const execute = useMemo(() => backend(demo), [demo])
  const [snapshot, setData] = useState<Snapshot | null>(null)
  const [snapshotRead, setSnapshotRead] = useState({ fetchedAt: 0, failed: false })
  const [petWorkspace, setPetWorkspace] = useState<string>()
  const [petHandoff] = useState(createPetIntakeHandoff)
  const [petTicket, setPetTicket] = useState<PetIntakeTicket>()
  const petOpen = !!snapshot && petWorkspace === snapshot.workspace
  useEffect(() => {
    setPetWorkspace(undefined)
    setPetTicket(undefined)
    petHandoff.invalidate()
    return () => petHandoff.invalidate()
  }, [snapshot?.workspace, petHandoff])
  const reminders = useReminders(snapshot, demo, execute)
  const data = reminders.data
  const [fatal, setFatal] = useState('')
  const [active, setActive] = useState('home')
  const [projectTarget, projectTo] = useState<ProjectProps['target']>()
  const [projectVisited, visitProjects] = useState(false)
  const [projectRefresh, refreshProjects] = useState(0)
  const [agentTarget, setAgentTarget] = useState<{
    id: string
    branchId?: string
    reference?: FileRef
    taskId?: string
    seq: number
  }>()
  const agentSerial = useRef(0)
  const [grantsFor, showGrants] = useState<string>()
  const [agentVisited, visitAgents] = useState(false)
  const [tabs, setTabs] = useState<Tab[]>([])
  const [visitedCases, setVisitedCases] = useState<string[]>([])
  const [restoring, setRestoring] = useState(false)
  const restoringNow = useRef(false)
  const lastCase = useRef('')
  const navigationSerial = useRef(0)
  const tabCount = useRef(0)
  const [exchangeRequest, requestExchange] = useState(0)
  const [calTarget, calendar] = useState<{ day: string; id?: string; seq: number }>({ day: dayKey(), seq: 0 })
  const [eventForm, setEventForm] = useState<EventInput>()
  const [peek, setPeek] = useState('')
  const [form, setForm] = useState<FormKind>()
  const [section, setSection] = useState<Section>('workspace')
  const [inboxRequest, requestInbox] = useState(0)
  const [rolesRevision, setRolesRevision] = useState(0)
  const [search, showSearch] = useState(false)
  const [query, setQuery] = useState('')
  const [notice, setNotice] = useState<Notice>()
  const [tiny, collapse] = useState(false)
  const [busy, setBusy] = useState(false)
  const projectDirty = useRef(false)
  const roleDirty = useRef(false)
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [picked, setPicked] = useState<{ id: string }>()
  const profileRequest = useRef(0)
  const connectionDirty = useRef(false)
  const pendingRequests = useRef(0)
  const dirtyTabs = useRef(new Set<string>())
  const reviewDirtyTabs = useRef(new Set<string>())
  const dirtyLabels = useRef(new Map<string, string>())
  const dirtyAttention = useRef(new Map<string, Set<string>>())
  const attentionMatter = useRef(new Map<string, Matter>())
  const [attentionFocus, setAttentionFocus] = useState<{ id: string; branch: string; seq: number }>()
  const history = useRef<string[]>([])
  const [, setMinute] = useState(() => Math.floor(Date.now() / 60000))
  const updateId = useRef(0)
  const last = useRef('')
  const [pfilter, setPfilter] = useState<string>()
  const notify: Features['notify'] = useCallback(
    (message, type = 'success') => setNotice({ message, type }),
    [],
  )
  const resume = useResume(execute, notify)
  useEffect(() => {
    if (resume.offer && tabs.length) resume.dismiss()
  }, [resume.offer, resume.dismiss, tabs.length])
  useEffect(() => {
    if (tabs.some((t) => t.id === active)) {
      lastCase.current = active
      setVisitedCases((v) => (v.includes(active) ? v : [...v, active]))
    }
    const fewer = tabs.length < tabCount.current
    tabCount.current = tabs.length
    resume.save(tabs, lastCase.current, fewer)
  }, [tabs, active, resume.save])
  async function resumeWork() {
    if (restoringNow.current) return
    restoringNow.current = true
    invalidatePetIntake()
    setRestoring(true)
    const started = navigationSerial.current
    const readId = ++updateId.current
    let readComplete = false
    try {
      const fresh = await execute<Snapshot>('app.snapshot')
      readComplete = true
      if (started !== navigationSerial.current) {
        notify(t('当前工作已有变化，上次工作未覆盖当前标签。'), 'info')
        return
      }
      const result = resume.restore(fresh.matters)
      // Resume and polling share the same read generation. A superseded
      // response may restore tabs, but cannot publish data or freshness.
      if (readId === updateId.current) {
        setData(fresh)
        setSnapshotRead({ fetchedAt: Date.now(), failed: false })
        setFatal('')
        last.current = JSON.stringify(fresh)
      }
      setTabs(result.tabs)
      if (result.active) go(result.active)
    } catch {
      if (!readComplete && readId === updateId.current) setSnapshotRead((prev) => ({ ...prev, failed: true }))
      notify(t('工作区暂时无法核对，请稍后重试。'), 'error')
    } finally {
      restoringNow.current = false
      setRestoring(false)
    }
  }
  const reloadProfiles = useCallback(async () => {
    const n = ++profileRequest.current
    try {
      const result = await execute<Connections>('connection.list')
      if (n === profileRequest.current) setProfiles(result.profiles)
    } catch {
      if (n === profileRequest.current) {
        setProfiles([])
        notify(t('接入设置读取失败。仍可用内置工具，请到设置中的「模型与 Agent」检查。'), 'error')
      }
    }
  }, [execute, notify])
  useEffect(() => {
    if (active !== 'home' && active !== 'agents') return
    void reloadProfiles()
    window.addEventListener('focus', reloadProfiles)
    return () => window.removeEventListener('focus', reloadProfiles)
  }, [active, reloadProfiles])
  const reloadSnapshot = useCallback(
    async (required: boolean) => {
      const id = ++updateId.current
      try {
        const result = await execute<Snapshot>('app.snapshot')
        if (id !== updateId.current) return
        const signature = JSON.stringify(result)
        if (last.current !== signature) {
          last.current = signature
          setData(result)
        }
        setSnapshotRead({ fetchedAt: Date.now(), failed: false })
        setFatal('')
      } catch (e) {
        if (id === updateId.current) {
          setSnapshotRead((prev) => ({ ...prev, failed: true }))
          setFatal(errorText(e))
        }
        if (required) throw e
      }
    },
    [execute],
  )
  const refresh = useCallback(() => reloadSnapshot(false), [reloadSnapshot])
  const reviewRefresh = useCallback(() => reloadSnapshot(true), [reloadSnapshot])
  useEffect(() => {
    void refresh()
    const timer = setInterval(() => {
      if (!document.hidden) {
        setMinute(Math.floor(Date.now() / 60000))
        void refresh()
      }
    }, 12000)
    const update = () => {
      setMinute(Math.floor(Date.now() / 60000))
      void refresh()
    }
    window.addEventListener('focus', update)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', update)
    }
  }, [refresh])
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(undefined), notice.type === 'error' ? 8500 : 3200)
    return () => clearTimeout(t)
  }, [notice])
  const searchNow = () => {
    setQuery('')
    showSearch(true)
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        document.querySelector('dialog[open],.sa-cal-overlay,.dm-menu,[aria-modal=true]:not(dialog)')
      )
        return
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === ',') {
        e.preventDefault()
        openSettings()
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchNow()
      }
    }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [active])
  useEffect(() => {
    document.title = (demo ? t('演示工作区') + ' · ' : '') + 'SuitAgent'
  }, [demo, language])
  function invalidatePetIntake() {
    petHandoff.invalidate()
    setPetTicket(undefined)
  }
  function switchWorkspace(next: boolean) {
    invalidatePetIntake()
    change(next)
  }
  function togglePet() {
    if (petOpen) {
      // A visible native picker already belongs to Home; closing Pet only
      // withdraws a request that has not yet reached the picker.
      petHandoff.cancelPending()
      setPetTicket(undefined)
    }
    setPetWorkspace(petOpen ? undefined : data?.workspace)
  }
  function requestPetIntake() {
    if (!data || !petOpen) return
    if (data.demo !== demo) {
      notify(t('当前工作区数据暂不可用。'), 'info')
      return
    }
    if (restoringNow.current || intakeDialogOpen()) {
      notify(t('请先完成当前恢复或弹窗，再选择材料。'), 'info')
      return
    }
    const ticket = petHandoff.issue({ workspace: data.workspace, demo })
    if (!ticket) {
      notify(t('正在选择或接收材料，请先完成当前操作。'), 'info')
      return
    }
    setPetTicket(ticket)
    go('home')
  }
  function claimPetIntake(ticket: PetIntakeTicket) {
    if (!petHandoff.pending(ticket)) return false
    setPetTicket((current) => (current === ticket ? undefined : current))
    if (!data || data.demo !== demo || !petOpen || active !== 'home') {
      petHandoff.finish(ticket)
      return false
    }
    if (restoringNow.current || intakeDialogOpen()) {
      petHandoff.finish(ticket)
      notify(t('请先完成当前恢复或弹窗，再选择材料。'), 'info')
      return false
    }
    return petHandoff.claim(ticket, { workspace: data.workspace, demo })
  }
  function go(id: string, remember = true) {
    if (id !== 'home') invalidatePetIntake()
    navigationSerial.current++
    if (remember && active !== id) history.current = [...history.current.slice(-24), active]
    setActive(id)
    if (id === 'agents') visitAgents(true)
    if (id === 'projects') visitProjects(true)
    setPeek('')
    showSearch(false)
  }
  function openSettings(target?: Section) {
    if (target) setSection(target)
    go('settings')
  }
  function back() {
    let id: string | undefined
    while ((id = history.current.pop()))
      if (id !== active && (mainKeys.includes(id) || tabs.some((x) => x.id === id))) return go(id, false)
    go('home', false)
  }
  function patchTab(id: string, delta: Partial<Tab>) {
    if (
      reviewDirtyTabs.current.has(id) &&
      ['decision', 'ref', 'refKey', 'branchId'].some((k) => Object.hasOwn(delta, k))
    ) {
      notify(t('复核意见尚未保存，请先处理当前意见。'), 'error')
      return
    }
    navigationSerial.current++
    setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, ...delta } : t)))
  }
  function open(id: string, branchId?: string, review?: RecordEntry) {
    if (reviewDirtyTabs.current.has(id)) {
      go(id)
      notify(t('复核意见尚未保存，请先处理当前意见。'), 'error')
      return
    }
    if (resume.offer) resume.dismiss()
    const update: Partial<Tab> = review?.reference
      ? {
          section: 'read',
          branchId,
          ref: review.reference,
          position: undefined,
          strictVersion: false,
          refKey: Date.now(),
          decision: review.id,
        }
      : { section: 'overview', branchId }
    setTabs((prev) =>
      prev.some((t) => t.id === id)
        ? prev.map((t) => (t.id === id ? { ...t, ...update } : t))
        : [...prev, { id, ...update }],
    )
    go(id)
  }
  function agents(id: string, branchId?: string, reference?: FileRef, taskId?: string) {
    if (!data?.matters.some((m) => m.id === id && m.writable && m.status !== 'archived' && !m.error))
      return notify(t('请先核对该案是否在办且可用'), 'error')
    setAgentTarget({ id, branchId, reference, taskId, seq: ++agentSerial.current })
    go('agents')
  }
  function openFiles(id: string, ref?: FileRef, bid?: string) {
    if (reviewDirtyTabs.current.has(id)) {
      go(id)
      notify(t('复核意见尚未保存，请先处理当前意见。'), 'error')
      return
    }
    if (resume.offer) resume.dismiss()
    if (!data?.matters.some((m) => m.id === id)) return notify(t('案卷当前不可用，请刷新。'), 'error')
    const next: Partial<Tab> = {
      section: 'read',
      branchId: bid,
      decision: undefined,
      ref,
      position: undefined,
      strictVersion: false,
      refKey: Date.now(),
    }
    setTabs((prev) =>
      prev.some((t) => t.id === id)
        ? prev.map((t) => (t.id === id ? { ...t, ...next } : t))
        : [...prev, { id, ...next }],
    )
    go(id)
  }
  function openAttention(id: string, branch: string) {
    open(id, branch)
    if (!reviewDirtyTabs.current.has(id))
      setAttentionFocus((old) => ({ id, branch, seq: (old?.seq || 0) + 1 }))
  }
  function onDate(value: string, id?: string) {
    requestExchange(0)
    calendar((last) => ({ day: value.slice(0, 10), id, seq: last.seq + 1 }))
    go('calendar')
  }
  function openEvent(matterId: string, bid: string, event?: CalendarEntry) {
    const m = data?.matters.find((x) => x.id === matterId)
    if (!m) return notify(t('未找到对应案卷'), 'error')
    open(m.id, bid)
    setEventForm({ m, bid, event })
  }
  function markDraft(id: string, value: boolean) {
    const set = dirtyTabs.current
    if (set.has(id) === value) return
    if (value) set.add(id)
    else set.delete(id)
    patchTab(id, { dirty: value })
    syncProtection()
  }
  function markLabels(id: string, first?: string) {
    const labels = dirtyLabels.current
    if (labels.get(id) === first) return
    if (first) labels.set(id, first)
    else labels.delete(id)
    patchTab(id, { unsavedLabels: first })
    syncProtection()
  }
  function markAttention(m: Matter, branch: string, dirty: boolean) {
    if (!markAttentionDirty(dirtyAttention.current, m.id, branch, dirty)) return
    if (dirty) attentionMatter.current.set(m.id, m)
    else if (!dirtyAttention.current.has(m.id)) attentionMatter.current.delete(m.id)
    syncProtection()
  }
  const syncProtection = useCallback(() => {
    void invoke('editor_dirty', {
      dirty:
        roleDirty.current ||
        connectionDirty.current ||
        pendingRequests.current > 0 ||
        projectDirty.current ||
        dirtyTabs.current.size > 0 ||
        dirtyAttention.current.size > 0 ||
        dirtyLabels.current.size > 0,
    }).catch(() => notify(t('无法同步未保存状态，请先保存再退出'), 'error'))
  }, [notify])
  const markRoles = useCallback(
    (dirty: boolean) => {
      if (roleDirty.current === dirty) return
      roleDirty.current = dirty
      syncProtection()
    },
    [syncProtection],
  )
  const markConnection = useCallback(
    (dirty: boolean) => {
      if (connectionDirty.current === dirty) return
      connectionDirty.current = dirty
      syncProtection()
    },
    [syncProtection],
  )
  const requestState = useCallback(
    (sending: boolean) => {
      pendingRequests.current += sending ? 1 : -1
      syncProtection()
    },
    [syncProtection],
  )
  const protectDraft = useCallback(
    (id?: string) => {
      // A protected redirect is navigation too, even though it intentionally
      // bypasses go() to preserve the existing unsaved draft and its focus.
      const protectedNavigate = (destination: string) => {
        petHandoff.invalidate()
        setPetTicket(undefined)
        setActive(destination)
      }
      const key =
        id ||
        dirtyTabs.current.values().next().value ||
        dirtyLabels.current.keys().next().value ||
        dirtyAttention.current.keys().next().value
      if (!key && pendingRequests.current > 0) {
        notify(t('正在等候助理答复，请稍后再切换工作区或退出。'), 'error')
        return true
      }
      if (!key && (connectionDirty.current || roleDirty.current)) {
        showSearch(false)
        setPeek('')
        setSection(connectionDirty.current ? 'models' : 'roles')
        protectedNavigate('settings')
        notify(
          connectionDirty.current
            ? t('模型接入还有未完成的操作，请先保存或取消。')
            : t('助理岗位尚未保存，请先保存或取消修改。'),
          'error',
        )
        return true
      }
      if (!key && projectDirty.current) {
        showSearch(false)
        setPeek('')
        protectedNavigate('projects')
        notify(t('专项正在编辑或保存，请先处理未保存的修改再退出。'), 'error')
        return true
      }
      if (!key) return false
      const file = dirtyLabels.current.get(key)
      const attentionBranch = attentionDirtyBranch(dirtyAttention.current, key)
      if (!dirtyTabs.current.has(key) && !file && !attentionBranch) return false
      showSearch(false)
      setPeek('')
      protectedNavigate(key)
      if (!dirtyTabs.current.has(key) && !file && attentionBranch) {
        setTabs((prev) => prev.map((t) => (t.id === key ? { ...t, section: 'overview' } : t)))
        setAttentionFocus((old) => ({ id: key, branch: attentionBranch, seq: (old?.seq || 0) + 1 }))
        notify(t('个人关注尚未保存，请保存或明确放弃该程序的修改。'), 'error')
        return true
      }
      if (!dirtyTabs.current.has(key) && file) {
        setTabs((prev) =>
          prev.map((t) =>
            t.id === key
              ? t.position?.path === file && !t.decision
                ? { ...t, section: 'read' }
                : {
                    ...t,
                    section: 'read',
                    decision: undefined,
                    position: undefined,
                    strictVersion: false,
                    resumeReview: undefined,
                    ref: { path: file },
                    refKey: Date.now(),
                  }
              : t,
          ),
        )
        notify(t('还有未保存的材料标注，请先保存或放弃本份修改。'), 'error')
        return true
      }
      const reviewing = reviewDirtyTabs.current.has(key)
      setTabs((prev) => prev.map((t) => (t.id === key ? { ...t, section: reviewing ? 'read' : 'write' } : t)))
      notify(
        reviewing
          ? t('复核意见尚未保存，请先保存或明确舍弃。')
          : t('文书还有未保存的修改，请先保存或明确放弃修改。'),
        'error',
      )
      return true
    },
    [notify, petHandoff],
  )
  useEffect(() => {
    const before = (event: BeforeUnloadEvent) => {
      if (!dirtyAttention.current.size) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', before)
    return () => window.removeEventListener('beforeunload', before)
  }, [])
  useEffect(() => {
    const listeners = [
      listen('keep-draft', () => protectDraft()),
      listen('saving-schedule', () => notify(t('正在写入或核对工作进度，请完成后再退出。'), 'info')),
      listen<string>('reminder-issue', (event) => {
        if (!demo) notify(t('记录已保存，系统提醒待核。') + event.payload, 'error')
      }),
    ].map((task) => task.catch(() => undefined))
    return () => {
      for (const promise of listeners) void promise.then((stop) => stop?.())
    }
  }, [protectDraft, demo, notify])
  function closeTab(id: string) {
    navigationSerial.current++
    if (protectDraft(id)) return
    setTabs((prev) => prev.filter((t) => t.id !== id))
    if (active === id) back()
    history.current = history.current.filter((k) => k !== id)
  }
  async function manualRefresh() {
    if (busy) return
    setBusy(true)
    if (active === 'projects') refreshProjects((v) => v + 1)
    await refresh()
    setBusy(false)
  }
  async function reveal(id?: string) {
    try {
      await execute('workspace.reveal', { id })
    } catch (e) {
      notify(errorText(e), 'error')
    }
  }
  function connect() {
    if (demo) {
      openSettings('workspace')
      return
    }
    setForm({ kind: 'connect' })
  }
  const a: CaseActions = {
    open,
    agents,
    openEvent,
    onDate,
    peek: (id) => {
      showSearch(false)
      setPeek(id)
    },
    reveal,
    log: (m, b, ref) => setForm({ kind: 'log', m, b, ref }),
    branch: (m, b) => setForm({ kind: 'branch', m, b }),
    edit: (m) => setForm({ kind: 'edit', m }),
    accept: async (m) => {
      try {
        await execute('matter.update', {
          id: m.id,
          revision: m.revision,
          accepted: true,
          requestId: makeId(),
        })
        await refresh()
        notify(t('{name}已确认受托，签约与付款状态不变', { name: m.name }))
      } catch (e) {
        notify(errorText(e), 'error')
        await refresh()
      }
    },
  }
  async function finish(saved: Matter, message: string) {
    const destination = form?.kind
    setForm(undefined)
    await refresh()
    if (destination === 'connect' || destination === 'new') open(saved.id)
    if (destination === 'branch' && form?.kind === 'branch' && !form.b)
      patchTab(saved.id, { branchId: saved.branches.at(-1)?.id })
    if (destination === 'log') setPeek('')
    notify(message)
  }
  const features = { execute, notify, refresh }
  const sidebar = useSidebar(snapshot, features, (value) => {
    // A snapshot started before this commit must not put the old menu back.
    // Refresh the other sections too if we supersede an in-flight snapshot.
    void refresh()
    last.current = ''
    setData((prev) =>
      !prev || (prev.sidebar?.revision ?? 0) > value.revision
        ? prev
        : { ...prev, sidebar: value, sidebarProblem: false },
    )
  })
  const items = actions(data?.matters ?? [], new Date(), data?.attention ?? [])
  if (!data)
    return (
      <div className="sa-center">
        <DotMark size={45} />
        <h2>{fatal ? t('工作区暂时无法读取') : t('正在打开工作区')}</h2>
        {fatal && (
          <>
            <p className="sa-error">{fatal}</p>
            <button className="sa-btn primary" onClick={refresh}>
              {t('重试')}
            </button>
            <button
              className="sa-link"
              onClick={() => {
                if (!protectDraft()) switchWorkspace(!demo)
              }}
            >
              {demo ? t('切换至个人工作区') : t('切换至虚构示例')}
            </button>
          </>
        )}
      </div>
    )
  const matters = data.matters
  const selected = matters.find((m) => m.id === peek)
  const viewing = matters.find((m) => m.id === active)
  const recent = [...matters].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6)
  const matches = matters.filter((m) =>
    [m.name, m.client, m.kind, ...m.branches.flatMap((b) => [b.name, b.next, b.owner])]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  )
  const connections = { profiles, onConnections: () => openSettings('models'), reloadProfiles, requestState }
  const badges = {
    today: items.length + (data.exchangePending ?? 0),
    cases: matters.length,
    agents: data.agentInbox?.filter((t) => t.status === 'review').length || 0,
  }
  const create = () => setForm({ kind: 'new' })
  return (
    <div className={'sa-shell' + (tiny ? ' sa-thin' : '')}>
      <aside className="sa-side">
        <div className="sa-brand">
          <StarBreak>
            <DotMark />
            <strong>SuitAgent</strong>
          </StarBreak>
        </div>
        <button className="sa-searchbar" onClick={searchNow} title={t('查案与快看')}>
          <Search size={15} />
          <span>{t('查案与快看')}</span>
          <kbd>{navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} K</kbd>
        </button>
        <SideMenu
          sidebar={sidebar}
          active={active}
          badges={badges}
          visit={go}
          manage={() => openSettings('sidebar')}
          notify={notify}
        />
        {sidebar.showRecent && (
          <div className="sa-recent">
            <p>{t('最近更新')}</p>
            {recent.map((m) => (
              <button
                key={m.id}
                title={m.name}
                onClick={() => open(m.id)}
                className={active === m.id ? 'active' : ''}
              >
                {m.status === 'archived' ? (
                  <Archive size={14} />
                ) : m.kind === '诉讼' ? (
                  <BriefcaseBusiness size={14} />
                ) : (
                  <BookOpenCheck size={14} />
                )}
                <span className="sa-cut">{m.name}</span>
              </button>
            ))}
            {!recent.length && <span className="sa-muted">{t('尚未建立案卷')}</span>}
          </div>
        )}
        <div className="sa-sidefoot">
          {!demo && (
            <button className="sa-quiet" onClick={connect} title={t('连接已有案卷')}>
              <Link2 size={15} />
              <span>{t('连接已有案卷')}</span>
            </button>
          )}
          <button
            type="button"
            title={t('设置')}
            aria-label={t('设置')}
            aria-current={active === 'settings' ? 'page' : undefined}
            className={'sa-quiet sa-settings-link' + (active === 'settings' ? ' active' : '')}
            onClick={() => openSettings()}
          >
            <Settings size={17} />
            <span>{t('设置')}</span>
            <kbd>{navigator.platform.includes('Mac') ? '⌘ ,' : 'Ctrl ,'}</kbd>
          </button>
          <button
            type="button"
            className="sa-profile"
            onClick={() => openSettings('workspace')}
            title={t('工作区与提醒')}
          >
            <span className="sa-avatar">{demo ? <Layers3 size={16} /> : <UserRound size={17} />}</span>
            <span className="sa-profiletxt">
              <b>{demo ? t('演示工作区') : t('个人工作区')}</b>
              <small>
                {demo ? t('虚构样例') : t('仅本机')} · {data.version}
              </small>
            </span>
            <ChevronRight size={14} />
          </button>
        </div>
      </aside>
      <div className="sa-content">
        <div className="sa-topbar">
          <button
            className="sa-icon"
            title={tiny ? t('展开侧栏') : t('收起侧栏')}
            onClick={() => collapse(!tiny)}
          >
            {tiny ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>
          <div className="sa-open-tabs">
            {tabs.length === 0 ? (
              <span className="sa-crumb">
                <Layers3 size={14} />
                {demo ? t('演示工作区') : t('个人工作区')}
                <span>/</span>
                {active === 'settings'
                  ? t('设置')
                  : t(destinations.find((n) => n.key === active)?.label ?? '')}
              </span>
            ) : (
              tabs.map((tab) => {
                const m = matters.find((m) => m.id === tab.id)
                return (
                  m && (
                    <div className={'sa-opentab' + (active === tab.id ? ' active' : '')} key={tab.id}>
                      <button onClick={() => go(m.id)} title={m.name}>
                        {tab.dirty || tab.unsavedLabels ? '● ' : ''}
                        {title(m.name, 12)}
                      </button>
                      <button
                        className="sa-x"
                        aria-label={t('关闭{name}', { name: m.name })}
                        onClick={() => closeTab(m.id)}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  )
                )
              })
            )}
          </div>
          {viewing && (
            <button className="sa-quiet" onClick={searchNow}>
              <Search size={14} />
              {t('快看')}
            </button>
          )}
          {demo && (data.channelProblem || !!data.channelPending) && (
            <button
              type="button"
              className="sa-inbox-alert"
              onClick={() => {
                requestInbox((n) => n + 1)
                openSettings('channels')
              }}
            >
              <Inbox size={15} />
              <span>
                {data.channelProblem ? t('来件读取失败') : t('来件待核 {n}', { n: data.channelPending || 0 })}
              </span>
            </button>
          )}
          <PetToggle open={petOpen} toggle={togglePet} />
          <QuickTools demo={demo} />
          <AppearanceButton />
          <ReminderButton state={reminders} open={() => openSettings('workspace')} />
          <button
            className={'sa-icon' + (busy ? ' busy' : '')}
            title={t('刷新案卷')}
            aria-label={t('刷新案卷')}
            onClick={manualRefresh}
          >
            <RefreshCw size={15} />
          </button>
          <button className="sa-btn primary" onClick={create}>
            <Plus size={16} />
            {t('新建事项')}
          </button>
        </div>
        <PetPanel
          open={petOpen}
          snapshot={snapshot}
          workspace={data.workspace}
          demo={demo}
          fetchedAt={snapshotRead.fetchedAt}
          refreshFailed={snapshotRead.failed || !!fatal}
          now={new Date()}
          visit={go}
          receive={requestPetIntake}
        />
        {fatal && (
          <div className="sa-error" role="alert">
            {t('刷新失败。下方为上次读取的内容。')}
            {fatal}
          </div>
        )}
        {data.calendarError && (
          <div className="sa-error">
            {t('工作日历读取异常，当前只显示案内记录。')}
            {data.calendarError}
          </div>
        )}
        <main className="sa-main">
          <div className="sa-view sa-home" hidden={active !== 'home'}>
            {resume.offer && (
              <div className="sa-resume" role="region" aria-label={t('上次工作')}>
                <span>{t('上次有 {n} 个案件标签未关闭', { n: resume.offer.tabs.length })}</span>
                <button className="sa-btn primary" disabled={restoring} onClick={() => void resumeWork()}>
                  {restoring ? t('正在核对…') : t('继续上次工作')}
                </button>
                <button className="sa-btn" disabled={restoring} onClick={resume.dismiss}>
                  {t('清除上次工作')}
                </button>
              </div>
            )}
            <AgentHome
              {...features}
              connections={connections}
              picked={picked}
              rolesRevision={rolesRevision}
              data={data}
              actions={items}
              active={active === 'home'}
              petHints={petOpen}
              petIntake={
                petTicket && {
                  claim: () => claimPetIntake(petTicket),
                  current: () => petHandoff.current(petTicket),
                  finish: () => petHandoff.finish(petTicket),
                }
              }
              onOpen={open}
              onPeek={a.peek}
              onFiles={openFiles}
              onLibrary={() => go('files')}
              onDemo={() => {
                if (!protectDraft()) switchWorkspace(true)
              }}
              onConnect={connect}
              onAttention={openAttention}
              onToday={() => go('today')}
              onCases={() => go('cases')}
              onCalendar={() => go('calendar')}
              onProject={() => go('projects')}
              onTasks={(t) => (t ? agents(t.id, t.branchId, undefined, t.taskId) : go('agents'))}
            />
          </div>
          <SettingsView
            {...features}
            data={data}
            active={active === 'settings'}
            section={section}
            inboxRequest={inboxRequest}
            select={setSection}
            back={back}
            sidebar={sidebar}
            reminders={reminders}
            switchWorkspace={() => {
              if (!sidebar.busy && !protectDraft()) switchWorkspace(!demo)
            }}
            reveal={() => void reveal()}
            manageGrants={() => showGrants('')}
            onModelDirty={markConnection}
            onModelsChanged={reloadProfiles}
            onChannelTask={({ id, branchId, taskId }) => agents(id, branchId, undefined, taskId)}
            onChannelCount={(count) => {
              if (count !== data.channelPending || data.channelProblem) void refresh()
            }}
            onRoleDirty={markRoles}
            onRoleSaved={() => setRolesRevision((n) => n + 1)}
            onChoose={(p) => {
              setPicked({ id: p.id })
              go('home')
            }}
          />
          <div className="sa-view sa-project-view" hidden={active !== 'projects'}>
            {projectVisited && (
              <Projects
                {...features}
                active={active === 'projects'}
                refreshSeq={projectRefresh}
                matters={matters}
                target={projectTarget}
                onDirty={(v) => {
                  projectDirty.current = v
                  syncProtection()
                }}
                onList={() => go('cases')}
                onPeek={a.peek}
                onOpen={open}
                onAgent={agents}
                onNew={create}
              />
            )}
          </div>
          <div className="sa-view" hidden={active !== 'legal-tools'}>
            {active === 'legal-tools' && <LegalToolbox />}
          </div>
          <div className="sa-view" hidden={active !== 'today'}>
            {matters.length || data.events.length || data.exchangePending || data.exchangeProblem ? (
              <Today
                onAttention={openAttention}
                onExchange={() => {
                  go('calendar')
                  requestExchange((t) => t + 1)
                }}
                data={data}
                actions={items}
                a={a}
                onDate={onDate}
                portfolio={() => go('cases')}
              />
            ) : (
              <EmptyStart
                connect={connect}
                create={create}
                demo={() => {
                  if (!protectDraft()) switchWorkspace(true)
                }}
              />
            )}
          </div>
          <div className="sa-view" hidden={active !== 'cases'}>
            <Portfolio
              execute={execute}
              notify={notify}
              matters={matters}
              onPeek={a.peek}
              onOpen={open}
              onLog={(id, bid) => {
                const m = matters.find((x) => x.id === id)
                if (m)
                  a.log(
                    m,
                    m.branches.find((x) => x.id === bid),
                  )
              }}
              onNew={create}
              onConnect={connect}
              onDate={(value) => onDate(value)}
              onProject={(ids, client, kind) => {
                if (ids) projectTo({ ids, client, kind, seq: ++agentSerial.current })
                go('projects')
              }}
              initialFilter={pfilter}
              onFilter={setPfilter}
            />
          </div>
          <div className="sa-view" hidden={active !== 'files'}>
            <Catalog
              {...features}
              active={active === 'files'}
              matters={matters}
              onOpen={openFiles}
              onPeek={a.peek}
              onNew={create}
            />
          </div>
          <div className="sa-view sa-agent-view sa-scroll" hidden={active !== 'agents'}>
            {agentVisited && (
              <AgentDesk
                {...features}
                connections={connections}
                matters={matters}
                active={active === 'agents'}
                target={agentTarget}
                signature={JSON.stringify([data.agentInbox, rolesRevision])}
                onManageRoles={() => openSettings('roles')}
                onPeek={a.peek}
                onNew={create}
                onGrants={(id) => showGrants(id || '')}
                onOpen={(id, bid, section = 'overview', ref) => {
                  if (section === 'read') return openFiles(id, ref, bid)
                  if (section === 'write' && ref) {
                    if (dirtyTabs.current.has(id))
                      return notify(t('该案有未保存的文书。请先保存或放弃编辑，再打开新工作稿。'), 'error')
                    open(id, bid)
                    patchTab(id, { section: 'write', doc: { ...ref }, decision: undefined })
                    return
                  }
                  open(id, bid)
                  if (section !== 'overview') patchTab(id, { section, decision: undefined })
                }}
              />
            )}
          </div>
          <div className="sa-view sa-calendar-wrap" hidden={active !== 'calendar'}>
            <Calendar
              key={calTarget.seq}
              pendingCount={data.exchangePending}
              exchangeRequest={exchangeRequest}
              {...features}
              matters={matters}
              events={data.events}
              initialDate={calTarget.day}
              eventId={calTarget.id}
              onOpen={open}
              onOpenEvent={openEvent}
              onSelectDate={(day) => calendar((t) => ({ ...t, day, id: undefined }))}
            />
          </div>
          {tabs.map((tab) => {
            const present = matters.find((x) => x.id === tab.id)
            const cached = dirtyAttention.current.has(tab.id)
              ? attentionMatter.current.get(tab.id)
              : undefined
            const missing =
              cached?.branches.filter(
                (b) =>
                  dirtyAttention.current.get(tab.id)?.has(b.id) &&
                  !present?.branches.some((x) => x.id === b.id),
              ) || []
            const m = present
              ? missing.length
                ? {
                    ...present,
                    error: present.error || t('程序当前无法读取，显示的是未保存修改时的快照'),
                    branches: [...present.branches, ...missing],
                  }
                : present
              : cached
                ? { ...cached, error: t('案卷当前无法读取，显示的是未保存修改时的快照') }
                : undefined
            return (
              m &&
              (visitedCases.includes(m.id) || active === m.id) && (
                <div key={m.id} hidden={active !== m.id} className="sa-view">
                  <CaseView
                    reviewRefresh={reviewRefresh}
                    demo={demo}
                    {...features}
                    onDirty={(v) => markDraft(m.id, v)}
                    onReviewDirty={(v) => {
                      if (v) reviewDirtyTabs.current.add(m.id)
                      else reviewDirtyTabs.current.delete(m.id)
                    }}
                    onLabels={(p) => markLabels(m.id, p)}
                    attention={data.attention ?? []}
                    attentionProblem={!!data.attentionProblem}
                    onAttentionDirty={(branch, dirty) => markAttention(m, branch, dirty)}
                    attentionFocus={attentionFocus?.id === m.id ? attentionFocus : undefined}
                    events={data.events.filter((e) => e.matterId === m.id)}
                    m={m}
                    tab={tab}
                    setTab={(delta) => patchTab(m.id, delta)}
                    a={a}
                    back={back}
                  />
                </div>
              )
            )
          })}
        </main>
      </div>
      {search && (
        <Modal title={t('查案与快看')} close={() => showSearch(false)} wide>
          <div className="sa-modal-body sa-scroll">
            <div className="sa-searchinput">
              <Search size={17} />
              <input
                type="search"
                data-focus
                value={query}
                placeholder={t('案名、客户、负责人或下一步')}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && matches[0] && !e.nativeEvent.isComposing) a.peek(matches[0].id)
                }}
              />
            </div>
            <div className="sa-sresults">
              {matches.map((m) => (
                <div key={m.id}>
                  <button onClick={() => a.peek(m.id)}>
                    <span>
                      <strong>{m.name}</strong>
                      <small>
                        {m.client || t('客户待补')} ·{' '}
                        {m.branches.map((b) => b.name).join(' / ') || t('原卷只读')}
                      </small>
                    </span>
                    <span>{t('快看')}</span>
                  </button>
                  {m.writable && m.status !== 'archived' && (
                    <button
                      className="sa-icon"
                      title={t('交给助理')}
                      aria-label={t('交办{name}', { name: m.name })}
                      onClick={() => agents(m.id)}
                    >
                      <Bot size={17} />
                    </button>
                  )}
                  <button
                    className="sa-icon"
                    title={t('打开全案')}
                    aria-label={t('打开{name}', { name: m.name })}
                    onClick={() => open(m.id)}
                  >
                    <ArrowRight size={16} />
                  </button>
                </div>
              ))}
            </div>
            {!matches.length && <div className="sa-empty">{t('没有找到对应事项')}</div>}
          </div>
        </Modal>
      )}
      {grantsFor !== undefined && (
        <Grants
          matters={matters}
          execute={execute}
          notify={notify}
          initial={grantsFor}
          close={() => showGrants(undefined)}
        />
      )}
      {selected && <Peek m={selected} a={a} close={() => setPeek('')} />}
      {eventForm && <EventForm {...features} input={eventForm} close={() => setEventForm(undefined)} />}
      {form && (
        <MatterForm
          form={form}
          demo={demo}
          execute={execute}
          close={() => setForm(undefined)}
          finished={finish}
        />
      )}
      {notice && (
        <button className={'sa-toast ' + notice.type} role="status" onClick={() => setNotice(undefined)}>
          {notice.type === 'error' ? <CircleAlert size={16} /> : <Check size={16} />}
          {notice.message}
          <X size={13} />
        </button>
      )}
    </div>
  )
}
