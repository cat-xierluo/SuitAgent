import test from 'node:test'
import assert from 'node:assert/strict'
import {
  courtFee,
  periodEnd,
  publishedCalendarCheck,
  simpleInterest,
  delayedPerformanceIncrease,
  CalculationError,
} from '../desktop/src/features/legal-toolbox/calculator.ts'

const rejected = (fn, code) => assert.throws(fn, (e) => e instanceof CalculationError && e.code === code)
const boundaries = [
  [
    'property',
    [
      [10000, 50],
      [100000, 2300],
      [200000, 4300],
      [500000, 8800],
      [1000000, 13800],
      [2000000, 22800],
      [5000000, 46800],
      [10000000, 81800],
      [20000000, 141800],
    ],
    [0, 250, 200, 150, 100, 90, 80, 70, 60],
    [250, 200, 150, 100, 90, 80, 70, 60, 50],
  ],
  [
    'execution',
    [
      [10000, 50],
      [500000, 7400],
      [5000000, 52400],
      [10000000, 77400],
    ],
    [0, 150, 100, 50],
    [150, 100, 50, 10],
  ],
  [
    'preservation',
    [
      [1000, 30],
      [100000, 1020],
      [896000, 5000],
    ],
    [0, 100, 50],
    [100, 50, 0],
  ],
]
test('财产、执行、保全金额阶梯的所有边界及上下1元/1分，按精确费用最终统一舍入', () => {
  for (const [kind, points, below, above] of boundaries) {
    for (let i = 0; i < points.length; i++) {
      const [amount, fee] = points[i]
      for (const delta of [-1, -0.01, 0, 0.01, 1]) {
        const result = courtFee(kind, (amount + delta).toFixed(2))
        const rate = delta < 0 ? below[i] : above[i]
        const expected = fee + (delta * rate) / 10000
        // Independent expected integer cents based on the exact boundary and rate.
        const change = BigInt(Math.round(delta * 100)) * BigInt(rate)
        const micro = BigInt(fee) * 1000000n + change
        const rounded = (micro * 2n + 10000n) / 20000n
        assert.equal(
          result.total,
          (Number(rounded) / 100).toFixed(2),
          JSON.stringify({ kind, amount, delta, expected }),
        )
      }
    }
  }
  assert.equal(courtFee('property', '10001').subtotal, '50.025')
  assert.equal(courtFee('property', '10001').total, '50.03')
  assert.equal(courtFee('execution', '10001').total, '50.02')
  assert.equal(courtFee('property', '10000.01').rows.at(-1).exactFee, '0.00025')
  assert.equal(courtFee('preservation', '896000').capped, false)
  assert.equal(courtFee('preservation', '896000.01').capped, true)
  assert.equal(courtFee('preservation', '900000').total, '5000.00')
  assert.equal(courtFee('preservation', '', true).total, '30.00')
  assert.equal(courtFee('preservation', '', true).rows[0].amount, null)
  assert.equal(courtFee('property', '0.01').total, '50.00')
  assert.equal(courtFee('execution', '0.01').total, '50.00')
  assert.equal(courtFee('property', '9999999999999.99').total, '50000041800.00')
})

test('费用拒绝无效、空白、0、过细、非十进制；无金额保全须明确选择', () => {
  for (const kind of ['property', 'execution', 'preservation'])
    for (const value of [
      '',
      ' ',
      '0',
      '0.00',
      '-1',
      '+1',
      '1e3',
      '1,000',
      'NaN',
      'Infinity',
      '1.001',
      '1.',
      '１',
      '10000000000000',
    ])
      rejected(() => courtFee(kind, value), 'amount')
  rejected(() => courtFee('execution', '', true), 'kind')
})

test('普通期间正确首日不计、公历年月对应日和月末、跨年与闰日，不推断法定休假日', () => {
  for (const [kind, start, length, unit, end] of [
    ['civil', '2026-12-30', '1', 'days', '2026-12-31'],
    ['procedure', '2027-02-04', '1', 'days', '2027-02-05'],
    ['civil', '2027-01-31', '1', 'months', '2027-02-28'],
    ['civil', '2027-01-31', '2', 'months', '2027-03-31'],
    ['civil', '2024-01-31', '1', 'months', '2024-02-29'],
    ['civil', '2024-02-29', '1', 'years', '2025-02-28'],
    ['civil', '2024-02-29', '4', 'years', '2028-02-29'],
    ['civil', '2024-12-31', '2', 'months', '2025-02-28'],
    ['civil', '0099-12-31', '1', 'days', '0100-01-01'],
    ['civil', '1900-02-28', '1', 'days', '1900-03-01'],
    ['civil', '2000-02-28', '1', 'days', '2000-02-29'],
  ])
    assert.deepEqual(periodEnd(kind, start, length, unit), { original: end, supplied: undefined })
  assert.deepEqual(periodEnd('procedure', '2027-02-04', '1', 'days', '2027-02-14'), {
    original: '2027-02-05',
    supplied: '2027-02-14',
  })
  rejected(() => periodEnd('civil', '2027-02-04', '1', 'days', '2027-02-03'), 'adjustment')
  for (const d of [
    '2027-02-29',
    '2024-02-30',
    '0000-01-01',
    '2024-13-01',
    '2024-00-01',
    '2024-01-00',
    '2024-1-01',
    '',
    '2024-01-01T00:00',
  ])
    rejected(() => periodEnd('civil', d, '1', 'days'), 'date')
  for (const d of ['0', '-1', '1.5', '1e2', '', '10000000'])
    rejected(() => periodEnd('civil', '2024-01-01', d, 'days'), 'duration')
  rejected(() => periodEnd('procedure', '2024-01-01', '1', 'months'), 'kind')
  rejected(() => periodEnd('civil', '9999-12-31', '1', 'days'), 'date')
})

test('单利的日数、闰年、各年分母、零利率/零天数、合计一次舍入及最大输入', () => {
  const fixed365 = simpleInterest('36500', '10', '2024-02-28', '2024-03-01', '365')
  assert.deepEqual(fixed365, {
    days: 2,
    segments: [{ start: '2024-02-28', end: '2024-03-01', days: 2, denominator: 365 }],
    interest: '20.00',
    total: '36520.00',
  })
  assert.equal(simpleInterest('36500', '10', '2024-02-28', '2024-03-01', '360').interest, '20.28')
  assert.equal(simpleInterest('36500', '10', '2024-01-01', '2025-01-01', '365').interest, '3660.00')
  assert.equal(simpleInterest('36500', '10', '2024-01-01', '2025-01-01', '360').interest, '3710.83')
  assert.equal(simpleInterest('36500', '10', '2024-01-01', '2025-01-01', 'actual').interest, '3650.00')
  const cross = simpleInterest('36500', '10', '2023-12-31', '2024-01-02', 'actual')
  assert.deepEqual(cross.segments, [
    { start: '2023-12-31', end: '2024-01-01', days: 1, denominator: 365 },
    { start: '2024-01-01', end: '2024-01-02', days: 1, denominator: 366 },
  ])
  assert.equal(cross.interest, '19.97')
  assert.equal(simpleInterest('100', '0', '2023-01-01', '2025-01-01', '365').interest, '0.00')
  assert.equal(simpleInterest('100', '0.0001', '2023-01-01', '2023-01-01', 'actual').interest, '0.00')
  assert.equal(
    simpleInterest('9999999999999.99', '1', '2024-01-01', '2025-01-01', 'actual').interest,
    '100000000000.00',
  )
  assert.equal(simpleInterest('1', '0.5', '2023-01-01', '2024-01-01', '365').interest, '0.01')
  rejected(() => simpleInterest('1', '1', '2024-01-02', '2024-01-01', '365'), 'order')
  for (const rate of ['-1', '+1', '1e2', '', '1.00001', 'Infinity', '10000'])
    rejected(() => simpleInterest('1', rate, '2024-01-01', '2024-01-02', '365'), 'rate')
  rejected(() => simpleInterest('1', '1', '2024-02-30', '2024-03-01', '365'), 'date')
  rejected(() => simpleInterest('1', '1', '2024-01-01', '2024-01-02', '30/360'), 'kind')
})

test('全国年度通知只提供末日核对候选，调休优先，未知年份不推断，原始及人工日期不变', () => {
  for (const [raw, expected] of [
    ['2026-01-02', '2026-01-04'],
    ['2026-02-14', '2026-02-14'],
    ['2026-02-15', '2026-02-24'],
    ['2026-05-09', '2026-05-09'],
    ['2026-10-06', '2026-10-08'],
    ['2027-01-01', '2027-01-04'],
    ['2027-01-31', '2027-01-31'],
    ['2027-02-05', '2027-02-14'],
    ['2027-02-13', '2027-02-14'],
    ['2027-02-14', '2027-02-14'],
    ['2027-04-03', '2027-04-06'],
    ['2027-05-05', '2027-05-06'],
    ['2027-05-08', '2027-05-08'],
    ['2027-06-09', '2027-06-10'],
    ['2027-09-15', '2027-09-16'],
    ['2027-09-26', '2027-09-26'],
    ['2027-10-07', '2027-10-08'],
    ['2027-10-09', '2027-10-09'],
    ['2027-12-31', '2027-12-31'],
    ['2028-01-01', null],
    ['2025-12-31', null],
  ]) {
    const result = publishedCalendarCheck(raw)
    assert.equal(result.candidate, expected, raw)
    assert.equal(result.sources.length, expected ? 1 : 0, raw)
  }
  assert.equal(publishedCalendarCheck('2027-02-13').sources[0].notice, '国办发明电〔2026〕10号')
  assert.equal(publishedCalendarCheck('2026-01-02').sources[0].notice, '国办发明电〔2025〕7号')
  const period = periodEnd('procedure', '2027-02-04', '1', 'days', '2027-02-15')
  assert.equal(publishedCalendarCheck(period.original).candidate, '2027-02-14')
  assert.deepEqual(period, { original: '2027-02-05', supplied: '2027-02-15' })
  const interiorHoliday = periodEnd('procedure', '2027-02-04', '11', 'days')
  assert.equal(interiorHoliday.original, '2027-02-15')
  assert.equal(publishedCalendarCheck(interiorHoliday.original).candidate, '2027-02-15')
  rejected(() => publishedCalendarCheck('2027-02-29'), 'date')
})

test('执行迟延履行加倍部分：固定人民币单段、人工确认日数、整数精确计息与仅末次舍入', () => {
  assert.deepEqual(delayedPerformanceIncrease('100000', '30', true), {
    balance: '100000.00',
    days: '30',
    increasedInterest: '525.00',
  })
  assert.equal(delayedPerformanceIncrease('1000', '1', true).increasedInterest, '0.18')
  assert.equal(delayedPerformanceIncrease('100000', '0', true).increasedInterest, '0.00')
  assert.equal(delayedPerformanceIncrease('0.01', '9999999', true).increasedInterest, '17.50')
  assert.equal(delayedPerformanceIncrease('1000', '2', true).increasedInterest, '0.35')
  assert.equal(delayedPerformanceIncrease('9999999999999.99', '1', true).increasedInterest, '1750000000.00')
  for (const v of ['', ' ', '-1', '1.5', '1e2', '10000000'])
    rejected(() => delayedPerformanceIncrease('100', v, true), 'chargeableDays')
  for (const v of ['', '0', '-1', '1.001', '10000000000000'])
    rejected(() => delayedPerformanceIncrease(v, '1', true), 'amount')
  for (const v of [false, undefined, 'true', 1])
    rejected(() => delayedPerformanceIncrease('100', '1', v), 'confirmation')
})
