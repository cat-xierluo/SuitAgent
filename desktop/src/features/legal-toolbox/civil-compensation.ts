// Ordinary civil personal-injury base arithmetic only, with independently
// verified legal inputs. No eligibility or disability-grade inference.
export type CivilMode = 'disability' | 'death'
export type RateBasis = 'court' | 'verified-higher'
type Rate = { region: string; annual: string; source: string }
export type CivilInput = {
  mode: CivilMode
  basis: RateBasis
  age: string
  debateYear: string
  statisticalYear: string
  court: Rate
  higher?: Rate
  coefficient?: string
}
export type CivilErrorCode =
  | 'confirmation'
  | 'mode'
  | 'basis'
  | 'age'
  | 'year'
  | 'region'
  | 'source'
  | 'amount'
  | 'higher'
  | 'coefficient'
export class CivilError extends Error {
  readonly code: CivilErrorCode
  constructor(code: CivilErrorCode) {
    super(code)
    this.code = code
  }
}
export const civilCompensationSources = {
  civilCode: 'https://www.court.gov.cn/zixun/xiangqing/233181.html',
  interpretation: 'https://www.court.gov.cn/fabu/xiangqing/357071.html',
  effectiveFrom: '2022-05-01',
  checkedOn: '2027-01-02',
} as const
function cents(value: string): bigint {
  if (typeof value !== 'string' || !/^\d{1,13}(?:\.\d{1,2})?$/.test(value)) throw new CivilError('amount')
  const [integer, fraction = ''] = value.split('.')
  const amount = BigInt(integer) * 100n + BigInt(fraction.padEnd(2, '0'))
  if (amount === 0n) throw new CivilError('amount')
  return amount
}
function format(value: bigint): string {
  return (value / 100n).toString() + '.' + (value % 100n).toString().padStart(2, '0')
}
function metadata(value: string, code: 'region' | 'source', max: number): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    /[\r\n\u0000-\u001f\u007f]/.test(value)
  )
    throw new CivilError(code)
  return value.trim()
}
function verifiedRate(rate: Rate) {
  if (!rate) throw new CivilError('amount')
  return {
    region: metadata(rate.region, 'region', 80),
    annual: cents(rate.annual),
    source: metadata(rate.source, 'source', 240),
  }
}
function percent(value: string | undefined): bigint {
  if (typeof value !== 'string' || !/^\d{1,3}(?:\.\d{1,4})?$/.test(value)) throw new CivilError('coefficient')
  const [integer, fraction = ''] = value.split('.')
  const units = BigInt(integer) * 10000n + BigInt(fraction.padEnd(4, '0'))
  if (units === 0n || units > 1000000n) throw new CivilError('coefficient')
  return units
}
export type CivilResult = {
  mode: CivilMode
  basis: RateBasis
  age: number
  years: number
  debateYear: number
  statisticalYear: number
  region: string
  annual: string
  source: string
  courtRegion: string
  courtAnnual: string
  courtSource: string
  coefficient?: string
  total: string
}
// The local clock supplies only an upper bound for a claimed concluded year,
// never a default year, income standard or eligibility decision.
export function mainlandCivilYear(at = new Date()): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', year: 'numeric' }).format(at))
}
export function civilCompensation(
  input: CivilInput,
  confirmed: boolean,
  currentYear = mainlandCivilYear(),
): CivilResult {
  if (confirmed !== true) throw new CivilError('confirmation')
  if (input.mode !== 'disability' && input.mode !== 'death') throw new CivilError('mode')
  if (input.basis !== 'court' && input.basis !== 'verified-higher') throw new CivilError('basis')
  if (typeof input.age !== 'string' || !/^\d{1,3}$/.test(input.age)) throw new CivilError('age')
  if (Number(input.age) > 150) throw new CivilError('age')
  const age = Number(input.age),
    years = age <= 60 ? 20 : age >= 75 ? 5 : 80 - age
  if (
    typeof input.debateYear !== 'string' ||
    !/^\d{4}$/.test(input.debateYear) ||
    Number(input.debateYear) < 2022 ||
    !Number.isSafeInteger(currentYear) ||
    Number(input.debateYear) > currentYear ||
    typeof input.statisticalYear !== 'string' ||
    !/^\d{4}$/.test(input.statisticalYear) ||
    Number(input.statisticalYear) !== Number(input.debateYear) - 1
  )
    throw new CivilError('year')
  const court = verifiedRate(input.court)
  let rate = court
  if (input.basis === 'verified-higher') {
    rate = verifiedRate(input.higher!)
    if (rate.region === court.region || rate.annual <= court.annual) throw new CivilError('higher')
  }
  const factor = input.mode === 'disability' ? percent(input.coefficient) : 1000000n
  // Round only the final result to CNY cents (half up). No liability share,
  // dependent allowance, exceptional adjustment, or entitlement is inferred.
  const total = (rate.annual * BigInt(years) * factor + 500000n) / 1000000n
  return {
    mode: input.mode,
    basis: input.basis,
    age,
    years,
    debateYear: Number(input.debateYear),
    statisticalYear: Number(input.statisticalYear),
    region: rate.region,
    annual: format(rate.annual),
    source: rate.source,
    courtRegion: court.region,
    courtAnnual: format(court.annual),
    courtSource: court.source,
    ...(input.mode === 'disability' ? { coefficient: input.coefficient } : {}),
    total: format(total),
  }
}
