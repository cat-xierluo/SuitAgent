import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

// The desktop bundler resolves the model's directory import. Use that same module under Node.
const model = new URL('../desktop/src/model.ts', import.meta.url).href
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === model && specifier === './i18n')
      return nextResolve(new URL('../desktop/src/i18n/index.ts', import.meta.url).href, context)
    return nextResolve(specifier, context)
  },
})
const { projectPetPlan } = await import('../desktop/src/features/pet/plan.ts')
hook.deregister()

const now = new Date(2026, 11, 29, 15, 0)
const branch = (id, values = {}) => ({
  id,
  name: 'Synthetic proceeding ' + id,
  owner: 'me',
  done: false,
  blocker: '',
  next: 'next',
  stage: '',
  due: '',
  reviewAt: '',
  ...values,
})
const matter = (id, branches, values = {}) => ({
  id,
  status: 'active',
  name: 'Synthetic matter ' + id,
  path: '/unshared/synthetic',
  client: 'Synthetic client',
  writable: true,
  revision: 1,
  branches,
  records: [],
  ...values,
})
const event = (id, start, end, values = {}) => ({
  id,
  title: 'Synthetic event ' + id,
  start,
  end,
  matterId: '',
  branchId: '',
  notes: 'private event notes',
  ...values,
})
const task = (taskId, id, branchId, status) => ({
  taskId,
  id,
  branchId,
  status,
  roleName: 'reviewer',
  prompt: 'private prompt',
})
const snapshot = () => ({
  workspace: '/synthetic-fixture',
  demo: true,
  matters: [
    matter('a', [
      branch('first', { due: '2026-12-29', reviewAt: '2027-01-04' }),
      branch('appeal', { due: '2026-12-28', reviewAt: '2026-12-29T09:00' }),
      branch('done', { done: true, due: '2026-12-29' }),
    ]),
    matter('archived', [branch('a', { due: '2026-12-29' })], { status: 'archived' }),
  ],
  events: [
    event('overnight', '2026-12-28T18:00', '2026-12-29T00:05'),
    event('ends-midnight', '2026-12-28T18:00', '2026-12-29T00:00'),
    event('next-week-limit', '2027-01-05T00:00', '2027-01-05T01:00'),
    event('ongoing', '2027-01-04T23:30', '2027-01-05T01:00'),
    event('actual-appointment', '2026-12-29T09:00', '2026-12-29T10:00', {
      matterId: 'archived',
      branchId: 'a',
    }),
  ],
  attention: [{ id: 'a', branchId: 'first', decision: 'private decision', days: null }],
  agentInbox: [
    task('r', 'a', 'first', 'review'),
    task('q', 'a', 'appeal', 'queued'),
    task('t', 'a', 'first', 'returned'),
    task('d', 'a', 'done', 'review'),
    task('older', 'archived', 'a', 'queued'),
    task('adopted', 'a', 'first', 'adopted'),
  ],
})
const project = (s = snapshot(), options = {}) =>
  projectPetPlan({
    snapshot: s,
    workspace: s.workspace,
    demo: true,
    now,
    fetchedAt: now.getTime(),
    maxAgeMs: 20000,
    ...options,
  })

test('current local day and seven-day range preserve half-open event intersections and separate deadlines', () => {
  const result = project(snapshot(), { expanded: true })
  assert.deepEqual(result.today.counts, { event: 2, due: 1, review: 1 })
  assert.deepEqual(result.week.counts, { event: 3, due: 1, review: 2 })
  assert.deepEqual(
    result.today.rows.filter((r) => r.kind === 'event').map((r) => r.eventId),
    ['overnight', 'actual-appointment'],
  )
  assert.deepEqual(
    result.today.rows.filter((r) => r.kind !== 'event').map((r) => [r.kind, r.matterId, r.branchId]),
    [
      ['due', 'a', 'first'],
      ['review', 'a', 'appeal'],
    ],
  )
  assert.deepEqual(
    result.attention.rows.map((r) => r.branchId),
    ['appeal', 'first'],
  )
  assert.ok(result.attention.rows[1].reasons.includes('待我决定'))
  assert.deepEqual(result.tasks.counts, { queued: 1, review: 1, returned: 1 })
  assert.deepEqual(
    result.tasks.rows.map((r) => [r.taskId, r.branchId]),
    [
      ['r', 'first'],
      ['q', 'appeal'],
      ['t', 'first'],
    ],
  )
})

test('collapsed badges contain no case names, paths, titles, notes, prompts or identifiers; expansion is bounded', () => {
  const s = snapshot()
  s.events = Array.from({ length: 25 }, (_, i) =>
    event('fixture-' + i, '2026-12-29T09:00', '2026-12-29T10:00'),
  )
  const collapsed = project(s)
  for (const key of ['today', 'week', 'attention', 'tasks']) {
    assert.equal(Object.hasOwn(collapsed[key], 'rows'), false)
  }
  assert.doesNotMatch(JSON.stringify(collapsed), /Synthetic|private|fixture|matterId|branchId|taskId|eventId/)
  const expanded = project(s, { expanded: true })
  assert.equal(expanded.today.counts.event, 25)
  assert.equal(expanded.today.rows.length, 20)
  assert.equal(expanded.today.truncated, true)
  assert.doesNotMatch(
    JSON.stringify(expanded),
    /private prompt|private event notes|private decision|\/unshared/,
  )
})

test('stale, failed, future, wrong workspace or wrong mode cannot carry forward details', () => {
  for (const opts of [
    { fetchedAt: now.getTime() - 20001 },
    { refreshFailed: true },
    { demo: false },
    { workspace: '/other-fixture' },
    { fetchedAt: now.getTime() + 1 },
    { fetchedAt: Number.NaN },
  ]) {
    const result = project(snapshot(), { expanded: true, ...opts })
    assert.notEqual(result.status, 'fresh')
    for (const key of ['today', 'week', 'attention', 'tasks'])
      assert.deepEqual(result[key], { status: 'unavailable', counts: null })
  }
})

test('source error and missing section mark counts unknown, not zero; known partial rows remain identifiable', () => {
  const s = snapshot()
  s.calendarError = 'error'
  s.agentProblem = true
  s.attentionProblem = true
  const result = project(s, { expanded: true })
  for (const key of ['today', 'week', 'attention', 'tasks']) {
    assert.equal(result[key].status, 'partial')
    assert.equal(result[key].counts, null)
    assert.ok(result[key].rows.length)
  }
  delete s.agentInbox
  const missing = project(s)
  assert.equal(missing.tasks.status, 'partial')
  assert.equal(missing.tasks.counts, null)
})

test('invalid dates and unresolved matter/branch are partial; confirmed empty entries are zero', () => {
  const s = snapshot()
  s.matters[0].branches[0].due = '2026-02-30'
  s.events.push(event('invalid', '2026-12-29T25:00', '2026-12-29T26:00'))
  s.agentInbox.push(task('unresolved', 'a', 'missing', 'review'))
  const r = project(s, { expanded: true })
  assert.equal(r.today.status, 'partial')
  assert.equal(r.attention.status, 'partial')
  assert.equal(r.tasks.status, 'partial')
  assert.ok(!r.today.rows.some((row) => row.eventId === 'invalid'))
  assert.ok(!r.tasks.rows.some((row) => row.taskId === 'unresolved'))
  const e = project({ ...s, matters: [], events: [], agentInbox: [], attention: [] })
  assert.deepEqual(e.today.counts, { event: 0, due: 0, review: 0 })
  assert.equal(e.attention.counts, 0)
  assert.deepEqual(e.tasks.counts, { queued: 0, review: 0, returned: 0 })
})

test('projection leaves snapshot and input date unchanged; expanded rows do not alias reasons', () => {
  const s = snapshot()
  const before = JSON.stringify(s)
  const timestamp = now.getTime()
  const r = project(s, { expanded: true })
  r.attention.rows[0].reasons.push('edited')
  assert.equal(JSON.stringify(s), before)
  assert.equal(now.getTime(), timestamp)
  assert.ok(!project(s, { expanded: true }).attention.rows[0].reasons.includes('edited'))
})

test('local seven-day window uses calendar dates across clock changes, not 168 elapsed hours', () => {
  const spring = new Date(2027, 2, 12, 23, 59)
  const s = snapshot()
  s.matters = []
  s.agentInbox = []
  s.events = [
    event('last-day', '2027-03-18T23:45', '2027-03-19T00:15'),
    event('excluded-day', '2027-03-19T00:00', '2027-03-19T01:00'),
  ]
  const r = project(s, { now: spring, fetchedAt: spring.getTime(), expanded: true })
  assert.deepEqual(
    r.week.rows.map((x) => x.eventId),
    ['last-day'],
  )
})
