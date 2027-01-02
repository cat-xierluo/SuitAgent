import test from 'node:test'
import assert from 'node:assert/strict'
import {
  civilCompensation,
  CivilError,
  mainlandCivilYear,
  civilCompensationSources,
} from '../desktop/src/features/legal-toolbox/civil-compensation.ts'
const input = {
  mode: 'death',
  basis: 'court',
  age: '60',
  debateYear: '2026',
  statisticalYear: '2025',
  court: { region: '虚构甲地区', annual: '50000.01', source: '虚构公开统计资料' },
}
const calc = (changes = {}, confirmed = true) => civilCompensation({ ...input, ...changes }, confirmed, 2027)
const reject = (changes, code, confirmed = true) =>
  assert.throws(
    () => calc(changes, confirmed),
    (e) => e instanceof CivilError && e.code === code,
  )
test('ordinary civil statutory base years at 0,59,60,61,74,75 and older', () => {
  for (const [age, years, total] of [
    ['0', 20, '1000000.20'],
    ['59', 20, '1000000.20'],
    ['60', 20, '1000000.20'],
    ['61', 19, '950000.19'],
    ['74', 6, '300000.06'],
    ['75', 5, '250000.05'],
    ['76', 5, '250000.05'],
  ]) {
    const r = calc({ age })
    assert.equal(r.years, years)
    assert.equal(r.total, total)
    assert.equal(r.age, Number(age))
    assert.equal(r.coefficient, undefined)
  }
})
test('disability factor is explicitly supplied, not inferred from grade; final half-cent rounding only', () => {
  assert.equal(calc({ mode: 'disability', age: '61', coefficient: '30' }).total, '285000.06')
  assert.equal(
    calc({ mode: 'disability', age: '75', court: { ...input.court, annual: '0.01' }, coefficient: '10' })
      .total,
    '0.01',
  )
  assert.equal(
    calc({ mode: 'disability', age: '75', court: { ...input.court, annual: '0.01' }, coefficient: '9.9999' })
      .total,
    '0.00',
  )
  assert.equal(calc({ mode: 'disability', coefficient: '100' }).total, calc().total)
  assert.equal(calc({ court: { ...input.court, annual: '9999999999999.99' } }).total, '199999999999999.80')
  for (const coefficient of ['', undefined, '0', '-1', '101', '100.0001', 'NaN', '1e2', '1.00000', '十级'])
    reject({ mode: 'disability', coefficient }, 'coefficient')
})
test('verified higher basis requires both regions and strictly greater rate, no automatic selection', () => {
  const higher = { region: '虚构乙地区', annual: '80000.05', source: '虚构另一公开统计资料' }
  const a = calc({ higher })
  assert.equal(a.annual, '50000.01')
  assert.equal(a.total, '1000000.20')
  const b = calc({ basis: 'verified-higher', higher, age: '75' })
  assert.equal(b.total, '400000.25')
  assert.equal(b.region, higher.region)
  assert.equal(b.courtRegion, input.court.region)
  assert.equal(b.source, higher.source)
  assert.equal(b.courtSource, input.court.source)
  for (const annual of ['50000.01', '50000', '0.01'])
    reject({ basis: 'verified-higher', higher: { ...higher, annual } }, 'higher')
  reject({ basis: 'verified-higher', higher: { ...higher, region: input.court.region } }, 'higher')
  reject({ basis: 'verified-higher' }, 'amount')
})
test('unconfirmed, invalid mode/basis, age, year, money and metadata fail without an amount', () => {
  reject({}, 'confirmation', false)
  reject({ mode: '' }, 'mode')
  reject({ basis: '' }, 'basis')
  for (const age of ['', '-1', '60.1', '1e2', '151', '1000']) reject({ age }, 'age')
  for (const [debateYear, statisticalYear] of [
    ['', '2025'],
    ['2021', '2020'],
    ['2026', '2026'],
    ['2026', '2024'],
    ['2026', ''],
    ['2028', '2027'],
    ['9999', '9998'],
    ['26', '25'],
  ])
    reject({ debateYear, statisticalYear }, 'year')
  assert.equal(calc({ debateYear: '2022', statisticalYear: '2021' }).statisticalYear, 2021)
  for (const annual of ['', '0', '-1', 'NaN', '1e3', '1.001', '10000000000000', ' 1'])
    reject({ court: { ...input.court, annual } }, 'amount')
  reject({ court: { ...input.court, region: ' ' } }, 'region')
  reject({ court: { ...input.court, source: '' } }, 'source')
  reject({ court: { ...input.court, source: 'a\nb' } }, 'source')
})
test('official mainland post-2022 temporal source is fixed, no rate dataset', () => {
  assert.equal(civilCompensationSources.effectiveFrom, '2022-05-01')
  assert.equal(civilCompensationSources.checkedOn, '2027-01-02')
  assert.match(civilCompensationSources.interpretation, /court\.gov\.cn\/fabu\/xiangqing\/357071\.html/)
})

test('current mainland year is an upper-bound only at UTC New Year boundary', () => {
  assert.equal(mainlandCivilYear(new Date('2026-12-31T15:59:59Z')), 2026)
  assert.equal(mainlandCivilYear(new Date('2026-12-31T16:00:00Z')), 2027)
  assert.equal(calc({ debateYear: '2027', statisticalYear: '2026' }).statisticalYear, 2026)
})
