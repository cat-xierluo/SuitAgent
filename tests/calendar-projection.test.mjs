import test from 'node:test'
import assert from 'node:assert/strict'
import { dashboardDates } from '../desktop/src/features/calendar/projection.ts'
test('首页保留案内正式期限、跨日安排和回看，按日历的半开区间去掉已结束事项', () => {
  const b = { id: 'trial', name: '一审', due: '2026-12-29', reviewAt: '2026-12-28T10:00' }
  const m = { id: 'A', branches: [b, { ...b, id: 'ended', done: true }] }
  const overnight = { kind: '庭审', title: '跨日', start: '2026-12-26T21:00', end: '2026-12-27T00:15' }
  const rows = dashboardDates(
    [m, { ...m, id: 'B', status: 'archived' }],
    [
      overnight,
      { ...overnight, end: '2026-12-27T00:00' },
      { kind: '咨询', start: '2027-01-03T00:00', end: '2027-01-03T00:30' },
    ],
    '2026-12-27',
    '2027-01-03',
  )
  assert.deepEqual(
    rows.week.map((r) => r.kind),
    ['庭审', '内部回看', '正式期限'],
  )
  assert.deepEqual(
    rows.deadlines.map((r) => r.kind),
    ['庭审', '正式期限'],
  )
  assert.deepEqual([rows.deadlines[1].matterId, rows.deadlines[1].branchId], ['A', 'trial'])
})
