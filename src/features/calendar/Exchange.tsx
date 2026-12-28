import { t } from '../../i18n'
import { useEffect, useRef, useState } from 'react'
import { CalendarDays, ChevronRight } from '../../icons'
import { open, save } from '@tauri-apps/plugin-dialog'
import type { CalendarEntry, CalendarProps } from '../../types'

type Pending = {
  id: string
  original: CalendarEntry
  proposed: { start: string; end: string; cancelled: boolean; allDay: boolean }
  stale: boolean
  protected: boolean
}
type Props = Pick<CalendarProps, 'events' | 'execute' | 'refresh' | 'notify' | 'onOpen'> & {
  requested?: number
  pendingCount?: number
}
const versionKey = (event: CalendarEntry) => JSON.stringify([event.id, event.revision])
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e))

export default function Exchange({
  events,
  execute,
  refresh,
  notify,
  onOpen,
  requested = 0,
  pendingCount = 0,
}: Props) {
  const [expanded, setExpanded] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [includeTitle, setIncludeTitle] = useState(false)
  const [selectionChanged, setSelectionChanged] = useState(false)
  const chosen = events.filter((e) => selected.includes(versionKey(e)))
  useEffect(() => {
    if (chosen.length === selected.length) return
    setSelectionChanged(true)
    setIncludeTitle(false)
    setSelected(chosen.map(versionKey))
  }, [events, selected])
  const [pending, setPending] = useState<Pending[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [decision, setDecision] = useState<{ id: string; action: 'keep' | 'accept' } | null>(null)
  const [disconnect, setDisconnect] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const moveToReview = useRef(false)
  const serial = useRef(0)
  const [loading, setLoading] = useState(false)
  const load = async () => {
    const ticket = ++serial.current
    setLoading(true)
    try {
      const v = await execute<Pending[]>('calendar.exchange.list', {})
      if (ticket !== serial.current) return
      setPending(v)
      setDecision(null)
    } finally {
      if (ticket === serial.current) setLoading(false)
    }
  }
  useEffect(() => {
    if (requested > 0) {
      moveToReview.current = true
      setExpanded(true)
    }
  }, [requested])
  useEffect(() => {
    if (!expanded || loading || !moveToReview.current || !heading.current) return
    moveToReview.current = false
    heading.current.focus({ preventScroll: true })
    heading.current.scrollIntoView({ block: 'start' })
  }, [requested, expanded, loading, pending])
  const afterExchange = async () => {
    const results = await Promise.allSettled([load(), refresh()])
    if (results.some((result) => result.status === 'rejected'))
      setError(t('操作已完成，但待核或今日工作刷新失败，请重新打开页面核对。'))
  }
  useEffect(() => {
    if (expanded) {
      setError('')
      void load().catch((e) => setError(reason(e)))
    }
    return () => {
      ++serial.current
    }
  }, [expanded, events, requested])
  async function run(fn: () => Promise<void>) {
    if (busy || loading) return
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }
  const exportFile = () =>
    void run(async () => {
      if (!chosen.length || chosen.length !== selected.length) throw new Error(t('请选择当前有效的日程'))
      const path = await save({
        title: t('另存选中的日程'),
        defaultPath: '工作安排.ics',
        filters: [{ name: t('日历文件'), extensions: ['ics'] }],
      })
      if (!path) return
      await execute('calendar.exchange.export', {
        items: chosen.map(({ id, revision }) => ({ id, revision })),
        includeTitle,
        path: /\.ics$/i.test(path) ? path : `${path}.ics`,
      })
      setSelected([])
      setIncludeTitle(false)
      await afterExchange()
      notify(t('已创建日历文件，请自行核对并选择如何使用'), 'success')
    })
  const importFile = () =>
    void run(async () => {
      const path = await open({
        title: t('读取外部日历变化'),
        multiple: false,
        filters: [{ name: t('日历文件'), extensions: ['ics'] }],
      })
      if (!path || Array.isArray(path)) return
      const result = await execute<{ added: number; duplicate: number }>('calendar.exchange.import', { path })
      await afterExchange()
      notify(
        t('新增 {added} 项待核，重复 {duplicate} 项', { added: result.added, duplicate: result.duplicate }),
        'success',
      )
    })
  const decide = () =>
    void run(async () => {
      if (!decision) return
      await execute('calendar.exchange.decide', { ...decision, confirm: true })
      setDecision(null)
      await afterExchange()
      notify(t('已记录本人的决定'), 'success')
    })
  return (
    <section className="sa-cal-exchange" aria-label={t('日历文件交换')}>
      <button
        type="button"
        className="sa-cal-exchange-toggle"
        disabled={busy}
        aria-expanded={expanded}
        onClick={() => {
          if (expanded) {
            setIncludeTitle(false)
            setSelected([])
            setSelectionChanged(false)
          }
          setExpanded(!expanded)
          setDisconnect(false)
          setDecision(null)
        }}
      >
        <CalendarDays size={15} /> {t('日历文件交换')}
        {pendingCount > 0 && <strong>{t('{n} 项待核', { n: pendingCount })}</strong>}
        <ChevronRight size={14} />
      </button>
      {expanded && (
        <div className="sa-cal-exchange-body">
          <p>
            {t(
              '只导出选中的安排，默认仅显示“忙碌”和时间。文件采用本机时区换算的 UTC，不含备注和本机路径。导入只登记建议，待本人核对。',
            )}
          </p>
          <details>
            <summary>{t('哪些日历文件可以回传？')}</summary>
            <p>
              {t(
                '支持非重复的 UTC、无时区本地时间和全天日期。回传的提醒、URL 和附件不会读取或采用。不支持具名 TZID、VTIMEZONE、重复规则或嵌套组件，文件会整批拒绝并显示原因。 回传须保留本应用导出代次标记。如果外部日历删除标记，请回原日程核对。 全天变化只供核对，不能直接采纳。重复回传不会重复产生待核。',
              )}
            </p>
          </details>
          <h2>{t('选择导出')}</h2>
          {selectionChanged && (
            <p role="status">{t('所选日程已变动。已取消勾选变更项，并恢复隐藏标题。请重新核对。')}</p>
          )}
          <div className="sa-cal-exchange-list" tabIndex={0} aria-label={t('可选日程')}>
            {events.length === 0 && <p>{t('暂无可选日程。')}</p>}
            {events.map((event) => (
              <label key={`${event.id}-${event.revision}`} className="sa-cal-exchange-row">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={selected.includes(versionKey(event))}
                  onChange={(e) => {
                    const add = e.target.checked
                    const key = versionKey(event)
                    setSelectionChanged(false)
                    setIncludeTitle(false)
                    setSelected((old) => (add ? [...old, key] : old.filter((id) => id !== key)))
                  }}
                />
                <span>
                  {event.start.replace('T', ' ')} — {event.end.replace('T', ' ')} · {event.title} ·{' '}
                  {t(event.kind)}
                </span>
              </label>
            ))}
          </div>
          <label className="sa-cal-exchange-row">
            <input
              type="checkbox"
              disabled={busy || !chosen.length}
              checked={includeTitle}
              onChange={(e) => setIncludeTitle(e.target.checked)}
            />
            {t('允许在文件中显示所选日程标题')}
          </label>
          <div className="sa-cal-exchange-actions">
            <button type="button" disabled={busy || loading || !selected.length} onClick={exportFile}>
              {t('另存所选日程（{n}）', { n: selected.length })}
            </button>
            <button type="button" disabled={busy || loading} onClick={importFile}>
              {t('读取回传文件')}
            </button>
          </div>
          <h2 tabIndex={-1} ref={heading} className="sa-cal-return-title">
            {loading
              ? t('正在读取待核变化…')
              : error
                ? t('待核变化待确认')
                : t('待核变化（{n}）', { n: pending.length })}
          </h2>
          {!loading && !error && pending.length === 0 && <p>{t('没有待核变化。')}</p>}
          <div
            className="sa-cal-exchange-list"
            aria-label={t('待核变化列表')}
            aria-busy={loading}
            inert={busy || loading}
          >
            {pending.map((item) => (
              <article key={item.id} className="sa-cal-exchange-item">
                <strong>
                  {item.original.title} · {t(item.original.kind)}
                </strong>
                <p>
                  {t('原安排：')}
                  {item.original.start.replace('T', ' ')} — {item.original.end.replace('T', ' ')}·
                  {t('提醒：')}
                  {item.original.remindAt || t('无')}
                </p>
                <p>
                  {t('外部建议：')}
                  {item.proposed.cancelled
                    ? t('取消')
                    : `${item.proposed.start.replace('T', ' ')} — ${item.proposed.end.replace('T', ' ')}${item.proposed.allDay ? t('（全天，结束日期不含当日）') : ''}`}
                </p>
                {item.stale && <p role="status">{t('原安排已变化或不可用，请回原处核对。')}</p>}
                {item.protected && <p>{t('原案日程、正式庭期与期限须回原案核对，原提醒保持有效。')}</p>}
                {item.proposed.allDay && <p>{t('本机日程不支持全天类型，请手动核对。')}</p>}
                <div className="sa-cal-exchange-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setDecision({ id: item.id, action: 'keep' })}
                  >
                    {t('保留原安排')}
                  </button>
                  {!item.protected && (
                    <button
                      type="button"
                      disabled={busy || item.stale || item.proposed.allDay}
                      onClick={() => setDecision({ id: item.id, action: 'accept' })}
                    >
                      {t('采纳建议')}
                    </button>
                  )}
                  {item.original.matterId && (
                    <button
                      type="button"
                      onClick={() => onOpen(item.original.matterId, item.original.branchId || undefined)}
                    >
                      {t('回原案核对')}
                    </button>
                  )}
                </div>
                {decision?.id === item.id && (
                  <div role="group" aria-label={t('确认处理变化')}>
                    <p>
                      {decision.action === 'keep'
                        ? t('确认保留原安排？')
                        : item.proposed.cancelled
                          ? t('确认删除此个人日程及其提醒？')
                          : t('确认采纳改期并随之移动原提醒？')}
                    </p>
                    <button type="button" disabled={busy} onClick={decide}>
                      {t('本人确认')}
                    </button>{' '}
                    <button type="button" disabled={busy} onClick={() => setDecision(null)}>
                      {t('返回')}
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>
          <div className="sa-cal-exchange-actions">
            <button type="button" disabled={busy || loading} onClick={() => setDisconnect(true)}>
              {t('断开文件交换')}
            </button>
          </div>
          {disconnect && (
            <div role="group" aria-label={t('确认断开')}>
              <p>{t('断开后旧文件不再接收，已有安排和提醒保持不变。')}</p>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await execute('calendar.exchange.disconnect', { confirm: true })
                    setDisconnect(false)
                    await afterExchange()
                    notify(t('已断开文件交换'), 'success')
                  })
                }
              >
                {t('本人确认断开')}
              </button>{' '}
              <button type="button" onClick={() => setDisconnect(false)}>
                {t('返回')}
              </button>
            </div>
          )}
          {error && (
            <p role="alert" className="sa-cal-error">
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
