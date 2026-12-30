import { roleLabel } from '../../i18n/roles'
import { t } from '../../i18n'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { RefreshCw, Save, Undo2, UserRound } from '../../icons'
import type { Features } from '../../types'
import type { Role } from '../agents'
import { currentSavedRole, roleList, validRoleSaveReceipt } from './roleSaveReceipt'
import './role-settings.css'

type Props = Features & { active: boolean; onDirty: (dirty: boolean) => void; onSaved: () => void }
type Draft = { base: Role; value: Role }
type Drafts = Partial<Record<Role['roleId'], Draft>>
type Verification = Partial<Record<Role['roleId'], 'changed' | 'unconfirmed'>>
const changed = ({ base, value }: Draft) => base.name !== value.name || base.instruction !== value.instruction
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export default function RoleSettings({ active, execute, notify, onDirty, onSaved }: Props) {
  const [roles, setRoles] = useState<Role[]>([])
  const [drafts, setDrafts] = useState<Drafts>({})
  const draftsRef = useRef(drafts)
  draftsRef.current = drafts
  const [selected, setSelected] = useState<Role['roleId'] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saveErrors, setSaveErrors] = useState<Partial<Record<Role['roleId'], string>>>({})
  const [verification, setVerification] = useState<Verification>({})
  const [recheckErrors, setRecheckErrors] = useState<Partial<Record<Role['roleId'], string>>>({})
  const verificationRef = useRef(verification)
  verificationRef.current = verification
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [confirmReload, setConfirmReload] = useState(false)
  const sequence = useRef(0)
  const saving = useRef(false)
  const executeRef = useRef(execute)
  executeRef.current = execute
  const mounted = useRef(true)
  useLayoutEffect(() => {
    mounted.current = true
    saving.current = false
    setBusy(false)
    setLoading(false)
    return () => {
      mounted.current = false
      sequence.current++
      saving.current = false
    }
  }, [execute])
  const dirty = Object.values(drafts).some((draft) => draft && changed(draft))
  useEffect(() => onDirty(dirty || busy), [dirty, busy, onDirty])

  const load = useCallback(
    async (replaceId?: Role['roleId']) => {
      const seq = ++sequence.current
      const current = () => mounted.current && executeRef.current === execute && seq === sequence.current
      setLoading(true)
      if (!replaceId) setLoadError(null)
      try {
        const data = await execute<unknown>('agent.roles', {})
        if (!current()) return
        const incoming = roleList(data)
        if (!incoming) throw new Error(t('当前岗位记录无法核对，输入已保留。'))
        if (replaceId && !incoming.some((role) => role.roleId === replaceId)) {
          throw new Error('找不到该岗位，原有输入已保留')
        }
        // A reload must not discard verified historical text in favor of an older or contradictory read.
        if (replaceId && verificationRef.current[replaceId]) {
          const historical = draftsRef.current[replaceId]?.base
          if (!historical || currentSavedRole(data, historical).kind === 'unconfirmed')
            throw new Error(t('当前岗位版本仍未确认，历史输入已保留。'))
        }
        setRoles(incoming)
        // Automatic loading is not permission to discard a historical saved snapshot.
        const historical = verificationRef.current
        setDrafts((previous) => {
          const next = { ...previous }
          for (const role of incoming) {
            const prior = previous[role.roleId]
            if (role.roleId === replaceId || (!historical[role.roleId] && (!prior || !changed(prior)))) {
              next[role.roleId] = { base: role, value: { ...role } }
            }
          }
          return next
        })
        if (replaceId) {
          setSaveErrors((previous) => {
            const next = { ...previous }
            delete next[replaceId]
            return next
          })
          setVerification((previous) => {
            const next = { ...previous }
            delete next[replaceId]
            return next
          })
          setRecheckErrors((previous) => {
            const next = { ...previous }
            delete next[replaceId]
            return next
          })
        }
        setSelected((old) => old ?? incoming[0]?.roleId ?? null)
        setConfirmReload(false)
      } catch (e) {
        if (current()) {
          if (replaceId && verificationRef.current[replaceId]) {
            setRecheckErrors((old) => ({ ...old, [replaceId]: message(e) }))
          } else setLoadError(message(e))
        }
      } finally {
        if (current()) setLoading(false)
      }
    },
    [execute],
  )

  useEffect(() => {
    if (active && !saving.current) void load()
  }, [active, load])

  const draft = selected ? drafts[selected] : undefined
  const saveError = selected ? saveErrors[selected] : undefined
  const pendingVerification = selected ? verification[selected] : undefined
  const recheckError = selected ? recheckErrors[selected] : undefined
  const current = roles.find((role) => role.roleId === selected)
  const conflict = !!draft && (!current || current.revision !== draft.base.revision)
  const update = (patch: Partial<Role>) => {
    if (!selected) return
    setDrafts((old) => {
      const existing = old[selected]
      return existing ? { ...old, [selected]: { ...existing, value: { ...existing.value, ...patch } } } : old
    })
  }
  const save = async () => {
    if (
      !selected ||
      !draft ||
      conflict ||
      pendingVerification ||
      busy ||
      saving.current ||
      loading ||
      !changed(draft) ||
      !draft.value.name.trim()
    )
      return
    const roleId = selected
    const submitted = { ...draft.value }
    saving.current = true
    const seq = ++sequence.current
    const isCurrent = () => mounted.current && executeRef.current === execute && seq === sequence.current
    setBusy(true)
    try {
      const saved = await execute<unknown>('agent.role', submitted)
      if (!isCurrent()) return
      if (!validRoleSaveReceipt(saved, submitted)) {
        throw new Error(t('岗位保存回执未确认，输入已保留。'))
      }
      let readback: ReturnType<typeof currentSavedRole> = { kind: 'unconfirmed' }
      try {
        readback = currentSavedRole(await execute<unknown>('agent.roles', {}), saved)
      } catch {
        // A valid historical write is not an unsuccessful write or proof of current state.
      }
      if (!isCurrent()) return
      if (readback.kind !== 'unconfirmed') {
        const observed = readback.role
        setRoles((old) => old.map((role) => (role.roleId === roleId ? observed : role)))
      }
      // Retain the exact saved text even if another client has subsequently updated it.
      setDrafts((old) => ({ ...old, [roleId]: { base: saved, value: { ...saved } } }))
      setSaveErrors((old) => {
        const next = { ...old }
        delete next[roleId]
        return next
      })
      const state = readback.kind
      setVerification((old) => {
        const next = { ...old }
        if (state === 'confirmed') delete next[roleId]
        else next[roleId] = state
        return next
      })
      if (state === 'confirmed') notify(t('岗位已保存'), 'success')
      else notify(t('本次岗位保存已完成，当前版本待重新核对。'), 'error')
      onSaved()
    } catch (e) {
      if (isCurrent()) setSaveErrors((old) => ({ ...old, [roleId]: message(e) }))
    } finally {
      if (isCurrent()) {
        saving.current = false
        setBusy(false)
      }
    }
  }

  return (
    <section className="role-settings" aria-label={t('岗位设置')}>
      <div className="role-settings-intro">
        <h2>{t('助理岗位')}</h2>
        <p>{t('调整岗位名称和工作偏好。已有任务保留交办时的设置。')}</p>
      </div>
      {loadError && (
        <p className="role-settings-error" role="alert">
          {t('读取岗位失败。{error}', {
            error: loadError === '找不到该岗位，原有输入已保留' ? t(loadError) : loadError,
          })}
        </p>
      )}
      {saveError && (
        <p className="role-settings-error" role="alert">
          {t('保存失败。{error}。输入已保留，可重新载入最新岗位', { error: saveError })}
        </p>
      )}
      <div className="role-settings-layout">
        <div className="role-settings-list" aria-label={t('选择岗位')}>
          {roles.map((role) => (
            <button
              type="button"
              key={role.roleId}
              className={selected === role.roleId ? 'is-selected' : ''}
              aria-pressed={selected === role.roleId}
              disabled={busy || loading}
              onClick={() => {
                setSelected(role.roleId)
                setConfirmReload(false)
              }}
            >
              <UserRound size={16} />
              <span>{roleLabel(drafts[role.roleId]?.value || role, role.roleId)}</span>
              {drafts[role.roleId] && changed(drafts[role.roleId]!) && <small>{t('未保存')}</small>}
            </button>
          ))}
          {!roles.length && !loading && (
            <div>
              <p>{t('暂无岗位')}</p>
              <button type="button" onClick={() => void load()}>
                {t('重新读取')}
              </button>
            </div>
          )}
        </div>
        {draft && (
          <div className="role-settings-editor">
            <div className="role-settings-heading">
              <div>
                <h3>{t('岗位偏好')}</h3>
                <p>{t('适用于此后交给该岗位的任务。')}</p>
              </div>
              <button
                type="button"
                disabled={busy || loading}
                onClick={() => (changed(draft) ? setConfirmReload(true) : void load(selected!))}
              >
                <RefreshCw size={15} />
                {t('重新载入')}
              </button>
            </div>
            {pendingVerification && (
              <p className="role-settings-conflict" role="alert">
                {t(
                  pendingVerification === 'changed'
                    ? '本次保存已完成，但当前岗位已更新。历史输入保留，请先重新载入。'
                    : '本次保存已完成，当前岗位版本待核。历史输入保留，请先重新载入。',
                )}
              </p>
            )}
            {recheckError && (
              <p className="role-settings-error" role="alert">
                {t('重新核对失败。{error}', { error: recheckError })}
              </p>
            )}
            {conflict && !pendingVerification && (
              <p className="role-settings-conflict" role="alert">
                {t('岗位已在别处更新。当前输入仍在，请先重新载入最新岗位再编辑。')}
              </p>
            )}
            {confirmReload && (
              <div className="role-settings-confirm" role="alert">
                <p>{t('重新载入会丢弃当前岗位未保存的修改。')}</p>
                <button type="button" disabled={loading} onClick={() => setConfirmReload(false)}>
                  {t('保留输入')}
                </button>
                <button type="button" disabled={loading} onClick={() => void load(selected!)}>
                  {t('确认重新载入')}
                </button>
              </div>
            )}
            <label>
              {t('岗位名称')}
              <input
                value={draft.value.name}
                maxLength={80}
                disabled={busy || loading}
                onChange={(e) => update({ name: e.target.value })}
              />
            </label>
            <label>
              {t('工作偏好')}
              <textarea
                value={draft.value.instruction}
                maxLength={1200}
                rows={6}
                disabled={busy || loading}
                onChange={(e) => update({ instruction: e.target.value })}
                placeholder={t('例如，先列出需要核实的事实')}
              />
            </label>
            <div className="role-settings-actions">
              <span>
                {pendingVerification ? t('当前版本待核') : changed(draft) ? t('有未保存的修改') : t('已保存')}
              </span>
              <button
                type="button"
                disabled={busy || loading || !changed(draft)}
                onClick={() => {
                  setDrafts((old) => ({
                    ...old,
                    [selected!]: { base: draft.base, value: { ...draft.base } },
                  }))
                  setSaveErrors((old) => {
                    const next = { ...old }
                    delete next[selected!]
                    return next
                  })
                  setConfirmReload(false)
                }}
              >
                <Undo2 size={15} />
                {t('取消修改')}
              </button>
              <button
                type="button"
                className="role-settings-primary"
                disabled={
                  busy ||
                  loading ||
                  conflict ||
                  !!pendingVerification ||
                  !changed(draft) ||
                  !draft.value.name.trim()
                }
                onClick={() => void save()}
              >
                <Save size={15} />
                {busy ? t('保存中') : t('保存岗位')}
              </button>
            </div>
          </div>
        )}
      </div>
      {loading && (
        <p className="role-settings-loading" role="status">
          {t('正在读取岗位')}
        </p>
      )}
    </section>
  )
}
