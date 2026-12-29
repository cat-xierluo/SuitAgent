import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { client, cli } from './support.mjs'
import { spawnSync } from 'node:child_process'

// Fixed UTC examples below assert the literal timestamps. The Shanghai test
// separately covers offsets and a time zone change between import and review.
const hostZone = process.env.TZ
process.env.TZ = 'UTC'
test.after(() => {
  if (hostZone === undefined) delete process.env.TZ
  else process.env.TZ = hostZone
})

test('offline calendar exchange protects privacy, revisions, decisions and old messages', (t) => {
  const { req, home } = client(t)
  const entry = (requestId, kind = '咨询') => ({
    requestId,
    revision: 0,
    title: '虚构隐私标题',
    kind,
    matterId: '',
    branchId: '',
    start: '2027-01-05T09:00',
    end: '2027-01-05T10:00',
    notes: '秘密备注',
    remindAt: '2027-01-05T08:45',
  })
  const saved = req('calendar.save', entry('one'))
  const other = req('calendar.save', entry('two'))
  const path = join(home, 'selected.ics')
  req('calendar.exchange.export', {
    items: [{ id: saved.id, revision: saved.revision }],
    includeTitle: false,
    path,
  })
  const ics = readFileSync(path, 'utf8')
  assert.match(ics, /SUMMARY:忙碌/)
  for (const secret of [saved.id, saved.title, saved.notes, other.id, home]) assert.ok(!ics.includes(secret))
  assert.ok(ics.split('\r\n').every((line) => Buffer.byteLength(line) <= 75))
  assert.ok(!ics.replaceAll('\r\n', '').includes('\n'))
  req(
    'calendar.exchange.export',
    { items: [{ id: saved.id, revision: saved.revision }], includeTitle: false, path },
    undefined,
    true,
  )
  const update = ics
    .replace('SEQUENCE:0', 'SEQUENCE:1')
    .replace(/DTSTAMP:\d{8}T\d{6}Z/, 'DTSTAMP:20990101T000000Z')
    .replace('DTSTART:20270105T090000Z', 'DTSTART:20270107T140000Z')
    .replace('DTEND:20270105T100000Z', 'DTEND:20270107T150000Z')
  assert.notEqual(update, ics)
  const inbound = join(home, 'incoming.ics')
  writeFileSync(inbound, update)
  assert.equal(req('calendar.exchange.import', { path: inbound }).added, 1)
  assert.equal(req('calendar.exchange.import', { path: inbound }).duplicate, 1)
  assert.equal(req('app.snapshot').exchangePending, 1)
  let pending = req('calendar.exchange.list')
  assert.equal(pending.length, 1)
  assert.equal(pending[0].original.notes, '秘密备注')
  assert.equal(req('calendar.list').find((e) => e.id === saved.id).start, saved.start)
  req('calendar.exchange.decide', { id: pending[0].id, action: 'accept', confirm: false }, undefined, true)
  req('calendar.exchange.decide', { id: pending[0].id, action: 'accept', confirm: true })
  assert.equal(req('app.snapshot').exchangePending, 0)
  const moved = req('calendar.list').find((e) => e.id === saved.id)
  assert.equal(moved.start, '2027-01-07T14:00')
  assert.equal(moved.remindAt, '2027-01-07T13:45')
  req('calendar.exchange.decide', { id: pending[0].id, action: 'accept', confirm: true }, undefined, true)
  assert.equal(req('calendar.exchange.import', { path: inbound }).duplicate, 1)
  const newer = join(home, 'new.ics')
  req('calendar.exchange.export', {
    items: [{ id: moved.id, revision: moved.revision }],
    includeTitle: true,
    path: newer,
  })
  assert.match(readFileSync(newer, 'utf8'), /SUMMARY:虚构隐私标题/)
  assert.equal(req('calendar.exchange.import', { path: inbound }).duplicate, 1)
  assert.equal(req('calendar.exchange.list').length, 0)
  req('calendar.exchange.disconnect', { confirm: true })
  req('calendar.exchange.import', { path: newer }, undefined, true)
  assert.equal(req('calendar.list').find((e) => e.id === other.id).notes, '秘密备注')
})

test('calendar exchange rejects contradictory or repeated methods without importing anything', (t) => {
  const { req, home } = client(t)
  const saved = req('calendar.save', {
    requestId: 'method-create',
    revision: 0,
    title: '虚构预约',
    kind: '咨询',
    matterId: '',
    branchId: '',
    start: '2027-01-05T09:00',
    end: '2027-01-05T10:00',
    notes: '',
    remindAt: '',
  })
  const basePath = join(home, 'method-base.ics')
  req('calendar.exchange.export', {
    items: [{ id: saved.id, revision: saved.revision }],
    includeTitle: false,
    path: basePath,
  })
  const update = readFileSync(basePath, 'utf8')
    .replace('SEQUENCE:0', 'SEQUENCE:1')
    .replace('DTSTART:20270105T090000Z', 'DTSTART:20270106T090000Z')
    .replace('DTEND:20270105T100000Z', 'DTEND:20270106T100000Z')
  const input = join(home, 'method-incoming.ics')
  for (const methods of ['METHOD:CANCEL\r\nMETHOD:PUBLISH', 'METHOD:REQUEST\r\nMETHOD:REQUEST']) {
    writeFileSync(input, update.replace('BEGIN:VEVENT', methods + '\r\nBEGIN:VEVENT'))
    req('calendar.exchange.import', { path: input }, undefined, true)
    assert.equal(req('calendar.exchange.list').length, 0)
    assert.deepEqual(
      req('calendar.list').find((e) => e.id === saved.id),
      saved,
    )
  }
  writeFileSync(input, update.replace('BEGIN:VEVENT', 'METHOD:PUBLISH\r\nBEGIN:VEVENT'))
  assert.equal(req('calendar.exchange.import', { path: input }).added, 1)
})

test(
  'calendar exchange rejects FIFOs and symbolic links without blocking the writer',
  {
    skip: process.platform === 'win32',
  },
  (t) => {
    const { req, home } = client(t)
    const before = req('calendar.list')
    const fifo = join(home, 'blocked.ics')
    const mk = spawnSync('mkfifo', [fifo], { encoding: 'utf8' })
    assert.ifError(mk.error)
    assert.equal(mk.status, 0, mk.stderr)
    const env = { ...process.env, SUITAGENT_HOME: home }
    delete env.SUITAGENT_GRANT
    const blocked = spawnSync(cli, ['--demo', 'calendar.exchange.import', JSON.stringify({ path: fifo })], {
      env,
      encoding: 'utf8',
      timeout: 4000,
    })
    assert.ifError(blocked.error)
    assert.equal(blocked.status, 2, blocked.stderr)
    assert.equal(blocked.stdout, '')
    assert.match(JSON.parse(blocked.stderr).error, /普通日历文件/)
    const link = join(home, 'symbolic.ics')
    symlinkSync(fifo, link)
    req('calendar.exchange.import', { path: link }, undefined, true)
    assert.deepEqual(req('calendar.list'), before)
    assert.equal(req('calendar.exchange.list').length, 0)
  },
)

test('stale changes and unsupported calendar syntax do not alter events', (t) => {
  const { req, home } = client(t)
  const saved = req('calendar.save', {
    requestId: 'stale-create',
    revision: 0,
    title: '安排',
    kind: '咨询',
    matterId: '',
    branchId: '',
    start: '2027-01-05T09:00',
    end: '2027-01-05T10:00',
    notes: '',
    remindAt: '',
  })
  const path = join(home, 'base.ics')
  req('calendar.exchange.export', {
    items: [{ id: saved.id, revision: saved.revision }],
    includeTitle: false,
    path,
  })
  const base = readFileSync(path, 'utf8')
  const input = join(home, 'change.ics')
  const changed = base
    .replace('SEQUENCE:0', 'SEQUENCE:1')
    .replace('DTSTART:20270105T090000Z', 'DTSTART:20270106T090000Z')
    .replace('DTEND:20270105T100000Z', 'DTEND:20270106T100000Z')
  writeFileSync(input, changed.replace('END:VEVENT', 'RRULE:FREQ=DAILY\r\nEND:VEVENT'))
  req('calendar.exchange.import', { path: input }, undefined, true)
  writeFileSync(input, changed)
  req('calendar.exchange.import', { path: input })
  const pending = req('calendar.exchange.list')[0]
  req('calendar.save', { ...saved, title: '本人已修改', requestId: 'own-edit' })
  assert.equal(req('calendar.exchange.list')[0].stale, true)
  req('calendar.exchange.decide', { id: pending.id, action: 'accept', confirm: true }, undefined, true)
  req('calendar.exchange.decide', { id: pending.id, action: 'keep', confirm: true })
  assert.equal(req('calendar.list')[0].title, '本人已修改')
})

test('newer returns supersede old suggestions, and stable IDs reject unseen old versions', (t) => {
  const { req, home } = client(t)
  const base = req('calendar.save', {
    requestId: 'versions',
    revision: 0,
    title: '虚构预约',
    kind: '咨询',
    matterId: '',
    branchId: '',
    start: '2027-01-05T09:00',
    end: '2027-01-05T10:00',
    notes: '',
    remindAt: '',
  })
  const exportPath = join(home, 'version-a.ics')
  req('calendar.exchange.export', {
    items: [{ id: base.id, revision: base.revision }],
    includeTitle: false,
    path: exportPath,
  })
  const original = readFileSync(exportPath, 'utf8')
  const first = original
    .replace('SEQUENCE:0', 'SEQUENCE:1')
    .replace('DTSTART:20270105T090000Z', 'DTSTART:20270106T090000Z')
    .replace('DTEND:20270105T100000Z', 'DTEND:20270106T100000Z')
  const one = join(home, 'first.ics')
  writeFileSync(one, first)
  const conflict = join(home, 'same-uid-conflict.ics')
  const secondEvent = first
    .match(/BEGIN:VEVENT\r\n[\s\S]*?END:VEVENT\r\n/)[0]
    .replace('SEQUENCE:1', 'SEQUENCE:2')
  writeFileSync(conflict, first.replace('END:VCALENDAR', `${secondEvent}END:VCALENDAR`))
  req('calendar.exchange.import', { path: conflict }, undefined, true)
  assert.equal(req('calendar.exchange.list').length, 0)
  req('calendar.exchange.import', { path: one })
  const oldPending = req('calendar.exchange.list')[0].id
  const refused = join(home, 'must-not-replace.ics')
  assert.match(
    req(
      'calendar.exchange.export',
      { items: [{ id: base.id, revision: base.revision }], includeTitle: false, path: refused },
      undefined,
      true,
    ),
    /待核对/,
  )
  assert.equal(existsSync(refused), false)
  assert.equal(req('calendar.exchange.list')[0].id, oldPending)
  const back = join(home, 'back.ics')
  writeFileSync(back, original.replace('SEQUENCE:0', 'SEQUENCE:2'))
  req('calendar.exchange.import', { path: back })
  assert.equal(req('calendar.exchange.list').length, 0)
  req('calendar.exchange.decide', { id: oldPending, action: 'accept', confirm: true }, undefined, true)
  const secondExport = join(home, 'version-b.ics')
  req('calendar.exchange.export', {
    items: [{ id: base.id, revision: base.revision }],
    includeTitle: false,
    path: secondExport,
  })
  const newer = readFileSync(secondExport, 'utf8')
  assert.equal(original.match(/UID:(.*)/)[1], newer.match(/UID:(.*)/)[1])
  assert.notEqual(
    original.match(/X-SUITAGENT-GENERATION:(.*)/)[1],
    newer.match(/X-SUITAGENT-GENERATION:(.*)/)[1],
  )
  const unseen = join(home, 'old-unseen.ics')
  writeFileSync(
    unseen,
    original
      .replace('SEQUENCE:0', 'SEQUENCE:999')
      .replace('DTSTART:20270105T090000Z', 'DTSTART:20270108T090000Z')
      .replace('DTEND:20270105T100000Z', 'DTEND:20270108T100000Z'),
  )
  req('calendar.exchange.import', { path: unseen }, undefined, true)
  const missingGeneration = join(home, 'no-generation.ics')
  writeFileSync(missingGeneration, newer.replace(/X-SUITAGENT-GENERATION:[^\r]+\r\n/, ''))
  assert.match(req('calendar.exchange.import', { path: missingGeneration }, undefined, true), /代次/)
  assert.equal(req('calendar.exchange.import', { path: one }).duplicate, 1)
  req('calendar.exchange.disconnect', { confirm: true })
  assert.equal(req('calendar.exchange.import', { path: one }).duplicate, 1)
  req('calendar.exchange.import', { path: unseen }, undefined, true)
  assert.equal(req('calendar.list')[0].start, base.start)
})

test('UTC device return, alarms, non-UTC local conversion, all-day and cancellation', (t) => {
  const prev = process.env.TZ
  process.env.TZ = 'Asia/Shanghai'
  t.after(() => {
    if (prev === undefined) delete process.env.TZ
    else process.env.TZ = prev
  })
  const { req, home } = client(t)
  const entry = (requestId) => ({
    requestId,
    revision: 0,
    title: '虚构咨询',
    kind: '咨询',
    matterId: '',
    branchId: '',
    start: '2027-01-05T09:00',
    end: '2027-01-05T10:00',
    notes: '',
    remindAt: '2027-01-05T08:45',
  })
  const first = req('calendar.save', entry('tz-one'))
  const second = req('calendar.save', entry('tz-two'))
  const exportOne = (item, name) => {
    const path = join(home, name)
    req('calendar.exchange.export', {
      items: [{ id: item.id, revision: item.revision }],
      includeTitle: false,
      path,
    })
    return readFileSync(path, 'utf8')
  }
  const a = exportOne(first, 'one.ics')
  const b = exportOne(second, 'two.ics')
  assert.match(a, /DTSTART:20270105T010000Z/)
  const device = a
    .replace('SEQUENCE:0', 'SEQUENCE:1')
    .replace('DTSTART:20270105T010000Z', 'DTSTART:20270107T060000Z')
    .replace('DTEND:20270105T020000Z', 'DTEND:20270107T070000Z')
    .replace(
      'BEGIN:VEVENT',
      'X-APPLE-CALENDAR-COLOR:#123456\r\nBEGIN:VEVENT\r\nX-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC\r\nURL:https://example.invalid/no-fetch\r\nATTACH;VALUE=URI:file:///nonexistent/private\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT30M\r\nATTACH:https://example.invalid/no-fetch\r\nEND:VALARM',
    )
  const p = join(home, 'device.ics')
  writeFileSync(p, device)
  assert.equal(req('calendar.exchange.import', { path: p }).added, 1)
  const pending = req('calendar.exchange.list')[0]
  assert.equal(pending.proposed.start, '2027-01-07T14:00')
  process.env.TZ = 'UTC'
  assert.equal(req('calendar.exchange.import', { path: p }).duplicate, 1)
  req('calendar.exchange.decide', { id: pending.id, action: 'accept', confirm: true }, undefined, true)
  process.env.TZ = 'Asia/Shanghai'
  req('calendar.exchange.decide', { id: pending.id, action: 'accept', confirm: true })
  const moved = req('calendar.list').find((e) => e.id === first.id)
  assert.equal(moved.start, '2027-01-07T14:00')
  assert.equal(moved.remindAt, '2027-01-07T13:45')
  const allDay = b
    .replace('SEQUENCE:0', 'SEQUENCE:1')
    .replace('DTSTART:20270105T010000Z', 'DTSTART;VALUE=DATE:20270108')
    .replace('DTEND:20270105T020000Z', 'DTEND;VALUE=DATE:20270109')
  const d = join(home, 'all-day.ics')
  writeFileSync(d, allDay)
  req('calendar.exchange.import', { path: d })
  const day = req('calendar.exchange.list')[0]
  assert.equal(day.proposed.end, '2027-01-09T00:00')
  assert.equal(day.proposed.allDay, true)
  req('calendar.exchange.decide', { id: day.id, action: 'accept', confirm: true }, undefined, true)
  const cancel = b
    .replace('SEQUENCE:0', 'SEQUENCE:2')
    .replace(/DTSTART:[^\r]+\r\nDTEND:[^\r]+/, 'STATUS:CANCELLED')
  const c = join(home, 'cancel.ics')
  writeFileSync(c, cancel)
  req('calendar.exchange.import', { path: c })
  const cancelled = req('calendar.exchange.list')[0]
  assert.equal(cancelled.proposed.cancelled, true)
  req('calendar.exchange.decide', { id: day.id, action: 'keep', confirm: true }, undefined, true)
  req('calendar.exchange.decide', { id: cancelled.id, action: 'keep', confirm: true })
  assert.ok(req('calendar.list').some((e) => e.id === second.id && e.remindAt === second.remindAt))
  for (const invalid of [
    b.replace('DTSTART:', 'DTSTART;TZID=Asia/Shanghai:'),
    b.replace('BEGIN:VEVENT', 'BEGIN:VTIMEZONE\r\nTZID:Asia/Shanghai\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT'),
  ]) {
    const f = join(home, 'unsupported.ics')
    writeFileSync(f, invalid)
    const message = req('calendar.exchange.import', { path: f }, undefined, true)
    assert.match(message, /时区|VTIMEZONE/)
  }
})

test('independent pending events remain independent, and formal dates cannot be cancelled', (t) => {
  const { req, home } = client(t)
  const make = (requestId, kind) =>
    req('calendar.save', {
      requestId,
      revision: 0,
      title: kind,
      kind,
      matterId: '',
      branchId: '',
      start: '2027-01-05T09:00',
      end: '2027-01-05T10:00',
      notes: '',
      remindAt: '2027-01-05T08:45',
    })
  const appointment = make('ap', '咨询')
  const hearing = make('hearing', '庭审')
  const exported = join(home, 'two.ics')
  req('calendar.exchange.export', {
    items: [appointment, hearing].map(({ id, revision }) => ({ id, revision })),
    includeTitle: false,
    path: exported,
  })
  const original = readFileSync(exported, 'utf8')
  const cancelled = original
    .replaceAll('SEQUENCE:0', 'SEQUENCE:1')
    .replaceAll(/DTSTART:[^\r]+\r\nDTEND:[^\r]+/g, 'STATUS:CANCELLED')
  const returned = join(home, 'two-cancel.ics')
  writeFileSync(returned, cancelled)
  assert.equal(req('calendar.exchange.import', { path: returned }).added, 2)
  const pending = req('calendar.exchange.list')
  assert.equal(pending.length, 2)
  const formal = pending.find((p) => p.original.id === hearing.id)
  const normal = pending.find((p) => p.original.id === appointment.id)
  assert.equal(formal.protected, true)
  req('calendar.exchange.decide', { id: formal.id, action: 'accept', confirm: true }, undefined, true)
  req('calendar.exchange.decide', { id: normal.id, action: 'accept', confirm: true })
  assert.equal(req('calendar.exchange.list').length, 1)
  assert.deepEqual(
    req('calendar.list').map((e) => [e.id, e.remindAt]),
    [[hearing.id, hearing.remindAt]],
  )
})

test('delegated access is denied and concurrent decisions resolve once', async (t) => {
  const { req, parallel, home } = client(t)
  const [matter] = req('matter.list')
  const grant = req('grant.create', { id: matter.id, label: '虚构协作', scope: 'record', hours: 1 })
  for (const op of [
    'calendar.exchange.list',
    'calendar.exchange.import',
    'calendar.exchange.export',
    'calendar.exchange.decide',
    'calendar.exchange.disconnect',
  ]) {
    req(op, {}, grant.token, true)
  }
  req('grant.revoke', { grantId: grant.grantId })
  req('calendar.exchange.list', {}, grant.token, true)
  const saved = req('calendar.save', {
    requestId: 'race-create',
    revision: 0,
    title: '虚构',
    kind: '咨询',
    matterId: '',
    branchId: '',
    start: '2027-01-05T09:00',
    end: '2027-01-05T10:00',
    notes: '',
    remindAt: '',
  })
  const path = join(home, 'race-out.ics')
  req('calendar.exchange.export', {
    items: [{ id: saved.id, revision: saved.revision }],
    includeTitle: false,
    path,
  })
  const input = join(home, 'race-in.ics')
  writeFileSync(
    input,
    readFileSync(path, 'utf8')
      .replace('SEQUENCE:0', 'SEQUENCE:1')
      .replace('DTSTART:20270105T090000Z', 'DTSTART:20270106T090000Z')
      .replace('DTEND:20270105T100000Z', 'DTEND:20270106T100000Z'),
  )
  req('calendar.exchange.import', { path: input })
  const id = req('calendar.exchange.list')[0].id
  const outcomes = await Promise.allSettled([
    parallel('calendar.exchange.decide', { id, action: 'accept', confirm: true }),
    parallel('calendar.exchange.decide', { id, action: 'keep', confirm: true }),
  ])
  assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1)
  assert.equal(req('calendar.exchange.list').length, 0)
  assert.equal(req('calendar.list').filter((entry) => entry.id === saved.id).length, 1)
})
