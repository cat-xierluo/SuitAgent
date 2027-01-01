import { actions, dayKey, type Snapshot } from '../../model.ts'
import { caseDates, intersects } from '../calendar/projection.ts'

type TaskStatus = 'queued' | 'review' | 'returned'
type DateKind = 'event' | 'due' | 'review'
type PlanRow =
  | {
      kind: 'event'
      eventId: string
      matterId: string
      branchId: string
      title: string
      start: string
      end: string
    }
  | {
      kind: 'due' | 'review'
      matterId: string
      matterName: string
      branchId: string
      title: string
      start: string
    }
type AttentionRow = {
  matterId: string
  branchId?: string
  matterName: string
  title: string
  priority: number
  mine: boolean
  reasons: string[]
}
type TaskRow = {
  matterId: string
  matterName: string
  branchId: string
  branchName: string
  taskId: string
  title: string
  status: TaskStatus
}

type Section<T, C> = {
  status: 'complete' | 'partial' | 'unavailable'
  counts: C | null
  rows?: T[]
  truncated?: boolean
}
type DateCounts = Record<DateKind, number>
type Plan = {
  status: 'fresh' | 'stale' | 'unavailable'
  today: Section<PlanRow, DateCounts>
  week: Section<PlanRow, DateCounts>
  attention: Section<AttentionRow, number>
  tasks: Section<TaskRow, Record<TaskStatus, number>>
}
type Input = {
  snapshot?: Snapshot | null
  workspace: string
  demo: boolean
  now: Date
  fetchedAt: number
  maxAgeMs: number
  refreshFailed?: boolean
  /** Expanded, user-opened panel only. Collapsed badges contain no case data or identifiers. */
  expanded?: boolean
}

const limit = 20
function unavailable<T, C>(): Section<T, C> {
  return { status: 'unavailable', counts: null }
}
function empty(status: 'stale' | 'unavailable'): Plan {
  return { status, today: unavailable(), week: unavailable(), attention: unavailable(), tasks: unavailable() }
}
function section<T, C>(rows: T[], counts: C, partial: boolean, expanded: boolean): Section<T, C> {
  return {
    status: partial ? 'partial' : 'complete',
    counts: partial ? null : counts,
    ...(expanded ? { rows: rows.slice(0, limit), truncated: rows.length > limit } : {}),
  }
}
function shift(d: Date, days: number) {
  const next = new Date(d)
  next.setDate(next.getDate() + days)
  return dayKey(next)
}
function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d)?$/.test(value)) return false
  const [y, m, d] = value.slice(0, 10).split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}
const dateCounts = (rows: PlanRow[]): DateCounts => ({
  event: rows.filter((r) => r.kind === 'event').length,
  due: rows.filter((r) => r.kind === 'due').length,
  review: rows.filter((r) => r.kind === 'review').length,
})

/** Same-workspace, read-only projection. Dates follow the calendar's local wall-time contract. */
export function projectPetPlan(input: Input): Plan {
  const { snapshot, workspace, demo, now, fetchedAt, maxAgeMs, expanded = false } = input
  if (!snapshot || snapshot.workspace !== workspace || snapshot.demo !== demo) return empty('unavailable')
  const age = now.getTime() - fetchedAt
  if (!Number.isFinite(age) || age < 0 || !Number.isFinite(maxAgeMs) || maxAgeMs < 0)
    return empty('unavailable')
  if (input.refreshFailed || age > maxAgeMs) return empty('stale')
  const current = dayKey(now)
  const tomorrow = shift(now, 1)
  const stop = shift(now, 7)
  const active = snapshot.matters.filter((m) => m.status !== 'archived')
  const caseProblem = active.some((m) => !!m.error)
  const readable = active.filter((m) => !m.error)
  // A registered calendar event remains a real appointment even when its linked matter is archived.
  const events = snapshot.events.filter((e) => validDate(e.start) && validDate(e.end) && e.start < e.end)
  const dateProblem = readable.some((m) =>
    m.branches.some((b) => !b.done && [b.due, b.reviewAt].some((v) => v && !validDate(v))),
  )
  const planPartial =
    caseProblem || dateProblem || !!snapshot.calendarError || events.length !== snapshot.events.length
  const dated = caseDates(readable).filter((r) => validDate(r.date))
  function forRange(until: string) {
    const rows: PlanRow[] = [
      ...events
        .filter((e) => intersects(e, current + 'T00:00', until + 'T00:00'))
        .map((e): PlanRow => ({
          kind: 'event',
          eventId: e.id,
          matterId: e.matterId,
          branchId: e.branchId,
          start: e.start,
          end: e.end,
          title: e.title,
        })),
      ...dated
        .filter((r) => r.date.slice(0, 10) >= current && r.date.slice(0, 10) < until)
        .map((r): PlanRow => ({
          kind: r.category === '正式期限' ? 'due' : 'review',
          matterId: r.matter.id,
          branchId: r.branchId,
          matterName: r.matter.name,
          title: r.matter.branches.find((b) => b.id === r.branchId)?.name || '',
          start: r.date,
        })),
    ].sort((a, b) => a.start.localeCompare(b.start))
    return section(rows, dateCounts(rows), planPartial, expanded)
  }
  const urgent = actions(active, now, snapshot.attention).filter(
    (a) => a.priority < 5 && (!a.b || [a.b.due, a.b.reviewAt].every((v) => !v || validDate(v))),
  )
  const attentionRows = urgent.map((a): AttentionRow => ({
    matterId: a.m.id,
    branchId: a.b?.id,
    matterName: a.m.name,
    title: a.b?.name || a.m.name,
    priority: a.priority,
    mine: a.mine,
    reasons: [...a.reasons],
  }))
  const tasks: TaskRow[] = []
  let taskProblem = !!snapshot.agentProblem || !snapshot.agentInbox || caseProblem
  for (const row of snapshot.agentInbox || []) {
    const matter = snapshot.matters.find((m) => m.id === row.id)
    if (!matter) {
      taskProblem = true
      continue
    }
    if (matter.status === 'archived' || !matter.writable || matter.error) continue
    const branch = matter.branches.find((b) => b.id === row.branchId)
    if (!branch) {
      taskProblem = true
      continue
    }
    if (branch.done) continue
    if (row.status !== 'queued' && row.status !== 'review' && row.status !== 'returned') continue
    tasks.push({
      matterId: row.id,
      matterName: matter.name,
      branchId: row.branchId,
      branchName: branch.name,
      taskId: row.taskId,
      title: row.roleName,
      status: row.status,
    })
  }
  return {
    status: 'fresh',
    today: forRange(tomorrow),
    week: forRange(stop),
    attention: section(
      attentionRows,
      urgent.length,
      caseProblem || dateProblem || !!snapshot.attentionProblem || !snapshot.attention,
      expanded,
    ),
    tasks: section(
      tasks,
      {
        queued: tasks.filter((r) => r.status === 'queued').length,
        review: tasks.filter((r) => r.status === 'review').length,
        returned: tasks.filter((r) => r.status === 'returned').length,
      },
      taskProblem,
      expanded,
    ),
  }
}
