import test from 'node:test'
import assert from 'node:assert/strict'
import { previewDeadline, remainingPreview } from '../desktop/src/features/connections/previewDeadline.ts'

const now = 1_800_000_000_000,
  mono = 200
test('kernel preview expiration is bounded by wall and monotonic clock', () => {
  const deadline = previewDeadline(now / 1000 + 600, now, mono)
  assert.equal(remainingPreview(deadline, now, mono), 600_000)
  assert.equal(remainingPreview(deadline, now + 600_000, mono + 600_000), 0)
  assert.equal(remainingPreview(deadline, now - 5000, mono + 600_000), 0)
  assert.equal(remainingPreview(deadline, now + 601_000, mono + 1), -1000)
  const late = previewDeadline(now / 1000 + 60, now, mono)
  assert.equal(remainingPreview(late, now, mono), 60_000)
  const long = previewDeadline(now / 1000 + 3600, now, mono)
  assert.equal(remainingPreview(long, now, mono), 600_000)
  assert.equal(remainingPreview(previewDeadline(now / 1000, now, mono), now, mono), 0)
})
test('an observed expired preview cannot revive when the wall clock is corrected', () => {
  const first = previewDeadline(now / 1000 + 600, now, mono)
  assert.equal(remainingPreview(first, now + 601_000, mono + 10), -1000)
  assert.equal(remainingPreview(first, now + 100, mono + 20), 0)
  const fresh = previewDeadline(now / 1000 + 600, now + 100, mono + 20)
  assert.equal(remainingPreview(fresh, now + 100, mono + 20), 599_900)
})
test('missing, malformed and outside usable Date range deadlines fail closed', () => {
  for (const v of [
    undefined,
    null,
    '1800000600',
    0,
    -5,
    1.5,
    NaN,
    Infinity,
    8640000000001,
    Number.MAX_SAFE_INTEGER,
  ])
    assert.equal(previewDeadline(v, now, mono), undefined)
})
