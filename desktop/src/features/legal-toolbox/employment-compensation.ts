// Reference arithmetic only; verified tenure and the legal basis (N or 2N)
// are supplied by the user. All monetary arithmetic uses integer CNY cents.
export type CompensationMode = 'economic' | 'unlawful'
export type RemainingTenure = 'none' | 'under-six' | 'six-or-more'
export type CompensationInput = {
  mode: CompensationMode
  years: string
  remaining: RemainingTenure
  average: string
  minimum: string
  localAverage: string
}

export type CompensationErrorCode =
  'confirmation' | 'mode' | 'years' | 'remaining' | 'tenure' | 'amount' | 'local-values'

export class CompensationError extends Error {
  readonly code: CompensationErrorCode
  constructor(code: CompensationErrorCode) {
    super(code)
    this.code = code
  }
}

export const compensationSources = {
  laborContractLaw:
    'https://www.samr.gov.cn/zw/zfxxgk/fdzdgknr/bgt/art/2023/art_0abfdd261c03417b949df19d869add8d.html',
  implementingRegulation: 'https://rsj.sh.gov.cn/tgwyxzfgwj_17255/20200617/t0035_1388240.html',
  scopeFrom: '2008-01-01',
  regulationEffectiveFrom: '2008-09-18',
  checkedOn: '2027-01-02',
} as const

function cents(value: string): bigint {
  if (typeof value !== 'string' || !/^[0-9]{1,13}(?:\.[0-9]{1,2})?$/.test(value))
    throw new CompensationError('amount')
  const [integer, fraction = ''] = value.split('.')
  return BigInt(integer) * 100n + BigInt(fraction.padEnd(2, '0'))
}

function format(value: bigint): string {
  return (value / 100n).toString() + '.' + (value % 100n).toString().padStart(2, '0')
}

function nUnits(halves: number): string {
  return String(Math.floor(halves / 2)) + (halves % 2 ? '.5' : '')
}

export type CompensationResult = {
  mode: CompensationMode
  total: string
  base: string
  threshold: string
  tenure: string
  payableTenure: string
  multiplier: number
  highWageCap: boolean
  tenureCapped: boolean
  minimumApplied: boolean
}

export function employmentCompensation(input: CompensationInput, confirmed: boolean): CompensationResult {
  if (confirmed !== true) throw new CompensationError('confirmation')
  if (input.mode !== 'economic' && input.mode !== 'unlawful') throw new CompensationError('mode')
  if (typeof input.years !== 'string' || !/^[0-9]{1,2}$/.test(input.years))
    throw new CompensationError('years')
  if (!['none', 'under-six', 'six-or-more'].includes(input.remaining))
    throw new CompensationError('remaining')
  const halves =
    Number(input.years) * 2 + (input.remaining === 'none' ? 0 : input.remaining === 'under-six' ? 1 : 2)
  if (halves === 0) throw new CompensationError('tenure')
  const average = cents(input.average)
  const minimum = cents(input.minimum)
  const localAverage = cents(input.localAverage)
  const threshold = localAverage * 3n
  // Both local figures must be explicitly supplied; conflicting floor and ceiling
  // are outside this simple branch calculator, not silently resolved.
  if (minimum === 0n || localAverage === 0n || minimum > threshold)
    throw new CompensationError('local-values')
  const minimumApplied = average < minimum
  const uncappedBase = minimumApplied ? minimum : average
  const highWageCap = uncappedBase > threshold
  const base = highWageCap ? threshold : uncappedBase
  const payableHalves = highWageCap ? Math.min(halves, 24) : halves
  const multiplier = input.mode === 'unlawful' ? 2 : 1
  // One final half-up display rounding after applying N or 2N. Do not first
  // round N and then double it.
  const total = (base * BigInt(payableHalves) * BigInt(multiplier) + 1n) / 2n
  return {
    mode: input.mode,
    total: format(total),
    base: format(base),
    threshold: format(threshold),
    tenure: nUnits(halves),
    payableTenure: nUnits(payableHalves),
    multiplier,
    highWageCap,
    tenureCapped: payableHalves < halves,
    minimumApplied,
  }
}
