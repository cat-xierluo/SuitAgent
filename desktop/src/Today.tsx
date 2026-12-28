import { t, locale } from './i18n'
import { useState } from 'react'
import {
  Bot,
  ArrowUpRight,
  CalendarDays,
  CheckCheck,
  ChevronRight,
  CircleDashed,
  ClipboardList,
  Clock3,
  Eye,
  Inbox,
  ListChecks,
  NotebookPen,
  Rows3,
} from './icons'
import type { Action, Snapshot } from './model'
import { dayKey, lastEffectiveAction } from './model'
import { Pill, displayDateTime, displayStamp, type CaseActions } from './shared'
import { activeReviews } from './Review'
const weekday = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
export function Today({
  data,
  actions,
  a,
  portfolio,
  onAttention,
  onExchange,
  onDate,
}: {
  data: Snapshot
  actions: Action[]
  a: CaseActions
  portfolio: () => void
  onAttention: (id: string, branch: string) => void
  onExchange: () => void
  onDate?: (day: string, id?: string) => void
}) {
  const now = new Date(),
    today = dayKey(now)
  const mine = actions.filter((t) => t.mine),
    watch = actions.filter((t) => !t.mine)
  const returned = (data.agentInbox || []).filter((t) => t.status === 'review')
  const latest = data.matters
    .flatMap((m) => m.records.map((r) => ({ m, r })))
    .sort((x, y) => y.r.createdAt.localeCompare(x.r.createdAt))
    .slice(0, 4)
  const [day, setDay] = useState(today)
  const week = Array.from({ length: 7 }, (_, i) => {
    const d = new Date()
    d.setDate(now.getDate() - ((now.getDay() + 6) % 7) + i)
    return d
  })
  const lines = data.matters
    .filter((m) => m.status !== 'archived')
    .flatMap((m) =>
      m.branches
        .filter((b) => !b.done)
        .flatMap((b) =>
          [
            { m, b, date: b.due, label: '期限' },
            { m, b, date: b.reviewAt, label: '回看' },
          ].filter((x) => x.date),
        ),
    )
    .sort((a, b) => a.date.localeCompare(b.date))
  const calendar = data.events.filter((e) => e.start < day + 'T24:00' && e.end > day + 'T00:00')
  const dated = lines.filter((x) => x.date.startsWith(day))
  function lane(label: string, rows: Action[], attention = false) {
    return (
      <section className="sa-sector">
        <header>
          <h2>
            {attention ? <CircleDashed size={17} /> : <ListChecks size={18} />}
            {label}
            <span className="sa-count">{rows.length}</span>
          </h2>
          {attention && <span className="sa-muted">{t('交办跟进与异常')}</span>}
        </header>
        {rows.map(({ m, b, reasons }) => {
          const decision = b && reasons.includes('待我决定')
          const review = activeReviews(m).find(
            (r) =>
              r.branchId === b?.id &&
              r.review?.action === '提交' &&
              (r.review.reviewAt || '') === b?.reviewAt,
          )
          return (
            <article key={b?.id || m.id} className={'sa-actionrow' + (attention ? ' flag' : '')}>
              <button
                className="sa-row-body"
                onClick={() => (decision && b ? onAttention(m.id, b.id) : a.open(m.id, b?.id, review))}
              >
                <span
                  className={
                    'sa-marker' + (reasons[0] === '已逾期' ? ' urgent' : b?.blocker ? ' caution' : '')
                  }
                />
                <span className="sa-row-summary">
                  <span className="sa-line">
                    <strong>{b?.next || m.error || t('补充下一步')}</strong>
                  </span>
                  <span className="sa-line sa-muted">
                    {m.name}
                    {b && (
                      <>
                        <i />
                        {b.name}
                      </>
                    )}
                    {b?.owner && b.owner !== '我' && (
                      <>
                        <i />
                        {b.owner}
                      </>
                    )}
                  </span>
                  {b?.blocker && <span className="sa-line sa-alertline">{b.blocker}</span>}
                  {b &&
                    data.attention?.some(
                      (x) => x.id === m.id && x.branchId === b.id && (x.days || x.decision),
                    ) && (
                      <span className="sa-line sa-muted">
                        {t('上次有效动作：')}
                        {lastEffectiveAction(m, b.id)
                          ? displayStamp(lastEffectiveAction(m, b.id)!)
                          : m.records.some((r) => r.branchId === b.id)
                            ? t('没有有效工作记录或日期无法确认')
                            : t('没有工作记录')}
                      </span>
                    )}
                  {b && data.attention?.find((x) => x.id === m.id && x.branchId === b.id)?.decision && (
                    <span className="sa-line">
                      {t('待我决定：{decision}', {
                        decision:
                          data.attention.find((x) => x.id === m.id && x.branchId === b.id)?.decision || '',
                      })}
                    </span>
                  )}
                </span>
                <span className="sa-endtags">
                  {reasons.map((r) => (
                    <Pill key={r} tone={r === '已逾期' ? 'red' : r.includes('回看') ? 'green' : 'amber'}>
                      {t(r)}
                    </Pill>
                  ))}
                  {!reasons.length && b?.due && <Pill>{displayDateTime(b.due)}</Pill>}
                </span>
              </button>
              <div className="sa-rbuttons">
                {decision && review && b && (
                  <button
                    className="sa-icon"
                    title={t('另看待复核稿')}
                    aria-label={t('查看{name}待复核稿', { name: b.name })}
                    onClick={() => a.open(m.id, b.id, review)}
                  >
                    <ClipboardList size={16} />
                  </button>
                )}
                <button
                  title={t('快看{name}', { name: m.name })}
                  aria-label={t('快看{name}', { name: m.name })}
                  className="sa-icon"
                  onClick={() => a.peek(m.id)}
                >
                  <Eye size={16} />
                </button>
                {m.writable && (
                  <button
                    className="sa-icon"
                    title={t('记工作')}
                    aria-label={t('记录{name}', { name: m.name })}
                    onClick={() => a.log(m, b)}
                  >
                    <NotebookPen size={15} />
                  </button>
                )}
              </div>
            </article>
          )
        })}
        {!rows.length && (
          <div className="sa-empty small">
            {attention ? <Inbox size={20} /> : <CheckCheck size={20} />}
            {attention ? t('当前没有需要回看的交办或异常') : t('今天暂无待办工作')}
          </div>
        )}
      </section>
    )
  }
  const active = data.matters.filter((m) => m.status === 'active').length
  const inProgress = data.matters
    .filter((m) => m.status !== 'archived')
    .flatMap((m) => m.branches.filter((b) => !b.done)).length
  return (
    <div className="sa-page sa-scroll">
      <div className="sa-day-inner">
        <div className="sa-page-heading">
          <div>
            <h1>{t('今日工作')}</h1>
            <span className="sa-muted">
              {locale() === 'zh-CN'
                ? `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日`
                : new Intl.DateTimeFormat(locale(), {
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric',
                  }).format(now)}
              <span className="sa-mid">·</span>
              {locale() === 'zh-CN'
                ? weekday[now.getDay()]
                : new Intl.DateTimeFormat(locale(), { weekday: 'long' }).format(now)}
            </span>
          </div>
          <button className="sa-link subtle" onClick={portfolio}>
            <Rows3 size={15} />
            {t('{active} 件办理中 · {progress} 条进行中', { active, progress: inProgress })}
            <ChevronRight size={14} />
          </button>
        </div>
        <div className="sa-day-grid">
          <div className="sa-stack">
            {data.attentionProblem && (
              <p className="sa-error">{t('个人关注暂时无法读取，请核对本机工作区。')}</p>
            )}
            {data.exchangeProblem ? (
              <p className="sa-error">{t('日历回传暂时无法核对，请检查工作日历。')}</p>
            ) : (
              !!data.exchangePending && (
                <button type="button" className="sa-btn sa-exchange-link" onClick={onExchange}>
                  <CalendarDays size={16} />
                  {t('日历回传 · {n} 项待核变化', { n: data.exchangePending })}
                  <ChevronRight size={14} />
                </button>
              )
            )}
            {lane(t('待我办理'), mine)}
            {data.agentProblem && (
              <p className="sa-error">{t('助理待复核清单当前不可用，请到 Agent 助理核对。')}</p>
            )}
            {returned.length > 0 && (
              <section className="sa-sector">
                <header>
                  <h2>
                    <Bot size={16} />
                    {t('助理待复核')} <span className="sa-count">{returned.length}</span>
                  </h2>
                  <small className="sa-muted">{t('采用后才写入案卷')}</small>
                </header>
                {returned.map((t) => {
                  const m = data.matters.find((m) => m.id === t.id)
                  return (
                    m && (
                      <button
                        className="sa-history sa-agent-review"
                        key={t.taskId}
                        onClick={() => a.agents(t.id, t.branchId, undefined, t.taskId)}
                      >
                        <span>{t.roleName}</span>
                        <span className="sa-cut">
                          {t.prompt}
                          <small>
                            {m.name} · {m.branches.find((b) => b.id === t.branchId)?.name}
                          </small>
                        </span>
                        <ArrowUpRight size={14} />
                      </button>
                    )
                  )
                })}
              </section>
            )}
            {lane(t('需要关注'), watch, true)}
            <section className="sa-sector">
              <header>
                <h2>
                  <Clock3 size={16} />
                  {t('近期工作记录')}
                </h2>
              </header>
              {latest.length ? (
                latest.map(({ m, r }) => (
                  <button key={r.id} className="sa-history" onClick={() => a.open(m.id, r.branchId)}>
                    <span>{displayStamp(r.createdAt)}</span>
                    <span className="sa-cut">
                      {r.note}
                      <small>
                        {m.name} · {m.branches.find((x) => x.id === r.branchId)?.name}
                        {r.minutes ? t(' · {n} 分钟', { n: r.minutes }) : ''}
                      </small>
                    </span>
                    <ArrowUpRight size={14} />
                  </button>
                ))
              ) : (
                <div className="sa-empty small">{t('记录工作后可在这里接续')}</div>
              )}
            </section>
          </div>
          <aside className="sa-stack">
            <section className="sa-sector sa-day-side">
              <header>
                <h2>
                  <CalendarDays size={16} />
                  {day === today ? t('今日日程') : t('本周日程')}
                </h2>
                {onDate && (
                  <button className="sa-link" onClick={() => onDate(day)}>
                    {t('日历')}
                    <ArrowUpRight size={13} />
                  </button>
                )}
              </header>
              <div className="sa-week">
                {week.map((d, i) => {
                  const k = dayKey(d),
                    marked =
                      lines.some((x) => x.date.startsWith(k)) ||
                      data.events.some((e) => e.start.startsWith(k))
                  return (
                    <button
                      key={k}
                      aria-label={k}
                      aria-pressed={day === k}
                      className={
                        (k === today ? 'today ' : '') + (day === k ? 'selected ' : '') + (marked ? 'dot' : '')
                      }
                      onClick={() => setDay(k)}
                    >
                      <span>
                        {locale() === 'zh-CN'
                          ? '一二三四五六日'[i]
                          : new Intl.DateTimeFormat(locale(), { weekday: 'short' }).format(d)}
                      </span>
                      <strong>{d.getDate()}</strong>
                    </button>
                  )
                })}
              </div>
              {!dated.length && !calendar.length && (
                <div className="sa-empty small">{t('这一天暂无安排')}</div>
              )}
              {calendar.map((e) => (
                <button key={e.id} className="sa-appointment" onClick={() => onDate?.(day, e.id)}>
                  <time>{e.start.startsWith(day) ? e.start.slice(11, 16) : t('跨日')}</time>
                  <span>
                    {e.title}
                    <small>
                      {data.matters.some((m) => m.id === e.matterId && m.error) ? t('原卷待核 · ') : ''}
                      {t(e.kind)}
                      {e.reminderError ? t(' · 提醒异常') : ''}
                      {e.matterId ? ' · ' + data.matters.find((m) => m.id === e.matterId)?.name : ''}
                    </small>
                  </span>
                </button>
              ))}
              {dated.map(({ date, label, m, b }) => (
                <button key={b.id + label} className="sa-appointment" onClick={() => a.open(m.id, b.id)}>
                  <time>{date.slice(11, 16) || t('全天')}</time>
                  <span>
                    {m.name}
                    <small>
                      {m.error ? t('原卷异常，日期待核 · ') : ''}
                      {b.name} · {t(label)}
                    </small>
                  </span>
                </button>
              ))}
            </section>
            <section className="sa-sector sa-day-side">
              <header>
                <h2>
                  <ClipboardList size={16} />
                  {t('接下来')}
                </h2>
              </header>
              {lines
                .filter((x) => x.date.slice(0, 10) > today)
                .slice(0, 5)
                .map(({ date, label, m, b }) => (
                  <button key={b.id + label} className="sa-upcoming" onClick={() => a.open(m.id, b.id)}>
                    <span>
                      {displayDateTime(date)}
                      <Pill tone={label === '期限' ? 'amber' : 'green'}>{t(label)}</Pill>
                    </span>
                    <strong>{m.name}</strong>
                    <small>
                      {m.error ? t('原卷异常，日期待核 · ') : ''}
                      {b.name} · {b.owner || t('待分派')}
                    </small>
                  </button>
                ))}
              {!lines.some((x) => x.date.slice(0, 10) > today) && (
                <div className="sa-empty small">{t('没有已安排的回看或期限')}</div>
              )}
            </section>
          </aside>
        </div>
      </div>
    </div>
  )
}
