// Statutory minimum-rate reference for one manually verified ordinary monthly
// wage base under standard working hours. No classification or entitlement.
export type OvertimeInput = {
  monthlyBase: string
  weekday: string
  restDay: string
  statutoryHoliday: string
  restCannotCompensate: boolean
}
export type OvertimeErrorCode = 'confirmation' | 'amount' | 'duration' | 'rest'
export class OvertimeError extends Error {
  readonly code: OvertimeErrorCode
  constructor(code: OvertimeErrorCode) {
    super(code)
    this.code = code
  }
}
export const overtimeSources = {
  laborLaw:
    'https://www.samr.gov.cn/zw/zfxxgk/fdzdgknr/bgt/art/2023/art_d9aa750028b14b99a776cb93726a360d.html',
  standardHours: 'https://xzfg.moj.gov.cn/mobile/law/detail?LawID=629',
  wageConversion: 'https://app.www.gov.cn/govdata/gov/202501/02/523227/article.html',
  wagePayment: 'https://www.mohrss.gov.cn/xxgk2020/gzk/gz/202112/P020220105606656151693.pdf',
  wageSupplement: 'https://www.sz.gov.cn/zfgb/2002/gb298/content/mpost_4969442.html',
  holidayRule: 'https://app.www.gov.cn/govdata/gov/202411/12/521605/article.html',
  holidayExplanation: 'https://rsj.sh.gov.cn/tfkcx_17604/20240606/t0035_1424537.html',
  scopeFrom: '2025-01-01',
  checkedOn: '2027-01-02',
} as const
// The 20.67 average standard workdays is not the wage divisor.
export const monthlyWorkDays = '20.67'
export const monthlyPaidDays = '21.75'
export const dailyHours = 8
export const monthlyPaidHours = 174n // exactly 21.75 * 8
const ticksPerHour = 30000n // common multiple of 60 minutes and 10,000 decimal hour units

function cents(value: string): bigint {
  if (typeof value !== 'string' || !/^\d{1,13}(?:\.\d{1,2})?$/.test(value)) throw new OvertimeError('amount')
  const [integer, fraction = ''] = value.split('.')
  const amount = BigInt(integer) * 100n + BigInt(fraction.padEnd(2, '0'))
  if (amount === 0n) throw new OvertimeError('amount')
  return amount
}
function duration(value: string): bigint {
  if (typeof value !== 'string') throw new OvertimeError('duration')
  if (/^\d{1,7}:[0-5]\d$/.test(value)) {
    const [h, m] = value.split(':')
    return BigInt(h) * ticksPerHour + BigInt(m) * 500n
  }
  if (!/^\d{1,7}(?:\.\d{1,4})?$/.test(value)) throw new OvertimeError('duration')
  const [h, f = ''] = value.split('.')
  return BigInt(h) * ticksPerHour + BigInt(f.padEnd(4, '0')) * 3n
}
function format(value: bigint): string {
  return (value / 100n).toString() + '.' + (value % 100n).toString().padStart(2, '0')
}
function rounded(numerator: bigint, denominator: bigint): bigint {
  return (2n * numerator + denominator) / (2n * denominator)
}
export type OvertimeCategory = 'weekday' | 'restDay' | 'statutoryHoliday'
export type OvertimeResult = {
  base: string
  hourlyDisplay: string
  rows: readonly { category: OvertimeCategory; hours: string; rate: number; amount: string }[]
  total: string
}
export function overtimePay(input: OvertimeInput, confirmed: boolean): OvertimeResult {
  if (confirmed !== true) throw new OvertimeError('confirmation')
  const base = cents(input.monthlyBase)
  const entries = [
    ['weekday', input.weekday, 3n, 150],
    ['restDay', input.restDay, 4n, 200],
    ['statutoryHoliday', input.statutoryHoliday, 6n, 300],
  ] as const
  const times = entries.map(([category, hours, multiplier, rate]) => ({
    category,
    hours,
    ticks: duration(hours),
    multiplier,
    rate,
  }))
  if (times[1].ticks > 0n && input.restCannotCompensate !== true) throw new OvertimeError('rest')
  // 150/200/300% represented as 3/2, 4/2, 6/2; no intermediate rounding.
  const denominator = monthlyPaidHours * ticksPerHour * 2n
  const numerators = times.map((x) => base * x.ticks * x.multiplier)
  return {
    base: format(base),
    hourlyDisplay: format(rounded(base, monthlyPaidHours)),
    rows: times.map((x, i) => ({
      category: x.category,
      hours: x.hours,
      rate: x.rate,
      amount: format(rounded(numerators[i], denominator)),
    })),
    total: format(
      rounded(
        numerators.reduce((a, b) => a + b, 0n),
        denominator,
      ),
    ),
  }
}
