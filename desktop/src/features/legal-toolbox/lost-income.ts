// Reference arithmetic only. Article 7 identifies the income bases, not a
// universal annual-to-daily divisor. The user supplies the verified convention.
export type LostIncomeInput =
  | { mode: 'fixed'; expected: string; received: string }
  | { mode: 'three-years'; annual: readonly [string, string, string]; days: string; divisor: string }
  | { mode: 'industry'; wage: string; days: string; divisor: string }

export type LostIncomeErrorCode = 'confirmation' | 'mode' | 'amount' | 'negative-loss' | 'days' | 'divisor'

export class LostIncomeError extends Error {
  readonly code: LostIncomeErrorCode
  constructor(code: LostIncomeErrorCode) {
    super(code)
    this.code = code
  }
}

export const lostIncomeSources = {
  civilCode: 'https://www.court.gov.cn/zixun/xiangqing/233181.html',
  interpretation: 'https://www.court.gov.cn/fabu/xiangqing/357071.html',
  effectiveFrom: '2022-05-01',
  checkedOn: '2027-01-02',
} as const

function cents(value: string): bigint {
  if (typeof value !== 'string' || value.length > 16 || !/^\d{1,13}(?:\.\d{1,2})?$/.test(value))
    throw new LostIncomeError('amount')
  const [integer, fraction = ''] = value.split('.')
  return BigInt(integer) * 100n + BigInt(fraction.padEnd(2, '0'))
}

function formatCents(value: bigint): string {
  return (value / 100n).toString() + '.' + (value % 100n).toString().padStart(2, '0')
}

function rounded(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (2n * denominator)
}

function dayValues(days: string, divisor: string) {
  if (typeof days !== 'string' || !/^\d{1,7}$/.test(days)) throw new LostIncomeError('days')
  if (typeof divisor !== 'string' || !/^\d{1,3}$/.test(divisor) || +divisor < 1 || +divisor > 366)
    throw new LostIncomeError('divisor')
  return { days: Number(days), divisor: Number(divisor) }
}

export type LostIncomeResult =
  | { mode: 'fixed'; total: string; expected: string; received: string }
  | { mode: 'three-years'; total: string; annualSum: string; days: number; divisor: number }
  | { mode: 'industry'; total: string; wage: string; days: number; divisor: number }

export function lostIncome(input: LostIncomeInput, confirmed: boolean): LostIncomeResult {
  if (confirmed !== true) throw new LostIncomeError('confirmation')
  if (input.mode === 'fixed') {
    const expected = cents(input.expected),
      received = cents(input.received)
    if (received > expected) throw new LostIncomeError('negative-loss')
    return {
      mode: 'fixed',
      total: formatCents(expected - received),
      expected: formatCents(expected),
      received: formatCents(received),
    }
  }
  if (input.mode === 'three-years' || input.mode === 'industry') {
    const { days, divisor } = dayValues(input.days, input.divisor)
    if (input.mode === 'three-years') {
      if (!Array.isArray(input.annual) || input.annual.length !== 3) throw new LostIncomeError('amount')
      const sum = cents(input.annual[0]) + cents(input.annual[1]) + cents(input.annual[2])
      return {
        mode: 'three-years',
        total: formatCents(rounded(sum * BigInt(days), 3n * BigInt(divisor))),
        annualSum: formatCents(sum),
        days,
        divisor,
      }
    }
    const wage = cents(input.wage)
    return {
      mode: 'industry',
      total: formatCents(rounded(wage * BigInt(days), BigInt(divisor))),
      wage: formatCents(wage),
      days,
      divisor,
    }
  }
  throw new LostIncomeError('mode')
}
