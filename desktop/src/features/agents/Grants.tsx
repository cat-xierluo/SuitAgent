import { t as tr, locale } from '../../i18n'
import { useEffect, useState } from 'react'
import { KeyRound, Copy, ShieldCheck } from '../../icons'
import { Modal } from '../../shared'
import { errorText } from '../../model'
import type { Features, Matter } from '../../types'

type Grant = { id: string; label: string; scope: 'read' | 'record'; grantId: string; expires: string }
type Issued = { grantId: string; token: string; expires: string }
const when = (iso: string) => new Date(iso).toLocaleString(locale(), { hour12: false })
export default function Grants({
  matters,
  execute,
  initial,
  close,
  notify,
}: Pick<Features, 'execute' | 'notify'> & {
  matters: Matter[]
  initial: string
  close: () => void
}) {
  const candidates = matters.filter((m) => m.writable && !m.error && m.status !== 'archived')
  const [id, pick] = useState(candidates.some((x) => x.id === initial) ? initial : '')
  const [label, name] = useState('')
  const [scope, allow] = useState('read')
  const [hours, limit] = useState('24')
  const [grants, set] = useState<Grant[]>()
  const [issued, show] = useState<Issued>()
  const [revoking, confirm] = useState('')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [reveal, view] = useState(false)
  const [copy, mark] = useState(false)
  useEffect(() => {
    let live = true
    void execute<Grant[]>('grant.list')
      .then((rows) => {
        if (live) set(rows)
      })
      .catch((e) => {
        if (live) fail(errorText(e))
      })
    return () => {
      live = false
    }
  }, [execute])
  const active = grants?.filter((g) => !id || g.id === id)
  async function grant() {
    if (busy || !id || !label.trim()) return
    wait(true)
    fail('')
    try {
      const item = await execute<Issued>('grant.create', {
        id,
        label: label.trim(),
        scope,
        hours: Number(hours),
      })
      show(item)
      name('')
      allow('read')
      mark(false)
      view(false)
      set(await execute<Grant[]>('grant.list'))
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  async function revoke(grantId: string) {
    if (busy || revoking !== grantId) return
    wait(true)
    fail('')
    try {
      await execute('grant.revoke', { grantId })
      if (issued?.grantId === grantId) show(undefined)
      set((old) => old?.filter((g) => g.grantId !== grantId))
      confirm('')
      notify(tr('已撤销此项 CLI 授权'))
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title={tr('外部 Agent 授权')}
      subtitle={tr('为外部工具签发单案 CLI 凭证。内置岗位接受单次交办，无需凭证。')}
      close={close}
      blocked={busy}
      wide
    >
      <div className="sa-modal-body sa-stack ag-grant">
        <div className="ag-grant-note">
          <ShieldCheck size={17} />
          <span>
            {tr(
              '一份凭证仅对应一案。授权可读取案件台账和工作记录，不能浏览卷内文件或操作助理任务。同一系统账户下能直接读取磁盘的程序仍需单独隔离。',
            )}
          </span>
        </div>
        {error && (
          <p className="sa-error" role="alert">
            {error}
          </p>
        )}
        {issued ? (
          <section className="ag-grant-issued">
            <strong>
              <KeyRound size={15} /> {tr('凭证仅在本次显示')}
            </strong>
            <p>
              {tr(
                '有效至 {date}。仅向受托进程提供 SUITAGENT_GRANT，调用时加 --delegated。请勿把凭证写入命令历史或案卷。',
                { date: when(issued.expires) },
              )}
            </p>
            <div className="sa-flex">
              {reveal ? <code>{issued.token}</code> : <code>••••••••••••••••</code>}
              <button className="sa-link" onClick={() => view(!reveal)}>
                {reveal ? tr('隐藏') : tr('显示')}
              </button>
              <button
                className="sa-btn"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(issued.token)
                    mark(true)
                  } catch {
                    fail(tr('无法访问剪贴板，请显示后手动复制。'))
                  }
                }}
              >
                <Copy size={14} />
                {copy ? tr('已复制') : tr('复制凭证')}
              </button>
            </div>
            <p>{tr('剪贴板可能被其他应用读取或同步。转交后请及时替换剪贴板内容。')}</p>
            <button className="sa-btn" onClick={() => show(undefined)}>
              {tr('收起并清除本页凭证')}
            </button>
          </section>
        ) : (
          <form
            className="ag-grant-form"
            onSubmit={(e) => {
              e.preventDefault()
              void grant()
            }}
          >
            <label>
              {tr('授权案件')}
              <select
                aria-label={tr('授权案件')}
                value={id}
                onChange={(e) => {
                  pick(e.target.value)
                  confirm('')
                }}
                required
              >
                <option value="">{tr('选择一个可办理案件')}</option>
                {candidates.map((m) => (
                  <option value={m.id} key={m.id}>
                    {m.name} · {m.client || tr('客户待补')} · {m.id.slice(-6)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {tr('外部助理名称')}
              <input
                required
                maxLength={50}
                value={label}
                onChange={(e) => name(e.target.value)}
                placeholder={tr('如 Orca 案管助手')}
              />
            </label>
            <label>
              {tr('可做的事')}
              <select value={scope} onChange={(e) => allow(e.target.value)}>
                <option value="read">{tr('只读进度和记录')}</option>
                <option value="record">{tr('可读并登记受限工作记录')}</option>
              </select>
            </label>
            <label>
              {tr('有效小时')}
              <input
                type="number"
                min={1}
                max={720}
                required
                value={hours}
                onChange={(e) => limit(e.target.value)}
              />
            </label>
            <button
              disabled={!label.trim() || !id || busy || !grants}
              className="sa-btn primary"
              type="submit"
            >
              {tr('生成限时凭证')}
            </button>
          </form>
        )}
        <section className="ag-grant-rows">
          <strong>{id ? tr('本案的有效授权') : tr('全部案件的有效授权')}</strong>
          {!grants ? (
            <p>{tr('正在核对…')}</p>
          ) : !active?.length ? (
            <p className="sa-muted">{tr('尚无有效授权')}</p>
          ) : (
            active.map((g) => (
              <div key={g.grantId} className="ag-grant-row">
                <span>
                  <b>{g.label}</b> · {matters.find((m) => m.id === g.id)?.name || tr('案件不可用')}{' '}
                  <small>
                    {g.scope === 'read' ? tr('只读') : tr('读取及登记')} ·{' '}
                    {tr('{date} 到期', { date: when(g.expires) })}
                  </small>
                </span>
                {revoking === g.grantId ? (
                  <>
                    <button className="sa-btn" disabled={busy} onClick={() => confirm('')}>
                      {tr('返回')}
                    </button>
                    <button className="sa-btn" disabled={busy} onClick={() => void revoke(g.grantId)}>
                      {tr('确认撤销')}
                    </button>
                  </>
                ) : (
                  <button className="sa-link" disabled={busy} onClick={() => confirm(g.grantId)}>
                    {tr('撤销授权')}
                  </button>
                )}
              </div>
            ))
          )}
        </section>
      </div>
      <footer className="sa-actions">
        <button type="button" className="sa-btn" disabled={busy} onClick={close}>
          {tr('关闭')}
        </button>
      </footer>
    </Modal>
  )
}
