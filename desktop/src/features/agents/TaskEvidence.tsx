import { useLayoutEffect, useRef, useState } from 'react'
import { locale, t as tr } from '../../i18n'
import type { Execute } from '../../types'

type Binding = { id: string; taskId: string; taskRevision: number; matterRevision: number }
type Evidence = { status: string; [field: string]: unknown }
type Run = {
  revision: number
  matterRevision: number
  completedAt: string
  engine: string
  sources: unknown[]
  externalReceipt: Evidence
}
type Page = {
  adoption: Evidence
  correction: Evidence
  exports: { status: string; items: Evidence[] }
  runs: { items: Run[]; nextBeforeRevision: number | null }
}
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const number = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim()
const evidence = (value: unknown): value is Evidence => record(value) && text(value.status)
const relative = (value: unknown): value is string =>
  text(value) &&
  !value.startsWith('/') &&
  !value.includes('\\') &&
  !value.includes(':') &&
  value.split('/').every((part) => part && part !== '.' && part !== '..')

// A successful transport is not itself proof. Fail closed on old, malformed,
// stale or wrong-task replies instead of showing them under the current task.
function checkedPage(value: unknown, binding: Binding, before?: number): Page {
  if (
    !record(value) ||
    value.id !== binding.id ||
    value.taskId !== binding.taskId ||
    value.taskRevision !== binding.taskRevision ||
    value.matterRevision !== binding.matterRevision ||
    !evidence(value.adoption) ||
    !evidence(value.correction) ||
    !evidence(value.exports) ||
    !Array.isArray(value.exports.items) ||
    !record(value.runs) ||
    !Array.isArray(value.runs.items)
  )
    throw Error('unconfirmed evidence')
  const { adoption, correction, exports, runs } = value
  if (!Array.isArray(exports.items) || !Array.isArray(runs.items)) throw Error('invalid evidence items')
  if (
    adoption.status === 'recorded' &&
    (!text(adoption.recordId) ||
      !number(adoption.taskRevision) ||
      adoption.taskRevision > binding.taskRevision)
  )
    throw Error('invalid adoption')
  if (
    correction.recordStatus === 'recorded' &&
    (!text(correction.recordId) ||
      !number(correction.taskRevision) ||
      correction.taskRevision > binding.taskRevision ||
      adoption.status !== 'recorded' ||
      correction.decisionRecordId !== adoption.recordId)
  )
    throw Error('invalid correction')
  if (
    exports.items.some(
      (item) =>
        !evidence(item) ||
        item.id !== binding.id ||
        item.taskId !== binding.taskId ||
        item.currentTaskRevision !== binding.taskRevision ||
        !number(item.taskRevision) ||
        item.taskRevision > binding.taskRevision ||
        !relative(item.path) ||
        !text(item.requestId) ||
        (item.recordStatus === 'confirmed' && item.recordId !== adoption.recordId),
    )
  )
    throw Error('unconfirmed export')
  if (new Set(exports.items.map((item) => item.requestId)).size !== exports.items.length)
    throw Error('duplicate export')
  let previous = before ?? binding.taskRevision + 1
  if (runs.items.length > 50) throw Error('invalid evidence page')
  for (const run of runs.items) {
    if (
      !record(run) ||
      !number(run.revision) ||
      run.revision >= previous ||
      !number(run.matterRevision) ||
      !text(run.completedAt) ||
      !text(run.engine) ||
      !Array.isArray(run.sources) ||
      !evidence(run.externalReceipt)
    )
      throw Error('invalid run history')
    previous = run.revision
  }
  if (
    runs.nextBeforeRevision !== null &&
    (!number(runs.nextBeforeRevision) || runs.items.length !== 50 || runs.nextBeforeRevision !== previous)
  )
    throw Error('invalid evidence cursor')
  return {
    adoption,
    correction,
    exports: { status: exports.status, items: exports.items },
    runs: {
      items: runs.items,
      nextBeforeRevision: runs.nextBeforeRevision,
    },
  } as Page
}

function adoptionStatus(adoption: Evidence) {
  if (adoption.status === 'recorded' && text(adoption.recordId) && number(adoption.taskRevision))
    return tr('采用回执已登记 · 任务修订 {revision}', { revision: adoption.taskRevision })
  return adoption.status === 'unrecorded' ? tr('未找到采用回执') : tr('采用回执待核')
}
function correctionStatus(correction: Evidence) {
  if (
    correction.recordStatus === 'recorded' &&
    text(correction.recordId) &&
    number(correction.taskRevision)
  ) {
    if (
      correction.status === 'recorded' &&
      correction.fileStatus === 'matches_identity_and_version' &&
      correction.sourceStatus === 'matches_version'
    )
      return tr('历史改稿已登记，当前文件及来源已核对')
    return tr('历史改稿已登记，当前文件或来源待核')
  }
  if (correction.status === 'not_applicable') return tr('此任务不涉及改稿')
  return correction.status === 'unrecorded' ? tr('未找到实际改稿回执') : tr('实际改稿待核')
}
function exportStatus(item: Evidence) {
  if (
    item.recordStatus === 'confirmed' &&
    text(item.recordId) &&
    record(item.file) &&
    text(item.file.sha256) &&
    item.file.path === item.path &&
    item.file.sha256 === item.sha256 &&
    item.file.size === item.size &&
    record(item.file.identity) &&
    text(item.file.identity.fileId)
  ) {
    return item.status === 'recorded' && item.fileStatus === 'matches_identity_and_version'
      ? tr('历史导出已确认，当前文件身份及版本已核对')
      : tr('历史导出已确认，当前文件待核')
  }
  return item.recordStatus === 'pending' ? tr('导出意图已登记，结果待核') : tr('导出证据待核')
}
function externalStatus(receipt: Evidence) {
  if (receipt.status === 'not_applicable') return tr('本地执行，无外部交付凭据')
  return receipt.status === 'metadata_only' ? tr('仅运行连接元数据，不证明外部交付') : tr('外部交付未验证')
}

/** Only mounted for the exact current workspace, case, task and revision.
 * A key change unmounts this component and invalidates outstanding reads. */
export function TaskEvidence({ binding, execute }: { binding: Binding; execute: Execute }) {
  const [page, setPage] = useState<Page | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const serial = useRef(0)
  const active = useRef(false)
  const pending = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => {
      active.current = false
      serial.current++
      pending.current = false
    }
  }, [])
  const load = async (before?: number) => {
    if (pending.current) return
    const sequence = ++serial.current
    pending.current = true
    setBusy(true)
    setFailed(false)
    if (before === undefined) setPage(null)
    try {
      const response = checkedPage(
        await execute('agent.evidence', {
          id: binding.id,
          taskId: binding.taskId,
          ...(before === undefined ? {} : { beforeRevision: before }),
        }),
        binding,
        before,
      )
      if (!active.current || serial.current !== sequence) return
      setPage((prior) =>
        before === undefined || prior === null
          ? response
          : {
              ...response,
              runs: { ...response.runs, items: [...prior.runs.items, ...response.runs.items] },
            },
      )
    } catch {
      if (!active.current || serial.current !== sequence) return
      setPage(null)
      setFailed(true)
    } finally {
      if (active.current && serial.current === sequence) {
        pending.current = false
        setBusy(false)
      }
    }
  }
  return (
    <section className="ag-history" aria-label={tr('任务证据')} aria-busy={busy} data-task-evidence>
      <h4>{tr('任务证据')}</h4>
      <p>{tr('只读取本案本任务登记与当前文件核验状态，不生成新文件或外发。')}</p>
      <button type="button" disabled={busy} onClick={() => void load()}>
        {tr('读取并核对任务证据')}
      </button>
      {busy && <p role="status">{tr('正在核对任务证据…')}</p>}
      {failed && <p role="alert">{tr('任务证据不可用或已过期；请刷新后重新核对。')}</p>}
      {page && (
        <>
          <p>
            <strong>{adoptionStatus(page.adoption)}</strong>
          </p>
          {page.adoption.status === 'recorded' && page.adoption.sourceStatus === 'needs_review' && (
            <p>{tr('采用依据版本待核')}</p>
          )}
          {page.adoption.status === 'recorded' && page.adoption.runStatus !== 'recorded' && (
            <p>{tr('历史运行修订缺证或待核')}</p>
          )}
          <p>{correctionStatus(page.correction)}</p>
          {page.exports.items.length ? (
            <ul>
              {page.exports.items.map((item) => (
                <li key={String(item.requestId)}>
                  <p>
                    {String(item.path)} · {tr('任务修订 {revision}', { revision: Number(item.taskRevision) })}
                  </p>
                  <p>{exportStatus(item)}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p>
              {page.exports.status === 'unrecorded'
                ? tr('未登记导出回执，不等于从未导出。')
                : tr('导出证据待核')}
            </p>
          )}
          <h5>{tr('历史运行凭据（仅元数据）')}</h5>
          {page.runs.items.length ? (
            <ol>
              {page.runs.items.map((run) => (
                <li key={run.revision}>
                  <p>
                    {tr('任务修订 {revision} · 案卷版本 {version}', {
                      revision: run.revision,
                      version: run.matterRevision,
                    })}
                    {' · '}
                    {Number.isNaN(Date.parse(run.completedAt))
                      ? tr('时间待核')
                      : new Date(run.completedAt).toLocaleString(locale())}
                  </p>
                  <p>
                    {tr('{n} 处来源', { n: run.sources.length })} · {externalStatus(run.externalReceipt)}
                  </p>
                </li>
              ))}
            </ol>
          ) : (
            <p>{tr('没有已登记的运行凭据')}</p>
          )}
          {page.runs.nextBeforeRevision !== null && (
            <button type="button" disabled={busy} onClick={() => void load(page.runs.nextBeforeRevision!)}>
              {tr('读取更早的运行凭据')}
            </button>
          )}
        </>
      )}
    </section>
  )
}
