// Historical reference only: procuratorate itself as the compensation-obligated authority.
// Amounts are RMB cents and dates are civil dates, never local time or deprivation dates.
export const libertyCompensationSource = {
  coverageStart: '2025-05-19',
  coverageEnd: '2026-12-31',
  checkedOn: '2027-01-02',
  law: 'https://www.stats.gov.cn/gk/tjfg/xgfxfg/202503/t20250306_1958899.html',
  interpretation: 'https://www.court.gov.cn/zixun/xiangqing/16409.html',
  notice2025: 'https://www.spp.gov.cn/spp/yzjcrd/202505/t20250520_696679.shtml',
  notice2026: 'https://www.spp.gov.cn/xwfbh/wsfbh/202605/t20260519_727675.shtml',
} as const

const standards = [
  {
    effectiveFrom: '2025-05-19',
    cents: 47552n,
    source: libertyCompensationSource.notice2025,
  },
  {
    effectiveFrom: '2026-05-18',
    cents: 49594n,
    source: libertyCompensationSource.notice2026,
  },
] as const

export type LibertyCompensationUnavailable = {
  kind: 'unavailable'
  reason: 'confirmation' | 'invalid-date' | 'out-of-coverage' | 'invalid-days'
}

export type LibertyCompensationEstimate = {
  kind: 'available'
  decisionDate: string
  effectiveFrom: string
  dailyAmount: string
  days: string
  amount: string
  source: string
}

function civilDate(value: string) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000'))
    return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function money(cents: bigint) {
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`
}

export function libertyCompensationEstimate(
  decisionDate: string,
  days: string,
  confirmed: boolean,
): LibertyCompensationEstimate | LibertyCompensationUnavailable {
  const unavailable = (reason: LibertyCompensationUnavailable['reason']): LibertyCompensationUnavailable => ({
    kind: 'unavailable',
    reason,
  })
  if (confirmed !== true) return unavailable('confirmation')
  if (!civilDate(decisionDate)) return unavailable('invalid-date')
  if (
    decisionDate < libertyCompensationSource.coverageStart ||
    decisionDate > libertyCompensationSource.coverageEnd
  )
    return unavailable('out-of-coverage')
  if (typeof days !== 'string' || !/^(?:0|[1-9]\d{0,6})$/.test(days)) return unavailable('invalid-days')
  // Both intervals are explicitly bounded by the checked snapshot, not extended to later decisions.
  const row = decisionDate >= standards[1].effectiveFrom ? standards[1] : standards[0]
  return {
    kind: 'available',
    decisionDate,
    effectiveFrom: row.effectiveFrom,
    dailyAmount: money(row.cents),
    days,
    amount: money(row.cents * BigInt(days)),
    source: row.source,
  }
}
