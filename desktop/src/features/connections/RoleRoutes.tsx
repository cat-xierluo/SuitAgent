import { roleLabel } from '../../i18n/roles'
import { t } from '../../i18n'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Execute } from '../../types'
import type { Role } from '../agents'
import { ModelPicker } from './ModelPicker'
import {
  selectable,
  usable,
  type Connections,
  type Profile,
  type Route,
  type Routes,
  type RuntimeIdentity,
} from './types'
import { useWorkspaceScope } from './WorkspaceScope'

type Draft = {
  roleId: Role['roleId']
  roleRevision: number
  profileId: string
  profileRevision?: number
  model: string
  revision: number
  mustChoose?: boolean
  needsRefresh?: boolean
}
type Props = {
  execute: Execute
  active: boolean
  profiles: Profile[]
  profileLoadVersion?: number
  blocked: boolean
  onDirty: (dirty: boolean) => void
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const refreshMessage = '无法核对最新的岗位或接入设置。请取消，刷新检测后重新选择。'
const validRevision = (value?: number) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

async function matchesLatest(execute: Execute, draft: Draft, shown: Profile) {
  const [connections, roles, routes] = await Promise.all([
    execute<Connections>('connection.list', {}),
    execute<{ roles: Role[] }>('agent.roles', {}),
    execute<Routes>('connection.routes', {}),
  ])
  const latestRoles = roles.roles.filter(({ roleId }) => roleId === draft.roleId)
  const matches = connections.profiles.filter(({ id }) => id === draft.profileId)
  const latest = matches[0]
  if (
    !validRevision(draft.roleRevision) ||
    latestRoles.length !== 1 ||
    latestRoles[0].revision !== draft.roleRevision ||
    !Number.isSafeInteger(draft.revision) ||
    draft.revision < 0 ||
    routes.revision !== draft.revision ||
    !Array.isArray(routes.routes) ||
    !draft.profileId.trim() ||
    !validRevision(draft.profileRevision) ||
    matches.length !== 1 ||
    latest.revision !== draft.profileRevision ||
    latest.kind !== shown.kind ||
    latest.protocol !== shown.protocol ||
    latest.model !== shown.model ||
    typeof latest.model !== 'string'
  )
    return false
  if (latest.kind === 'api')
    return (
      !!latest.model.trim() &&
      ((latest.keyMode === 'none' && latest.keyState === 'none') ||
        (latest.keyMode === 'session' && latest.keyState === 'session' && latest.hasKey === true) ||
        (latest.keyMode === 'system' && latest.keyState === 'systemReference' && latest.hasKey === true)) &&
      Array.isArray(latest.models) &&
      usable(latest, draft.model) &&
      [latest.model, ...latest.models].includes(draft.model)
    )
  if (latest.kind !== 'harness' || latest.model !== draft.model) return false
  const { runtime } = await execute<{ runtime: RuntimeIdentity[] }>('connection.discover', {
    includeRuntime: true,
  })
  const states = runtime.filter(({ profileId }) => profileId === draft.profileId)
  return states.length === 1 && states[0].revision === draft.profileRevision && states[0].state === 'matched'
}

export function RoleRoutes({ execute, active, profiles, profileLoadVersion, blocked, onDirty }: Props) {
  const scope = useWorkspaceScope()
  const identity = scope?.identity ?? execute
  const key = scope?.key ?? 'standalone'
  const draftOrigin = useRef<{ key: string; identity: object } | undefined>(undefined)
  const [rolesState, setRoles] = useState<Role[]>([])
  const [routesState, setRoutes] = useState<Routes>()
  const [source, setSource] = useState(() => execute)
  const roles = source === execute ? rolesState : []
  const routes = source === execute ? routesState : undefined
  const [draft, setDraft] = useState<Draft>()
  const [confirmation, setConfirmation] = useState<object>()
  const confirmed = useRef<object>(undefined)
  const [phase, setPhase] = useState<'checking' | 'saving'>()
  const attempt = useRef<{ saving: boolean }>(undefined)
  const view = useMemo(() => ({}), [active, identity, execute])
  const liveView = useRef<object>(undefined)
  const liveDraft = useRef<Draft>(undefined)
  const busy = !!phase
  const [error, setError] = useState('')
  const sequence = useRef(0)
  const closeConfirmation = () => {
    confirmed.current = undefined
    setConfirmation(undefined)
  }
  useLayoutEffect(() => {
    liveView.current = view
    if (attempt.current) {
      attempt.current = undefined
      closeConfirmation()
      setPhase(undefined)
    }
    return () => {
      liveView.current = undefined
    }
  }, [view])
  useLayoutEffect(() => {
    liveDraft.current = draft
  }, [draft])
  const currentView = () => active && liveView.current === view && (scope?.isCurrent() ?? true)
  useEffect(() => {
    onDirty(!!draft || busy)
  }, [draft, busy, onDirty])
  useEffect(() => {
    if (!active) return
    const current = ++sequence.current
    Promise.all([execute<{ roles: Role[] }>('agent.roles', {}), execute<Routes>('connection.routes', {})])
      .then(([r, data]) => {
        if (current === sequence.current) {
          setRoles(r.roles)
          setRoutes(data)
          setSource(() => execute)
        }
      })
      .catch((e) => {
        if (current === sequence.current) setError(t('读取岗位设置失败：') + message(e))
      })
    return () => {
      sequence.current++
    }
  }, [active, execute, profileLoadVersion])
  const begin = (role: Role, route?: Route) => {
    if (!currentView() || liveDraft.current || !routes || blocked) return
    draftOrigin.current = { key, identity }
    const profile = profiles.find((p) => p.id === route?.profileId && p.revision === route.profileRevision)
    setDraft({
      mustChoose: !!route && (route.state !== 'ready' || !profile),
      roleId: role.roleId,
      roleRevision: role.revision,
      revision: routes.revision,
      profileId: profile?.id || '',
      profileRevision: profile?.revision,
      model: profile?.kind === 'api' ? route?.model || '' : profile?.model || '',
    })
    closeConfirmation()
    setError('')
  }
  const profile = profiles.find((p) => p.id === draft?.profileId)
  const profileChanged = !!draft?.profileId && (!profile || profile.revision !== draft.profileRevision)
  const currentDraft = () =>
    currentView() && liveDraft.current === draft && draftOrigin.current?.identity === identity
  const save = async () => {
    if (
      !draft ||
      !currentDraft() ||
      draft.mustChoose ||
      draft.needsRefresh ||
      !routes ||
      !confirmation ||
      confirmed.current !== confirmation ||
      attempt.current ||
      blocked
    )
      return
    if (
      draft.profileId &&
      (!profile ||
        profileChanged ||
        !usable(profile, draft.model) ||
        (profile.kind === 'api' && ![profile.model, ...profile.models].includes(draft.model)))
    )
      return
    const operation = { saving: false }
    attempt.current = operation
    const current = () =>
      currentDraft() && attempt.current === operation && confirmed.current === confirmation
    setError('')
    try {
      if (profile) {
        setPhase('checking')
        let verified = false
        try {
          if (scope) {
            const read: Execute = (op, params = {}) => scope.executeTracked(op, params, () => {}, current)
            verified = await matchesLatest(read, draft, profile)
          }
        } catch {
          // A missing or unreadable local snapshot cannot authorize a write.
        }
        if (!current()) return
        if (!verified) {
          closeConfirmation()
          setDraft({ ...draft, needsRefresh: true })
          setError(t(refreshMessage))
          return
        }
      }
      const params: Record<string, unknown> = {
        revision: draft.revision,
        roleId: draft.roleId,
        profileId: draft.profileId || null,
        confirm: true,
      }
      if (profile)
        Object.assign(params, {
          profileRevision: draft.profileRevision,
          model: draft.model,
        })
      operation.saving = true
      setPhase('saving')
      const result = scope
        ? await scope.executeTracked<Routes>('connection.route', params, () => {}, current)
        : await execute<Routes>('connection.route', params)
      if (!current()) return
      sequence.current++
      setRoutes(result)
      setDraft(undefined)
      closeConfirmation()
    } catch (e) {
      if (!current()) return
      setError(t('保存未完成，原有输入保留。若设置已在别处更改，请取消后重新选择：') + message(e))
      try {
        const latest = await execute<Routes>('connection.routes', {})
        if (current()) setRoutes(latest)
      } catch {
        /* keep draft */
      }
      if (current()) closeConfirmation()
    } finally {
      if (liveView.current === view && attempt.current === operation) {
        attempt.current = undefined
        setPhase(undefined)
      }
    }
  }
  return (
    <section className="cn-section cn-routes" aria-label={t('岗位默认模型')}>
      <div className="cn-section-head">
        <div>
          <h2>{t('岗位默认模型')}</h2>
          <p>{t('交办时推荐，可为本次改选；发送前仍需核对。')}</p>
        </div>
      </div>
      {error && (
        <p className="cn-alert" role="alert">
          {error}
        </p>
      )}
      {roles.map((role) => {
        const route = routes?.routes.find((item) => item.roleId === role.roleId)
        return (
          <article className="cn-route" key={role.roleId}>
            <div>
              <strong>{roleLabel(role, role.roleId)}</strong>
              <p>
                {route
                  ? t('{v0} · {v1} · {v2}', {
                      v0: route.name,
                      v1: route.model || t('程序默认模型'),
                      v2: route.protocol,
                    })
                  : t('未设置，交办时选择')}
              </p>
              {route && route.state !== 'ready' && (
                <p className="cn-warning" role="status">
                  {route.state === 'changed'
                    ? t('服务已更改')
                    : route.state === 'removed'
                      ? t('服务已移除')
                      : t('服务不可用')}
                  {t('，请重新选择。')}
                </p>
              )}
            </div>
            <button
              type="button"
              disabled={!routes || busy || blocked || !!draft}
              onClick={() => begin(role, route)}
            >
              {t('设置')}
            </button>
          </article>
        )
      })}
      {draft && draftOrigin.current?.key === key && (
        <div className="cn-route-editor">
          {draftOrigin.current.identity !== identity && (
            <button
              type="button"
              onClick={() => {
                if (
                  !currentView() ||
                  liveDraft.current !== draft ||
                  draftOrigin.current?.key !== key ||
                  draftOrigin.current.identity === identity ||
                  attempt.current
                )
                  return
                draftOrigin.current = { key, identity }
                setDraft({ ...draft, mustChoose: true })
                closeConfirmation()
              }}
            >
              {t('恢复表单并重新核对')}
            </button>
          )}
          <h3>
            {t('设置「{role}」', {
              role: roleLabel(
                roles.find((role) => role.roleId === draft.roleId),
                draft.roleId,
              ),
            })}
          </h3>
          <label>
            {t('推荐服务')}
            <select
              value={draft.mustChoose ? '__expired__' : draft.profileId}
              disabled={busy || draft.needsRefresh || draftOrigin.current?.identity !== identity}
              onChange={(e) => {
                if (!currentDraft() || attempt.current || draft.needsRefresh) return
                const p = profiles.find((item) => item.id === e.target.value)
                setDraft({
                  ...draft,
                  mustChoose: false,
                  profileId: e.target.value,
                  profileRevision: p?.revision,
                  model: p?.model || '',
                })
                closeConfirmation()
              }}
            >
              {draft.mustChoose && (
                <option value="__expired__" disabled>
                  {t('选择服务或清除原推荐')}
                </option>
              )}
              <option value="">
                {routes?.routes.some((x) => x.roleId === draft.roleId) ? t('清除推荐') : t('不设置')}
              </option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id} disabled={!selectable(p)}>
                  {p.name} · {p.kind === 'api' ? p.protocol : t('本机助理')}
                  {selectable(p) ? '' : t('（不可用）')}
                </option>
              ))}
            </select>
          </label>
          {draft.mustChoose && <p role="status">{t('原推荐已失效。请选择可用服务，也可明确清除。')}</p>}
          {profileChanged && <p role="alert">{t('服务已更改或移除，请重新选择。')}</p>}
          {!draft.mustChoose && profile?.kind === 'api' && (
            <ModelPicker
              key={profile.id}
              profile={profile}
              value={draft.model}
              disabled={busy || draft.needsRefresh || draftOrigin.current?.identity !== identity}
              onChange={(model) => {
                if (!currentDraft() || attempt.current || draft.needsRefresh) return
                setDraft({ ...draft, model })
                closeConfirmation()
              }}
            />
          )}
          {!draft.mustChoose && profile?.kind === 'harness' && (
            <p>
              {t('使用该程序已配置的模型：')}
              {profile.model || t('程序默认模型')}
            </p>
          )}
          {confirmation && draftOrigin.current?.identity === identity && (
            <p role="alert">
              {t('确认更改「{role}」的推荐为 {choice}？已有任务不受影响。', {
                role: roleLabel(
                  roles.find((role) => role.roleId === draft.roleId),
                  draft.roleId,
                ),
                choice: profile
                  ? `${profile.name} · ${profile.kind === 'api' ? draft.model : profile.model || t('程序默认模型')}`
                  : routes?.routes.some((x) => x.roleId === draft.roleId)
                    ? t('清除推荐')
                    : t('不设置'),
              })}
            </p>
          )}
          <div className="cn-actions">
            <button
              type="button"
              disabled={phase === 'saving'}
              onClick={() => {
                if (
                  !currentView() ||
                  liveDraft.current !== draft ||
                  confirmed.current !== confirmation ||
                  attempt.current?.saving
                )
                  return
                attempt.current = undefined
                liveDraft.current = undefined
                setPhase(undefined)
                setDraft(undefined)
                closeConfirmation()
              }}
            >
              {t('取消')}
            </button>
            <button
              type="button"
              disabled={
                busy ||
                draftOrigin.current?.identity !== identity ||
                !!draft.mustChoose ||
                !!draft.needsRefresh ||
                (!!draft.profileId &&
                  (!profile ||
                    profileChanged ||
                    !usable(profile, draft.model) ||
                    (profile.kind === 'api' && ![profile.model, ...profile.models].includes(draft.model))))
              }
              onClick={() => {
                if (!active || !currentDraft() || draft.needsRefresh || attempt.current || blocked) return
                if (confirmation) void save()
                else if (!confirmed.current) {
                  const token = {}
                  confirmed.current = token
                  setConfirmation(token)
                }
              }}
            >
              {phase === 'checking'
                ? t('正在核对本机设置…')
                : phase === 'saving'
                  ? t('保存中…')
                  : confirmation
                    ? t('确认更改')
                    : t('保存设置')}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
