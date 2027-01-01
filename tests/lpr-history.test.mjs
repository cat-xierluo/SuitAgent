import test from 'node:test'
import assert from 'node:assert/strict'
import { lprSource, publishedLprHistory } from '../desktop/src/features/legal-toolbox/lpr-history.ts'
import {
  isCompleteLprHistory,
  latestPublishedLpr,
  publishedLprAt,
  publishedLprPeriods,
} from '../desktop/src/features/legal-toolbox/lpr.ts'

const rate = (date, tenor) => {
  const result = publishedLprAt(date, tenor)
  assert.equal(result.kind, 'available')
  return result.quote.ratePercent
}
const unavailable = (reason) => ({ kind: 'unavailable', reason })

test('official post-reform monthly snapshot: 89 records, exact rates, immutable rows', () => {
  assert.equal(publishedLprHistory.length, 89)
  assert.equal(isCompleteLprHistory(publishedLprHistory), true)
  assert.deepEqual(publishedLprHistory[0], ['2019-08-20', '4.25', '4.85'])
  assert.deepEqual(publishedLprHistory.at(-1), ['2026-12-21', '3.00', '3.50'])
  assert.equal(lprSource.coverageEnd, '2026-12-31')
  assert.ok(Object.isFrozen(publishedLprHistory))
  assert.ok(publishedLprHistory.every(Object.isFrozen))
  assert.match(lprSource.history, /^https:\/\/www\.chinamoney\.com\.cn\//)
})

test('latest publication presents both exact snapshot tenors, not a current date lookup', () => {
  assert.deepEqual(latestPublishedLpr(), {
    kind: 'available',
    publishedOn: '2026-12-21',
    oneYearPercent: '3.00',
    fiveYearsPlusPercent: '3.50',
  })
  assert.deepEqual(publishedLprAt('2027-01-02', '1Y'), unavailable('out-of-coverage'))
  assert.deepEqual(publishedLprPeriods('2026-12-31', '2027-01-02', '5Y+'), unavailable('out-of-coverage'))
  // Derive the card from the validated final row, not from hard-coded UI rates.
  const updated = publishedLprHistory.map((row, i) =>
    i === publishedLprHistory.length - 1 ? [row[0], '3.10', '3.60'] : row,
  )
  assert.deepEqual(latestPublishedLpr(updated), {
    kind: 'available',
    publishedOn: '2026-12-21',
    oneYearPercent: '3.10',
    fiveYearsPlusPercent: '3.60',
  })
})

test('date-only reference uses actual publication dates, including shifts, and exact tenor rates', () => {
  assert.equal(rate('2019-09-19', '1Y'), '4.25')
  assert.equal(rate('2019-09-20', '1Y'), '4.20')
  assert.equal(rate('2024-02-19', '5Y+'), '4.20')
  assert.equal(rate('2024-02-20', '5Y+'), '3.95')
  assert.equal(rate('2026-02-23', '1Y'), '3.00')
  assert.equal(publishedLprAt('2026-02-23', '1Y').quote.publishedOn, '2026-01-20')
  assert.equal(publishedLprAt('2026-02-24', '1Y').samePublicationDate, true)
  assert.equal(publishedLprAt('2026-09-20', '1Y').quote.publishedOn, '2026-09-20')
  assert.deepEqual(publishedLprAt('2026-12-20', '5Y+'), {
    kind: 'available',
    quote: { tenor: '5Y+', publishedOn: '2026-11-20', ratePercent: '3.50' },
    samePublicationDate: false,
  })
  assert.equal(publishedLprAt('2026-12-21', '5Y+').samePublicationDate, true)
  assert.equal(publishedLprAt('2026-12-31', '1Y').quote.publishedOn, '2026-12-21')
  assert.equal(rate('2024-02-29', '1Y'), '3.45')
})

test('invalid civil dates, ambiguity in tenor, and historical/future coverage fail closed', () => {
  for (const date of [
    '2026-02-29',
    '2026-04-31',
    '2026-1-20',
    '2026-01-20T00:00:00Z',
    '2026-00-01',
    '0000-01-01',
  ])
    assert.deepEqual(publishedLprAt(date, '1Y'), unavailable('invalid-date'))
  for (const date of ['2019-08-19', '2019-01-01', '2027-01-01'])
    assert.deepEqual(publishedLprAt(date, '1Y'), unavailable('out-of-coverage'))
  assert.deepEqual(publishedLprAt('2026-12-21', '5Y'), unavailable('invalid-tenor'))
})

test('any absent, sparse, duplicate, reordered, out-of-month or malformed row invalidates all lookup', () => {
  const rows = [...publishedLprHistory]
  const candidates = [
    rows.slice(1),
    rows.slice(0, -1),
    rows.filter((_, i) => i !== 12),
    rows.map((r, i) => (i === 12 ? rows[11] : r)),
    rows.map((r, i) => (i === 12 ? ['2020-08-31', '3.850', '4.65'] : r)),
    rows.map((r, i) => (i === 12 ? ['2020-08-32', '3.85', '4.65'] : r)),
    rows.map((r, i) => (i === 12 ? ['2020-09-20', '3.85', '4.65'] : r)),
    rows.map((r, i) => (i === 12 ? [r[0], '3.9', '4.65'] : r)),
    rows.map((r, i) => (i === 12 ? [r[0], 'NaN', '4.65'] : r)),
    rows.map((r, i) => (i === 12 ? [r[0], '3.85', '---'] : r)),
    rows.map((r, i) => (i === 12 ? [r[0], 3.85, '4.65'] : r)),
    rows.map((r, i) => (i === 12 ? [r[0], '3.85', '4.65', 'extra'] : r)),
    [rows[1], rows[0], ...rows.slice(2)],
  ]
  const sparse = [...rows]
  delete sparse[12]
  for (const damaged of [...candidates, sparse]) {
    assert.equal(isCompleteLprHistory(damaged), false)
    assert.deepEqual(latestPublishedLpr(damaged), unavailable('history-incomplete'))
    assert.deepEqual(publishedLprAt('2026-12-31', '1Y', damaged), unavailable('history-incomplete'))
    assert.deepEqual(
      publishedLprPeriods('2019-08-20', '2019-08-21', '5Y+', damaged),
      unavailable('history-incomplete'),
    )
  }
})

test('periods split at exact publication dates even when rates do not change', () => {
  assert.deepEqual(publishedLprPeriods('2026-11-19', '2026-12-23', '5Y+'), {
    kind: 'available',
    segments: [
      {
        tenor: '5Y+',
        publishedOn: '2026-10-20',
        ratePercent: '3.50',
        startInclusive: '2026-11-19',
        endExclusive: '2026-11-20',
      },
      {
        tenor: '5Y+',
        publishedOn: '2026-11-20',
        ratePercent: '3.50',
        startInclusive: '2026-11-20',
        endExclusive: '2026-12-21',
      },
      {
        tenor: '5Y+',
        publishedOn: '2026-12-21',
        ratePercent: '3.50',
        startInclusive: '2026-12-21',
        endExclusive: '2026-12-23',
      },
    ],
  })
  const result = publishedLprPeriods('2019-08-20', '2027-01-01', '1Y')
  assert.equal(result.kind, 'available')
  assert.equal(result.segments.length, 89)
  for (let i = 0; i < result.segments.length; i++) {
    const s = result.segments[i]
    assert.equal(s.publishedOn, s.startInclusive)
    assert.equal(s.endExclusive, result.segments[i + 1]?.startInclusive ?? '2027-01-01')
    assert.equal(s.ratePercent, publishedLprHistory[i][1])
  }
})

test('one-day range, exclusive end and all-or-nothing coverage', () => {
  const result = publishedLprPeriods('2026-12-31', '2027-01-01', '1Y')
  assert.equal(result.kind, 'available')
  assert.equal(result.segments.length, 1)
  assert.equal(result.segments[0].endExclusive, '2027-01-01')
  for (const [start, end] of [
    ['2019-08-19', '2019-08-21'],
    ['2026-12-31', '2027-01-02'],
  ])
    assert.deepEqual(publishedLprPeriods(start, end, '1Y'), unavailable('out-of-coverage'))
  assert.deepEqual(publishedLprPeriods('2026-12-31', '2026-12-31', '1Y'), unavailable('invalid-range'))
  assert.deepEqual(publishedLprPeriods('2026-12-31', '2026-12-30', '1Y'), unavailable('invalid-range'))
  assert.deepEqual(publishedLprPeriods('2026-12-31', '2027-02-29', '1Y'), unavailable('invalid-date'))
  assert.deepEqual(publishedLprPeriods('2026-12-31', '2027-01-01', '5Y'), unavailable('invalid-tenor'))
})

test('every covered civil day maps to the publication interval of both official decimal rates', () => {
  const day = 86400000
  for (let i = 0; i < publishedLprHistory.length; i++) {
    const [publication, one, five] = publishedLprHistory[i]
    const first = Date.parse(`${publication}T00:00:00Z`)
    const last = Date.parse(`${publishedLprHistory[i + 1]?.[0] ?? '2027-01-01'}T00:00:00Z`)
    for (let t = first; t < last; t += day) {
      const date = new Date(t).toISOString().slice(0, 10)
      for (const [tenor, expected] of [
        ['1Y', one],
        ['5Y+', five],
      ]) {
        assert.deepEqual(publishedLprAt(date, tenor), {
          kind: 'available',
          quote: { tenor, publishedOn: publication, ratePercent: expected },
          samePublicationDate: t === first,
        })
      }
    }
  }
})
