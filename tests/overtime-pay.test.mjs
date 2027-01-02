import test from 'node:test'
import assert from 'node:assert/strict'
import {
  overtimePay,
  OvertimeError,
  monthlyPaidDays,
  monthlyWorkDays,
  monthlyPaidHours,
  dailyHours,
  overtimeSources,
} from '../desktop/src/features/legal-toolbox/overtime-pay.ts'
const input = {
  monthlyBase: '17400',
  weekday: '2.5',
  restDay: '2:30',
  statutoryHoliday: '3',
  restCannotCompensate: true,
}
const calc = (changes = {}, confirmed = true) => overtimePay({ ...input, ...changes }, confirmed)
const reject = (changes, code, confirmed = true) =>
  assert.throws(
    () => calc(changes, confirmed),
    (e) => e instanceof OvertimeError && e.code === code,
  )
test('2025 workdays and wage divisor explicitly separate; 174 hours and 150/200/300 figures', () => {
  assert.equal(monthlyWorkDays, '20.67')
  assert.equal(monthlyPaidDays, '21.75')
  assert.equal(dailyHours, 8)
  assert.equal(monthlyPaidHours, 174n)
  const result = calc()
  assert.equal(result.base, '17400.00')
  assert.equal(result.hourlyDisplay, '100.00')
  assert.deepEqual(
    result.rows.map((x) => [x.category, x.hours, x.rate, x.amount]),
    [
      ['weekday', '2.5', 150, '375.00'],
      ['restDay', '2:30', 200, '500.00'],
      ['statutoryHoliday', '3', 300, '900.00'],
    ],
  )
  assert.equal(result.total, '1775.00')
})
test('equivalent decimal and exact hour-minute formats; one minute preserved, no classification', () => {
  const a = calc({ weekday: '2.5', restDay: '0', statutoryHoliday: '0', restCannotCompensate: false })
  const b = calc({
    weekday: '2:30',
    restDay: '0:00',
    statutoryHoliday: '0.0000',
    restCannotCompensate: false,
  })
  assert.equal(a.total, b.total)
  assert.equal(
    calc({ weekday: '0:01', restDay: '0', statutoryHoliday: '0', restCannotCompensate: false }).total,
    '2.50',
  )
  assert.equal(
    calc({ monthlyBase: '1', weekday: '0', restDay: '0', statutoryHoliday: '0', restCannotCompensate: false })
      .total,
    '0.00',
  )
})
test('final half-up rounding uses exact rational hourly rate and total, not displayed intermediate or sum of rounded items', () => {
  const result = calc({
    monthlyBase: '0.87',
    weekday: '1',
    restDay: '0.5',
    statutoryHoliday: '0.5',
    restCannotCompensate: true,
  })
  assert.equal(result.hourlyDisplay, '0.01')
  assert.deepEqual(
    result.rows.map((x) => x.amount),
    ['0.01', '0.01', '0.01'],
  )
  assert.equal(result.total, '0.02')
  assert.equal(
    calc({
      monthlyBase: '1.74',
      weekday: '1',
      restDay: '0',
      statutoryHoliday: '0',
      restCannotCompensate: false,
    }).total,
    '0.02',
  )
  assert.equal(
    calc({
      monthlyBase: '9999999999999.99',
      weekday: '174',
      restDay: '0',
      statutoryHoliday: '0',
      restCannotCompensate: false,
    }).total,
    '14999999999999.99',
  )
})
test('nonzero rest-day hours require separate verified no-compensatory-leave affirmation; zero is explicit and valid', () => {
  reject({ restCannotCompensate: false }, 'rest')
  reject({ restCannotCompensate: undefined }, 'rest')
  assert.equal(calc({ restDay: '0', restCannotCompensate: false }).total, '1275.00')
  reject({}, 'confirmation', false)
})
test('all categories and positive base must be explicit, strict formatted no coercion', () => {
  for (const monthlyBase of ['', '0', '-1', '1.001', 'NaN', '1e3', '10000000000000', ' 17'])
    reject({ monthlyBase }, 'amount')
  for (const field of ['weekday', 'restDay', 'statutoryHoliday'])
    for (const value of [
      '',
      undefined,
      '-1',
      '1e2',
      '1.00001',
      '1:60',
      '1:2',
      '1:02:03',
      'a:00',
      ' 1',
      '1.',
      '10000000',
      '00:99',
    ])
      reject({ [field]: value }, 'duration')
})
test('primary legal sources and scoped date, no local minimum-wage table', () => {
  assert.equal(overtimeSources.scopeFrom, '2025-01-01')
  assert.equal(overtimeSources.checkedOn, '2027-01-02')
  assert.match(
    overtimeSources.wageConversion,
    /app\.www\.gov\.cn\/govdata\/gov\/202501\/02\/523227\/article\.html/,
  )
})
