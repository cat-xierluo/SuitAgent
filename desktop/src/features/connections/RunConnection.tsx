import { locale, t } from '../../i18n'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, FileCheck2, LockKeyhole, Settings2 } from '../../icons'
import type { Execute, Matter } from '../../types'
import { errorText } from '../../model'
import type { Task } from '../agents'
import { selectable, usable, type ConnectionOptions, type Routes } from './types'
import { ModelPicker } from './ModelPicker'
import { previewDeadline, remainingPreview, type PreviewDeadline } from './previewDeadline'
import './send.css'

type Props = ConnectionOptions & {
  execute: Execute
  task: Task
  matter?: Matter
  initialId?: string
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
}
export function Sheet({
  label,
  onCancel,
  busy,
  children,
  className = '',
}: {
  label: string
  onCancel: () => void
  busy: boolean
  children: ReactNode
  className?: string
}) {
  const node = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = node.current!
    el.showModal()
    return () => el.close()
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
  execute,
  task,
  matter,
  initialId,
  profiles,
  disabled,
  onConnections,
  onResult,
  onRecheck,
  reloadProfiles,
  requestState,
}: Props) {
  const [choice, choose] = useState(initialId || '')
  const [model, setModel] = useState('')
  const [selectedRevision, setSelectedRevision] = useState<number>()
  const [routes, setRoutes] = useState<Routes>()
  const [routeError, setRouteError] = useState(false)
  const [recommended, setRecommended] = useState(false)
  const touched = useRef(!!initialId)
  const [pair, present] = useState<{ bound: Bound; preview: Preview; deadline: PreviewDeadline }>()
  const [, refreshDeadline] = useState(0)
  const [issue, fail] = useState('')
  const [pending, setPending] = useState<'preview' | 'send' | ''>('')
  const action = useRef(false)
  const mounted = useRef(false)
  const ticket = useRef('')
  const label = useId()
  const profile = profiles.find((p) => p.id === choice)
  const route = routes?.routes.find((item) => item.roleId === task.roleId)
  const matchesRecommendation = (data: Routes | undefined) => {
    const item = data?.routes.find((r) => r.roleId === task.roleId)
    return (
      !!item &&
      item.state === 'ready' &&
      !!profile &&
      item.profileId === profile.id &&
      item.profileRevision === profile.revision &&
      item.model === (profile.kind === 'api' ? model || profile.model : profile.model)
    )
  }
  const routeValid = matchesRecommendation(routes)
  const [changed, setChanged] = useState(false)
  const invalidateRecommendation = () => {
    // Keep manual choices. An automatic selection may never silently jump to a different destination.
    setRecommended(false)
    setChanged(true)
    choose('')
    setSelectedRevision(undefined)
    setModel('')
  }
  const canSend =
    usable(profile, model || profile?.model) &&
    selectedRevision === profile?.revision &&
    (!recommended || routeValid) &&
    (profile?.kind !== 'api' || !model || [profile.model, ...profile.models].includes(model))
  const unavailable = disabled || !!pending
  const preview = pair?.preview
  const expired = !!pair && remainingPreview(pair.deadline) <= 0
  useEffect(() => {
    if (!pair) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const update = () => {
      clearTimeout(timer)
      refreshDeadline((n) => n + 1)
      const delay = remainingPreview(pair.deadline)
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
    if (initialId && choice === initialId && selectedRevision === undefined && profile)
      setSelectedRevision(profile.revision)
  }, [initialId, choice, selectedRevision, profile])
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
    if (!routes) return
    const suggestion = routes.routes.find((item) => item.roleId === task.roleId)
    if (!suggestion) return
    const p = profiles.find((item) => item.id === suggestion.profileId)
    if (
      suggestion.state !== 'ready' ||
      !p ||
      p.revision !== suggestion.profileRevision ||
      !usable(p, suggestion.model) ||
      (p.kind === 'api' && ![p.model, ...p.models].includes(suggestion.model))
    )
      return
    choose(p.id)
    setSelectedRevision(p.revision)
    setModel(p.kind === 'api' ? suggestion.model : '')
    setRecommended(true)
    setChanged(false)
    fail('')
    touched.current = true
  }
  useEffect(() => {
    if (!touched.current) applyRecommendation()
  }, [routes, profiles, task.roleId])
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
    if (!profile || !canSend || unavailable || action.current || !matter) return
    const bound = {
      id: task.id,
      taskId: task.taskId,
      revision: task.revision,
      connectionId: profile.id,
      connectionRevision: profile.revision,
      ...(profile.kind === 'api' && model ? { modelOverride: model } : {}),
    }
    action.current = true
    setPending('preview')
    fail('')
    try {
      if (recommended) {
        const latest = await execute<Routes>('connection.routes', {})
        if (!mounted.current) return
        setRoutes(latest)
        if (!matchesRecommendation(latest)) {
          invalidateRecommendation()
          return
        }
      }
      const data = await execute<Preview>('connection.preview', bound)
      if (!mounted.current) {
        dismiss(data.approvalId)
        return
      }
      const deadline = previewDeadline(data.expiresAt)
      if (!deadline || remainingPreview(deadline) <= 0) {
        dismiss(data.approvalId)
        fail(t('本次预览已过期或期限无法核对，请重新预览。'))
        return
      }
      ticket.current = data.approvalId
      present({ bound, preview: data, deadline })
    } catch (e) {
      fail(errorText(e))
      await Promise.allSettled([onRecheck(), reloadProfiles()])
    } finally {
      action.current = false
      setPending('')
    }
  }
  const send = async () => {
    if (!pair || unavailable || action.current || ticket.current !== pair.preview.approvalId) return
    if (remainingPreview(pair.deadline) <= 0) {
      refreshDeadline((n) => n + 1)
      return
    }
    const { bound, preview, deadline } = pair
    ticket.current = ''
    action.current = true
    setPending('send')
    requestState(true)
    try {
      // No send has been issued yet. Recheck immediately at the local dispatch boundary.
      if (remainingPreview(deadline) <= 0) {
        dismiss(preview.approvalId)
        present(undefined)
        fail(t('本次预览已过期或期限无法核对，请重新预览。'))
        return
      }
      const result = await execute<Task>('connection.generate', {
        ...bound,
        approvalId: preview.approvalId,
        sourceStamp: preview.sourceStamp,
        acknowledgeUncertain: preview.uncertain,
        confirm: true,
      })
      present(undefined)
      try {
        await onResult(result)
      } catch {
        fail(t('已收到答复，请刷新助理任务。不要再次发送。'))
      }
    } catch (e) {
      dismiss(preview.approvalId)
      present(undefined)
      fail(errorText(e) + t(' 请先核对任务与服务记录，系统不会自动重发。'))
      await Promise.allSettled([onRecheck(), reloadProfiles()])
    } finally {
      requestState(false)
      action.current = false
      setPending('')
    }
  }
  return (
    <div className="cn-run">
      <div className="cn-run-line">
        <LockKeyhole size={14} aria-hidden="true" />
        {profiles.length ? (
          <>
            <select
              aria-label={t('接入方式')}
              value={choice}
              onChange={(e) => {
                touched.current = true
                setRecommended(false)
                setChanged(false)
                choose(e.target.value)
                setSelectedRevision(profiles.find((item) => item.id === e.target.value)?.revision)
                setModel('')
                fail('')
              }}
              disabled={unavailable}
            >
              <option value="">{t('选择模型服务或本机助理')}</option>
              {choice && !profile && (
                <option value={choice} disabled>
                  {t('接入已移除')}
                </option>
              )}
              {profiles.map((p) => (
                <option key={p.id} value={p.id} disabled={!selectable(p)}>
                  {p.name} · {p.kind === 'api' ? p.protocol : p.model || t('默认模型')}
                  {selectable(p) ? '' : t('（请检查设置）')}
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
      {choice && !canSend && <p>{t('服务可能已更改或不可用，请重新选择，或前往设置检查。')}</p>}
      {issue && <p role="alert">{issue}</p>}
      {preview && (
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
                {preview.name} · {preview.model || t('程序默认模型')}
              </b>
              <span>
                {preview.kind === 'harness' ? t('本机程序') : preview.protocol} · {preview.destination}
              </span>
            </div>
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
                  : t('本机内核预览期限至 {time}，界面可能提前停止确认；交回后由你复核。', {
                      time: new Date(pair.deadline.wall).toLocaleTimeString(locale()),
                    })}
            </small>
            <button type="button" disabled={!!pending} onClick={cancel}>
              {t('取消')}
            </button>
            <button
              type="button"
              disabled={!!pending || disabled || expired}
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
