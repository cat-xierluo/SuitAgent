import { useLayoutEffect, useRef, useState } from 'react'
import { t as tr } from '../../i18n'
import type { Execute } from '../../types'
import { FileText } from '../../icons'

type Binding = {
  id: string
  branchId: string
  taskId: string
  taskRevision: number
  matterRevision: number
  recordId: string
}
type Receipt = {
  requestId: string
  path: string
  taskRevision: number
  recordStatus: string
  status: string
  fileStatus?: string
  [key: string]: unknown
}
type Tracked = <T>(
  op: string,
  params: Record<string, unknown>,
  onIssued: () => void,
  current: () => boolean,
) => Promise<T>
type Props = {
  binding: Binding
  matterName: string
  execute: Execute
  executeTracked?: Tracked
  isCurrent?: () => boolean
  disabled: boolean
  onChanged: () => void
  onOpen: (path: string) => void
}
const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const nonempty = (v: unknown): v is string => typeof v === 'string' && !!v.trim()
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
function canonicalPath(value: string): string | null {
  const trimmed = value.trim()
  const path = /\.docx$/i.test(trimmed) ? trimmed : trimmed + '.docx'
  if (
    !trimmed ||
    /[\\:\u0000-\u001f\u007f<>"|?*]/.test(path) ||
    path
      .split('/')
      .some(
        (segment) =>
          !segment ||
          segment === '.' ||
          segment === '..' ||
          /[. ]$/.test(segment) ||
          /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(segment),
      )
  )
    return null
  return path
}
// The backend scopes requests to its own workspace. Do not encode any
// workspace filesystem path or document content in this stable request ID.
async function requestId(binding: Binding, path: string): Promise<string> {
  const tuple = JSON.stringify([
    'suitagent-task-export-v1',
    binding.id,
    binding.branchId,
    binding.taskId,
    binding.taskRevision,
    binding.recordId,
    path,
  ])
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(tuple))
  return (
    'agent-export-v1-' + Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('')
  )
}
const samePath = (a: string, b: string) =>
  a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase()
function receipt(value: unknown, b: Binding): Receipt | null {
  if (
    !object(value) ||
    value.id !== b.id ||
    value.branchId !== b.branchId ||
    value.taskId !== b.taskId ||
    value.recordId !== b.recordId ||
    value.currentTaskRevision !== b.taskRevision ||
    !positive(value.taskRevision) ||
    value.taskRevision > b.taskRevision ||
    !nonempty(value.requestId) ||
    !nonempty(value.path) ||
    canonicalPath(value.path) !== value.path ||
    !['pending', 'confirmed'].includes(String(value.recordStatus)) ||
    !['recorded', 'needs_review'].includes(String(value.status))
  )
    return null
  return value as Receipt
}
function verified(r: Receipt): boolean {
  const file = r.file
  return (
    r.recordStatus === 'confirmed' &&
    r.status === 'recorded' &&
    r.fileStatus === 'matches_identity_and_version' &&
    object(file) &&
    file.path === r.path &&
    nonempty(r.sha256) &&
    /^[0-9a-f]{64}$/.test(r.sha256) &&
    file.sha256 === r.sha256 &&
    positive(r.size) &&
    file.size === r.size &&
    object(file.identity) &&
    nonempty(file.identity.fileId)
  )
}
function checkedEvidence(value: unknown, b: Binding): Receipt[] {
  if (
    !object(value) ||
    value.id !== b.id ||
    value.taskId !== b.taskId ||
    value.taskRevision !== b.taskRevision ||
    value.matterRevision !== b.matterRevision ||
    value.taskStatus !== 'accepted' ||
    !object(value.adoption) ||
    value.adoption.status !== 'recorded' ||
    value.adoption.recordId !== b.recordId ||
    !object(value.exports) ||
    !Array.isArray(value.exports.items)
  )
    throw Error('unconfirmed evidence')
  const rows = value.exports.items.map((v) => receipt(v, b))
  if (
    rows.some((r) => r === null) ||
    new Set(rows.map((r) => r?.requestId)).size !== rows.length ||
    (!rows.length && value.exports.status !== 'unrecorded') ||
    (rows.length && !['recorded', 'needs_review'].includes(String(value.exports.status)))
  )
    throw Error('invalid receipts')
  return rows as Receipt[]
}
function fingerprint(rows: Receipt[]) {
  return JSON.stringify(
    rows
      .map((r) => [r.requestId, r.path, r.taskRevision, r.recordStatus, r.status, r.fileStatus, r.sha256])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  )
}

export function TaskExport({
  binding,
  matterName,
  execute,
  executeTracked,
  isCurrent,
  disabled,
  onChanged,
  onOpen,
}: Props) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [unsupported, setUnsupported] = useState(false)
  const [notice, setNotice] = useState<
    'unavailable' | 'needs_review' | 'target_review' | 'verify' | 'saved' | 'invalid_path' | null
  >(null)
  const [existing, setExisting] = useState<Receipt[]>([])
  const [opened, setOpened] = useState<Receipt | null>(null)
  const [newConfirm, setNewConfirm] = useState<{ path: string; history: string } | null>(null)
  const alive = useRef(false)
  const pending = useRef(false)
  useLayoutEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      pending.current = false
    }
  }, [])
  const current = () => alive.current && !!isCurrent?.()
  const preflight = async () => {
    if (!current() || !executeTracked || !binding.recordId) throw Error('workspace unavailable')
    const capability = await execute<unknown>('scope.probe', {})
    if (!current()) throw Error('scope changed')
    if (!object(capability) || capability.protocol !== 1 || capability.agentExportReceipts !== 1) {
      setUnsupported(true)
      throw Error('registered export unavailable')
    }
    const result = checkedEvidence(
      await execute('agent.evidence', { id: binding.id, taskId: binding.taskId }),
      binding,
    )
    if (!current()) throw Error('scope changed')
    setExisting(result)
    return result
  }
  const perform = async (fn: () => Promise<void>) => {
    if (pending.current || disabled || !current()) return
    pending.current = true
    setBusy(true)
    setNotice(null)
    try {
      await fn()
    } catch {
      if (current()) setNotice('unavailable')
    } finally {
      if (current()) {
        pending.current = false
        setBusy(false)
      }
    }
  }
  const begin = () =>
    perform(async () => {
      setNewConfirm(null)
      const rows = await preflight()
      const previous = rows.filter((r) => r.taskRevision === binding.taskRevision).at(-1)
      setName(previous?.path ?? '内部工作稿-' + binding.taskId.slice(0, 8) + '.docx')
      setEditing(true)
    })
  const submit = () =>
    perform(async () => {
      const path = canonicalPath(name)
      if (!path) {
        setNotice('invalid_path')
        return
      }
      const request = await requestId(binding, path)
      if (!current()) return
      const rows = await preflight()
      const same = rows.filter((r) => samePath(r.path, path) || r.requestId === request)
      if (same.length) {
        const prior = same[0]
        if (
          same.length === 1 &&
          prior.path === path &&
          prior.taskRevision === binding.taskRevision &&
          verified(prior)
        ) {
          // This is a persisted historical receipt, not a fresh file creation.
          setOpened(prior)
          setEditing(false)
          setNewConfirm(null)
          setNotice('verify')
        } else setNotice('target_review')
        return
      }
      // Unknown attempts cannot be replaced by a new request ID. A separate
      // known-good prior export requires a second explicit decision.
      if (rows.some((r) => !verified(r))) {
        setNotice('needs_review')
        return
      }
      const history = fingerprint(rows)
      if (rows.length && (newConfirm?.path !== path || newConfirm.history !== history)) {
        setNewConfirm({ path, history })
        return
      }
      if (!current() || !executeTracked) return
      let issued = false
      try {
        const result = receipt(
          await executeTracked(
            'agent.export',
            {
              id: binding.id,
              taskId: binding.taskId,
              revision: binding.taskRevision,
              path,
              requestId: request,
              confirmed: true,
            },
            () => {
              issued = true
            },
            current,
          ),
          binding,
        )
        if (!current()) return
        if (
          !result ||
          result.requestId !== request ||
          result.path !== path ||
          result.taskRevision !== binding.taskRevision ||
          !verified(result)
        ) {
          setNotice('needs_review')
          return
        }
        const readback = await preflight()
        const saved = readback.filter((r) => r.requestId === request)
        if (
          saved.length !== 1 ||
          saved[0].path !== path ||
          saved[0].taskRevision !== binding.taskRevision ||
          !verified(saved[0])
        ) {
          setNotice('needs_review')
          return
        }
        setOpened(saved[0])
        setEditing(false)
        setNewConfirm(null)
        setNotice('saved')
      } catch {
        if (current()) setNotice(issued ? 'needs_review' : 'unavailable')
      } finally {
        if (issued && current()) onChanged()
      }
    })
  const open = () =>
    perform(async () => {
      if (!opened) return
      const rows = await preflight()
      const matches = rows.filter((r) => r.requestId === opened.requestId)
      if (matches.length !== 1 || matches[0].path !== opened.path || !verified(matches[0]) || !current()) {
        setOpened(null)
        setNotice('needs_review')
        return
      }
      onOpen(matches[0].path)
    })
  const unavailable = unsupported || !binding.recordId || !executeTracked || !isCurrent
  return (
    <div className="ag-word" data-task-export aria-busy={busy}>
      {opened && (
        <button
          type="button"
          disabled={disabled || busy || unavailable}
          title={opened.path}
          onClick={() => void open()}
        >
          <FileText size={14} />
          {tr('打开工作稿')}
        </button>
      )}
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <label>
            {tr('保存到「{name}」', { name: matterName })}
            <input
              aria-label={tr('工作稿文件名')}
              value={name}
              disabled={disabled || busy || unavailable}
              onChange={(e) => {
                setName(e.currentTarget.value)
                setNewConfirm(null)
                setNotice(null)
              }}
            />
          </label>
          <p>{tr('确认新建一份内部 Word 工作稿并登记导出回执；不会覆盖已有文件或外发。')}</p>
          {existing.length > 0 && (
            <p>{tr('已有 {n} 项导出意图；同一目标只核对历史，另建须明确确认。', { n: existing.length })}</p>
          )}
          {newConfirm && (
            <p role="status">
              {tr('已有已核导出。本次将另建独立工作稿「{path}」，请再次明确确认。', {
                path: newConfirm.path,
              })}
            </p>
          )}
          <button
            type="submit"
            className="ag-primary"
            disabled={disabled || busy || unavailable || !name.trim()}
          >
            {newConfirm ? tr('确认另建独立工作稿') : tr('确认新建并登记')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setEditing(false)
              setNewConfirm(null)
              setNotice(null)
            }}
          >
            {tr('取消')}
          </button>
        </form>
      ) : (
        <button type="button" disabled={disabled || busy || unavailable} onClick={() => void begin()}>
          {tr('另建 Word 工作稿')}
        </button>
      )}
      {unavailable && <p role="alert">{tr('当前工作区未核实持久导出能力；未执行新建。')}</p>}
      {notice === 'unavailable' && !unavailable && (
        <p role="alert">{tr('导出前无法核对当前工作区或证据，未执行本次新建。')}</p>
      )}
      {notice === 'invalid_path' && <p role="alert">{tr('请填写有效的案内 DOCX 相对路径。')}</p>}
      {notice === 'target_review' && (
        <p role="alert">{tr('同一目标已有待核或不同修订的回执；请先查看任务证据，不另号重建。')}</p>
      )}
      {notice === 'needs_review' && (
        <p role="alert">{tr('导出结果待核；请读取任务证据核对，不自动重试或另号重建。')}</p>
      )}
      {notice === 'verify' && opened && (
        <p role="status">{tr('已有导出回执，已核对当前文件 · {path}', { path: opened.path })}</p>
      )}
      {notice === 'saved' && opened && (
        <p role="status">{tr('已登记工作稿并核对导出回执 · {path}', { path: opened.path })}</p>
      )}
    </div>
  )
}
