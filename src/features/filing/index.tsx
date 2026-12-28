import { t, locale } from '../../i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, FileCheck2, Inbox, Landmark, RefreshCw } from '../../icons'
import { Modal } from '../../shared'
import { errorText, makeId, stamp } from '../../model'
import type { Features, Matter } from '../../types'
import './filing.css'
import { IntakeHandoff } from './Connector'

function displayStamp(value: string) {
  if (locale() === 'zh-CN') return stamp(value)
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString(locale(), {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
}

type Props = Features & { m: Matter; branchId?: string }
type FileVersion = { path: string; version: string }
type Source = { path: string; version: string | null; isDir: boolean; state: string }
type Snapshot = {
  name: string
  client: string
  branchId: string
  branchName: string
  revision: number
  counterparty: string
  fee: string
  scope: string
  destination: string
  account: string
  attachments: FileVersion[]
}
type Ticket = {
  requestId: string
  filingId: string
  stamp: string
  preparedAt: string
  status: 'prepared' | 'checking' | 'received' | 'discarded'
  snapshot: Snapshot
  receipt: { number: string; receivedAt: string } | null
  recordId: string | null
}
const stage = { prepared: '待本人确认', checking: '收件待核', received: '模拟已收件', discarded: '已撤销' }
const waiting = (r: Ticket) => r.status === 'checking' || r.status === 'prepared'

export default function FilingEntry(p: Props) {
  const [open, setOpen] = useState(false)
  const [tickets, setTickets] = useState<Ticket[]>([])
  const [problem, setProblem] = useState('')
  const serial = useRef(0)
  const load = useCallback(async () => {
    const n = ++serial.current
    try {
      const rows = await p.execute<Ticket[]>('filing.list', { id: p.m.id })
      if (serial.current === n) {
        setTickets(rows)
        setProblem('')
      }
    } catch (err) {
      if (serial.current === n) setProblem(errorText(err))
    }
  }, [p.m.id, p.execute])
  useEffect(() => {
    if (open) return
    void load()
    window.addEventListener('focus', load)
    return () => {
      ++serial.current
      window.removeEventListener('focus', load)
    }
  }, [load, p.m.revision, open])
  const current = tickets.filter((ticket) => !p.branchId || ticket.snapshot.branchId === p.branchId)
  const first = current.find(waiting) || current.find((ticket) => ticket.status !== 'discarded')
  return (
    <>
      <button className="fi-entry" onClick={() => setOpen(true)}>
        <Landmark size={15} />
        <span>{t('律所收案演练')}</span>
        <small>{problem ? t('待检查') : first ? t(stage[first.status]) : t('仅本机')}</small>
        <ArrowRight size={13} />
      </button>
      {open && (
        <FilingDialog {...p} rows={tickets} problem={problem} reload={load} close={() => setOpen(false)} />
      )}
    </>
  )
}
function FilingDialog({
  m,
  branchId,
  execute,
  refresh,
  notify,
  rows,
  problem,
  reload,
  close,
}: Props & {
  rows: Ticket[]
  problem: string
  reload: () => Promise<void>
  close: () => void
}) {
  const [line, selectLine] = useState(
    branchId ||
      rows.find(waiting)?.snapshot.branchId ||
      m.branches.find((b) => !b.done)?.id ||
      m.branches[0]?.id ||
      '',
  )
  const [counterparty, setCounterparty] = useState('')
  const [scope, setScope] = useState('')
  const [fee, setFee] = useState('')
  const [selection, setSelection] = useState<FileVersion[]>([])
  const [filter, setFilter] = useState('')
  const [materials, setMaterials] = useState<FileVersion[]>([])
  const [scanning, setScanning] = useState(false)
  const [issue, setIssue] = useState('')
  const [busy, setBusy] = useState(false)
  const [armed, setArmed] = useState('')
  const [interrupted, setInterrupted] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [base, setBase] = useState(m.revision)
  const branch = m.branches.find((b) => b.id === line)
  const history = rows.filter((ticket) => ticket.snapshot.branchId === line)
  const item = history.find((ticket) => ticket.status !== 'discarded')
  const canPrepare = m.writable && m.accepted && m.status !== 'archived' && !m.error && branch && !branch.done
  const draft = !!(counterparty || scope || fee || selection.length)
  const stale = (item?.snapshot.revision ?? base) !== m.revision
  const intent = useRef({ key: '', id: '' })
  const scanId = useRef(0)
  const top = useRef<HTMLDivElement>(null)
  const [skipped, setSkipped] = useState<{
    missing: number
    skipped: number
    truncated: boolean
    extended: boolean
  } | null>(null)
  const [deep, setDeep] = useState(false)
  const scan = useCallback(
    async (extended = false) => {
      const n = ++scanId.current
      setScanning(true)
      setIssue('')
      try {
        const x = await execute<{ items: Source[]; truncated: boolean; skipped: number }>('library.scan', {
          id: m.id,
          deep: extended,
        })
        if (n !== scanId.current) return
        const sources = x.items.flatMap((ticket) =>
          !ticket.isDir && ticket.version && ticket.state !== 'missing'
            ? [{ path: ticket.path, version: ticket.version }]
            : [],
        )
        setMaterials(sources)
        setSelection([])
        setBase(m.revision)
        setDeep(extended)
        const missing = x.items.filter(
          (ticket) => !ticket.isDir && (!ticket.version || ticket.state === 'missing'),
        ).length
        setSkipped(
          missing || x.skipped || x.truncated
            ? { missing, skipped: x.skipped, truncated: x.truncated, extended }
            : null,
        )
      } catch (e) {
        if (n === scanId.current) setIssue(errorText(e))
      } finally {
        if (n === scanId.current) setScanning(false)
      }
    },
    [execute, m.id, m.revision],
  )
  const preparing = !item && !!canPrepare
  // Refreshing a matter must never silently accept a new revision or replacement file.
  const startScan = useRef(scan)
  startScan.current = scan
  useEffect(() => {
    if (preparing) void startScan.current()
    return () => {
      ++scanId.current
    }
  }, [preparing, line])
  useEffect(() => {
    setArmed('')
    setRemoving(false)
    setInterrupted(false)
    top.current?.scrollTo({ top: 0 })
  }, [item?.filingId, item?.status, line])
  const visible = useMemo(
    () => materials.filter((ticket) => ticket.path.toLowerCase().includes(filter.trim().toLowerCase())),
    [materials, filter],
  )
  function resetForm() {
    setFee('')
    setScope('')
    setCounterparty('')
    setFilter('')
    setSelection([])
    setLeaving(false)
  }
  function dismiss() {
    if (!item && draft) {
      setLeaving(true)
      return
    }
    close()
  }
  async function run(action: 'prepare' | 'confirm' | 'discard' | 'reconcile' | 'record') {
    if (busy) return
    let payload: Record<string, unknown> = { id: m.id, filingId: item?.filingId }
    if (action === 'prepare') {
      const input = {
        id: m.id,
        revision: base,
        branchId: line,
        counterparty: counterparty.trim(),
        scope: scope.trim(),
        fee: fee.trim(),
        attachments: selection,
      }
      const key = JSON.stringify(input)
      if (intent.current.key !== key) intent.current = { key, id: makeId() }
      payload = { ...input, requestId: intent.current.id }
    } else if (action !== 'reconcile') {
      payload = { ...payload, stamp: item?.stamp, confirm: true }
      if (action === 'record') payload.revision = m.revision
      if (action === 'confirm') payload.simulateInterruption = interrupted
    }
    setBusy(true)
    setIssue('')
    setArmed('')
    try {
      const reply = await execute<Ticket>('filing.' + action, payload)
      if (action === 'prepare' || action === 'discard') {
        resetForm()
        intent.current = { key: '', id: '' }
      }
      await reload()
      if (action === 'record') await refresh()
      notify(
        action === 'record'
          ? t('已登记模拟回执，正式立案状态不变')
          : reply.status === 'checking'
            ? t('请按原办理单查回执')
            : t(stage[reply.status]),
        reply.status === 'checking' ? 'info' : 'success',
      )
    } catch (e) {
      setIssue(errorText(e))
      await reload()
    } finally {
      setBusy(false)
    }
  }
  const accept = item?.status === 'prepared'
  const selected = item && armed === item.stamp
  return (
    <Modal
      title={t('律所收案演练')}
      subtitle={m.name + t(' · 本机模拟，不向外部系统发送')}
      close={dismiss}
      blocked={busy}
      wide
    >
      <div ref={top} className="sa-modal-body sa-scroll fi-body">
        <div role="group" aria-label={t('收案程序')} className="fi-lines">
          {m.branches.map((b) => {
            const ticket = rows.find((x) => x.status !== 'discarded' && x.snapshot.branchId === b.id)
            return (
              <button
                key={b.id}
                aria-pressed={line === b.id}
                disabled={busy || (!item && draft && line !== b.id)}
                onClick={() => {
                  if (line === b.id) return
                  selectLine(b.id)
                  setIssue('')
                  resetForm()
                }}
              >
                {b.name}
                {ticket ? ' · ' + t(stage[ticket.status]) : b.done ? t(' · 已办结') : ''}
              </button>
            )
          })}
        </div>
        {problem ? (
          <div role="alert" className="fi-warn">
            {problem}{' '}
            <button className="sa-link" onClick={reload}>
              {t('重新核对')}
            </button>
          </div>
        ) : item ? (
          <Preview ticket={item} />
        ) : !canPrepare ? (
          <p className="fi-warn">{!m.accepted ? t('请先由本人确认受托。') : t('请选可写且未办结的程序。')}</p>
        ) : (
          <div className="fi-compose">
            <div className="fi-party">
              <span>{t('委托人')}</span>
              <strong>{m.client || t('请先回原案填写客户')}</strong>
              <span>{t('案卷 v{version}', { version: base })}</span>
            </div>
            <div className="sa-grid">
              <label className="sa-field">
                {t('相对方')}
                <input
                  data-focus
                  value={counterparty}
                  maxLength={120}
                  onChange={(e) => setCounterparty(e.target.value)}
                  placeholder={t('没有相对方时填无')}
                />
              </label>
              <label className="sa-field">
                {t('本人核定费用')}
                <input
                  value={fee}
                  maxLength={100}
                  onChange={(e) => setFee(e.target.value)}
                  placeholder={t('金额或收费安排')}
                />
              </label>
              <label className="sa-field full">
                {t('委托范围')}
                <input
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                  maxLength={400}
                  placeholder={t('本次代理的程序与事项')}
                />
              </label>
            </div>
            <div className="fi-source-label">
              <b>{t('核对材料')}</b>
              <small>{t('已选 {n} / 6', { n: selection.length })}</small>
              <button className="sa-link" onClick={() => scan(deep)} disabled={busy || scanning}>
                <RefreshCw size={13} />
                {t('重新选件')}
              </button>
            </div>
            <label className="sa-field">
              <input
                type="search"
                aria-label={t('查找收案材料')}
                placeholder={t('按案内路径查找')}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </label>
            <div className="fi-sources sa-scroll">
              {scanning
                ? t('正在核对材料版本…')
                : visible.length
                  ? visible.map((ticket) => {
                      const used = selection.some((x) => x.path === ticket.path)
                      return (
                        <label key={ticket.path} title={ticket.path + ' · ' + ticket.version}>
                          <input
                            type="checkbox"
                            disabled={busy || (!used && selection.length >= 6)}
                            checked={used}
                            onChange={() =>
                              setSelection(
                                used
                                  ? selection.filter((x) => x.path !== ticket.path)
                                  : [...selection, ticket],
                              )
                            }
                          />
                          <span>{ticket.path}</span>
                        </label>
                      )
                    })
                  : t('未找到可核验版本的材料')}
            </div>
            {skipped && (
              <div className="fi-warn" role="status">
                {[
                  skipped.missing ? t('{n} 份未核验', { n: skipped.missing }) : '',
                  skipped.skipped ? t('{n} 项已跳过', { n: skipped.skipped }) : '',
                  skipped.truncated ? t('目录未列全') : '',
                  skipped.extended
                    ? t('深度核验后仍不可用的材料请回原卷核对。')
                    : t('可深度核验后重新选件。'),
                ]
                  .filter(Boolean)
                  .join(' · ')}{' '}
                {!deep && (
                  <button className="sa-link" disabled={busy || scanning} onClick={() => scan(true)}>
                    {t('深度核验并重选')}
                  </button>
                )}
              </div>
            )}
            <small>{t('请使用虚构材料。生成核对单只保存在演示区，确认前不会模拟收件。')}</small>
          </div>
        )}
        {!problem && (
          <IntakeHandoff
            key={line}
            id={m.id}
            branchId={line}
            revision={base}
            attachments={selection}
            execute={execute}
            allowed={!!canPrepare && !item && !stale && !scanning}
            reload={reload}
            busy={busy}
            setBusy={setBusy}
          />
        )}
        {item?.status === 'checking' && (
          <p className="fi-warn">{t('收件结果待核。请用原办理号查询，不能重复提交。')}</p>
        )}
        {accept && (
          <>
            <label className="sa-checkbox">
              <input
                type="checkbox"
                disabled={busy || stale}
                checked={!!selected}
                onChange={(e) => setArmed(e.target.checked ? item.stamp : '')}
              />
              {t('已核对本次收件方、程序、费用与所选版本')}
            </label>
            <label className="sa-checkbox">
              <input
                type="checkbox"
                disabled={busy}
                checked={interrupted}
                onChange={(e) => {
                  setInterrupted(e.target.checked)
                  setArmed('')
                }}
              />
              {t('演练收件后丢失响应')}
            </label>
          </>
        )}
        {(accept || preparing) && stale && (
          <p role="alert" className="fi-warn">
            {t(accept ? '原案已变化，请撤销原单后重新核对。' : '原案已变化，请重新选件并复核。')}
          </p>
        )}
        {history.some((ticket) => ticket.status === 'discarded') && (
          <details className="fi-history">
            <summary>
              {t('已撤销的办理单 · {n}', {
                n: history.filter((ticket) => ticket.status === 'discarded').length,
              })}
            </summary>
            {history
              .filter((ticket) => ticket.status === 'discarded')
              .map((ticket) => (
                <Preview key={ticket.filingId} ticket={ticket} />
              ))}
          </details>
        )}
      </div>
      {issue && (
        <div className="fi-feedback" role="alert">
          {issue}
        </div>
      )}
      <div className="sa-actions fi-actions">
        {leaving && !item ? (
          <>
            <span>{t('放弃本次未保存的填写？')}</span>
            <button className="sa-btn" onClick={() => setLeaving(false)}>
              {t('继续填写')}
            </button>
            <button className="sa-btn danger" onClick={close}>
              {t('放弃并关闭')}
            </button>
          </>
        ) : problem ? (
          <button className="sa-btn" onClick={reload}>
            {t('重新读取')}
          </button>
        ) : removing && accept ? (
          <>
            <button className="sa-btn" disabled={busy} onClick={() => setRemoving(false)}>
              {t('保留原单')}
            </button>
            <button className="sa-btn danger" disabled={busy} onClick={() => run('discard')}>
              {t('确认撤销核对单')}
            </button>
          </>
        ) : (
          <>
            <button className="sa-btn" disabled={busy} onClick={dismiss}>
              {t('关闭')}
            </button>
            {preparing && (
              <button
                className="sa-btn primary"
                disabled={
                  !!(
                    busy ||
                    stale ||
                    scanning ||
                    !selection.length ||
                    !m.client ||
                    !fee.trim() ||
                    !counterparty.trim() ||
                    !scope.trim()
                  )
                }
                onClick={() => run('prepare')}
              >
                {t('生成核对单')}
              </button>
            )}
            {accept && (
              <>
                <button className="sa-btn" disabled={busy} onClick={() => setRemoving(true)}>
                  {t('撤销此单')}
                </button>
                <button
                  className="sa-btn primary"
                  disabled={busy || stale || !selected || !canPrepare}
                  onClick={() => run('confirm')}
                >
                  {t('确认模拟收案')}
                </button>
              </>
            )}
            {item?.status === 'checking' && (
              <button className="sa-btn primary" disabled={busy} onClick={() => run('reconcile')}>
                {t('按原号查回执')}
              </button>
            )}
            {item?.status === 'received' && !item.recordId && (
              <button
                className="sa-btn primary"
                disabled={busy || !m.writable || m.status === 'archived'}
                onClick={() => run('record')}
              >
                {t('将回执记入原案')}
              </button>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}

function Preview({ ticket }: { ticket: Ticket }) {
  const s = ticket.snapshot
  return (
    <div className="fi-preview">
      <div className="fi-badge">
        <FileCheck2 size={16} />
        <b>{t(stage[ticket.status])}</b>
        <span>{t('准备于 {date}', { date: displayStamp(ticket.preparedAt) })}</span>
      </div>
      {ticket.requestId?.startsWith('assistant-intake-') && (
        <p className="oa-by">{t('外部助理准备的演练单 · 请本人核实相对方、委托范围与金额。')}</p>
      )}
      {ticket.receipt && (
        <div className="fi-receipt" role="status">
          <b>
            <Inbox size={15} />
            {t('模拟收件回执')}
          </b>
          <code>{ticket.receipt.number}</code>
          <div>
            {displayStamp(ticket.receipt.receivedAt)} ·{' '}
            {ticket.recordId ? t('已登记至工作记录') : t('尚未记入原案')}
          </div>
          <small>{t('仅表示模拟收件，正式立案状态不变。')}</small>
        </div>
      )}
      <dl>
        {[
          [t('办理目标'), s.destination + ' / ' + s.account],
          [t('委托人'), s.client],
          [t('程序'), s.branchName + ' · ' + t('案卷 v{version}', { version: s.revision })],
          [t('相对方'), s.counterparty],
          [t('范围'), s.scope],
          [t('费用'), s.fee],
        ].map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <div className="fi-versions">
        {s.attachments.map((f) => (
          <details key={f.path}>
            <summary>{f.path}</summary>
            <code>{f.version}</code>
          </details>
        ))}
      </div>
      <details className="fi-id">
        <summary>{t('办理号 · {id}', { id: ticket.filingId })}</summary>
        <code>{ticket.stamp}</code>
      </details>
    </div>
  )
}
