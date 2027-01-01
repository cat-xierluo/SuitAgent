import { lprSource, publishedLprHistory, type LprRecord } from './lpr-history.ts'

export type LprTenor = '1Y' | '5Y+'
export type LprUnavailable = {
  kind: 'unavailable'
  reason: 'invalid-date' | 'invalid-tenor' | 'invalid-range' | 'out-of-coverage' | 'history-incomplete'
}
export type LprQuote = {
  tenor: LprTenor
  publishedOn: string
  ratePercent: string
}
export type LprSegment = LprQuote & { startInclusive: string; endExclusive: string }

const unavailable = (reason: LprUnavailable['reason']): LprUnavailable => ({ kind: 'unavailable', reason })

function civilDate(value: string): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return null
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? parsed : null
}

function monthIndex(date: Date): number {
  return date.getUTCFullYear() * 12 + date.getUTCMonth()
}

const exactPercent = (value: string) => typeof value === 'string' && /^(?:0|[1-9]\d?)\.\d{2}$/.test(value)
const knownTenor = (tenor: LprTenor) => tenor === '1Y' || tenor === '5Y+'

// Snapshot coverage is explicit. A damaged, missing, duplicate or invalid monthly row
// invalidates the history rather than silently carrying an older rate over a gap.
export function isCompleteLprHistory(rows: readonly LprRecord[]): boolean {
  const first = civilDate(lprSource.coverageStart)!
  const last = civilDate(lprSource.coverageEnd)!
  const firstMonth = monthIndex(first)
  if (!Array.isArray(rows) || rows.length !== monthIndex(last) - firstMonth + 1) return false
  if (rows[0]?.[0] !== lprSource.coverageStart) return false
  return (
    Array.from(rows).every((row, index) => {
      if (!Array.isArray(row) || row.length !== 3) return false
      const [date, one, five] = row
      const published = civilDate(date)
      return (
        published !== null &&
        date >= lprSource.coverageStart &&
        date <= lprSource.coverageEnd &&
        monthIndex(published) === firstMonth + index &&
        exactPercent(one) &&
        exactPercent(five)
      )
    }) && Array.from(rows).every((row) => row !== undefined)
  )
}

// The last publication is a snapshot reference, not an assertion about today's rate.
// Do not show even this reference if the complete dated history fails validation.
export function latestPublishedLpr(
  rows: readonly LprRecord[] = publishedLprHistory,
):
  | { kind: 'available'; publishedOn: string; oneYearPercent: string; fiveYearsPlusPercent: string }
  | LprUnavailable {
  if (!isCompleteLprHistory(rows)) return unavailable('history-incomplete')
  const [publishedOn, oneYearPercent, fiveYearsPlusPercent] = rows[rows.length - 1]
  return { kind: 'available', publishedOn, oneYearPercent, fiveYearsPlusPercent }
}

function quote(row: LprRecord, tenor: LprTenor): LprQuote {
  return { tenor, publishedOn: row[0], ratePercent: row[tenor === '1Y' ? 1 : 2] }
}

// A date-only historical reference convention: use the latest publication dated on
// or before the selected civil day. This does not infer publication time, contractual
// reset conventions, applicable legal rules or the interest actually owed.
export function publishedLprAt(
  date: string,
  tenor: LprTenor,
  rows: readonly LprRecord[] = publishedLprHistory,
): { kind: 'available'; quote: LprQuote; samePublicationDate: boolean } | LprUnavailable {
  if (!civilDate(date)) return unavailable('invalid-date')
  if (!knownTenor(tenor)) return unavailable('invalid-tenor')
  if (date < lprSource.coverageStart || date > lprSource.coverageEnd) return unavailable('out-of-coverage')
  if (!isCompleteLprHistory(rows)) return unavailable('history-incomplete')
  const record = rows.findLast((row) => row[0] <= date)
  if (!record) return unavailable('history-incomplete')
  return { kind: 'available', quote: quote(record, tenor), samePublicationDate: record[0] === date }
}

// List date-only reference periods, without calculating interest. The end is
// exclusive; a range outside the checked snapshot yields no partial result.
// Preserve every actual publication date even when the quoted rate is unchanged.
export function publishedLprPeriods(
  startInclusive: string,
  endExclusive: string,
  tenor: LprTenor,
  rows: readonly LprRecord[] = publishedLprHistory,
): { kind: 'available'; segments: LprSegment[] } | LprUnavailable {
  if (!civilDate(startInclusive) || !civilDate(endExclusive)) return unavailable('invalid-date')
  if (!knownTenor(tenor)) return unavailable('invalid-tenor')
  if (startInclusive >= endExclusive) return unavailable('invalid-range')
  const finalDay = civilDate(lprSource.coverageEnd)!
  finalDay.setUTCDate(finalDay.getUTCDate() + 1)
  const exclusiveLimit = finalDay.toISOString().slice(0, 10)
  if (startInclusive < lprSource.coverageStart || endExclusive > exclusiveLimit)
    return unavailable('out-of-coverage')
  if (!isCompleteLprHistory(rows)) return unavailable('history-incomplete')
  const index = rows.findLastIndex((row) => row[0] <= startInclusive)
  if (index === -1) return unavailable('history-incomplete')
  const segments: LprSegment[] = []
  let start = startInclusive
  for (let i = index; start < endExclusive; i++) {
    const nextPublication = rows[i + 1]?.[0]
    const end = nextPublication && nextPublication < endExclusive ? nextPublication : endExclusive
    segments.push({ ...quote(rows[i], tenor), startInclusive: start, endExclusive: end })
    start = end
  }
  return { kind: 'available', segments }
}
