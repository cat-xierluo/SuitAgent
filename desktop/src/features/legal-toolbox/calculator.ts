// Pure, local estimates. Inputs are decimal strings, never floating-point money.
export type FeeKind = 'property' | 'preservation' | 'execution'
export type PeriodKind = 'civil' | 'procedure'
export type PeriodUnit = 'days' | 'months' | 'years'
export type InterestBasis = '365' | '360' | 'actual'

export class CalculationError extends Error {
  readonly code:
    | 'amount'
    | 'rate'
    | 'date'
    | 'duration'
    | 'order'
    | 'adjustment'
    | 'kind'
    | 'confirmation'
    | 'chargeableDays'
  constructor(code: CalculationError['code']) {
    super(code)
    this.code = code
  }
}

function decimal(value: string, scale: number, digits: number, code: 'amount' | 'rate') {
  const match = new RegExp(`^([0-9]{1,${digits}})(?:\\.([0-9]{1,${scale}}))?$`).exec(value.trim())
  if (!match) throw new CalculationError(code)
  return BigInt(match[1]) * 10n ** BigInt(scale) + BigInt((match[2] || '').padEnd(scale, '0'))
}

// All estimates are nonnegative. Round the final rational number of cents once.
function round(numerator: bigint, denominator: bigint) {
  return (2n * numerator + denominator) / (2n * denominator)
}

function fixed(value: bigint, scale: number) {
  const base = 10n ** BigInt(scale)
  return `${value / base}.${String(value % base).padStart(scale, '0')}`
}

export const yuan = (cents: bigint) => fixed(cents, 2)
const exactYuan = (units: bigint) => fixed(units, 6).replace(/0+$/, '').replace(/\.$/, '')
const yuanCents = (value: number) => BigInt(value) * 100n
type Band = readonly [upperYuan: number | null, basisPoints: number]
const property: readonly Band[] = [
  [100_000, 250],
  [200_000, 200],
  [500_000, 150],
  [1_000_000, 100],
  [2_000_000, 90],
  [5_000_000, 80],
  [10_000_000, 70],
  [20_000_000, 60],
  [null, 50],
]
const preservation: readonly Band[] = [
  [100_000, 100],
  [null, 50],
]
const execution: readonly Band[] = [
  [500_000, 150],
  [5_000_000, 100],
  [10_000_000, 50],
  [null, 10],
]
export type FeeRow = {
  lower: string | null
  upper: string | null
  amount: string | null
  ratePercent: string | null
  exactFee: string
}
export type FeeResult = {
  rows: FeeRow[]
  subtotal: string
  capped: boolean
  total: string
}

// The fixed first band is charged once, not a percentage of the first band.
// Rates are integer basis points and each line's exact fee is in 1e-6 yuan.
export function courtFee(kind: FeeKind, amount: string, noPreservationAmount = false): FeeResult {
  if (!['property', 'preservation', 'execution'].includes(kind)) throw new CalculationError('kind')
  if (noPreservationAmount && kind !== 'preservation') throw new CalculationError('kind')
  const value = noPreservationAmount ? null : decimal(amount, 2, 13, 'amount')
  if (value !== null && value <= 0n) throw new CalculationError('amount')
  const initial = kind === 'preservation' ? 1_000 : 10_000
  const baseFee = kind === 'preservation' ? 30n : 50n
  let subtotal = baseFee * 1_000_000n
  let lower = yuanCents(initial)
  const rows: FeeRow[] = [
    {
      lower: value === null ? null : '0.00',
      upper: value === null ? null : yuan(lower),
      amount: value === null ? null : yuan(value < lower ? value : lower),
      ratePercent: null,
      exactFee: String(baseFee),
    },
  ]
  const bands = kind === 'property' ? property : kind === 'preservation' ? preservation : execution
  if (value !== null)
    for (const [upperYuan, rate] of bands) {
      if (value <= lower) break
      const upper = upperYuan === null ? null : yuanCents(upperYuan)
      const portion = (upper === null || value < upper ? value : upper) - lower
      const exact = portion * BigInt(rate)
      subtotal += exact
      rows.push({
        lower: yuan(lower),
        upper: upper === null ? null : yuan(upper),
        amount: yuan(portion),
        ratePercent: fixed(BigInt(rate), 2),
        exactFee: exactYuan(exact),
      })
      if (upper === null) break
      lower = upper
    }
  const cap = 5_000n * 1_000_000n
  const capped = kind === 'preservation' && subtotal > cap
  return { rows, subtotal: exactYuan(subtotal), capped, total: yuan(round(capped ? cap : subtotal, 10_000n)) }
}

const dayMs = 86_400_000
function civilDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) throw new CalculationError('date')
  const [year, month, day] = match.slice(1).map(Number)
  if (year < 1) throw new CalculationError('date')
  // UTC civil arithmetic, without Date.UTC's special 0–99 year behavior.
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day)
    throw new CalculationError('date')
  return date
}

function dateString(date: Date) {
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999)
    throw new CalculationError('date')
  return date.toISOString().slice(0, 10)
}

// Published mainland-China national calendar only. Ordinary weekends are
// advisory rest days; listed make-up workdays override them. Unknown years
// intentionally have no candidate, including any cross-year traversal.
const nationalCalendar: Readonly<
  Record<
    number,
    {
      holidays: readonly (readonly [string, string])[]
      workdays: readonly string[]
      notice: string
      url: string
    }
  >
> = {
  2026: {
    holidays: [
      ['01-01', '01-03'],
      ['02-15', '02-23'],
      ['04-04', '04-06'],
      ['05-01', '05-05'],
      ['06-19', '06-21'],
      ['09-25', '09-27'],
      ['10-01', '10-07'],
    ],
    workdays: ['01-04', '02-14', '02-28', '05-09', '09-20', '10-10'],
    notice: '国办发明电〔2025〕7号',
    url: 'https://www.beijing.gov.cn/zhengce/zhengcefagui/202511/t20251104_4258873.html',
  },
  2027: {
    holidays: [
      ['01-01', '01-03'],
      ['02-05', '02-13'],
      ['04-03', '04-05'],
      ['05-01', '05-05'],
      ['06-09', '06-09'],
      ['09-15', '09-15'],
      ['10-01', '10-07'],
    ],
    workdays: ['01-31', '02-14', '05-08', '09-26', '10-09'],
    notice: '国办发明电〔2026〕10号',
    url: 'https://gaj.wuhan.gov.cn/jmzx/gwyxx/202611/t20261106_2875651.html',
  },
}

export function publishedCalendarCheck(original: string) {
  const date = civilDate(original)
  const sources: { year: number; notice: string; url: string }[] = []
  while (true) {
    const year = date.getUTCFullYear()
    const calendar = nationalCalendar[year]
    if (!calendar) return { candidate: null, sources }
    if (!sources.some((s) => s.year === year))
      sources.push({ year, notice: calendar.notice, url: calendar.url })
    const day = dateString(date)
    const monthDay = day.slice(5)
    const weekend = date.getUTCDay() === 0 || date.getUTCDay() === 6
    const holiday = calendar.holidays.some(([first, last]) => first <= monthDay && monthDay <= last)
    if (calendar.workdays.includes(monthDay) || (!weekend && !holiday)) return { candidate: day, sources }
    date.setUTCDate(date.getUTCDate() + 1)
  }
}

export function periodEnd(
  kind: PeriodKind,
  start: string,
  length: string,
  unit: PeriodUnit,
  verifiedEnd?: string,
) {
  if (
    !['civil', 'procedure'].includes(kind) ||
    !['days', 'months', 'years'].includes(unit) ||
    (kind === 'procedure' && unit !== 'days')
  )
    throw new CalculationError('kind')
  if (!/^[0-9]{1,7}$/.test(length.trim())) throw new CalculationError('duration')
  const count = Number(length)
  if (count < 1) throw new CalculationError('duration')
  const date = civilDate(start)
  if (unit === 'days') date.setTime(date.getTime() + count * dayMs)
  else {
    const day = date.getUTCDate()
    const months = date.getUTCFullYear() * 12 + date.getUTCMonth() + count * (unit === 'years' ? 12 : 1)
    const year = Math.floor(months / 12)
    if (year < 1 || year > 9999) throw new CalculationError('date')
    date.setUTCFullYear(year, (months % 12) + 1, 0)
    date.setUTCDate(Math.min(day, date.getUTCDate()))
  }
  const original = dateString(date)
  let supplied: string | undefined
  if (verifiedEnd) {
    supplied = dateString(civilDate(verifiedEnd))
    if (supplied < original) throw new CalculationError('adjustment')
  }
  return { original, supplied }
}

type InterestSegment = { start: string; end: string; days: number; denominator: number }
const leap = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)

export function simpleInterest(
  principal: string,
  annualPercent: string,
  start: string,
  end: string,
  basis: InterestBasis,
) {
  const cents = decimal(principal, 2, 13, 'amount')
  if (cents <= 0n) throw new CalculationError('amount')
  const rate = decimal(annualPercent, 4, 4, 'rate')
  if (!['365', '360', 'actual'].includes(basis)) throw new CalculationError('kind')
  const from = civilDate(start),
    to = civilDate(end)
  if (to < from) throw new CalculationError('order')
  const totalDays = (to.getTime() - from.getTime()) / dayMs
  const segments: InterestSegment[] = []
  const common = basis === 'actual' ? 365 * 366 : Number(basis)
  let weightedDays = 0n
  if (basis === 'actual') {
    let cursor = from
    while (cursor < to) {
      const year = cursor.getUTCFullYear()
      const next = new Date(cursor)
      next.setUTCFullYear(year + 1, 0, 1)
      const until = next < to ? next : to
      const days = (until.getTime() - cursor.getTime()) / dayMs
      const denominator = leap(year) ? 366 : 365
      weightedDays += BigInt(days) * BigInt(common / denominator)
      segments.push({ start: dateString(cursor), end: dateString(until), days, denominator })
      cursor = until
    }
  } else {
    weightedDays = BigInt(totalDays)
    segments.push({ start, end, days: totalDays, denominator: common })
  }
  const interest = round(cents * rate * weightedDays, 1_000_000n * BigInt(common))
  return { days: totalDays, segments, interest: yuan(interest), total: yuan(cents + interest) }
}

// Fixed RMB segment only. The caller must independently verify the applicable days and basis.
export function delayedPerformanceIncrease(balance: string, chargeableDays: string, confirmed: boolean) {
  if (confirmed !== true) throw new CalculationError('confirmation')
  const cents = decimal(balance, 2, 13, 'amount')
  if (cents <= 0n) throw new CalculationError('amount')
  if (!/^[0-9]{1,7}$/.test(chargeableDays.trim())) throw new CalculationError('chargeableDays')
  const days = BigInt(chargeableDays.trim())
  return {
    balance: yuan(cents),
    days: days.toString(),
    increasedInterest: yuan(round(cents * 175n * days, 1000000n)),
  }
}
