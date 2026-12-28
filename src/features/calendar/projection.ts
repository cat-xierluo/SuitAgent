import type { CalendarEntry, Matter } from '../../types'

export type Origin = {
  key: string
  date: string
  title: string
  matter: Matter
  branchId: string
  category: '正式期限' | '内部回看'
}

export function caseDates(matters: Matter[]): Origin[] {
  return matters
    .filter((matter) => matter.status !== 'archived')
    .flatMap((matter) =>
      matter.branches
        .filter((branch) => !branch.done)
        .flatMap((branch) =>
          [
            {
              key: `${matter.id}:${branch.id}:due`,
              date: branch.due,
              title: `${branch.name} · 正式期限`,
              matter,
              branchId: branch.id,
              category: '正式期限' as const,
            },
            {
              key: `${matter.id}:${branch.id}:review`,
              date: branch.reviewAt,
              title: `${branch.name} · 内部回看`,
              matter,
              branchId: branch.id,
              category: '内部回看' as const,
            },
          ].filter((item) => /^\d{4}-\d{2}-\d{2}/.test(item.date)),
        ),
    )
}

export function intersects(e: CalendarEntry, start: string, end: string) {
  return e.start < end && e.end > start
}

export function dashboardDates(matters: Matter[], events: CalendarEntry[], today: string, until: string) {
  const from = today + 'T00:00',
    stop = until + 'T00:00'
  const dated = caseDates(matters)
    .filter((x) => x.date.slice(0, 10) >= today)
    .map((x) => ({
      matterId: x.matter.id,
      branchId: x.branchId,
      title: x.title,
      kind: x.category,
      start: x.date,
    }))
  const upcoming = events.filter((e) => e.end > from && e.start < e.end)
  const sort = (a: { start: string }, b: { start: string }) => a.start.localeCompare(b.start)
  const week = [
    ...upcoming.filter((e) => intersects(e, from, stop)),
    ...dated.filter((x) => x.start.slice(0, 10) < until),
  ].sort(sort)
  const deadlines = [
    ...upcoming.filter((e) => e.kind === '庭审' || e.kind === '期限'),
    ...dated.filter((x) => x.kind === '正式期限'),
  ].sort(sort)
  return { week, deadlines }
}
