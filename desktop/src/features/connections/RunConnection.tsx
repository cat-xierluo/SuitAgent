import { locale, t } from '../../i18n'
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowUpRight, FileCheck2, LockKeyhole, Settings2 } from '../../icons'
import type { Execute, Matter } from '../../types'
import { errorText, makeId } from '../../model'
import type { Task } from '../agents'
import { selectable, usable, type ConnectionOptions, type Routes } from './types'
import { ModelPicker } from './ModelPicker'
import {
  connectionLabel,
  connectionLabelConflict,
  connectionSnapshot,
  snapshotLabel,
  type ConnectionSnapshot,
} from './displayLabel'
import { restoreFocus } from './restoreFocus'
import { useWorkspaceScope } from './WorkspaceScope'
import { notIssued } from './scopedInvoke'
import { advertisedOutputProtocol, previewMatchesOutput, type OutputProtocol } from './outputProtocol'
import './send.css'

type Props = ConnectionOptions & {
  execute: Execute
  task: Task
  matter?: Matter
  initialId?: string
  initialRevision?: number
  onResult: (task: Task) => Promise<void>
  onRecheck: () => Promise<void>
  disabled: boolean
}
type Bound = {
  id: string
  taskId: string
  revision: number
  connectionId: string
  connectionRevision: number
  modelOverride?: string
  outputProtocol?: OutputProtocol
}
type Preview = {
  approvalId: string
  sourceStamp: string
  name: string
  kind: 'harness' | 'api'
  protocol: string
  destination: string
  model: string
  system: string
  prompt: string
  body: unknown
  stdin: string | null
  sources: { path: string; page?: number }[]
  uncertain: boolean
  expiresAt: number
  outputProtocol?: unknown
}
// The server-issued deadline remains authoritative. A local deadline may only
// shorten the confirmation window, including if the wall clock moves backward.
type Deadline = { wall: number; monotonic: number }
type OutputChoice = {
  scope: object
  taskId: string
  matterId: string
  taskRevision: number
  profileId: string
  profileRevision: number
  protocol: OutputProtocol
}
const outputLabel = (protocol: OutputProtocol) =>
  protocol === 'codex-jsonl' ? t('Codex JSONL（结构化终态）') : t('Claude JSON（结构化终态）')
function previewDeadline(expiresAt: number): Deadline | undefined {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0 || expiresAt > Number.MAX_SAFE_INTEGER / 1000)
    return undefined
  const wall = expiresAt * 1000
  return { wall, monotonic: performance.now() + Math.max(0, Math.min(600_000, wall - Date.now())) }
}
function remaining(deadline: Deadline) {
  return Math.min(deadline.wall - Date.now(), deadline.monotonic - performance.now())
}
export function Sheet({
  label,
  onCancel,
  busy,
  children,
  className = '',
  returnFocus,
  fallbackFocus,
}: {
  label: string
  onCancel: () => void
  busy: boolean
  children: ReactNode
  className?: string
  returnFocus?: RefObject<HTMLElement | null>
  fallbackFocus?: RefObject<HTMLElement | null>
}) {
  const node = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = node.current!
    el.showModal()
    return () => {
      el.close()
      if (returnFocus) queueMicrotask(() => restoreFocus(returnFocus.current, fallbackFocus?.current ?? null))
    }
  }, [])
  return (
    <dialog
      className={'cn-sheet ' + className}
      ref={node}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onCancel()
      }}
      aria-label={label}
      aria-busy={busy}
    >
      {children}
    </dialog>
  )
}

export function RunConnection({
  execute: originalExecute,
  task,
  matter,
  initialId,
  initialRevision,
  profiles,
  profileRead,
  disabled,
  onConnections,
  onResult,
  onRecheck,
  reloadProfiles,
  requestState,
}: Props) {
  const scope = useWorkspaceScope()
  const execute = scope?.execute ?? originalExecute
  const [choice, choose] = useState(initialId || '')
  const taskScope = useRef(scope?.identity)
  const wrongScope = taskScope.current !== scope?.identity
  const [model, setModel] = useState('')
  const [outputChoice, setOutputChoice] = useState<OutputChoice>()
  const selectedOutput =
    outputChoice?.taskId === task.taskId && outputChoice.matterId === task.id ? outputChoice : undefined

  const [selectedRevision, setSelectedRevision] = useState<number | undefined>(initialRevision)
  const [routes, setRoutes] = useState<Routes>()
  const [routeError, setRouteError] = useState(false)
  const [recommended, setRecommended] = useState(false)
  const touched = useRef(!!initialId)
  const [pair, present] = useState<{
    bound: Bound
    preview: Preview
    display: ConnectionSnapshot
    scope?: object
    selection: string
    deadline: Deadline
  }>()
  const [, refreshDeadline] = useState(0)
  const [issue, fail] = useState('')
  const [pending, setPending] = useState<'preview' | 'send' | ''>('')
  const action = useRef(false)
  const actionOwner = useRef<object | undefined>(undefined)
  const mounted = useRef(false)
  const ticket = useRef('')
  const label = useId()
  const formatId = useId()
  const lastScope = useRef(scope?.identity)
  useEffect(() => {
    if (lastScope.current !== scope?.identity) {
      lastScope.current = scope?.identity
      ticket.current = ''
      actionOwner.current = undefined
      action.current = false
      setPending('')
      present(undefined)
    }
  }, [scope?.identity])
  const profile = wrongScope ? undefined : profiles.find((p) => p.id === choice)
  const listUsable = profileRead === undefined || profileRead === 'ready'
  const conflict = !!profile && connectionLabelConflict(profile, profiles)
  const chosenLabel = useRef<{ id: string; snapshot: ConnectionSnapshot } | undefined>(undefined)
  if (listUsable && profile && (!scope || selectedRevision === profile.revision))
    chosenLabel.current = { id: profile.id, snapshot: connectionSnapshot(profile, profiles) }
  const previousDisplay = chosenLabel.current?.id === choice ? chosenLabel.current.snapshot : undefined
  const removed = !wrongScope && profileRead === 'ready' && !profile && !!previousDisplay
  const stale = !!choice && (!listUsable || !profile || selectedRevision !== profile.revision)
  const staleLabel = removed
    ? t('{name}（已移除）', { name: snapshotLabel({ ...previousDisplay, name: '' }) })
    : previousDisplay
      ? snapshotLabel(previousDisplay)
      : t('接入已变更')
  const route = routes?.routes.find((item) => item.roleId === task.roleId)
  const matchesRecommendation = (data: Routes | undefined) => {
    const item = data?.routes.find((r) => r.roleId === task.roleId)
    return (
      !!item &&
      item.state === 'ready' &&
      !!profile &&
      !conflict &&
      item.profileId === profile.id &&
      item.profileRevision === profile.revision &&
      item.model === (profile.kind === 'api' ? model || profile.model : profile.model)
    )
  }
  const routeValid = matchesRecommendation(routes)
  const pendingReceipt = scope?.sendPending(task.taskId)
  const [changed, setChanged] = useState(false)
  const invalidateRecommendation = () => {
    // Keep manual choices. An automatic selection may never silently jump to a different destination.
    setRecommended(false)
    setChanged(true)
    setSelectedRevision(undefined)
  }
  const baseDestination =
    !wrongScope &&
    listUsable &&
    !conflict &&
    usable(profile, model || profile?.model) &&
    (!scope || profile?.kind !== 'harness' || scope.status(profile) === 'matched') &&
    selectedRevision === profile?.revision &&
    (!recommended || routeValid) &&
    (profile?.kind !== 'api' || !model || [profile.model, ...profile.models].includes(model))
  const capability =
    scope && scope.isCurrent() && baseDestination ? advertisedOutputProtocol(profile) : undefined
  // A previously explicit selection never silently turns into text when the
  // current runtime, scope, task or capability changes. A new task starts at text.
  const outputValid =
    !selectedOutput ||
    (!!scope &&
      scope.identity === selectedOutput.scope &&
      selectedOutput.taskRevision === task.revision &&
      profile?.id === selectedOutput.profileId &&
      profile.revision === selectedOutput.profileRevision &&
      capability === selectedOutput.protocol)
  const validDestination = baseDestination && outputValid
  const canSend = validDestination && !pendingReceipt
  const unavailable = disabled || !!pending || wrongScope
  const selectionKey = JSON.stringify([
    task.id,
    task.taskId,
    task.revision,
    choice,
    selectedRevision,
    model,
    selectedOutput?.protocol,
    outputValid,
  ])
  const latestSelection = useRef({ key: selectionKey, ready: validDestination && !disabled })
  latestSelection.current = { key: selectionKey, ready: validDestination && !disabled }
  const sameSelection = () => latestSelection.current.key === selectionKey
  const preview = pair?.preview
  const expired = !!pair && remaining(pair.deadline) <= 0
  useEffect(() => {
    if (!pair) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const update = () => {
      clearTimeout(timer)
      refreshDeadline((n) => n + 1)
      const delay = remaining(pair.deadline)
      if (delay > 0) timer = setTimeout(update, delay + 1)
    }
    update()
    window.addEventListener('focus', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', update)
      document.removeEventListener('visibilitychange', update)
    }
  }, [pair])
  useEffect(() => {
    if (scope && !wrongScope && previousDisplay && (profileRead === 'failed' || (listUsable && stale)))
      setSelectedRevision(undefined)
  }, [scope, wrongScope, previousDisplay, profileRead, listUsable, stale])
  useEffect(() => {
    if (!scope && initialId && choice === initialId && selectedRevision === undefined && profile)
      setSelectedRevision(profile.revision)
  }, [scope, initialId, choice, selectedRevision, profile])
  useEffect(() => {
    let live = true
    setRoutes(undefined)
    setRouteError(false)
    void execute<Routes>('connection.routes', {})
      .then((result) => {
        if (live) setRoutes(result)
      })
      .catch(() => {
        if (live) setRouteError(true)
      })
    return () => {
      live = false
    }
  }, [execute, task.roleId, profiles])
  useEffect(() => {
    if (recommended && !pending && !pair && (routeError || (routes && !routeValid)))
      invalidateRecommendation()
  }, [recommended, pending, pair, routeError, routes, routeValid])
  const applyRecommendation = () => {
    if (!routes || wrongScope || !listUsable) return
    const suggestion = routes.routes.find((item) => item.roleId === task.roleId)
    if (!suggestion) return
    const p = profiles.find((item) => item.id === suggestion.profileId)
    if (
      suggestion.state !== 'ready' ||
      !p ||
      connectionLabelConflict(p, profiles) ||
      (scope && p.kind === 'harness' && scope.status(p) !== 'matched') ||
      p.revision !== suggestion.profileRevision ||
      !usable(p, suggestion.model) ||
      (p.kind === 'api' && ![p.model, ...p.models].includes(suggestion.model))
    )
      return
    choose(p.id)
    setSelectedRevision(p.revision)
    setModel(p.kind === 'api' ? suggestion.model : '')
    setOutputChoice(undefined)
    setRecommended(true)
    setChanged(false)
    fail('')
    touched.current = true
  }
  useEffect(() => {
    if (!touched.current) applyRecommendation()
  }, [routes, profiles, task.roleId, listUsable])
  const dismiss = (approvalId: string) => {
    if (approvalId) void execute('connection.dismiss', { approvalId }).catch(() => {})
  }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (ticket.current) void execute('connection.dismiss', { approvalId: ticket.current }).catch(() => {})
    }
  }, [execute])
  const cancel = () => {
    if (action.current) return
    dismiss(ticket.current)
    ticket.current = ''
    present(undefined)
  }
  const read = async () => {
    if (
      !profile ||
      !canSend ||
      unavailable ||
      action.current ||
      !matter ||
      !mounted.current ||
      !sameSelection() ||
      !latestSelection.current.ready ||
      (scope && !scope.isCurrent())
    )
      return
    const bound = {
      id: task.id,
      taskId: task.taskId,
      revision: task.revision,
      connectionId: profile.id,
      connectionRevision: profile.revision,
      ...(profile.kind === 'api' && model ? { modelOverride: model } : {}),
      ...(selectedOutput ? { outputProtocol: selectedOutput.protocol } : {}),
    }
    action.current = true
    const owner = {}
    actionOwner.current = owner
    const currentAction = () => actionOwner.current === owner && (!scope || scope.isCurrent())
    setPending('preview')
    fail('')
    try {
      if (recommended) {
        const latest = await execute<Routes>('connection.routes', {})
        if (!mounted.current || !currentAction()) return
        setRoutes(latest)
        if (!matchesRecommendation(latest)) {
          invalidateRecommendation()
          return
        }
      }
      if (scope && profile.kind === 'harness' && scope.status(profile) !== 'matched') return
      const data = scope
        ? await scope.executeTracked<Preview>(
            'connection.preview',
            bound,
            () => {},
            () => mounted.current && currentAction() && sameSelection() && latestSelection.current.ready,
          )
        : await execute<Preview>('connection.preview', bound)
      if (
        !mounted.current ||
        !currentAction() ||
        !sameSelection() ||
        (bound.outputProtocol && !latestSelection.current.ready)
      ) {
        dismiss(data.approvalId)
        return
      }
      // A host that ignored an optional flag cannot be allowed to issue a send.
      // The default is also exact: no structured field was chosen.
      if (!previewMatchesOutput(bound.outputProtocol, data)) {
        dismiss(data.approvalId)
        fail(t('预览未核实所选答复格式，本次未发送。请重新预览。'))
        return
      }
      const deadline = previewDeadline(data.expiresAt)
      if (!deadline || remaining(deadline) <= 0) {
        dismiss(data.approvalId)
        fail(t('本次预览已过期或期限无法核对，请重新预览。'))
        return
      }
      ticket.current = data.approvalId
      present({
        bound,
        preview: data,
        display: connectionSnapshot({ id: bound.connectionId, name: data.name }, profiles),
        scope: scope?.identity,
        selection: selectionKey,
        deadline,
      })
    } catch (e) {
      if (!currentAction()) return
      fail(errorText(e))
      await Promise.allSettled([onRecheck(), reloadProfiles()])
    } finally {
      if (currentAction() && mounted.current) {
        actionOwner.current = undefined
        action.current = false
        setPending('')
      }
    }
  }
  const send = async () => {
    if (
      !pair ||
      !mounted.current ||
      (scope && !scope.isCurrent()) ||
      pair.selection !== selectionKey ||
      !sameSelection() ||
      !latestSelection.current.ready ||
      pair.scope !== scope?.identity ||
      unavailable ||
      action.current ||
      ticket.current !== pair.preview.approvalId ||
      !previewMatchesOutput(pair.bound.outputProtocol, pair.preview) ||
      !canSend ||
      (scope && profile?.kind === 'harness' && scope.status(profile) !== 'matched')
    )
      return
    if (remaining(pair.deadline) <= 0) {
      refreshDeadline((n) => n + 1)
      return
    }
    const { bound, preview, deadline } = pair
    const attemptId = makeId()
    if (
      scope &&
      !scope.beginSend({
        matterId: task.id,
        taskId: task.taskId,
        requestId: task.requestId,
        approvalId: preview.approvalId,
        attemptId,
      })
    )
      return
    ticket.current = ''
    action.current = true
    const owner = {}
    actionOwner.current = owner
    const currentAction = () => actionOwner.current === owner && (!scope || scope.isCurrent())
    setPending('send')
    requestState(true)
    let issued = false
    const canIssue = () =>
      mounted.current &&
      currentAction() &&
      sameSelection() &&
      latestSelection.current.ready &&
      (issued || remaining(deadline) > 0)
    const markIssued = () => {
      issued = true
    }
    try {
      const params = {
        ...bound,
        approvalId: preview.approvalId,
        sourceStamp: preview.sourceStamp,
        acknowledgeUncertain: preview.uncertain,
        confirm: true,
      }
      const result = scope
        ? await scope.executeTracked<Task>('connection.generate', params, markIssued, canIssue)
        : await (() => {
            // The non-scoped path is issued synchronously at this boundary.
            if (remaining(deadline) <= 0) return Promise.reject(new Error('expired preview'))
            markIssued()
            return execute<Task>('connection.generate', params)
          })()
      if (!currentAction() || !sameSelection() || !mounted.current) {
        scope?.settleSend(task.taskId, attemptId, preview.approvalId, 'unknown')
        return
      }
      scope?.finishSend(task.taskId, attemptId, preview.approvalId)
      present(undefined)
      try {
        await onResult(result)
      } catch {
        if (currentAction()) fail(t('已收到答复，请刷新助理任务。不要再次发送。'))
      }
    } catch (error) {
      if (!issued && remaining(deadline) <= 0 && currentAction() && (!scope || notIssued(error))) {
        // A local expiry during the source probe is not an unknown dispatch.
        // Only discard our exact attempt, never a request that has been issued.
        scope?.finishSend(task.taskId, attemptId, preview.approvalId)
        dismiss(preview.approvalId)
        present(undefined)
        fail(t('本次预览已过期或期限无法核对，请重新预览。'))
        return
      }
      scope?.settleSend(
        task.taskId,
        attemptId,
        preview.approvalId,
        notIssued(error) ? 'not-issued' : 'unknown',
      )
      if (!scope) dismiss(preview.approvalId)
      if (!currentAction()) return
      if (profile?.kind === 'harness') scope?.invalidate(profile.id)
      present(undefined)
      fail(
        t(
          notIssued(error)
            ? '来源核对未通过，本次发送未发出。'
            : '上次发送结果待核，请核对原任务与服务记录，系统不会自动重发。',
        ),
      )
      await Promise.allSettled([onRecheck(), reloadProfiles()])
    } finally {
      requestState(false)
      if (currentAction() && mounted.current) {
        actionOwner.current = undefined
        action.current = false
        setPending('')
      }
    }
  }
  return (
    <div className="cn-run">
      <div className="cn-run-line">
        <LockKeyhole size={14} aria-hidden="true" />
        {profiles.length || choice ? (
          <>
            <select
              aria-label={t('接入方式')}
              value={stale ? 'stale-selection' : choice}
              onChange={(e) => {
                const value = e.target.value
                const chosen = profiles.find((item) => item.id === value)
                if (!listUsable || wrongScope || (value && !chosen)) return
                if (chosen && connectionLabelConflict(chosen, profiles)) {
                  fail(t('接入标记冲突，请先核对设置。'))
                  return
                }
                if (
                  chosen &&
                  (!selectable(chosen) ||
                    (scope && chosen.kind === 'harness' && scope.status(chosen) !== 'matched'))
                )
                  return
                touched.current = true
                setRecommended(false)
                setChanged(false)
                choose(value)
                setSelectedRevision(chosen?.revision)
                setModel('')
                setOutputChoice(undefined)
                fail('')
              }}
              disabled={unavailable}
            >
              <option value="">{t('选择模型服务或本机助理')}</option>
              {stale && (
                <option value="stale-selection" disabled>
                  {staleLabel}
                </option>
              )}
              {!wrongScope &&
                profiles.map((p) => (
                  <option
                    key={p.id}
                    value={p.id}
                    disabled={
                      !listUsable ||
                      !selectable(p) ||
                      connectionLabelConflict(p, profiles) ||
                      (!!scope && p.kind === 'harness' && scope.status(p) !== 'matched')
                    }
                  >
                    {connectionLabel(p, profiles)}
                    {connectionLabelConflict(p, profiles) ? t('（标记冲突）') : ''}
                    {selectable(p) && (!scope || p.kind !== 'harness' || scope.status(p) === 'matched')
                      ? ''
                      : t('（请检查设置）')}
                  </option>
                ))}
            </select>
            <button
              type="button"
              className="cn-action"
              disabled={!canSend || !matter || unavailable}
              onClick={read}
            >
              {pending === 'preview' ? t('准备预览…') : pending === 'send' ? t('等待答复…') : t('预览发送')}{' '}
              <ArrowUpRight size={13} />
            </button>
          </>
        ) : (
          <span>{t('还可交给模型服务或本机助理')}</span>
        )}
        <button
          type="button"
          className="cn-link"
          title={t('前往设置 · 模型与 Agent')}
          aria-label={t('设置模型与 Agent')}
          disabled={unavailable}
          onClick={onConnections}
        >
          <Settings2 size={15} />
          {!profiles.length && t(' 设置接入')}
        </button>
      </div>
      {changed && (
        <p role="status">
          {t('岗位推荐已更改或失效，请重新选择。')}{' '}
          {route?.state === 'ready' &&
            profiles.some(
              (p) =>
                p.id === route.profileId && p.revision === route.profileRevision && usable(p, route.model),
            ) && (
              <button type="button" className="cn-link" disabled={unavailable} onClick={applyRecommendation}>
                {t('使用当前推荐')}
              </button>
            )}
        </p>
      )}
      {recommended && routeValid && (
        <p className="cn-recommended">
          {t('已按「{role}」推荐预选，可为本次改选。', { role: task.roleName })}
        </p>
      )}
      {!initialId &&
        !choice &&
        route &&
        (route.state !== 'ready' ||
          (profiles.length > 0 &&
            !profiles.some(
              (p) =>
                p.id === route.profileId &&
                p.revision === route.profileRevision &&
                usable(p, route.model) &&
                (p.kind !== 'api' || [p.model, ...p.models].includes(route.model)),
            ))) && (
          <p role="status">{t('{role}的推荐暂不可用，请本人重新选择。', { role: task.roleName })}</p>
        )}
      {routeError && <p role="status">{t('未能读取岗位推荐，请本人选择服务。')}</p>}
      {profile?.kind === 'api' && (
        <ModelPicker
          key={profile.id}
          profile={profile}
          value={model || profile.model}
          label={t('本次型号')}
          disabled={unavailable}
          onChange={(value) => {
            touched.current = true
            setRecommended(false)
            setModel(value)
            fail('')
          }}
        />
      )}
      {capability && outputValid && (
        <>
          <div className="cn-run-line">
            <label htmlFor={formatId}>{t('本次答复格式')}</label>
            <select
              id={formatId}
              aria-label={t('本次答复格式')}
              value={selectedOutput?.protocol || ''}
              disabled={unavailable || !!pendingReceipt}
              onChange={(e) => {
                if (!scope || !profile || !scope.isCurrent() || unavailable || pendingReceipt) return
                const value = e.target.value
                if (value === '') {
                  setOutputChoice(undefined)
                  return
                }
                if (value !== capability) return
                touched.current = true
                setOutputChoice({
                  scope: scope.identity,
                  taskId: task.taskId,
                  matterId: task.id,
                  taskRevision: task.revision,
                  profileId: profile.id,
                  profileRevision: profile.revision,
                  protocol: capability,
                })
                fail('')
              }}
            >
              <option value="">{t('默认文本答复')}</option>
              <option value={capability}>{outputLabel(capability)}</option>
            </select>
          </div>
          <p className="cn-recommended">
            {t('当前内核支持此适配器格式，不代表已安装程序版本支持。仅本次使用，失败不自动回退。')}
          </p>
        </>
      )}
      {selectedOutput && !outputValid && (
        <p role="status">
          {t('所选结构化答复格式当前不可用，请重新核对程序或明确改用文本。')}{' '}
          <button
            type="button"
            className="cn-link"
            disabled={unavailable || !!pendingReceipt}
            onClick={() => {
              setOutputChoice(undefined)
              fail('')
            }}
          >
            {t('明确改用文本')}
          </button>
        </p>
      )}
      {choice && !canSend && <p>{t('服务可能已更改或不可用，请重新选择，或前往设置检查。')}</p>}
      {conflict && <p role="status">{t('接入标记冲突，请先核对设置。')}</p>}
      {scope && profile?.kind === 'harness' && scope.status(profile) !== 'matched' && (
        <p role="status">
          {t('程序身份需要重新核对，请主动刷新检测；若程序已变化，请重新启用。')}{' '}
          <button type="button" className="cn-link" disabled={unavailable} onClick={onConnections}>
            {t('设置模型与 Agent')}
          </button>
        </p>
      )}
      {issue && <p role="alert">{issue}</p>}
      {pendingReceipt && (
        <p role="status">
          {t(
            pendingReceipt.stage === 'pending'
              ? '等待答复…'
              : pendingReceipt.stage === 'not-issued'
                ? '来源核对未通过，本次发送未发出。'
                : '上次发送结果待核，请核对原任务与服务记录，系统不会自动重发。',
          )}{' '}
          {pendingReceipt.requestId} · {pendingReceipt.taskId} · {pendingReceipt.approvalId}{' '}
          <button type="button" className="cn-link" onClick={() => void onRecheck()}>
            {t('刷新任务')}
          </button>{' '}
          <button
            type="button"
            className="cn-link"
            disabled={pendingReceipt.stage === 'pending'}
            onClick={() =>
              scope?.acknowledgeSend(task.taskId, pendingReceipt.attemptId, pendingReceipt.approvalId)
            }
          >
            {t('已核对记录，重新预览')}
          </button>
        </p>
      )}
      {pair && preview && (
        <Sheet label={t('确认发送内容')} busy={!!pending} onCancel={cancel}>
          <header>
            <span className="cn-eyebrow">
              <FileCheck2 size={16} /> {task.roleName} {t('· 发送前核对')}
            </span>
            <h2 id={label}>
              {matter?.name} <span>／ {matter?.branches.find((b) => b.id === task.branchId)?.name}</span>
            </h2>
          </header>
          <div className="cn-payload" tabIndex={0}>
            <div className="cn-destination">
              <b>
                {snapshotLabel(pair.display)} · {preview.model || t('程序默认模型')}
              </b>
              <span>
                {preview.kind === 'harness' ? t('本机程序') : preview.protocol} · {preview.destination}
              </span>
            </div>
            {pair.bound.outputProtocol && (
              <p>{t('本次答复格式：{format}', { format: outputLabel(pair.bound.outputProtocol) })}</p>
            )}
            <p className="cn-risk">
              {preview.kind === 'harness'
                ? t('即将启动此程序并把下方文本交给它。它拥有独立权限，可能使用默认登录或联网。')
                : t('请核对接收地址。本机网关也可能转发至外部服务。')}{' '}
              {preview.kind === 'harness' ? t(profile?.detail || '') : ''} {t('对方可能记录内容并计费。')}
            </p>
            {preview.uncertain && (
              <p className="cn-caution" role="alert">
                {t('上次请求未能确认结果，可能已经送达。请先核对服务记录，再决定是否重新发送。')}
              </p>
            )}
            {preview.sources?.length > 0 && (
              <div className="cn-sources">
                <b>{t('引用材料')}</b>
                {preview.sources.map((ref, i) => (
                  <span key={i}>
                    {ref.path}
                    {ref.page ? t(' · 第 {page} 页', { page: ref.page }) : ''}
                  </span>
                ))}
              </div>
            )}
            {preview.kind === 'harness' ? (
              <>
                <h3>{t('传给本机程序的全文')}</h3>
                <pre>{preview.stdin}</pre>
              </>
            ) : (
              <>
                <h3>{t('系统指令')}</h3>
                <pre>{preview.system}</pre>
                <h3>{t('任务与案情原文')}</h3>
                <pre>{preview.prompt}</pre>
                <details>
                  <summary>{t('查看完整请求正文')}</summary>
                  <pre>{JSON.stringify(preview.body, null, 2)}</pre>
                </details>
              </>
            )}
          </div>
          <footer>
            <small role="status">
              {pending === 'send'
                ? t('已提交，请等待答复…')
                : expired
                  ? t('本次预览已过期或期限无法核对，请重新预览。')
                  : t('本次预览有效期至 {time}，交回后由你复核。', {
                      time: new Date(pair.deadline.wall).toLocaleTimeString(locale()),
                    })}
            </small>
            <button type="button" disabled={!!pending} onClick={cancel}>
              {t('取消')}
            </button>
            <button
              type="button"
              disabled={!!pending || disabled || !canSend || expired || pair?.selection !== selectionKey}
              className="cn-action"
              onClick={send}
            >
              {pending === 'send' ? t('等待答复…') : preview.uncertain ? t('确认再次发送') : t('确认发送')}
            </button>
          </footer>
        </Sheet>
      )}
    </div>
  )
}
