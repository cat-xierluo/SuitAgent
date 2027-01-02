import { invoke } from '@tauri-apps/api/core'
import { useEffect, useRef, useState } from 'react'
import { t } from '../../i18n'
import { makeId } from '../../model'
import type { Matter } from '../../types'
import {
  acceptSaved,
  blankContacts,
  contactFields,
  readHits,
  readProfile,
  sameFields,
  type ContactFields,
  type ContactHit,
  type ContactProfile,
} from './contract'

type Props = {
  m: Matter
  workspace: string
  scope?: string | null
  refresh: () => Promise<void>
}
function call(workspace: string, scope: string, action: string, params: Record<string, unknown>) {
  // Only the dedicated desktop command, never the generic application dispatch.
  return invoke<unknown>('case_contacts', { demo: false, workspace, scope, action, params })
}
export function CaseContacts({ m, workspace, scope, refresh }: Props) {
  const [selected, select] = useState('')
  const [profile, setProfile] = useState<ContactProfile>()
  const [fields, setFields] = useState<ContactFields>(blankContacts)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<ContactHit[]>()
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [message, setMessage] = useState('')
  const sequence = useRef(0)
  const inFlight = useRef(false)
  const alive = useRef(true)
  const pending = useRef<{ intent: string; id: string } | undefined>(undefined)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      sequence.current++
      pending.current = undefined
    }
  }, [])
  const valid = (ticket: number) => alive.current && sequence.current === ticket
  const branch = m.branches.find((b) => b.id === selected)
  const dirty = !!profile && !sameFields(profile.fields, fields)
  const editable =
    !!scope && !!branch && !!profile?.editable && m.status !== 'archived' && !branch.done && !m.error
  const unavailable = !scope || !!m.error || !m.writable
  function clear(next: string) {
    if (inFlight.current || dirty || uncertain) return
    sequence.current++
    select(next)
    setProfile(undefined)
    setFields(blankContacts())
    setMessage('')
    pending.current = undefined
  }
  function begin() {
    inFlight.current = true
    setBusy(true)
    setMessage('')
    return ++sequence.current
  }
  const binding = { id: m.id, matterPath: m.path }
  async function load() {
    if (inFlight.current || unavailable || !scope || !branch) return
    const ticket = begin()
    // This button explicitly discards unsaved/uncertain values before rereading.
    setHits(undefined)
    setProfile(undefined)
    setFields(blankContacts())
    setUncertain(false)
    pending.current = undefined
    try {
      const value = await call(workspace, scope, 'get', { ...binding, branchId: branch.id })
      if (!valid(ticket)) return
      const loaded = readProfile(value, m.id, branch.id)
      if (!loaded) throw Error()
      setProfile(loaded)
      setFields({ ...loaded.fields })
    } catch {
      if (valid(ticket)) setMessage('私人程序信息读取失败，请刷新工作区并核对原案。')
    } finally {
      if (valid(ticket)) {
        inFlight.current = false
        setBusy(false)
      }
    }
  }
  async function save() {
    if (inFlight.current || !editable || !scope || !profile || !branch || (!dirty && !uncertain)) return
    const data = {
      ...binding,
      branchId: branch.id,
      matterToken: profile.matterToken,
      revision: profile.revision,
      fields,
    }
    const intent = JSON.stringify(data)
    if (pending.current?.intent !== intent) pending.current = { intent, id: makeId() }
    const requestId = pending.current.id
    // A dispatched write may change the raw number even if its receipt is lost.
    // Old search candidates are not an alias history.
    setHits(undefined)
    const ticket = begin()
    try {
      const value = await call(workspace, scope, 'save', { ...data, requestId })
      if (!valid(ticket)) return
      const saved = acceptSaved(value, profile, fields)
      if (!saved) throw Error()
      setProfile(saved)
      setFields({ ...saved.fields })
      pending.current = undefined
      setUncertain(false)
      setMessage('私人程序信息已保存。')
    } catch {
      if (valid(ticket)) {
        // No auto retry, no assumed write success, no raw server/error values.
        setUncertain(true)
        setMessage('私人程序信息保存状态待核，请按原请求重试或重新读取。')
      }
    } finally {
      if (valid(ticket)) {
        inFlight.current = false
        setBusy(false)
      }
    }
  }
  async function search() {
    if (inFlight.current || dirty || uncertain || unavailable || !scope || !query.trim()) return
    const ticket = begin()
    setHits(undefined)
    try {
      const value = await call(workspace, scope, 'search', { ...binding, number: query })
      if (!valid(ticket)) return
      const matches = readHits(
        value,
        m.id,
        m.branches.map((b) => b.id),
        query,
      )
      if (!matches) throw Error()
      setHits(matches)
    } catch {
      if (valid(ticket)) setMessage('私人案号查询失败，请刷新工作区并核对原案。')
    } finally {
      if (valid(ticket)) {
        inFlight.current = false
        setBusy(false)
      }
    }
  }
  return (
    <section className="sa-sector" data-testid="case-private-contacts">
      <header>
        <h2>{t('私人程序联系信息')}</h2>
      </header>
      <p className="sa-muted">{t('仅本人在当前本机工作区使用，不随案卷迁移、导出或提供给 Agent。')}</p>
      {unavailable ? (
        <>
          <p className="sa-muted">{t('当前无法核验私人程序信息平台、工作区或原案。')}</p>
          <button className="sa-btn" onClick={() => void refresh()}>
            {t('重新核对私人工作区')}
          </button>
        </>
      ) : (
        <>
          <label className="sa-field">
            <span>{t('按原样案号查询本案程序')}</span>
            <div className="sa-flex">
              <input
                data-testid="contact-search"
                value={query}
                maxLength={160}
                disabled={busy || dirty || uncertain}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setHits(undefined)
                }}
                autoComplete="off"
              />
              <button
                className="sa-btn"
                disabled={busy || dirty || uncertain || !query.trim()}
                onClick={() => void search()}
              >
                {t('查询私人案号')}
              </button>
            </div>
          </label>
          {hits && (
            <div className="sa-stack">
              {!hits.length && <p className="sa-muted">{t('没有匹配的私人案号。')}</p>}
              {hits.map((hit) => (
                <button
                  key={hit.branchId}
                  className="sa-btn"
                  disabled={busy || dirty || uncertain}
                  onClick={() => clear(hit.branchId)}
                >
                  {m.branches.find((b) => b.id === hit.branchId)?.name} · {hit.courtCaseNo}
                </button>
              ))}
            </div>
          )}
          <label className="sa-field">
            <span>{t('选择要查看的程序')}</span>
            <select
              data-testid="contact-branch"
              value={selected}
              disabled={busy || dirty || uncertain}
              onChange={(e) => clear(e.target.value)}
            >
              <option value="">{t('请选择程序')}</option>
              {m.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <button className="sa-btn" disabled={busy || !branch} onClick={() => void load()}>
            {t(profile || dirty || uncertain ? '重新读取并放弃未保存内容' : '读取私人程序信息')}
          </button>
          {profile && branch && (
            <div className="sa-grid">
              {!editable && <p className="sa-muted full">{t('案卷或程序已结束，私人程序信息只读。')}</p>}
              {contactFields.map(([key, label, limit]) => (
                <label className="sa-field" key={key}>
                  <span>{t(label)}</span>
                  <input
                    name={key}
                    data-testid={'contact-' + key}
                    maxLength={limit}
                    autoComplete="off"
                    value={fields[key]}
                    disabled={!editable || busy || uncertain}
                    onChange={(e) => setFields((old) => ({ ...old, [key]: e.target.value }))}
                  />
                </label>
              ))}
              <p className="sa-muted full">
                {t('案号按原样保存；选择程序不会复制联系人。离开此面板将清空未保存内容。')}
              </p>
              <button
                className="sa-btn primary full"
                disabled={busy || !editable || (!dirty && !uncertain)}
                onClick={() => void save()}
              >
                {t(uncertain ? '按原请求重试' : '保存私人程序信息')}
              </button>
            </div>
          )}
          {message && (
            <p role="status" className={uncertain ? 'sa-error' : 'sa-muted'}>
              {t(message)}
            </p>
          )}
        </>
      )}
    </section>
  )
}
