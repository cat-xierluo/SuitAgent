import { t, locale } from '../../i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Features } from '../../types'
import { errorText, stamp } from '../../model'
import './connector.css'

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

type Api = Pick<Features, 'execute'>
type Binding = { id: string; title: string; service: string; tools: string[] }
type Config = { profile: string; revision: number; profiles: Binding[] }
type Check = {
  profile: string
  service: string
  protocol: string
  rows: { code: string; status: string; missing: string[] }[]
}
type Lease = {
  bindingRevision: number
  grantId: string
  label: string
  expires: string
  branchId: string
  count: number
  revision: number
}
type Issued = { grantId: string; token: string; expires: string; service: string }

export function ConnectorSettings({
  execute,
  demo,
  active,
  home,
  executable,
}: Api & { demo: boolean; active: boolean; home?: string; executable?: string }) {
  const [config, setConfig] = useState<Config>()
  const [check, setCheck] = useState<Check>()
  const [picked, setPicked] = useState('')
  const [busy, working] = useState(false)
  const [notice, say] = useState('')
  const [failure, fail] = useState('')
  const seq = useRef(0)
  const load = useCallback(async () => {
    const i = ++seq.current
    working(true)
    fail('')
    say('')
    setCheck(undefined)
    try {
      const v = await execute<Config>('connector.get', {})
      if (i === seq.current) {
        setConfig(v)
        setPicked(v.profile)
      }
    } catch (e) {
      if (i === seq.current) fail(errorText(e))
    } finally {
      if (i === seq.current) working(false)
    }
  }, [execute])
  useEffect(() => {
    if (active && demo) void load()
    return () => {
      ++seq.current
    }
  }, [active, demo, load])
  const current = config?.profiles.find((v) => v.id === picked)
  async function choose(bind: boolean) {
    if (!config || busy || !current) return
    const i = ++seq.current
    working(true)
    fail('')
    say('')
    try {
      if (bind) {
        const result = await execute<Config>('connector.bind', { revision: config.revision, profile: picked })
        if (i === seq.current) {
          setConfig(result)
          say('已绑定。请在案内核对收件方，旧回执仍按原办理号查回。')
        }
      } else {
        setCheck(undefined)
        const r = await execute<Check>('connector.probe', { profile: picked })
        if (i === seq.current) setCheck(r)
      }
    } catch (e) {
      if (i === seq.current) fail(errorText(e))
    } finally {
      if (i === seq.current) working(false)
    }
  }
  return (
    <div className="oa-settings">
      <section>
        <h2>{t('律所收案')}</h2>
        <p>
          {demo
            ? t('在本机试用两套不同的律所接口。只核对虚构编号，不读取真实账户或外发案卷。')
            : t('真实律所系统尚未接入。可从「工作区与提醒」切换到演示工作区，试用两套本机模拟服务。')}
        </p>
        {demo && (
          <>
            <div className="oa-options" role="group" aria-label={t('收案目标')}>
              {config?.profiles.map((p) => (
                <button
                  key={p.id}
                  disabled={busy}
                  aria-pressed={picked === p.id}
                  onClick={() => {
                    setPicked(p.id)
                    say('')
                    fail('')
                    setCheck(undefined)
                  }}
                >
                  <span>{t(p.title)}</span>
                  <small>
                    {p.id === 'native' ? t('本机演练库') : 'MCP · stdio'}
                    {p.id === config.profile ? t(' · 当前绑定') : ''}
                  </small>
                </button>
              ))}
            </div>
            {current && (
              <div className="oa-binding">
                <div>
                  <b>{t(current.title)}</b>
                  <small>{current.tools.join(' · ') || t('原有演练单与回执继续可用')}</small>
                </div>
                <div className="oa-ops">
                  {current.tools.length > 0 && (
                    <button className="sa-btn" disabled={busy} onClick={() => void choose(false)}>
                      {t('测试连接')}
                    </button>
                  )}
                  <button
                    className="sa-btn primary"
                    disabled={busy || picked === config?.profile}
                    onClick={() => void choose(true)}
                  >
                    {t('绑定此系统')}
                  </button>
                </div>
              </div>
            )}
            {busy && <p role="status">{t('正在核对…')}</p>}
            {failure && (
              <p role="alert">
                {failure}{' '}
                <button className="sa-link" onClick={() => void load()}>
                  {t('重新读取')}
                </button>
              </p>
            )}
            {!!notice && <p role="status">{t(notice)}</p>}
            {check && check.profile === picked && (
              <div className="oa-demo" role="status">
                <b>{t('已连接 · 协议 {protocol}', { protocol: check.protocol })}</b>
                <span>{check.rows.map((r) => r.code + ' ' + r.status).join('　')}</span>
              </div>
            )}
            <p>
              {t(
                '切换后旧授权和待确认的单据失效，切回原服务也需重新授权和准备。已模拟收件的单据仍按原目标查回。',
              )}
            </p>
          </>
        )}
      </section>
      <section>
        <h2>{t('交给外部助理')}</h2>
        <p>
          {t(
            '在演示案的「委托管理 → 律所收案演练」中选好程序和材料，展开「交给外部助理」生成短期凭证。每份授权只能准备一张核对单。本人确认收件，回执另行登记。',
          )}
        </p>
        {demo && (
          <div className="oa-command">
            <span>{t('本机 stdio 服务 · 程序')}</span>
            <code>{executable || 'suitagent'}</code>
            <span>{t('启动参数')}</span>
            <code>--demo --delegated --protocol=1 mcp serve</code>
            {home && (
              <>
                <span>{t('工作区环境变量')}</span>
                <code>SUITAGENT_HOME={home}</code>
              </>
            )}
          </div>
        )}
        <p>
          {t('在助理的受保护环境中配置')} <code>SUITAGENT_GRANT</code>
          {t(
            '，使用同一演示工作区。不要把凭证放进聊天、命令参数、脚本或仓库。撤权后已打开的连接也不能继续办理。',
          )}
        </p>
      </section>
    </div>
  )
}

export function IntakeHandoff({
  id,
  branchId,
  revision,
  attachments,
  execute,
  reload,
  allowed,
  busy,
  setBusy,
}: Api & {
  id: string
  branchId: string
  revision: number
  attachments: { path: string; version: string }[]
  reload: () => Promise<void>
  allowed: boolean
  busy: boolean
  setBusy: (v: boolean) => void
}) {
  const [leases, setLeases] = useState<Lease[]>([])
  const [label, setLabel] = useState('')
  const [issue, problem] = useState('')
  const [target, setTarget] = useState<Binding & { revision: number }>()
  const [secret, show] = useState<Issued>()
  const [reveal, unmask] = useState(false)
  const [open, expand] = useState(false)
  const [copied, note] = useState(false)
  const [hours, until] = useState('2')
  const seq = useRef(0)
  const load = useCallback(async () => {
    const i = ++seq.current
    const [grants, settings] = await Promise.all([
      execute<Lease[]>('handoff.list', { id }),
      execute<Config>('connector.get', {}),
    ])
    if (i === seq.current) {
      setLeases(grants.filter((g) => g.branchId === branchId))
      const next = settings.profiles.find((p) => p.id === settings.profile)
      setTarget(next ? { ...next, revision: settings.revision } : undefined)
    }
  }, [execute, id, branchId])
  useEffect(() => {
    void load().catch((e) => problem(errorText(e)))
    return () => {
      ++seq.current
    }
  }, [load])
  function clear() {
    show(undefined)
    unmask(false)
    note(false)
  }
  async function manage(action: 'issue' | 'refresh' | 'revoke', grantId?: string) {
    if (busy) return
    setBusy(true)
    problem('')
    try {
      if (action === 'issue') {
        if (!allowed || !attachments.length || !target) return
        const value = await execute<Issued>('handoff.create', {
          id,
          branchId,
          revision,
          attachments,
          label: label.trim(),
          hours: Number(hours),
          service: target.service,
          bindingRevision: target.revision,
        })
        unmask(false)
        note(false)
        show(value)
        setLabel('')
      }
      if (action === 'revoke') {
        await execute('handoff.revoke', { id, grantId })
        if (secret?.grantId === grantId) clear()
      }
      if (action === 'refresh') await reload()
      await load()
    } catch (e) {
      problem(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="oa-handoff">
      <button
        className="oa-toggle"
        type="button"
        aria-expanded={open}
        disabled={busy}
        onClick={() => {
          if (open) clear()
          expand(!open)
        }}
      >
        <b>{t('交给外部助理')}</b>
        <small>
          {leases.length ? t('授权记录 {n} 项', { n: leases.length }) : t('仅限准备')}　
          {t(open ? '收起' : '展开')}
        </small>
      </button>
      {open && (
        <div className="oa-detail">
          {allowed && (
            <p>
              {t(
                '仅此程序 · 已选 {n} 份材料 · {target}。助理可提议相对方、范围和费用。不会看到原文或文件名，也不能替你提交。',
                { n: attachments.length, target: target?.title ?? t('正在核对目标') },
              )}
            </p>
          )}
          {allowed && !secret && (
            <div className="oa-create">
              <label>
                {t('助理名称')}
                <input
                  value={label}
                  maxLength={50}
                  onChange={(e) => setLabel(e.target.value)}
                  disabled={busy}
                  placeholder={t('如案管助理')}
                />
              </label>
              <label>
                {t('有效期')}
                <select
                  aria-label={t('交接有效期')}
                  value={hours}
                  onChange={(e) => until(e.target.value)}
                  disabled={busy}
                >
                  {['1', '2', '8', '24'].map((ticket) => (
                    <option key={ticket} value={ticket}>
                      {t('{n} 小时', { n: ticket })}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="sa-btn"
                disabled={busy || !label.trim() || !attachments.length || !target}
                onClick={() => void manage('issue')}
              >
                {t('生成交接凭证')}
              </button>
            </div>
          )}
          {secret && (
            <div className="oa-secret">
              <p>
                {t('凭证仅本次显示。请放入助理受保护的')} <code>SUITAGENT_GRANT</code>
                {t('。不要粘贴到聊天中。收起后无法找回。')}
              </p>
              <input
                readOnly
                aria-label={t('本次交接凭证')}
                autoComplete="off"
                spellCheck={false}
                value={secret.token}
                type={reveal ? 'text' : 'password'}
              />
              <div className="oa-ops">
                <button className="sa-btn" onClick={() => unmask(!reveal)}>
                  {reveal ? t('隐藏') : t('显示')}
                </button>
                <button
                  className="sa-btn"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(secret.token)
                      note(true)
                    } catch {
                      problem('无法复制，请手动选取。')
                    }
                  }}
                >
                  {copied ? t('已复制') : t('复制凭证')}
                </button>
                <button className="sa-link" onClick={clear}>
                  {t('关闭凭证')}
                </button>
              </div>
            </div>
          )}
          {leases.map((g) => (
            <div className="oa-lease" key={g.grantId}>
              <div>
                <b>{g.label}</b>
                <small>
                  {target && g.bindingRevision !== target.revision
                    ? t('目标已换 · ')
                    : g.revision !== revision
                      ? t('案卷已更新 · ')
                      : ''}
                  {t('{count} 份 · 案卷 v{revision} · {expires} 到期', {
                    count: g.count,
                    revision: g.revision,
                    expires: displayStamp(g.expires),
                  })}
                </small>
              </div>
              <button className="sa-link" disabled={busy} onClick={() => void manage('revoke', g.grantId)}>
                {t('撤销授权')}
              </button>
            </div>
          ))}
          {!allowed && !leases.length && <p>{t('此程序没有有效授权。')}</p>}
          <p>{t('MCP 启动方法见「设置 → 外部办理」。撤销授权不会删除已准备的单据。')}</p>
          {issue && <p role="alert">{issue === '无法复制，请手动选取。' ? t(issue) : issue}</p>}
          <button className="sa-btn" disabled={busy} onClick={() => void manage('refresh')}>
            {t('刷新授权和办理单')}
          </button>
        </div>
      )}
    </div>
  )
}
