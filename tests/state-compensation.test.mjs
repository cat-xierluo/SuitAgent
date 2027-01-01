import test from 'node:test'
import assert from 'node:assert/strict'
import {
  libertyCompensationEstimate as estimate,
  libertyCompensationSource as source,
} from '../desktop/src/features/legal-toolbox/state-compensation.ts'

test('检察机关人身自由赔偿：标准按决定日期切换，金额按人民币分准确乘算', () => {
  const expected = [
    ['2025-05-19', '475.52', '1426.56', '2025-05-19', source.notice2025],
    ['2026-05-17', '475.52', '1426.56', '2025-05-19', source.notice2025],
    ['2026-05-18', '495.94', '1487.82', '2026-05-18', source.notice2026],
    ['2026-12-31', '495.94', '1487.82', '2026-05-18', source.notice2026],
  ]
  for (const [decisionDate, dailyAmount, amount, effectiveFrom, sourceUrl] of expected) {
    assert.deepEqual(estimate(decisionDate, '3', true), {
      kind: 'available',
      decisionDate,
      dailyAmount,
      days: '3',
      amount,
      effectiveFrom,
      source: sourceUrl,
    })
  }
  assert.equal(estimate('2025-05-19', '0', true).amount, '0.00')
  assert.equal(estimate('2026-12-31', '1', true).amount, '495.94')
  assert.equal(estimate('2026-12-31', '9999999', true).amount, '4959399504.06')
})

test('国家赔偿只提供已核实区间且必须显式确认；不推定日期或日数', () => {
  for (const confirmed of [false, undefined, 'true', 1])
    assert.deepEqual(estimate('2026-05-18', '2', confirmed), { kind: 'unavailable', reason: 'confirmation' })
  for (const date of ['2025-05-18', '2000-01-01', '2027-01-01', '2030-01-01'])
    assert.deepEqual(estimate(date, '2', true), { kind: 'unavailable', reason: 'out-of-coverage' })
  for (const date of ['', '2026-02-29', '2026-04-31', '2026-5-18', '2026-05-18T00:00:00Z', '0000-01-01'])
    assert.deepEqual(estimate(date, '2', true), { kind: 'unavailable', reason: 'invalid-date' })
  for (const days of ['', '01', '-1', '1.1', '1e3', ' 2', '2 ', '2\n', 'NaN', '10000000', 2])
    assert.deepEqual(estimate('2026-05-18', days, true), { kind: 'unavailable', reason: 'invalid-days' })
})
