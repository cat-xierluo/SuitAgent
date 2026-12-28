import { t, locale } from '../../i18n'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Plus, X } from '../../icons'
import type { CalendarEntry, CalendarProps } from '../../types'
import { caseDates, intersects, type Origin } from './projection'
import './calendar.css'
import Exchange from './Exchange'

type Draft = CalendarEntry
type CalendarWithEventProps = CalendarProps & {
  exchangeRequest?: number
  pendingCount?: number
  onOpenEvent?: (matterId: string, branchId: string, event?: CalendarEntry) => void
}
function isProtected(e: CalendarEntry) {
  return Boolean(e.matterId) && (e.kind === '庭审' || e.kind === '期限')
}
const kinds: CalendarEntry['kind'][] = ['咨询', '写作', '所务', '其他', '庭审', '期限']
const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
function pad(n: number) {
  return String(n).padStart(2, '0')
}
function dayKey(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
function parseDay(value?: string) {
  const s = value?.slice(0, 10) ?? ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date()
  const [year, month, day] = s.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  return dayKey(date) === s ? date : new Date()
}
function shift(d: Date, days: number) {
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  next.setDate(next.getDate() + days)
  return next
}
function monday(d: Date) {
  return shift(d, -((d.getDay() + 6) % 7))
}
function stamp(d: Date, hour: number) {
  return `${dayKey(d)}T${pad(hour)}:00`
}
function localMinute(d: Date) {
  return `${dayKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
function beforeStart(value: string, minutes: number) {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  d.setMinutes(d.getMinutes() - minutes)
  return localMinute(d)
}
function newDraft(d: Date): Draft {
  return {
    id: '',
    title: '',
    kind: '咨询',
    matterId: '',
    branchId: '',
    start: stamp(d, 9),
    end: stamp(d, 10),
    notes: '',
    remindAt: '',
    revision: 0,
  }
}
function prettyDate(day: string) {
  const date = parseDay(day)
  return locale() === 'zh-CN'
    ? `${date.getMonth() + 1}月${date.getDate()}日`
    : new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric' }).format(date)
}
function occursOn(e: CalendarEntry, day: string) {
  return intersects(e, `${day}T00:00`, `${day}T24:00`)
}
function eventStatus(e: CalendarEntry) {
  const now = new Date()
  const current = `${dayKey(now)}T${pad(now.getHours())}:${pad(now.getMinutes())}`
  return e.end <= current ? t('已结束') : e.start <= current ? t('进行中') : t('未开始')
}
function reminderLabel(e: CalendarEntry) {
  if (!e.remindAt) return t('未设置提醒')
  if (e.reminderError) return t('提醒异常：{error}', { error: e.reminderError })
  return e.reminderState ? t('提醒：{state}', { state: e.reminderState }) : t('提醒待安排')
}

export default function Calendar({
  matters,
  events,
  initialDate,
  eventId,
  onOpen,
  onOpenEvent,
  exchangeRequest,
  pendingCount,
  onSelectDate,
  execute,
  refresh,
  notify,
}: CalendarWithEventProps) {
  const [date, setDate] = useState(() => parseDay(initialDate))
  const [view, setView] = useState<'week' | 'agenda'>('week')
  const [draft, setDraft] = useState<Draft | null>(null)
  const intent = useRef({ key: '', id: '' })
  function withId(entry: object, action: string) {
    const key = JSON.stringify([action, entry])
    if (intent.current.key !== key) intent.current = { key, id: crypto.randomUUID() }
    return { ...entry, requestId: intent.current.id }
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const openedEvent = useRef<string | undefined>(undefined)
  const formTitle = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const week = monday(date)
  const days = Array.from({ length: 7 }, (_, i) => shift(week, i))
  const start = dayKey(days[0])
  const last = dayKey(days[6])
  const origins = useMemo(() => caseDates(matters), [matters])
  const visible = events
    .filter((e) => days.some((d) => occursOn(e, dayKey(d))))
    .sort((a, b) => a.start.localeCompare(b.start))
  const originVisible = origins.filter(
    (item) => item.date.slice(0, 10) >= start && item.date.slice(0, 10) <= last,
  )
  const selectedMatter = draft ? matters.find((m) => m.id === draft.matterId) : undefined
  const changeDate = (d: Date) => {
    setDate(d)
    onSelectDate?.(dayKey(d))
  }
  const openMatterEvent = (matterId: string, branchId: string, event?: CalendarEntry) => {
    if (onOpenEvent && branchId) onOpenEvent(matterId, branchId, event)
    else onOpen(matterId, branchId || undefined)
  }
  const edit = (e: CalendarEntry) => {
    if (isProtected(e)) {
      openMatterEvent(e.matterId, e.branchId, e)
      return
    }
    setDraft({ ...e })
    setError('')
    setConfirmDelete(false)
  }
  const create = (d: Date) => {
    intent.current.key = ''
    setDraft(newDraft(d))
    setError('')
    setConfirmDelete(false)
  }
  useEffect(() => {
    if (initialDate) setDate(parseDay(initialDate))
  }, [initialDate])
  useEffect(() => {
    if (!eventId) {
      openedEvent.current = undefined
      return
    }
    if (openedEvent.current === eventId) return
    const event = events.find((e) => e.id === eventId)
    if (event) {
      openedEvent.current = eventId
      setDate(parseDay(event.start))
      edit(event)
    }
  }, [eventId, events])
  useEffect(() => {
    if (draft) formTitle.current?.focus()
  }, [draft?.id])
  useEffect(() => {
    if (!draft) return
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) setDraft(null)
      if (event.key === 'Tab') {
        const controls = Array.from(
          dialog.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)',
          ) ?? [],
        )
        if (!controls.length) return
        const first = controls[0]
        const lastControl = controls[controls.length - 1]
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          lastControl.focus()
        } else if (!event.shiftKey && document.activeElement === lastControl) {
          event.preventDefault()
          first.focus()
        }
      }
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [draft, busy])
  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((old) => (old ? { ...old, [key]: value } : old))
  }
  async function afterWrite(message: string) {
    setDraft(null)
    notify(message, 'success')
    try {
      await refresh()
    } catch {
      notify(t('操作已完成，但刷新失败，请重新打开日历'), 'error')
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault()
    if (!draft || busy) return
    setError('')
    if (!draft.title.trim()) {
      setError(t('请填写日程名称'))
      return
    }
    if (!draft.start || !draft.end || draft.end <= draft.start) {
      setError(t('结束时间须晚于开始时间'))
      return
    }
    if (draft.matterId && !draft.branchId) {
      setError(t('关联案件必须选择程序'))
      return
    }
    if (draft.matterId && (draft.kind === '庭审' || draft.kind === '期限')) {
      setError(t('关联案件的正式庭期和期限请在原案维护'))
      return
    }
    setBusy(true)
    try {
      const { reminderState: _state, reminderError: _error, ...entry } = draft
      await execute<CalendarEntry>('calendar.save', withId(entry, 'save'))
      await afterWrite(t('日程已保存'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  async function remove() {
    if (!draft || busy) return
    setBusy(true)
    setError('')
    try {
      await execute<{ id: string; deleted: true }>(
        'calendar.delete',
        withId({ id: draft.id, revision: draft.revision }, 'delete'),
      )
      await afterWrite(t('日程已删除'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  function openOrigin(item: Origin) {
    onOpen(item.matter.id, item.branchId)
  }
  function renderEvent(e: CalendarEntry) {
    const matter = matters.find((m) => m.id === e.matterId)
    return (
      <button key={e.id} className="sa-cal-event" onClick={() => edit(e)} type="button">
        <span className="sa-cal-event-time">
          {e.start.slice(11, 16)} · {t(e.kind)}
        </span>
        <strong>{e.title}</strong>
        <span>
          {matter?.error ? t('原卷待核 · ') : ''}
          {e.matterId ? (matter?.name ?? t('关联案件不可用')) : t('独立日程')}
        </span>
      </button>
    )
  }
  function renderOrigin(item: Origin) {
    return (
      <button
        key={item.key}
        type="button"
        className={`sa-cal-origin ${item.category === '内部回看' ? 'sa-cal-origin-review' : ''}`}
        onClick={() => openOrigin(item)}
      >
        <span>
          {item.matter.error ? t('原卷待核 · ') : ''}
          {t(item.category)}
          {item.date.length > 10 ? ` · ${item.date.slice(11, 16)}` : ''}
        </span>
        <strong>{item.matter.name}</strong>
        <span>
          {item.title.split(' · ')[0]} · {t('回原案')}
        </span>
      </button>
    )
  }
  return (
    <section className="sa-calendar" aria-label={t('工作日历')}>
      <header className="sa-cal-header">
        <div>
          <h1>{t('工作日历')}</h1>
          <p>{t('查看本周安排、正式期限与内部回看')}</p>
        </div>
        <button type="button" className="sa-cal-primary" onClick={() => create(date)}>
          <Plus size={16} /> {t('新建日程')}
        </button>
      </header>
      <Exchange
        requested={exchangeRequest}
        pendingCount={pendingCount}
        events={events}
        execute={execute}
        refresh={refresh}
        notify={notify}
        onOpen={onOpen}
      />
      <div className="sa-cal-toolbar">
        <div className="sa-cal-navigation">
          <button
            type="button"
            className="sa-cal-icon"
            aria-label={t('上一周')}
            onClick={() => changeDate(shift(date, -7))}
          >
            <ChevronLeft size={17} />
          </button>
          <button type="button" className="sa-cal-today" onClick={() => changeDate(new Date())}>
            {t('今天')}
          </button>
          <button
            type="button"
            className="sa-cal-icon"
            aria-label={t('下一周')}
            onClick={() => changeDate(shift(date, 7))}
          >
            <ChevronRight size={17} />
          </button>
          <strong>
            {t('{year}年', { year: days[0].getFullYear() })} {prettyDate(start)} —{' '}
            {days[6].getFullYear() !== days[0].getFullYear()
              ? `${t('{year}年', { year: days[6].getFullYear() })} `
              : ''}
            {prettyDate(last)}
          </strong>
        </div>
        <div className="sa-cal-switch" aria-label={t('显示方式')}>
          <button type="button" aria-pressed={view === 'week'} onClick={() => setView('week')}>
            {t('周视图')}
          </button>
          <button type="button" aria-pressed={view === 'agenda'} onClick={() => setView('agenda')}>
            {t('日程列表')}
          </button>
        </div>
      </div>
      <p className="sa-cal-hint">
        {t('正式期限和内部回看来自原案；修改请回原案。独立日程可在此安排和改期。')}
      </p>
      {view === 'week' ? (
        <div className="sa-cal-week" role="group" aria-label={t('本周日程')}>
          {days.map((d, index) => {
            const key = dayKey(d)
            const dayEvents = visible.filter((e) => occursOn(e, key))
            const dayOrigins = originVisible.filter((item) => item.date.slice(0, 10) === key)
            return (
              <div className="sa-cal-day" key={key}>
                <div className={`sa-cal-day-head ${key === dayKey(new Date()) ? 'sa-cal-is-today' : ''}`}>
                  <span>{t(weekdays[index])}</span>
                  <strong>{d.getDate()}</strong>
                  <button
                    type="button"
                    aria-label={t('{date}新建日程', { date: prettyDate(key) })}
                    onClick={() => create(d)}
                  >
                    <Plus size={14} />
                  </button>
                </div>
                <div className="sa-cal-day-items">
                  {dayOrigins.map(renderOrigin)}
                  {dayEvents.map(renderEvent)}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="sa-cal-agenda">
          {days.map((d, index) => {
            const key = dayKey(d)
            const dayEvents = visible.filter((e) => occursOn(e, key))
            const dayOrigins = originVisible.filter((item) => item.date.slice(0, 10) === key)
            if (!dayEvents.length && !dayOrigins.length) return null
            return (
              <div className="sa-cal-agenda-day" key={key}>
                <h2>
                  {prettyDate(key)} <span>{t(weekdays[index])}</span>
                </h2>
                <div>
                  {dayOrigins.map(renderOrigin)}
                  {dayEvents.map(renderEvent)}
                </div>
              </div>
            )
          })}
          {!visible.length && !originVisible.length && (
            <div className="sa-cal-empty">
              <CalendarDays size={24} />
              <strong>{t('本周暂无日程')}</strong>
              <span>{t('可以新建咨询、写作时段或其他安排。')}</span>
            </div>
          )}
        </div>
      )}
      {draft && (
        <div
          className="sa-cal-overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !busy) setDraft(null)
          }}
        >
          <div
            ref={dialog}
            className="sa-cal-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sa-cal-dialog-title"
          >
            <div className="sa-cal-dialog-head">
              <div>
                <h2 id="sa-cal-dialog-title">{draft.id ? t('编辑日程') : t('新建日程')}</h2>
                <p>{t('独立安排不会修改原案中的正式日期。')}</p>
              </div>
              <button
                type="button"
                className="sa-cal-icon"
                aria-label={t('关闭')}
                disabled={busy}
                onClick={() => setDraft(null)}
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={save}>
              <label className="sa-cal-field">
                {t('日程名称')}
                <input
                  ref={formTitle}
                  value={draft.title}
                  onChange={(e) => update('title', e.target.value)}
                  maxLength={200}
                  placeholder={t('例如：客户咨询')}
                  required
                />
              </label>
              <div className="sa-cal-fields">
                <label className="sa-cal-field">
                  {t('类型')}
                  <select
                    value={draft.kind}
                    onChange={(e) => update('kind', e.target.value as Draft['kind'])}
                  >
                    {kinds.map((kind) => (
                      <option key={kind} value={kind}>
                        {t(kind)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="sa-cal-field">
                  {t('关联案件')}
                  <select
                    value={draft.matterId}
                    onChange={(e) =>
                      setDraft((old) => (old ? { ...old, matterId: e.target.value, branchId: '' } : old))
                    }
                  >
                    <option value="">{t('不关联（可用于未建案咨询）')}</option>
                    {draft.matterId && !selectedMatter && (
                      <option value={draft.matterId}>{t('关联案件不可用')}</option>
                    )}
                    {matters.map((m) => (
                      <option value={m.id} key={m.id}>
                        {m.name}
                        {!m.writable ? t('（不可写）') : ''}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {draft.matterId && (
                <label className="sa-cal-field">
                  {t('关联程序')}
                  <select value={draft.branchId} onChange={(e) => update('branchId', e.target.value)}>
                    <option value="">{t('请选择程序')}</option>
                    {draft.branchId && !selectedMatter?.branches.some((b) => b.id === draft.branchId) && (
                      <option value={draft.branchId}>{t('关联程序不可用')}</option>
                    )}
                    {selectedMatter?.branches.map((b) => (
                      <option value={b.id} key={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {draft.matterId && !draft.branchId && (
                <p className="sa-cal-warning">{t('关联案件必须选择程序。')}</p>
              )}
              {draft.matterId && (draft.kind === '庭审' || draft.kind === '期限') && (
                <div className="sa-cal-warning">
                  {t('关联案件的正式庭期和期限请回原案维护。')}
                  {draft.branchId && (
                    <button
                      type="button"
                      className="sa-cal-open-origin"
                      onClick={() => {
                        setDraft(null)
                        openMatterEvent(
                          draft.matterId,
                          draft.branchId,
                          draft.id ? undefined : (draft as CalendarEntry),
                        )
                      }}
                    >
                      {t('前往原案设置')}
                    </button>
                  )}
                </div>
              )}
              <div className="sa-cal-fields">
                <label className="sa-cal-field">
                  {t('开始')}
                  <input
                    type="datetime-local"
                    required
                    value={draft.start}
                    onChange={(e) => update('start', e.target.value)}
                  />
                </label>
                <label className="sa-cal-field">
                  {t('结束')}
                  <input
                    type="datetime-local"
                    required
                    value={draft.end}
                    onChange={(e) => update('end', e.target.value)}
                  />
                </label>
              </div>
              <div className="sa-cal-fields">
                <label className="sa-cal-field">
                  {t('提醒选项')}
                  <select
                    value={
                      !draft.remindAt
                        ? 'none'
                        : draft.remindAt === draft.start
                          ? 'start'
                          : draft.remindAt === beforeStart(draft.start, 15)
                            ? '15'
                            : draft.remindAt === beforeStart(draft.start, 60)
                              ? '60'
                              : 'custom'
                    }
                    onChange={(e) => {
                      const v = e.target.value
                      update(
                        'remindAt',
                        v === 'none'
                          ? ''
                          : v === 'start'
                            ? draft.start
                            : beforeStart(draft.start, v === 'custom' ? 30 : Number(v)),
                      )
                    }}
                  >
                    <option value="none">{t('不提醒')}</option>
                    <option value="start">{t('开始时')}</option>
                    <option value="15">{t('提前 15 分钟')}</option>
                    <option value="60">{t('提前 1 小时')}</option>
                    <option value="custom">{t('自定义时间')}</option>
                  </select>
                </label>
                <label className="sa-cal-field">
                  {t('提醒时间')}
                  <input
                    type="datetime-local"
                    value={draft.remindAt}
                    onChange={(e) => update('remindAt', e.target.value)}
                  />
                </label>
              </div>
              {draft.remindAt && draft.remindAt < localMinute(new Date()) && (
                <p className="sa-cal-warning">{t('提醒时间已过，请核对后再保存。')}</p>
              )}
              <label className="sa-cal-field">
                {t('备注')}
                <textarea
                  rows={3}
                  value={draft.notes}
                  onChange={(e) => update('notes', e.target.value)}
                  maxLength={10000}
                />
              </label>
              {draft.id && (
                <div className="sa-cal-meta">
                  <span>{eventStatus(draft)}</span>
                  <span>{reminderLabel(draft)}</span>
                  {draft.matterId && selectedMatter && (
                    <button type="button" onClick={() => onOpen(draft.matterId, draft.branchId || undefined)}>
                      {t('打开原案')}
                    </button>
                  )}
                </div>
              )}
              {error && (
                <p className="sa-cal-error" role="alert">
                  {error}
                </p>
              )}
              <div className="sa-cal-actions">
                {draft.id &&
                  (confirmDelete ? (
                    <div className="sa-cal-confirm">
                      <span>{t('确定删除此日程？')}</span>
                      <button type="button" disabled={busy} onClick={remove}>
                        {t('确认删除')}
                      </button>
                      <button type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>
                        {t('取消')}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="sa-cal-delete"
                      disabled={busy}
                      onClick={() => setConfirmDelete(true)}
                    >
                      {t('删除日程')}
                    </button>
                  ))}
                <div className="sa-cal-action-right">
                  <button type="button" disabled={busy} onClick={() => setDraft(null)}>
                    {t('取消')}
                  </button>
                  <button
                    type="submit"
                    className="sa-cal-primary"
                    disabled={busy || (Boolean(draft.matterId) && (!draft.branchId || isProtected(draft)))}
                  >
                    {busy ? t('保存中…') : t('保存日程')}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  )
}
