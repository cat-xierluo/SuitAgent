import { t } from '../../i18n'
import { Bot } from '../../icons'
import { useState } from 'react'
import { dateTime, type Snapshot } from '../../model'
import { projectPetPlan } from './plan'
import { proposeIntake, type IntakeRoute } from './intake'
import './pet.css'

export type PetDestination = 'home' | 'today' | 'calendar' | 'agents'
const panelId = 'sa-pet-panel'

export function PetToggle({ open, toggle }: { open: boolean; toggle: () => void }) {
  return (
    <button
      type="button"
      className="sa-icon sa-pet-toggle"
      aria-label={t('桌面助理 Pet')}
      title={t('桌面助理 Pet')}
      aria-expanded={open}
      aria-controls={panelId}
      onClick={toggle}
    >
      <Bot size={16} />
    </button>
  )
}

type PetPanelProps = {
  open: boolean
  snapshot: Snapshot | null
  workspace: string
  demo: boolean
  fetchedAt: number
  refreshFailed: boolean
  now: Date
  visit: (destination: PetDestination) => void
  receive: () => void
}

type Metric = { status: 'complete' | 'partial' | 'unavailable' }
function statusText(section: Metric) {
  return section.status === 'partial' ? t('部分数据待核对') : t('数据暂不可用')
}

function PlanCard({
  label,
  value,
  detail,
  visit,
}: {
  label: string
  value: string
  detail?: string
  visit: () => void
}) {
  return (
    <button className="sa-pet-card" type="button" onClick={visit}>
      <strong>{label}</strong>
      <span>{value}</span>
      {detail && <small>{detail}</small>}
    </button>
  )
}

/** Optional entrance to the existing workspace; the composer still owns material intake. */
export function PetPanel(props: PetPanelProps) {
  if (!props.open) return <section id={panelId} hidden />
  return <OpenPetPanel key={props.workspace} {...props} />
}

function OpenPetPanel(props: PetPanelProps) {
  const [expanded, expand] = useState(false)
  // The workspace already refreshes every 12 seconds when visible; the panel
  // does not own a timer, data fetch, reminder or task.
  const plan = projectPetPlan({ ...props, maxAgeMs: 30000, expanded })
  const dateSummary = (section: typeof plan.today) =>
    section.counts ? t('日程 {event} · 期限 {due} · 回看 {review}', section.counts) : statusText(section)

  return (
    <section id={panelId} className="sa-pet-panel" aria-label={t('桌面助理 Pet')}>
      <div className="sa-pet-head">
        <strong>
          <Bot size={18} />
          {t('桌面助理 Pet')}
        </strong>
        <span className="sa-muted">
          {plan.status === 'stale'
            ? t('上次读取已过期或刷新失败，请核对工作台。')
            : plan.status === 'unavailable'
              ? t('当前工作区数据暂不可用。')
              : t('当前工作区 · 最近读取')}
        </span>
        <button
          className="sa-link sa-pet-details-toggle"
          type="button"
          aria-expanded={expanded}
          aria-controls="sa-pet-recent"
          onClick={() => expand(!expanded)}
        >
          {expanded ? t('关闭近期条目') : t('查看近期条目')}
        </button>
      </div>
      <div className="sa-pet-grid">
        <PlanCard
          label={t('接收材料')}
          value={t('选择本机材料')}
          detail={t('材料建议待本人确认')}
          visit={props.receive}
        />
        <PlanCard label={t('今日工作')} value={dateSummary(plan.today)} visit={() => props.visit('today')} />
        <PlanCard
          label={t('未来七天（含今天）')}
          value={dateSummary(plan.week)}
          visit={() => props.visit('calendar')}
        />
        <PlanCard
          label={t('优先关注')}
          value={
            plan.attention.counts === null
              ? statusText(plan.attention)
              : t('{n} 项待关注', { n: plan.attention.counts })
          }
          visit={() => props.visit('today')}
        />
        <PlanCard
          label={t('助理任务')}
          value={
            plan.tasks.counts
              ? t('待执行 {queued} · 待复核 {review} · 已退回 {returned}', plan.tasks.counts)
              : statusText(plan.tasks)
          }
          visit={() => props.visit('agents')}
        />
      </div>
      <div id="sa-pet-recent" hidden={!expanded}>
        {expanded && <PetRecentRows plan={plan} />}
      </div>
    </section>
  )
}

export function PetRecentRows({ plan }: { plan: ReturnType<typeof projectPetPlan> }) {
  // Do not display details from a stale or partially read date section.
  if (plan.status !== 'fresh' || plan.week.status !== 'complete' || !plan.week.counts)
    return <p className="sa-muted">{statusText(plan.week)}</p>
  const rows = plan.week.rows ?? []
  const total = Object.values(plan.week.counts).reduce((sum, count) => sum + count, 0)
  if (!total) return <p className="sa-muted">{t('未来七天没有已登记的日程、期限或回看。')}</p>
  if (!rows.length) return <p className="sa-muted">{t('数据暂不可用')}</p>
  return (
    <div className="sa-pet-recent">
      <ul aria-label={t('近期条目')}>
        {rows.slice(0, 5).map((row) => (
          <li key={row.kind === 'event' ? row.eventId : [row.kind, row.matterId, row.branchId].join(':')}>
            <strong>{row.kind === 'event' ? t('日程') : row.kind === 'due' ? t('期限') : t('回看')}</strong>
            <time dateTime={row.start}>{dateTime(row.start)}</time>
            <span>
              {row.kind === 'event' ? row.title : [row.matterName, row.title].filter(Boolean).join(' · ')}
            </span>
          </li>
        ))}
      </ul>
      {total > 5 && <small className="sa-muted">{t('另有 {n} 项，请打开日历。', { n: total - 5 })}</small>}
    </div>
  )
}

function routeLabel(route: IntakeRoute) {
  switch (route) {
    case 'contract-review':
      return t('核对合同条款')
    case 'hearing-candidate':
      return t('提取庭期候选')
    case 'deadline-check':
      return t('核对送达与期限')
    case 'evidence-review':
      return t('整理事实与证据')
    case 'document-draft':
      return t('核对文书草稿')
    case 'batch-review':
      return t('核对专项清册')
    case 'archive-only':
      return t('仅整理材料')
    case 'identify-material':
      return t('识别材料性质')
  }
}

/** Visible only while opted in; no callbacks that could change a draft or dispatch work. */
export function PetIntakeHints({ sources }: { sources: readonly { name: string }[] }) {
  if (!sources.length) return null
  const result = proposeIntake({ items: sources, rejected: [] })
  if (result.status !== 'needs-confirmation') return null

  return (
    <section className="ah-pet-hints" aria-label={t('Pet 材料建议')}>
      <strong>{t('Pet 材料建议')}</strong>
      <span className="sa-muted">{t('仅按已预览的文件名提出建议，材料性质、案卷、任务均需核对。')}</span>
      <ul>
        {result.suggestions
          .filter((s) => s.reason !== 'user-option')
          .map((s) => (
            <li key={s.route + ':' + s.reason}>
              {s.reason === 'invalid-name' || s.reason === 'unsupported-type'
                ? t('文件名或类型待核对')
                : routeLabel(s.route)}
              {' · '}
              {t('{n} 份材料', { n: s.itemIndexes.length })}
              {s.reason !== 'invalid-name' && s.reason !== 'unsupported-type' && (
                <small className="ah-pet-names">
                  {s.itemIndexes
                    .slice(0, 3)
                    .map((index) => sources[index].name)
                    .join(' · ')}
                  {s.itemIndexes.length > 3 && ' · ' + t('另有 {n} 份材料', { n: s.itemIndexes.length - 3 })}
                </small>
              )}
            </li>
          ))}
      </ul>
    </section>
  )
}
