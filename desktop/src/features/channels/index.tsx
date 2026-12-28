import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot, Inbox, RefreshCw, ShieldCheck } from '../../icons'
import { t, locale } from '../../i18n'
import { errorText } from '../../model'
import type { Features, Matter } from '../../types'
import './channels.css'

type Peer = { appId: string; tenantKey: string; chatId: string; openId: string }
type Role = 'manager' | 'writer' | 'research'
type Binding = {
  bindingId: string
  kind: 'claw' | 'feishu'
  label: string
  id: string
  branchId: string
  roleId: Role
  peer?: Peer
  expiresAt: string
  active: boolean
  revoked: boolean
}
type Message = {
  bindingId: string
  receiptId: string
  revision: number
  text: string
  receivedAt: string
  state: 'pending' | 'queued' | 'dismissed'
  instruction?: string
  taskId?: string
}
type Props = Features & {
  active: boolean
  pending?: number
  inboxRequest: number
  demo: boolean
  matters: Matter[]
  home?: string
  executable?: string
  onTasks: (target: { id: string; branchId: string; taskId: string }) => void
  onPending: (n: number) => void
}
const roles: Record<Role, string> = { manager: '管理助理', writer: '写作助理', research: '研究助理' }
const demoPeer: Peer = {
  appId: 'cli_suitagent_demo',
  tenantKey: 'tenant_demo',
  chatId: 'oc_demo',
  openId: 'ou_demo',
}
const date = (value: string) => {
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString(locale())
}
const usable = (b: Binding) =>
  b.active && !b.revoked && Number.isFinite(Date.parse(b.expiresAt)) && Date.parse(b.expiresAt) > Date.now()
const stateLabel: Record<Message['state'], string> = {
  pending: '待本人核对',
  queued: '已转待执行',
  dismissed: '已忽略',
}

export default function Channels(props: Props) {
  if (!props.demo)
    return (
      <section className="ch-page">
        <h2>{t('消息与外部助理')}</h2>
        <p>{t('个人工作区暂未启用消息渠道。请切换到演示工作区，使用虚构数据体验。')}</p>
      </section>
    )
  return <DemoChannels {...props} />
}

function DemoChannels({
  active,
  pending,
  inboxRequest,
  execute,
  matters,
  onPending,
  onTasks,
  home,
  executable,
}: Props) {
  const inbox = useRef<HTMLElement>(null)
  const problem = useRef<HTMLParagraphElement>(null)
  const handled = useRef(0)
  const [readFor, setReadFor] = useState(0)
  const pendingRef = useRef(onPending)
  pendingRef.current = onPending
  const [bindings, setBindings] = useState<Binding[]>([])
  const [messages, setMessages] = useState<Message[]>([])
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const simulationIds = useRef<Record<string, string>>({})
  const alive = useRef(true)
  const sequence = useRef(0)
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const [notice, setNotice] = useState('')
  const [kind, setKind] = useState<'claw' | 'feishu'>('claw')
  const [label, setLabel] = useState('')
  const [matterId, setMatterId] = useState('')
  const [branchId, setBranchId] = useState('')
  const [roleId, setRoleId] = useState<Role>('research')
  const [hours, setHours] = useState(1)
  const [peer, setPeer] = useState<Peer>(demoPeer)
  const [review, setReview] = useState('')
  const [lostBinding, setLostBinding] = useState('')
  const [bindingInDoubt, setBindingInDoubt] = useState(false)
  const [issued, setIssued] = useState<{ binding: Binding; token: string }>()
  const [instructions, setInstructions] = useState<Record<string, string>>({})
  const [confirmQueue, setConfirmQueue] = useState('')
  const [confirmRevoke, setConfirmRevoke] = useState('')
  const current = matters.find((m) => m.id === matterId)
  const branch = current?.branches.find((b) => b.id === branchId && !b.done)
  const reviewKey = JSON.stringify([
    kind,
    label.trim(),
    matterId,
    branchId,
    roleId,
    hours,
    current?.revision,
    kind === 'feishu' ? peer : null,
  ])
  const tooLong = Array.from(label.trim()).length > 50
  const peerError =
    kind === 'feishu' &&
    Object.values(peer).some(
      (x) => Array.from(x.trim()).length > 200 || /[\s\u0000-\u001f\u007f]/u.test(x.trim()),
    )
  const allowed =
    !tooLong &&
    !peerError &&
    !issued &&
    !!current &&
    current.writable &&
    current.status === 'active' &&
    !!branch
  const load = useCallback(async () => {
    const n = ++sequence.current
    try {
      const result = await execute<{ bindings: Binding[]; messages: Message[] }>('channel.list', {})
      if (!alive.current || n !== sequence.current) return
      setError('')
      setIssued((prev) =>
        prev && result.bindings.some((b) => b.bindingId === prev.binding.bindingId && usable(b))
          ? prev
          : undefined,
      )
      setLostBinding((id) => (id && result.bindings.some((b) => b.bindingId === id && usable(b)) ? id : ''))
      setBindings(result.bindings)
      setMessages(result.messages)
      setLoaded(true)
      pendingRef.current(result.messages.filter((m) => m.state === 'pending').length)
    } catch (e) {
      if (alive.current && n === sequence.current) {
        setError(errorText(e))
        setLoaded(false)
      }
    } finally {
      if (alive.current && n === sequence.current) setReadFor(inboxRequest)
    }
  }, [execute, inboxRequest])
  const visible = useRef(active)
  visible.current = active
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      sequence.current++
    }
  }, [])
  useEffect(() => {
    if (!active) {
      handled.current = inboxRequest
      // A one-time credential must not remain in the hidden settings DOM.
      setIssued(undefined)
      setReview('')
      setConfirmQueue('')
      setConfirmRevoke('')
      setNotice('')
      return
    }
    if (!busyRef.current || handled.current !== inboxRequest) void load()
  }, [active, pending, inboxRequest, load])
  // Only the explicit top-bar shortcut requests a jump. A background refresh
  // must never interrupt a draft or move focus back after leaving settings.
  useEffect(() => {
    if (!active || handled.current === inboxRequest || readFor !== inboxRequest) return
    const target = loaded
      ? (inbox.current?.querySelector<HTMLElement>('[data-pending]') ?? inbox.current)
      : problem.current
    if (!target) return
    handled.current = inboxRequest
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'start' })
  }, [active, inboxRequest, readFor, loaded])
  async function run(action: () => Promise<void>) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    setUncertain(false)
    setNotice('')
    try {
      await action()
    } catch (e) {
      if (alive.current) {
        setLoaded(false)
        setError(errorText(e))
        setUncertain(true)
      }
    } finally {
      busyRef.current = false
      if (alive.current) setBusy(false)
    }
  }
  function changed() {
    setReview('')
  }
  async function bind() {
    if (
      !loaded ||
      review !== reviewKey ||
      !allowed ||
      !current ||
      !label.trim() ||
      !Number.isInteger(hours) ||
      hours < 1 ||
      hours > 24 ||
      (kind === 'feishu' && Object.values(peer).some((v) => !v.trim()))
    )
      return
    await run(async () => {
      setBindingInDoubt(false)
      const result = await execute<{ binding: Binding; token: string }>('channel.bind', {
        kind,
        label: label.trim(),
        id: current.id,
        branchId,
        roleId,
        revision: current.revision,
        hours,
        confirm: true,
        ...(kind === 'feishu'
          ? {
              peer: {
                appId: peer.appId.trim(),
                tenantKey: peer.tenantKey.trim(),
                chatId: peer.chatId.trim(),
                openId: peer.openId.trim(),
              },
            }
          : {}),
      }).catch((e) => {
        if (alive.current) setBindingInDoubt(true)
        throw e
      })
      if (!alive.current) return
      if (visible.current) {
        setIssued(result)
        setNotice('授权已创建。凭证只在本次显示，请妥善保存。')
      } else {
        setLostBinding(result.binding.bindingId)
      }
      setReview('')
      await load()
    })
  }
  async function decide(m: Message, decision: 'queue' | 'dismiss') {
    const binding = bindings.find((b) => b.bindingId === m.bindingId)
    const matter = matters.find((item) => item.id === binding?.id)
    const instruction = instructions[m.receiptId]?.trim()
    if (!loaded) return
    if (
      decision === 'queue' &&
      (!binding ||
        !usable(binding) ||
        !matter ||
        !matter.writable ||
        matter.status !== 'active' ||
        !matter.branches.some((b) => b.id === binding.branchId && !b.done) ||
        !instruction ||
        Array.from(instruction).length > 2000 ||
        confirmQueue !==
          JSON.stringify([m.receiptId, m.revision, matter?.revision, instruction, m.bindingId]))
    )
      return
    await run(async () => {
      await execute<Message>('channel.decide', {
        receiptId: m.receiptId,
        revision: m.revision,
        decision,
        confirm: true,
        ...(decision === 'queue' ? { matterRevision: matter!.revision, instruction } : {}),
      })
      if (!alive.current) return
      setConfirmQueue('')
      setInstructions((old) => {
        const next = { ...old }
        delete next[m.receiptId]
        return next
      })
      setNotice(decision === 'queue' ? '已排入助理任务，仍需执行和复核。' : '已忽略这条来件。')
      await load()
    })
  }
  return (
    <div className="ch-page">
      <header className="ch-heading">
        <div>
          <h2>
            {t('消息与外部助理')} <span>{t('演示')}</span>
          </h2>
          <p>{t('仅使用虚构数据。来件先由本人核对，再决定是否交办。')}</p>
        </div>
        <button className="sa-btn" disabled={busy} onClick={() => void run(load)}>
          <RefreshCw size={15} /> {t('刷新')}
        </button>
      </header>
      {error && (
        <p className="ch-alert" role="alert" ref={problem} tabIndex={-1}>
          {error} {uncertain && t('操作结果可能未确认，请刷新核对后再继续。')}{' '}
          {!loaded && t('当前列表可能不是最新，请刷新核对。')}
        </p>
      )}
      {notice && (
        <p className="ch-notice" role="status">
          {t(notice)}
        </p>
      )}
      {bindingInDoubt && (
        <p role="alert" className="ch-alert">
          {t('刚才的授权结果待核。请刷新下方列表，撤销未保存凭证的授权后再创建。')}
        </p>
      )}
      {lostBinding && (
        <p role="alert" className="ch-alert">
          {t('已创建授权，但已离开此页。请按编号撤销并重新创建。')} <code>{lostBinding}</code>
        </p>
      )}
      {!loaded && <p role="status">{t('尚未取得最新列表。')}</p>}
      <section className="ch-section">
        <h3>
          <ShieldCheck size={17} /> {t('新建短期授权')}
        </h3>
        <p>{t('限定一宗案件、一个有效程序和一个岗位；不授予直接办理权限。')}</p>
        <p>{t('凭证只显示一次。离开或关闭后，如未保存，请核对下方的授权编号，撤销后重新创建。')}</p>
        <fieldset className="ch-new-access" disabled={busy}>
          <div className="ch-form">
            <label>
              {t('来源')}
              <select
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as typeof kind)
                  changed()
                }}
              >
                <option value="claw">{t('外部 Claw')}</option>
                <option value="feishu">{t('飞书私聊演练')}</option>
              </select>
            </label>
            <label>
              {t('授权名称')}
              <input
                value={label}
                aria-invalid={tooLong}
                aria-describedby={tooLong ? 'ch-label-limit' : undefined}
                onChange={(e) => {
                  setLabel(e.target.value)
                  changed()
                }}
                placeholder={t('例如：研究助理演练')}
              />
              {tooLong && (
                <span className="ch-alert" role="alert" id="ch-label-limit">
                  {t('授权名称最多 50 个字符。')}
                </span>
              )}
            </label>
            <label>
              {t('案件')}
              <select
                value={matterId}
                onChange={(e) => {
                  setMatterId(e.target.value)
                  setBranchId('')
                  changed()
                }}
              >
                <option value="">{t('选择案件')}</option>
                {matters
                  .filter((m) => m.writable && m.status === 'active')
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              {t('程序')}
              <select
                value={branchId}
                onChange={(e) => {
                  setBranchId(e.target.value)
                  changed()
                }}
              >
                <option value="">{t('选择有效程序')}</option>
                {current?.branches
                  .filter((b) => !b.done)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              {t('岗位')}
              <select
                value={roleId}
                onChange={(e) => {
                  setRoleId(e.target.value as Role)
                  changed()
                }}
              >
                {(Object.keys(roles) as Role[]).map((r) => (
                  <option key={r} value={r}>
                    {t(roles[r])}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('有效时间（小时）')}
              <input
                type="number"
                min={1}
                max={24}
                step={1}
                value={hours}
                onChange={(e) => {
                  setHours(Number(e.target.value))
                  changed()
                }}
              />
            </label>
          </div>
          {kind === 'feishu' && (
            <div className="ch-peer">
              <div className="ch-row">
                <b>{t('私聊身份')}</b>
                <button
                  className="sa-link"
                  onClick={() => {
                    setPeer(demoPeer)
                    changed()
                  }}
                >
                  {t('填入虚构演练身份')}
                </button>
              </div>
              <div className="ch-form">
                {(['appId', 'tenantKey', 'chatId', 'openId'] as const).map((key) => (
                  <label key={key}>
                    {key}
                    <input
                      value={peer[key]}
                      onChange={(e) => {
                        setPeer({ ...peer, [key]: e.target.value })
                        changed()
                      }}
                    />
                  </label>
                ))}
              </div>
              <p>{t('这里只核对演练身份，尚未连接飞书，也不会实际外发。')}</p>
            </div>
          )}
          {peerError && (
            <p className="ch-alert" role="alert">
              {t('私聊标识最多 200 个字符，不能包含空白。')}
            </p>
          )}
          {issued && <p>{t('请先保存并关闭当前凭证，再创建新的授权。')}</p>}
          {review !== reviewKey ? (
            <button
              className="sa-btn"
              disabled={
                busy ||
                !loaded ||
                !allowed ||
                !label.trim() ||
                !Number.isInteger(hours) ||
                hours < 1 ||
                hours > 24 ||
                (kind === 'feishu' && Object.values(peer).some((v) => !v.trim()))
              }
              onClick={() => setReview(reviewKey)}
            >
              {t('核对授权')}
            </button>
          ) : (
            <div className="ch-review">
              <b>{t('请核对后确认')}</b>
              <p>
                {t(kind === 'claw' ? '外部 Claw' : '飞书私聊演练')} · {label} · {current?.name} /{' '}
                {branch?.name} · {t(roles[roleId])} · {t('{hours} 小时', { hours })}
              </p>
              {kind === 'feishu' && (
                <p>
                  {peer.appId} / {peer.tenantKey} / {peer.chatId} / {peer.openId}
                </p>
              )}
              <button
                className="sa-btn primary"
                disabled={busy || !loaded || !allowed}
                onClick={() => void bind()}
              >
                {t('确认创建授权')}
              </button>{' '}
              <button className="sa-btn" disabled={busy} onClick={() => setReview('')}>
                {t('返回修改')}
              </button>
            </div>
          )}
        </fieldset>
        {active && issued && (
          <div className="ch-token">
            <p>
              <b>{issued.binding.label}</b> · {t('授权编号')} <code>{issued.binding.bindingId}</code>
            </p>
            <b>{t('本次凭证 · 关闭或离开后不可再次查看')}</b>
            <p>
              {t('只交给可信本机进程的 ')}
              <code>SUITAGENT_GRANT</code>
              {t('。请勿写入聊天、日志或命令行。')}
            </p>
            <details>
              <summary>{t('显示凭证')}</summary>
              <code className="ch-secret">{issued.token}</code>
            </details>
            <button
              className="sa-btn"
              onClick={() =>
                void navigator.clipboard
                  .writeText(issued.token)
                  .then(() => setNotice('凭证已复制，请妥善处理剪贴板。'))
                  .catch(() => setNotice('复制失败，请展开后手动复制。'))
              }
            >
              {t('复制凭证')}
            </button>{' '}
            <button
              className="sa-btn"
              onClick={() => {
                setIssued(undefined)
                setNotice('')
              }}
            >
              {t('关闭凭证')}
            </button>
          </div>
        )}
        <details className="ch-help">
          <summary>{t('本机进程参数')}</summary>
          <p>
            {t('Claw 使用 MCP stdio 参数 ')}
            <code>--demo --delegated --protocol=1 mcp serve</code>
            {t('。飞书独立桥使用同样参数，但必须使用专用凭证。此处不启动进程或连接飞书。')}
          </p>
          {executable && (
            <p>
              {t('程序位置：')}
              <code>{executable}</code>
            </p>
          )}
          {home && (
            <p>
              {t('演示工作区：')}
              <code>{home}</code>
            </p>
          )}
        </details>
      </section>
      <section className="ch-section">
        <h3>
          <Bot size={17} /> {t('已创建的授权')}
        </h3>
        {loaded && !bindings.length && <p>{t('还没有授权。')}</p>}
        <div className="ch-list">
          {bindings.map((b) => (
            <article className="ch-card" key={b.bindingId}>
              <div className="ch-row">
                <b>{b.label}</b>
                <span className="ch-status">{t(b.revoked ? '已撤销' : usable(b) ? '有效' : '已失效')}</span>
              </div>
              <p>
                {t(b.kind === 'claw' ? '外部 Claw' : '飞书私聊演练')} ·{' '}
                {matters.find((m) => m.id === b.id)?.name ?? b.id} /{' '}
                {matters.find((m) => m.id === b.id)?.branches.find((x) => x.id === b.branchId)?.name ??
                  b.branchId}{' '}
                · {t(roles[b.roleId])} · {t('至 {date}', { date: date(b.expiresAt) })}
              </p>
              <p className="ch-wrap">
                {t('授权编号')} <code>{b.bindingId}</code>
              </p>
              {b.peer && (
                <p className="ch-wrap">
                  {b.peer.appId} / {b.peer.tenantKey} / {b.peer.chatId} / {b.peer.openId}
                </p>
              )}
              {usable(b) && (
                <button
                  className="sa-btn"
                  disabled={busy || !loaded}
                  onClick={() =>
                    void run(async () => {
                      const requestId = simulationIds.current[b.bindingId] ?? crypto.randomUUID()
                      simulationIds.current[b.bindingId] = requestId
                      await execute('channel.simulate', {
                        bindingId: b.bindingId,
                        requestId,
                        text: '请研究助理核对虚构材料，提出需要本人确认的问题。',
                      })
                      delete simulationIds.current[b.bindingId]
                      setNotice('已生成一条虚构来件。')
                      await load()
                    })
                  }
                >
                  {t('模拟来件')}
                </button>
              )}
              {!b.revoked &&
                (confirmRevoke === b.bindingId ? (
                  <span className="ch-inline">
                    {t('确认撤销？')}{' '}
                    <button
                      className="sa-btn"
                      disabled={busy || !loaded}
                      onClick={() =>
                        void run(async () => {
                          await execute('channel.revoke', { bindingId: b.bindingId, confirm: true })
                          if (issued?.binding.bindingId === b.bindingId) setIssued(undefined)
                          setConfirmRevoke('')
                          setNotice('授权已撤销，原来件仍可忽略。')
                          await load()
                        })
                      }
                    >
                      {t('确认撤销')}
                    </button>{' '}
                    <button className="sa-link" onClick={() => setConfirmRevoke('')}>
                      {t('取消')}
                    </button>
                  </span>
                ) : (
                  <button
                    className="sa-link ch-inline"
                    disabled={busy}
                    onClick={() => setConfirmRevoke(b.bindingId)}
                  >
                    {t('撤销授权')}
                  </button>
                ))}
            </article>
          ))}
        </div>
      </section>
      <section className="ch-section" ref={inbox} tabIndex={-1}>
        <h3>
          <Inbox size={17} /> {t('来件')}{' '}
          <small>{t('待核对 {n}', { n: messages.filter((m) => m.state === 'pending').length })}</small>
        </h3>
        {loaded && !messages.length && <p>{t('暂无来件。可在有效授权下模拟一条。')}</p>}
        <div className="ch-list">
          {messages.map((m) => {
            const b = bindings.find((x) => x.bindingId === m.bindingId)
            const matter = matters.find((x) => x.id === b?.id)
            const instructionLong = Array.from((instructions[m.receiptId] ?? '').trim()).length > 2000
            const valid =
              !!b &&
              usable(b) &&
              !!matter &&
              matter.writable &&
              matter.status === 'active' &&
              matter.branches.some((x) => x.id === b.branchId && !x.done)
            return (
              <article
                className="ch-card"
                key={m.receiptId}
                tabIndex={-1}
                data-pending={m.state === 'pending' ? '' : undefined}
              >
                <div className="ch-row">
                  <b>{b?.label ?? t('授权不可用')}</b>
                  <span className="ch-status">{t(stateLabel[m.state])}</span>
                </div>
                <p>
                  {t(b?.kind === 'feishu' ? '飞书私聊演练' : '外部助理')} ·{' '}
                  {matter?.name ?? b?.id ?? t('案件不可用')} /{' '}
                  {matter?.branches.find((x) => x.id === b?.branchId)?.name ?? b?.branchId ?? t('程序不可用')}{' '}
                  · {b ? t(roles[b.roleId]) : t('岗位不可用')} · {date(m.receivedAt)}
                </p>
                <div className="ch-original">
                  <b>{t('来件原话')}</b>
                  <p>{m.text}</p>
                </div>
                {m.state === 'pending' && (
                  <>
                    <label className="ch-instruction">
                      {t('本人交办内容')}
                      <textarea
                        aria-invalid={instructionLong}
                        value={instructions[m.receiptId] ?? ''}
                        onChange={(e) => {
                          setInstructions({ ...instructions, [m.receiptId]: e.target.value })
                          setConfirmQueue('')
                        }}
                        placeholder={t('阅读原话后，由本人另行填写')}
                      />
                    </label>
                    {instructionLong && (
                      <p className="ch-alert" role="alert">
                        {t('交办内容最多 2,000 个字符。')}
                      </p>
                    )}
                    {!valid && (
                      <p className="ch-alert">{t('授权已失效或案件、程序不可用，不能转交办，仍可忽略。')}</p>
                    )}
                    {confirmQueue ===
                    JSON.stringify([
                      m.receiptId,
                      m.revision,
                      matter?.revision,
                      instructions[m.receiptId]?.trim(),
                      m.bindingId,
                    ]) ? (
                      <div className="ch-review">
                        <b>{t('确认排入待执行？')}</b>
                        <p>
                          {t('目标：')}
                          {matter?.name} / {matter?.branches.find((x) => x.id === b?.branchId)?.name} ·{' '}
                          {b && t(roles[b.roleId])}
                        </p>
                        <p className="ch-wrap">
                          {t('交办：')}
                          {instructions[m.receiptId]}
                        </p>
                        <button
                          className="sa-btn primary"
                          disabled={busy || !loaded || !valid || instructionLong}
                          onClick={() => void decide(m, 'queue')}
                        >
                          {t('确认转待执行')}
                        </button>{' '}
                        <button className="sa-btn" onClick={() => setConfirmQueue('')}>
                          {t('返回修改')}
                        </button>
                      </div>
                    ) : (
                      <button
                        className="sa-btn primary"
                        disabled={
                          busy || !loaded || !valid || instructionLong || !instructions[m.receiptId]?.trim()
                        }
                        onClick={() =>
                          setConfirmQueue(
                            JSON.stringify([
                              m.receiptId,
                              m.revision,
                              matter?.revision,
                              instructions[m.receiptId]?.trim(),
                              m.bindingId,
                            ]),
                          )
                        }
                      >
                        {t('核对并转待执行')}
                      </button>
                    )}{' '}
                    <button
                      className="sa-btn"
                      disabled={busy || !loaded}
                      onClick={() => void decide(m, 'dismiss')}
                    >
                      {t('忽略来件')}
                    </button>
                  </>
                )}
                {m.instruction && (
                  <p className="ch-wrap">
                    {t('本人交办：')}
                    {m.instruction}
                  </p>
                )}
                {m.state === 'queued' && m.taskId && b && (
                  <button
                    className="sa-link"
                    onClick={() => onTasks({ id: b.id, branchId: b.branchId, taskId: m.taskId! })}
                  >
                    {t('前往助理任务 →')}
                  </button>
                )}
              </article>
            )
          })}
        </div>
      </section>
    </div>
  )
}
