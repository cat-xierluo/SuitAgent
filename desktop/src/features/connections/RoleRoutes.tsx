import { roleLabel } from '../../i18n/roles'
import { t } from '../../i18n'
import { useEffect, useRef, useState } from 'react'
import type { Execute } from '../../types'
import type { Role } from '../agents'
import { ModelPicker } from './ModelPicker'
import { selectable, usable, type Profile, type Route, type Routes } from './types'
import { useWorkspaceScope } from './WorkspaceScope'
import { connectionLabel, connectionMarker } from './displayLabel'

type Draft = {
  roleId: Role['roleId']
  profileId: string
  profileRevision?: number
  model: string
  revision: number
  mustChoose?: boolean
}
type Props = {
  execute: Execute
  active: boolean
  profiles: Profile[]
  blocked: boolean
  onDirty: (dirty: boolean) => void
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
export function RoleRoutes({ execute, active, profiles, blocked, onDirty }: Props) {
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
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const sequence = useRef(0)
  const displayName = (profile: Profile) => {
    const valid = profiles.filter((p) => typeof p.id === 'string' && !!p.id.trim())
    if (typeof profile.id !== 'string' || !profile.id.trim()) return t('历史接入说明待核')
    if (valid.filter((p) => p.id === profile.id).length !== 1) return t('历史接入说明待核')
    const peers = valid.filter((p) => connectionMarker(p.id) === connectionMarker(profile.id))
    if (new Set(peers.map((p) => p.id)).size !== peers.length) return t('历史接入说明待核')
    const label = connectionLabel(profile, valid)
    if (peers.length < 2) return label
    const order = peers.map((p) => p.id).sort()
    return `${label} · ${t('同标记第 {number} 项（仅当前集合）', { number: order.indexOf(profile.id) + 1 })}`
  }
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
          setError('')
        }
      })
      .catch((e) => {
        if (current === sequence.current) setError(t('读取岗位设置失败：') + message(e))
      })
    return () => {
      sequence.current++
    }
  }, [active, execute])
  const begin = (roleId: Role['roleId'], route?: Route) => {
    if (draft && draftOrigin.current?.key !== key) return
    draftOrigin.current = { key, identity }
    const profile = profiles.find((p) => p.id === route?.profileId && p.revision === route.profileRevision)
    setDraft({
      mustChoose: !!route && (route.state !== 'ready' || !profile),
      roleId,
      revision: routes!.revision,
      profileId: profile?.id || '',
      profileRevision: profile?.revision,
      model: profile?.kind === 'api' ? route?.model || '' : '',
    })
    setConfirming(false)
  }
  const profile = profiles.find((p) => p.id === draft?.profileId)
  const profileChanged = !!draft?.profileId && (!profile || profile.revision !== draft.profileRevision)
  const save = async () => {
    if (!draft || draftOrigin.current?.identity !== identity || draft.mustChoose || !routes || busy) return
    if (
      draft.profileId &&
      (!profile ||
        profileChanged ||
        !usable(profile, draft.model) ||
        (profile.kind === 'api' && ![profile.model, ...profile.models].includes(draft.model)))
    )
      return
    setBusy(true)
    setError('')
    try {
      const params: Record<string, unknown> = {
        revision: draft.revision,
        roleId: draft.roleId,
        profileId: draft.profileId || null,
        confirm: true,
      }
      if (profile)
        Object.assign(params, {
          profileRevision: profile.revision,
          model: profile.kind === 'api' ? draft.model : profile.model,
        })
      const result = await execute<Routes>('connection.route', params)
      setRoutes(result)
      setDraft(undefined)
      setConfirming(false)
    } catch (e) {
      setError(t('保存未完成，原有输入保留。若设置已在别处更改，请取消后重新选择：') + message(e))
      setConfirming(false)
      try {
        setRoutes(await execute<Routes>('connection.routes', {}))
      } catch {
        /* keep draft */
      }
    } finally {
      setBusy(false)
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
        const routeProfile =
          route &&
          typeof route.profileId === 'string' &&
          route.profileId.trim() &&
          Number.isSafeInteger(route.profileRevision)
            ? profiles.find((p) => p.id === route.profileId && p.revision === route.profileRevision)
            : undefined
        return (
          <article className="cn-route" key={role.roleId}>
            <div>
              <strong>{roleLabel(role, role.roleId)}</strong>
              <p>
                {route
                  ? t('{v0} · {v1} · {v2}', {
                      v0: routeProfile ? displayName(routeProfile) : t('历史接入说明待核'),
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
              onClick={() => begin(role.roleId, route)}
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
                draftOrigin.current = { key, identity }
                setDraft({ ...draft, mustChoose: true })
                setConfirming(false)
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
              disabled={busy || draftOrigin.current?.identity !== identity}
              onChange={(e) => {
                const p = profiles.find((item) => item.id === e.target.value)
                setDraft({
                  ...draft,
                  mustChoose: false,
                  profileId: e.target.value,
                  profileRevision: p?.revision,
                  model: p?.kind === 'api' ? p.model : '',
                })
                setConfirming(false)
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
                  {displayName(p)} · {p.kind === 'api' ? p.protocol : t('本机助理')}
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
              disabled={busy || draftOrigin.current?.identity !== identity}
              onChange={(model) => {
                setDraft({ ...draft, model })
                setConfirming(false)
              }}
            />
          )}
          {!draft.mustChoose && profile?.kind === 'harness' && (
            <p>
              {t('使用该程序已配置的模型：')}
              {profile.model || t('程序默认模型')}
            </p>
          )}
          {confirming && draftOrigin.current?.identity === identity && (
            <p role="alert">
              {t('确认更改「{role}」的推荐为 {choice}？已有任务不受影响。', {
                role: roleLabel(
                  roles.find((role) => role.roleId === draft.roleId),
                  draft.roleId,
                ),
                choice: profile
                  ? `${displayName(profile)} · ${profile.kind === 'api' ? draft.model : profile.model || t('程序默认模型')}`
                  : routes?.routes.some((x) => x.roleId === draft.roleId)
                    ? t('清除推荐')
                    : t('不设置'),
              })}
            </p>
          )}
          <div className="cn-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setDraft(undefined)
                setConfirming(false)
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
                (!!draft.profileId &&
                  (!profile ||
                    profileChanged ||
                    !usable(profile, draft.model) ||
                    (profile.kind === 'api' && ![profile.model, ...profile.models].includes(draft.model))))
              }
              onClick={() => (confirming ? void save() : setConfirming(true))}
            >
              {busy ? t('保存中…') : confirming ? t('确认更改') : t('保存设置')}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
