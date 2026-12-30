import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  readlinkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { client, cli } from './support.mjs'

function setup(t) {
  const c = client(t, false)
  const { req } = c
  const make = (requestId, client) => {
    const baseDir = join(c.home, requestId)
    mkdirSync(baseDir)
    return req('matter.create', {
      requestId,
      name: '相同虚构名称',
      client,
      kind: '诉讼',
      branchName: '一审',
      baseDir,
    })
  }
  const a = make('case-a', '虚构甲')
  const b = make('case-b', '虚构乙')
  const branch = req('branch.add', { id: a.id, revision: a.revision, requestId: 'preserve', name: '保全' })
  const text = '虚构通知：2030年01月05日上午09:30开庭。'
  const path = 'synthetic-notice.txt'
  writeFileSync(join(a.path, path), text)
  const source = { kind: 'file', path, version: req('file.excerpt', { id: a.id, path }).version, quote: text }
  return {
    ...c,
    a: branch,
    b,
    source,
    text,
    path,
    input: {
      id: a.id,
      branchId: branch.branches[0].id,
      title: '虚构庭审',
      start: '2030-01-05T09:00',
      end: null,
      source,
    },
  }
}
function db(c) {
  return join(c.home, 'personal', 'calendar-proposals.sqlite')
}
function stage(req, input, requestId = 'stage') {
  const preview = req('calendar.proposal.preview', input)
  const p = { ...input, requestId, stamp: preview.stamp, confirm: true }
  return { preview, p, row: req('calendar.proposal.stage', p) }
}

test('预览只读、候选跨进程保存修订撤回、请求幂等、同名另一案与保全不动', (t) => {
  const c = setup(t)
  const { req, a, b, input } = c
  const formalBefore = req('calendar.list')
  const ledgerBefore = readFileSync(join(a.path, '案卷台账.json'))
  assert.ok(!existsSync(db(c)))
  const preview = req('calendar.proposal.preview', input)
  assert.ok(!existsSync(db(c)))
  assert.deepEqual(preview.missing, ['end'])
  assert.equal(preview.start, '2030-01-05T09:00')
  assert.equal(preview.end, null)
  assert.equal(preview.formalOriginal, null)
  assert.equal(preview.source.quote, c.text)
  assert.equal(req('calendar.proposal.list', { id: a.id }).pending, 0)
  req(
    'calendar.proposal.stage',
    { ...input, stamp: preview.stamp, requestId: 'not-confirmed', confirm: false },
    undefined,
    true,
  )
  assert.ok(!existsSync(db(c)))
  const { p, row } = stage(req, input)
  assert.equal(row.status, 'pending')
  assert.equal(row.revision, 1)
  assert.deepEqual(req('calendar.proposal.stage', p), row)
  req('calendar.proposal.stage', { ...p, title: '另一个意图' }, undefined, true)
  const list = req('calendar.proposal.list', { id: a.id })
  assert.equal(list.pending, 1)
  assert.equal(list.items[0].proposalId, row.proposalId)
  assert.equal(list.items[0].sourceStatus, 'unchanged')
  assert.equal(req('calendar.proposal.list', { id: b.id }).pending, 0)
  req('calendar.proposal.get', { id: b.id, proposalId: row.proposalId }, undefined, true)
  const proposed = { ...input, proposalId: row.proposalId, revision: 1, start: '2030-01-05T09:30' }
  const fix = req('calendar.proposal.preview', proposed)
  assert.equal(fix.priorProposal.start, '2030-01-05T09:00')
  assert.equal(fix.start, '2030-01-05T09:30')
  const revision = { ...proposed, stamp: fix.stamp, requestId: 'revise', confirm: true }
  const corrected = req('calendar.proposal.revise', revision)
  assert.equal(corrected.proposalId, row.proposalId)
  assert.equal(corrected.revision, 2)
  assert.deepEqual(req('calendar.proposal.revise', revision), corrected)
  assert.equal(
    req('calendar.proposal.get', { id: a.id, proposalId: row.proposalId }).preview.start,
    '2030-01-05T09:30',
  )
  req('calendar.proposal.revise', { ...revision, requestId: 'new-stale' }, undefined, true)
  req('calendar.proposal.preview', { ...proposed, branchId: a.branches[1].id, revision: 2 }, undefined, true)
  assert.equal(req('calendar.proposal.list', { id: a.id }).pending, 1)
  const withdraw = { id: a.id, proposalId: row.proposalId, revision: 2, requestId: 'withdraw', confirm: true }
  req('calendar.proposal.withdraw', { ...withdraw, id: b.id }, undefined, true)
  const withdrawn = req('calendar.proposal.withdraw', withdraw)
  assert.equal(withdrawn.revision, 3)
  assert.equal(withdrawn.status, 'withdrawn')
  assert.deepEqual(req('calendar.proposal.withdraw', withdraw), withdrawn)
  assert.equal(req('calendar.proposal.list', { id: a.id }).pending, 0)
  assert.equal(req('calendar.proposal.get', { id: a.id, proposalId: row.proposalId }).status, 'withdrawn')
  assert.deepEqual(req('matter.get', { id: a.id }), a)
  assert.deepEqual(req('matter.get', { id: b.id }), b)
  assert.deepEqual(req('calendar.list'), formalBefore)
  assert.deepEqual(readFileSync(join(a.path, '案卷台账.json')), ledgerBefore)
  assert.ok(!existsSync(join(c.home, 'personal', 'reminder-plan.sqlite')))
})

test('等长替换源、伪造引文、旧预览、跨案操作及受托身份拒绝，正式旧值绑定', (t) => {
  const c = setup(t)
  const { req, a, b, input } = c
  const event = {
    revision: 0,
    branchId: input.branchId,
    title: '原有虚构庭期',
    kind: '庭审',
    start: '2030-01-05T08:00',
    end: '2030-01-05T09:00',
  }
  const withEvent = req('matter.event.save', {
    id: a.id,
    revision: a.revision,
    requestId: 'formal-in-fixture',
    event,
  })
  const target = { ...input, eventId: withEvent.events[0].id }
  const first = req('calendar.proposal.preview', target)
  assert.deepEqual(first.formalOriginal, withEvent.events[0])
  const changed = c.text.replace('09:30', '10:30')
  assert.equal(Buffer.byteLength(changed), Buffer.byteLength(c.text))
  writeFileSync(join(a.path, c.path), changed)
  req(
    'calendar.proposal.stage',
    { ...target, stamp: first.stamp, requestId: 'old-source', confirm: true },
    undefined,
    true,
  )
  assert.equal(req('calendar.proposal.list', { id: a.id }).pending, 0)
  const source = {
    ...c.source,
    version: 'sha256:' + createHash('sha256').update(changed).digest('hex'),
    quote: changed,
  }
  req('calendar.proposal.preview', { ...target, source: { ...source, quote: '伪造引文' } }, undefined, true)
  req(
    'calendar.proposal.preview',
    { ...target, id: b.id, branchId: b.branches[0].id, source },
    undefined,
    true,
  )
  const next = { ...target, source, start: '2030-01-05T10:30' }
  const second = req('calendar.proposal.preview', next)
  req(
    'calendar.proposal.stage',
    { ...next, stamp: first.stamp, requestId: 'old-preview', confirm: true },
    undefined,
    true,
  )
  const changedLedger = req('matter.event.save', {
    id: a.id,
    revision: withEvent.revision,
    requestId: 'new-formal-in-fixture',
    event: { ...withEvent.events[0], start: '2030-01-05T07:30' },
  })
  req(
    'calendar.proposal.stage',
    { ...next, stamp: second.stamp, requestId: 'changed-formal', confirm: true },
    undefined,
    true,
  )
  const { row } = stage(req, next, 'fresh')
  const grant = req('grant.create', { id: a.id, label: '虚构授予', scope: 'record', hours: 1 })
  req('calendar.proposal.list', { id: a.id }, grant.token, true)
  req('calendar.proposal.preview', next, grant.token, true)
  req('calendar.proposal.get', { id: a.id, proposalId: row.proposalId }, grant.token, true)
  writeFileSync(join(a.path, c.path), c.text)
  assert.equal(
    req('calendar.proposal.get', { id: a.id, proposalId: row.proposalId }).sourceStatus,
    'unverified',
  )
  assert.equal(req('calendar.proposal.list', { id: a.id }).pending, 1)
  assert.deepEqual(req('matter.get', { id: a.id }), changedLedger)
  assert.equal(req('calendar.list').length, 1)
})

test('人工资料缺项保留、半日期拒绝、正式日期变化显示待核、符号链接库不覆盖外部', (t) => {
  const c = setup(t)
  const { req, a, input } = c
  const manual = {
    ...input,
    source: { kind: 'manual', note: '虚构手录：通知未写月份和结束时刻，须人工核对' },
    start: null,
    end: null,
  }
  req('calendar.proposal.preview', { ...manual, start: '09:30' }, undefined, true)
  req('calendar.proposal.preview', { ...manual, start: '2030-02-30T10:00' }, undefined, true)
  req(
    'calendar.proposal.preview',
    { ...manual, start: '2030-05-01T10:00', end: '2030-05-01T09:00' },
    undefined,
    true,
  )
  const { row } = stage(req, manual)
  assert.deepEqual(row.preview.missing, ['start', 'end'])
  assert.equal(row.preview.start, null)
  assert.equal(row.preview.end, null)
  assert.equal(req('calendar.proposal.list', { id: a.id }).items[0].sourceStatus, 'manual')
  req('matter.update', {
    id: a.id,
    revision: a.revision,
    status: 'archived',
    requestId: 'archive-only-fixture',
  })
  assert.equal(req('calendar.proposal.get', { id: a.id, proposalId: row.proposalId }).readonly, true)
  req('calendar.proposal.preview', { ...manual, proposalId: row.proposalId, revision: 1 }, undefined, true)
  const other = setup(t)
  const external = join(other.home, 'synthetic-elsewhere.txt')
  writeFileSync(external, '保存原件')
  if (process.platform !== 'win32') {
    symlinkSync(external, db(other))
    const p = other.req('calendar.proposal.preview', other.input)
    other.req(
      'calendar.proposal.stage',
      { ...other.input, requestId: 'symlink', stamp: p.stamp, confirm: true },
      undefined,
      true,
    )
    assert.equal(readFileSync(external, 'utf8'), '保存原件')
  }
})

test('两个 CLI 进程重放同一请求只存一次，并发修改只允许一条当前修订', async (t) => {
  const c = setup(t)
  const { req, parallel, input, a } = c
  const preview = req('calendar.proposal.preview', input)
  const p = { ...input, stamp: preview.stamp, requestId: 'parallel-stage', confirm: true }
  const [first, second] = await Promise.all([
    parallel('calendar.proposal.stage', p),
    parallel('calendar.proposal.stage', p),
  ])
  assert.deepEqual(first, second)
  assert.equal(req('calendar.proposal.list', { id: a.id }).pending, 1)
  const proposals = ['2030-01-05T09:15', '2030-01-05T09:30'].map((start, i) => {
    const next = { ...input, proposalId: first.proposalId, revision: 1, start }
    const preview = req('calendar.proposal.preview', next)
    return { ...next, stamp: preview.stamp, requestId: 'parallel-revise-' + i, confirm: true }
  })
  const results = await Promise.allSettled(proposals.map((p) => parallel('calendar.proposal.revise', p)))
  const accepted = results.filter((r) => r.status === 'fulfilled')
  assert.equal(accepted.length, 1)
  assert.equal(accepted[0].value.revision, 2)
  const saved = req('calendar.proposal.get', { id: a.id, proposalId: first.proposalId })
  assert.equal(saved.preview.start, accepted[0].value.preview.start)
  assert.equal(saved.revision, 2)
  assert.equal(req('calendar.proposal.list', { id: a.id }).pending, 1)
  assert.deepEqual(req('matter.get', { id: a.id }), a)
  assert.deepEqual(req('calendar.list'), [])
})

function snapshot(c) {
  const root = join(c.home, 'personal')
  const items = readdirSync(root).sort()
  return {
    items,
    proposals: existsSync(db(c)) ? readFileSync(db(c)) : null,
    ledger: readFileSync(join(root, 'ledger.sqlite')),
    caseA: readFileSync(join(c.a.path, '案卷台账.json')),
    caseB: readFileSync(join(c.b.path, '案卷台账.json')),
    caseFiles: readdirSync(c.a.path).sort(),
  }
}
function decide(row, action, target) {
  return {
    id: row.id,
    proposalId: row.proposalId,
    revision: row.revision,
    action,
    ...(target ? { targetEventId: target.id, targetRevision: target.revision } : {}),
  }
}
const decisionOp = 'calendar.proposal.decision.preview'

test('决定预览六动作只读：同程序目标、重叠、另场、误报、取消明确目标、不同程序与类型隔离', (t) => {
  const c = setup(t)
  const { req, a, b, input } = c
  let matter = a
  function put(branchId, kind, start, end, title = input.title) {
    const requestId = 'fixture-event-' + matter.revision
    matter = req('matter.event.save', {
      id: a.id,
      revision: matter.revision,
      requestId,
      event: { revision: 0, branchId, kind, start, end, title, notes: '虚构原备注' },
    })
    return matter.events.at(-1)
  }
  const target = put(input.branchId, '庭审', '2030-01-05T08:00', '2030-01-05T09:00')
  const sibling = put(input.branchId, '庭审', '2030-01-05T09:30', '2030-01-05T10:30')
  const preservation = put(a.branches[1].id, '庭审', '2030-01-05T09:30', '2030-01-05T10:30')
  const deadline = put(input.branchId, '期限', '2030-01-05T09:30', '2030-01-05T10:30')
  const empty = snapshot(c)
  req(
    decisionOp,
    {
      id: a.id,
      proposalId: 'calendar-proposal-00000000-0000-4000-8000-000000000000',
      revision: 1,
      action: 'register',
    },
    undefined,
    true,
  )
  assert.deepEqual(snapshot(c), empty)
  const { row } = stage(
    req,
    { ...input, start: '2030-01-05T09:30', end: '2030-01-05T10:30' },
    'new-candidate',
  )
  const { row: bound } = stage(
    req,
    { ...input, eventId: target.id, start: '2030-01-05T09:30', end: '2030-01-05T10:30' },
    'bound-candidate',
  )
  const formal = req('calendar.list')
  const current = req('matter.get', { id: a.id })
  const grant = req('grant.create', { id: a.id, label: '虚构授予', scope: 'record', hours: 1 })
  const before = snapshot(c)
  for (const action of ['register', 'separate', 'dismiss', 'defer', 'reschedule', 'cancel']) {
    const targeted = action === 'reschedule' || action === 'cancel'
    const p = decide(targeted ? bound : row, action, targeted ? target : null)
    const out = req(decisionOp, p)
    assert.equal(out.action, action)
    assert.equal(out.canApply, false)
    assert.equal(out.previewOnly, true)
    assert.equal(out.sourceHistoryComplete, false)
    assert.equal(out.location, null)
    assert.deepEqual(
      out.possibleTargets.map((x) => x.event.id),
      [target.id, sibling.id],
    )
    assert.equal(out.possibleTargets[1].sameStart, true)
    assert.equal(out.possibleTargets[1].overlap, true)
    assert.equal(out.possibleTargets[1].notificationComparison, 'unavailable')
    assert.equal(out.possibleTargets[1].locationComparison, 'unavailable')
    assert.ok(out.blockers.includes('workspace-refresh-not-verified'))
    assert.ok(out.blockers.includes('formal-decision-not-implemented'))
    assert.deepEqual(req(decisionOp, p), out)
    if (action === 'register')
      assert.ok(out.blockers.includes('possible-duplicate-requires-explicit-separate-or-reschedule'))
    if (action === 'separate') assert.ok(out.blockers.includes('separate-hearing-time-conflict'))
    if (action === 'reschedule') {
      assert.equal(out.before.id, target.id)
      assert.equal(out.after.id, target.id)
      assert.equal(out.after.notes, target.notes)
      assert.ok(out.blockers.includes('other-hearing-time-conflict'))
    }
    if (action === 'cancel') {
      assert.equal(out.before.id, target.id)
      assert.equal(out.after, null)
    }
    if (action === 'dismiss' || action === 'defer') {
      assert.equal(out.before, null)
      assert.equal(out.after, null)
    }
  }
  req(decisionOp, decide(bound, 'cancel'), undefined, true)
  req(decisionOp, decide(bound, 'cancel', sibling), undefined, true)
  req(decisionOp, decide(row, 'reschedule', preservation), undefined, true)
  req(decisionOp, decide(row, 'reschedule', deadline), undefined, true)
  req(
    decisionOp,
    { ...decide(bound, 'reschedule', target), targetRevision: target.revision + 1 },
    undefined,
    true,
  )
  req(decisionOp, { ...decide(row, 'register'), revision: row.revision + 1 }, undefined, true)
  req(decisionOp, { ...decide(row, 'register'), id: b.id }, undefined, true)
  req(decisionOp, { ...decide(row, 'dismiss', target) }, undefined, true)
  req(decisionOp, decide(row, 'register'), grant.token, true)
  assert.deepEqual(snapshot(c), before)
  assert.deepEqual(req('matter.get', { id: a.id }), current)
  assert.deepEqual(req('matter.get', { id: b.id }), b)
  assert.deepEqual(req('calendar.list'), formal)
})

test('决定预览缺项不补、源同长换版拒绝、正式修订变化拒绝', (t) => {
  const c = setup(t)
  const { req, a, input } = c
  const { row } = stage(req, input)
  const p = decide(row, 'register')
  const preview = req(decisionOp, p)
  assert.equal(preview.after.end, null)
  assert.ok(preview.blockers.includes('explicit-dates-required'))
  const changed = c.text.replace('09:30', '10:30')
  writeFileSync(join(a.path, c.path), changed)
  let before = snapshot(c)
  req(decisionOp, p, undefined, true)
  assert.deepEqual(snapshot(c), before)
  writeFileSync(join(a.path, c.path), c.text)
  req('matter.update', { id: a.id, revision: a.revision, name: '虚构修订', requestId: 'fixture-revision' })
  before = snapshot(c)
  req(decisionOp, p, undefined, true)
  assert.deepEqual(snapshot(c), before)
})

function python(code, ...args) {
  const r = spawnSync('python3', ['-c', code, ...args], { encoding: 'utf8' })
  assert.ifError(r.error)
  assert.equal(r.status, 0, r.stderr)
}

test('决定预览不恢复台账 pending，不创建辅助文件；WAL 模式保守拒绝', (t) => {
  const c = setup(t)
  const { req, a, input } = c
  const { row } = stage(req, input)
  const command = decide(row, 'register')
  const path = join(c.home, 'personal', 'ledger.sqlite')
  const source = join(a.path, '案卷台账.json')
  // Synthetic interrupted write with unchanged ledger bytes. Ordinary
  // matter.get runs recover; inspect must not clear the journal entry.
  python(
    `import sqlite3,sys,hashlib
from pathlib import Path
db,case,file,matter=sys.argv[1:]
content=Path(file).read_bytes()
hash=hashlib.sha256(content).hexdigest()
with sqlite3.connect(db) as c:
    c.execute("INSERT INTO pending VALUES(?,?,?,?,?,?,?,?,?,?)", ("fixture-interrupted","{}","matter.update",matter,2,case,hash,"future-hash",content,"{}"))
`,
    path,
    a.path,
    source,
    a.id,
  )
  let before = snapshot(c)
  req(decisionOp, command, undefined, true)
  assert.deepEqual(snapshot(c), before)
  python(
    `import sqlite3,sys
with sqlite3.connect(sys.argv[1]) as c: c.execute("DELETE FROM pending")`,
    path,
  )
  for (const candidate of [path, db(c)]) {
    python(
      `import sqlite3,sys
c=sqlite3.connect(sys.argv[1]); c.execute("PRAGMA journal_mode=WAL").fetchone(); c.close()`,
      candidate,
    )
    before = snapshot(c)
    req(decisionOp, command, undefined, true)
    assert.deepEqual(snapshot(c), before)
    python(
      `import sqlite3,sys
c=sqlite3.connect(sys.argv[1]); c.execute("PRAGMA journal_mode=DELETE").fetchone(); c.close()`,
      candidate,
    )
  }
  assert.equal(req(decisionOp, command).previewOnly, true)
  // Missing ledger must not be recreated during preview.
  renameSync(path, path + '.fixture-away')
  const root = join(c.home, 'personal')
  const items = readdirSync(root).sort()
  req(decisionOp, command, undefined, true)
  assert.deepEqual(readdirSync(root).sort(), items)
  assert.ok(!existsSync(path))
  renameSync(path + '.fixture-away', path)
  assert.equal(req(decisionOp, command).previewOnly, true)
})

function revise(req, row, inputs, requestId) {
  const args = { ...inputs, proposalId: row.proposalId, revision: row.revision }
  const preview = req('calendar.proposal.preview', args)
  const p = { ...args, requestId, stamp: preview.stamp, confirm: true }
  return { preview, p, row: req('calendar.proposal.revise', p) }
}

test('两份独立通知及地点、备注来源上下文随确认修订保留，读预览不写，旧原件换版不冒称已核', (t) => {
  const c = setup(t)
  const { req, a, b, input } = c
  const formal = req('matter.event.save', {
    id: a.id,
    revision: a.revision,
    requestId: 'fixture-event',
    event: {
      revision: 0,
      branchId: input.branchId,
      kind: '庭审',
      title: '虚构原场',
      start: '2030-01-05T08:00',
      end: '2030-01-05T09:00',
      notes: '保留的虚构正式备注',
    },
  })
  const target = formal.events[0]
  const firstInput = {
    ...input,
    eventId: target.id,
    start: '2030-01-05T09:30',
    end: '2030-01-05T10:30',
    location: '虚构第三庭',
    notes: '甲份通知备注',
  }
  const clean = snapshot(c)
  for (const invalid of [
    { location: '   ' },
    { location: '虚构\n地点' },
    { notes: '\0' },
    { location: 'A'.repeat(1025) },
    { notes: 'B'.repeat(4097) },
  ]) {
    req('calendar.proposal.preview', { ...firstInput, ...invalid }, undefined, true)
  }
  assert.deepEqual(snapshot(c), clean)
  const first = stage(req, firstInput)
  assert.equal(first.row.sourceHistory.length, 1)
  assert.equal(first.row.preview.locationBasis.revision, 1)
  assert.equal(first.row.preview.notesBasis.revision, 1)
  const otherPath = 'fictional-second-notice.txt'
  const otherText = '虚构通知：2030年01月05日下午14:00，第二庭。结束另核。'
  writeFileSync(join(a.path, otherPath), otherText)
  const otherSource = {
    kind: 'file',
    path: otherPath,
    version: req('file.excerpt', { id: a.id, path: otherPath }).version,
    quote: otherText,
  }
  const secondInput = {
    ...input,
    eventId: target.id,
    start: '2030-01-05T14:00',
    end: '2030-01-05T15:00',
    source: otherSource,
    location: '虚构第二庭',
  }
  const args = { ...secondInput, proposalId: first.row.proposalId, revision: 1 }
  let before = snapshot(c)
  const preview = req('calendar.proposal.preview', args)
  assert.deepEqual(snapshot(c), before)
  assert.equal(preview.location, '虚构第二庭')
  assert.equal(preview.notes, '甲份通知备注')
  assert.equal(preview.notesBasis.revision, 1)
  assert.equal(preview.locationBasis.revision, 2)
  assert.notEqual(preview.locationBasis.sourceContextDigest, preview.notesBasis.sourceContextDigest)
  req(
    'calendar.proposal.revise',
    { ...args, location: '篡改虚构地点', stamp: preview.stamp, requestId: 'wrong-spot', confirm: true },
    undefined,
    true,
  )
  assert.deepEqual(snapshot(c), before)
  const second = revise(req, first.row, secondInput, 'second-source')
  assert.equal(second.row.revision, 2)
  assert.equal(second.row.sourceHistory.length, 2)
  assert.equal(second.row.sourceHistory[0].location, '虚构第三庭')
  assert.equal(second.row.sourceHistory[0].source.version, c.source.version)
  assert.equal(second.row.sourceHistory[1].source.version, otherSource.version)
  assert.equal(second.row.sourceHistory[1].notesBasis.revision, 1)
  assert.deepEqual(req('calendar.proposal.revise', second.p), second.row)
  assert.deepEqual(
    req('calendar.proposal.get', { id: a.id, proposalId: second.row.proposalId }).sourceHistory,
    second.row.sourceHistory,
  )
  assert.equal(req('calendar.proposal.list', { id: b.id }).pending, 0)
  req('calendar.proposal.get', { id: b.id, proposalId: second.row.proposalId }, undefined, true)
  const decision = decide(second.row, 'reschedule', target)
  before = snapshot(c)
  const review = req(decisionOp, decision)
  assert.deepEqual(snapshot(c), before)
  assert.equal(review.canApply, false)
  assert.equal(review.sourceHistoryComplete, true)
  assert.equal(review.distinctSourceCount, 2)
  assert.equal(review.verifiedFileSourceCount, 2)
  assert.deepEqual(
    review.sourceHistory.map((x) => x.sourceStatus),
    ['unchanged', 'unchanged'],
  )
  assert.equal(review.previousDistinctSource.location, '虚构第三庭')
  assert.equal(review.location, '虚构第二庭')
  assert.equal(review.candidateNotes, '甲份通知备注')
  assert.equal(review.notesComparison.formalNotes, '保留的虚构正式备注')
  assert.equal(review.notesComparison.mergeStatus, 'not-performed')
  assert.equal(review.metadataBasis.notes.revision, 1)
  assert.equal(review.sourceChanges.find((x) => x.field === 'location').different, true)
  // A different excerpt in the same file version is not another notification.
  const third = revise(
    req,
    second.row,
    { ...secondInput, source: { ...otherSource, quote: '第二庭' }, notes: null },
    'third-cut',
  )
  assert.equal(third.row.sourceHistory.length, 3)
  assert.equal(third.row.preview.notes, null)
  assert.equal(third.row.preview.notesBasis.kind, 'owner-cleared')
  assert.equal(third.row.sourceHistory[1].notes, '甲份通知备注')
  const thirdReview = req(decisionOp, decide(third.row, 'reschedule', target))
  assert.equal(thirdReview.distinctSourceCount, 2)
  assert.ok(thirdReview.metadataMissing.includes('notes'))
  assert.equal(thirdReview.sourceChanges.find((x) => x.field === 'notes').different, null)
  writeFileSync(join(a.path, c.path), c.text.replace('09:30', '10:30'))
  before = snapshot(c)
  const stale = req(decisionOp, decide(third.row, 'reschedule', target))
  assert.deepEqual(snapshot(c), before)
  assert.equal(stale.sourceHistory[0].sourceStatus, 'historical-unverified')
  assert.equal(stale.sourceHistoryComplete, false)
  assert.ok(stale.blockers.includes('historical-source-not-currently-verified'))
  assert.equal(stale.sourceHistory[0].source.quote, c.text)
  assert.equal(req('calendar.proposal.get', { id: a.id, proposalId: third.row.proposalId }).revision, 3)
  assert.deepEqual(req('matter.get', { id: a.id }), formal)
  assert.deepEqual(req('matter.get', { id: b.id }), b)
  assert.equal(req('calendar.list').filter((x) => x.id === target.id).length, 1)
})

test('旧候选及旧回执读取兼容、历史不足不补造；新确认才持久历史', (t) => {
  const c = setup(t)
  const { req, a, input } = c
  const { row, p } = stage(req, input, 'legacy-stage')
  // The original payload had no history keys. A stage without optional
  // metadata retains the old preview shape and request fingerprint.
  const legacy = { ...row }
  delete legacy.sourceHistory
  delete legacy.historyCoverageComplete
  python(
    `import sqlite3,sys
with sqlite3.connect(sys.argv[1]) as c:
    c.execute("UPDATE proposals SET body=? WHERE proposal_id=?",(sys.argv[2],sys.argv[3]))
    c.execute("UPDATE receipts SET response=? WHERE request_id=?", (sys.argv[2],"legacy-stage"))
`,
    db(c),
    JSON.stringify(legacy),
    row.proposalId,
  )
  let before = snapshot(c)
  assert.deepEqual(req('calendar.proposal.stage', p), legacy)
  assert.deepEqual(snapshot(c), before)
  const old = req(decisionOp, decide(legacy, 'register'))
  assert.equal(old.historyCoverageComplete, false)
  assert.equal(old.sourceHistoryComplete, false)
  assert.equal(old.sourceHistory.length, 1)
  assert.equal(old.sourceHistory[0].locationRecorded, false)
  assert.equal(old.metadataBasis.location, null)
  assert.deepEqual(snapshot(c), before)
  const next = revise(req, legacy, { ...input, location: '虚构明示地点' }, 'new-history')
  assert.equal(next.row.historyCoverageComplete, false)
  assert.equal(next.row.sourceHistory.length, 2)
  assert.equal(next.row.sourceHistory[0].locationRecorded, false)
  assert.equal(next.row.sourceHistory[1].locationRecorded, true)
  assert.deepEqual(req('calendar.proposal.stage', p), legacy)
  before = snapshot(c)
  const current = req(decisionOp, decide(next.row, 'register'))
  assert.equal(current.historyCoverageComplete, false)
  assert.equal(current.sourceHistoryComplete, false)
  assert.deepEqual(snapshot(c), before)
  assert.deepEqual(req('matter.get', { id: a.id }), a)
})

test('旧候选预览本身不恢复 pending 或新建库，待核库 WAL 保守拒绝', (t) => {
  const c = setup(t)
  const { req, a, input } = c
  const path = join(c.home, 'personal', 'ledger.sqlite')
  const source = join(a.path, '案卷台账.json')
  python(
    `import sqlite3,sys,hashlib
from pathlib import Path
db,case,file,matter=sys.argv[1:]
content=Path(file).read_bytes()
h=hashlib.sha256(content).hexdigest()
with sqlite3.connect(db) as c:
    c.execute("INSERT INTO pending VALUES(?,?,?,?,?,?,?,?,?,?)", ("fixture-interrupted","{}","matter.update",matter,2,case,h,"future-hash",content,"{}"))
`,
    path,
    a.path,
    source,
    a.id,
  )
  let before = snapshot(c)
  req('calendar.proposal.preview', input, undefined, true)
  assert.deepEqual(snapshot(c), before)
  assert.ok(!existsSync(db(c)))
  python(
    'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("DELETE FROM pending"); c.commit(); c.close()',
    path,
  )
  const { row } = stage(req, input)
  python(
    'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("PRAGMA journal_mode=WAL").fetchone(); c.close()',
    db(c),
  )
  before = snapshot(c)
  req(
    'calendar.proposal.preview',
    { ...input, proposalId: row.proposalId, revision: row.revision },
    undefined,
    true,
  )
  assert.deepEqual(snapshot(c), before)
})

test('来源历史上限明确拒绝新增修订、不截断历史，原候选仍可撤回', (t) => {
  const c = setup(t)
  const { req, a, input } = c
  const manual = { ...input, source: { kind: 'manual', note: '虚构人工依据' } }
  let { row } = stage(req, manual, 'history-limit-first')
  for (let i = 2; i <= 128; i++) {
    row = revise(req, row, manual, 'history-limit-' + i).row
  }
  assert.equal(row.revision, 128)
  assert.equal(row.sourceHistory.length, 128)
  assert.deepEqual(
    row.sourceHistory.map((x) => x.revision),
    Array.from({ length: 128 }, (_, i) => i + 1),
  )
  const before = snapshot(c)
  req(
    'calendar.proposal.preview',
    { ...manual, proposalId: row.proposalId, revision: row.revision },
    undefined,
    true,
  )
  assert.deepEqual(snapshot(c), before)
  const withdrawn = req('calendar.proposal.withdraw', {
    id: a.id,
    proposalId: row.proposalId,
    revision: row.revision,
    requestId: 'limit-withdraw',
    confirm: true,
  })
  assert.equal(withdrawn.status, 'withdrawn')
  assert.deepEqual(withdrawn.sourceHistory, row.sourceHistory)
  assert.deepEqual(req('matter.get', { id: a.id }), a)
})

const receiptOp = 'calendar.proposal.decision.receipt.inspect'
function receiptArgs(row, action, requestId, event) {
  return {
    id: row.id,
    proposalId: row.proposalId,
    revision: row.revision,
    proposalStamp: row.preview.stamp,
    action,
    requestId,
    event,
  }
}
function saveFixture(req, matter, event, requestId) {
  return req('matter.event.save', { id: matter.id, revision: matter.revision, requestId, event })
}

test('只读回执核对：原请求、实存结果、旧台账历史及当前来源绑定，跨案与错误意图不泄漏', (t) => {
  const c = setup(t)
  const { req, a, b, input } = c
  let initial = saveFixture(
    req,
    a,
    {
      revision: 0,
      branchId: a.branches[1].id,
      kind: '庭审',
      title: '虚构保全',
      start: '2030-01-05T07:00',
      end: '2030-01-05T08:00',
    },
    'other-procedure',
  )
  initial = saveFixture(
    req,
    initial,
    {
      revision: 0,
      branchId: input.branchId,
      kind: '期限',
      title: '虚构期限',
      start: '2030-01-05T10:00',
      end: '2030-01-05T11:00',
    },
    'other-kind',
  )
  const { row } = stage(req, { ...input, start: '2030-01-05T09:30', end: '2030-01-05T10:30' })
  const event = {
    revision: 0,
    branchId: input.branchId,
    kind: '庭审',
    title: input.title,
    start: '2030-01-05T09:30',
    end: '2030-01-05T10:30',
    notes: '本人当时填入的虚构备注',
  }
  const p = receiptArgs(row, 'register', 'formal-fixture', event)
  let before = snapshot(c)
  const absent = req(receiptOp, p)
  assert.equal(absent.receiptState, 'absent')
  assert.equal(absent.status, 'needs_review')
  assert.equal(absent.adoptionConfirmed, false)
  assert.deepEqual(snapshot(c), before)
  const saved = saveFixture(req, initial, event, p.requestId)
  const target = saved.events.at(-1)
  // Independently created receipt from another case is not exposed.
  saveFixture(req, b, { ...event, branchId: b.branches[0].id }, 'foreign-fixture')
  const grant = req('grant.create', { id: a.id, label: '虚构授予', scope: 'record', hours: 1 })
  before = snapshot(c)
  const match = req(receiptOp, p)
  assert.equal(match.status, 'receipt-evidence-matched')
  assert.equal(match.receiptState, 'receipt-confirmed')
  assert.equal(match.eventSetVerified, true)
  assert.equal(match.canApply, false)
  assert.equal(match.adoptionConfirmed, false)
  assert.equal(match.before, null)
  assert.deepEqual(match.after, target)
  assert.deepEqual(match.comparedEventCounts, [2, 3])
  assert.equal(match.sourceStatus, 'current-file-verified')
  assert.ok(!('current' in match) && !('prior' in match))
  assert.deepEqual(req(receiptOp, p), match)
  const foreign = req(receiptOp, { ...p, requestId: 'foreign-fixture' })
  assert.equal(foreign.receiptState, 'absent')
  const wrong = req(receiptOp, { ...p, event: { ...event, notes: '不同虚构意图' } })
  assert.equal(wrong.receiptState, 'conflict')
  assert.ok(!('after' in wrong))
  req(receiptOp, { ...p, id: b.id }, undefined, true)
  req(receiptOp, { ...p, revision: row.revision + 1 }, undefined, true)
  req(receiptOp, { ...p, proposalStamp: 'stale' }, undefined, true)
  req(receiptOp, { ...p, event: { ...event, kind: '期限' } }, undefined, true)
  req(receiptOp, p, grant.token, true)
  assert.deepEqual(snapshot(c), before)
  assert.equal(req('calendar.proposal.get', { id: a.id, proposalId: row.proposalId }).status, 'pending')
  const later = req('matter.update', {
    id: a.id,
    revision: saved.revision,
    name: '虚构后续办理',
    requestId: 'later-fixture',
  })
  before = snapshot(c)
  const historical = req(receiptOp, p)
  assert.equal(historical.receiptRevision, saved.revision)
  assert.deepEqual(historical.after, target)
  assert.equal(historical.status, 'receipt-evidence-matched')
  assert.deepEqual(snapshot(c), before)
  writeFileSync(join(a.path, c.path), c.text.replace('09:30', '10:30'))
  before = snapshot(c)
  const stale = req(receiptOp, p)
  assert.equal(stale.receiptState, 'receipt-confirmed')
  assert.equal(stale.status, 'needs_review')
  assert.equal(stale.reason, 'source-version-unverified')
  assert.deepEqual(snapshot(c), before)
  writeFileSync(join(a.path, c.path), c.text)
  // A missing old historical byte record cannot establish the other events.
  const ledgerPath = join(c.home, 'personal', 'ledger.sqlite')
  python(
    'import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute("DELETE FROM history_content WHERE matter_id=? AND revision=?",(sys.argv[2],int(sys.argv[3])));c.commit();c.close()',
    ledgerPath,
    a.id,
    String(initial.revision),
  )
  before = snapshot(c)
  const unknown = req(receiptOp, p)
  assert.equal(unknown.receiptState, 'unknown')
  assert.equal(unknown.eventSetVerified, false)
  assert.ok(!('after' in unknown))
  assert.deepEqual(snapshot(c), before)
  assert.deepEqual(req('matter.get', { id: a.id }), later)
})

function secondNotice(c) {
  const file = 'fictional-second-receipt-notice.txt',
    text = '虚构第二份通知：下午14:00，第二庭。'
  writeFileSync(join(c.a.path, file), text)
  return {
    kind: 'file',
    path: file,
    version: c.req('file.excerpt', { id: c.a.id, path: file }).version,
    quote: text,
  }
}

test('既存改期和取消回执核对同ID/修订，两份来源及另场，旧候选仍不采纳', (t) => {
  const c = setup(t)
  const { req, a, input } = c
  const baseEvent = {
    revision: 0,
    branchId: input.branchId,
    kind: '庭审',
    title: input.title,
    start: '2030-01-05T09:30',
    end: '2030-01-05T10:30',
    notes: '虚构原备注',
  }
  let m = saveFixture(req, a, baseEvent, 'first-hearing')
  const target = m.events.at(-1)
  const v = stage(
    req,
    { ...input, eventId: target.id, start: baseEvent.start, end: baseEvent.end },
    'bound-candidate',
  )
  const source = secondNotice(c)
  const updated = { ...input, eventId: target.id, start: '2030-01-05T14:00', end: '2030-01-05T15:00', source }
  const rev = revise(req, v.row, updated, 'candidate-revised').row
  const event = {
    ...baseEvent,
    id: target.id,
    revision: target.revision,
    start: updated.start,
    end: updated.end,
  }
  const p = receiptArgs(rev, 'reschedule', 'formal-rescheduled', event)
  m = saveFixture(req, m, event, p.requestId)
  let before = snapshot(c)
  const match = req(receiptOp, p)
  assert.equal(match.status, 'receipt-evidence-matched')
  assert.equal(match.before.id, target.id)
  assert.equal(match.after.id, target.id)
  assert.equal(match.after.revision, target.revision + 1)
  assert.deepEqual(match.comparedEventCounts, [1, 1])
  req(receiptOp, { ...p, event: { ...event, revision: target.revision + 1 } }, undefined, true)
  assert.deepEqual(snapshot(c), before)
  // A distinct new event is checked independently, not merged by time.
  const separate = stage(
    req,
    { ...input, start: '2030-01-05T15:30', end: '2030-01-05T16:30' },
    'separate-candidate',
  ).row
  const newEvent = { ...baseEvent, start: '2030-01-05T15:30', end: '2030-01-05T16:30' }
  const separateP = receiptArgs(separate, 'separate', 'separate-fixture', newEvent)
  m = saveFixture(req, m, newEvent, separateP.requestId)
  const other = m.events.at(-1)
  before = snapshot(c)
  const another = req(receiptOp, separateP)
  assert.equal(another.status, 'receipt-evidence-matched')
  assert.equal(another.after.id, other.id)
  assert.deepEqual(another.comparedEventCounts, [1, 2])
  assert.deepEqual(snapshot(c), before)
  const cancelFirst = stage(
    req,
    { ...input, eventId: target.id, start: updated.start, end: updated.end },
    'cancel-candidate',
  ).row
  const cancel = revise(req, cancelFirst, { ...updated }, 'cancel-source').row
  const del = { id: target.id, revision: target.revision + 1 }
  const cancelP = receiptArgs(cancel, 'cancel', 'cancel-fixture', del)
  m = req('matter.event.delete', { id: a.id, revision: m.revision, requestId: cancelP.requestId, event: del })
  before = snapshot(c)
  const cancelled = req(receiptOp, cancelP)
  assert.equal(cancelled.status, 'receipt-evidence-matched')
  assert.equal(cancelled.before.id, target.id)
  assert.equal(cancelled.after, null)
  assert.deepEqual(cancelled.comparedEventCounts, [2, 1])
  req(receiptOp, { ...cancelP, event: { id: other.id, revision: other.revision } }, undefined, true)
  req(receiptOp, { ...cancelP, action: 'dismiss' }, undefined, true)
  assert.deepEqual(snapshot(c), before)
  assert.equal(req('calendar.proposal.list', { id: a.id }).pending, 3)
  assert.deepEqual(req('matter.get', { id: a.id }), m)
  assert.deepEqual(m.events, [other])
})

test('未确认的精确请求只报 pending，不恢复写后中断或清理他案请求；错配保持待核', (t) => {
  const c = setup(t)
  const { req, a, b, input } = c
  const { row } = stage(req, { ...input, start: '2030-01-05T09:30', end: '2030-01-05T10:30' })
  const event = {
    revision: 0,
    branchId: input.branchId,
    kind: '庭审',
    title: input.title,
    start: '2030-01-05T09:30',
    end: '2030-01-05T10:30',
  }
  const p = receiptArgs(row, 'register', 'interrupted-fixture', event)
  const ledgerPath = join(c.home, 'personal', 'ledger.sqlite')
  const oldA = readFileSync(join(a.path, '案卷台账.json'))
  saveFixture(req, a, event, p.requestId)
  saveFixture(req, b, { ...event, branchId: b.branches[0].id }, 'other-interrupted-fixture')
  // Synthetic post-file/pre-finalize state, built from real ordinary event
  // requests and their exact recorded old and new ledger bytes.
  python(
    `import sqlite3,sys
from pathlib import Path
db,aid,bid,ap,bp,areq,breq=sys.argv[1:]
with sqlite3.connect(db) as c:
    for id,path,req in [(aid,ap,areq),(bid,bp,breq)]:
        intent,op,revision,result=c.execute("SELECT intent,op,revision,result FROM receipts WHERE request_id=?",(req,)).fetchone()
        old,oldhash=c.execute("SELECT snapshot,hash FROM history WHERE matter_id=? AND revision=?",(id,revision-1)).fetchone()
        newhash=c.execute("SELECT hash FROM matters WHERE id=?",(id,)).fetchone()[0]
        content=(Path(path)/"案卷台账.json").read_bytes()
        c.execute("UPDATE matters SET snapshot=?,hash=? WHERE id=?",(old,oldhash,id))
        c.execute("DELETE FROM receipts WHERE request_id=?",(req,))
        c.execute("INSERT INTO pending VALUES(?,?,?,?,?,?,?,?,?,?)",(req,intent,op,id,revision,path,oldhash,newhash,content,result))
`,
    ledgerPath,
    a.id,
    b.id,
    a.path,
    b.path,
    p.requestId,
    'other-interrupted-fixture',
  )
  let before = snapshot(c)
  const pending = req(receiptOp, p)
  assert.equal(pending.receiptState, 'pending')
  assert.equal(pending.observedFileState, 'new')
  assert.equal(pending.status, 'needs_review')
  assert.equal(pending.adoptionConfirmed, false)
  assert.equal(pending.eventSetVerified, false)
  assert.equal(req(receiptOp, { ...p, event: { ...event, notes: '不同虚构意图' } }).receiptState, 'conflict')
  assert.deepEqual(snapshot(c), before)
  writeFileSync(join(a.path, '案卷台账.json'), oldA)
  before = snapshot(c)
  assert.equal(req(receiptOp, p).observedFileState, 'old')
  assert.deepEqual(snapshot(c), before)
  python(
    'import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute("INSERT INTO pending_conflicts VALUES(?)",(sys.argv[2],));c.commit();c.close()',
    ledgerPath,
    p.requestId,
  )
  before = snapshot(c)
  assert.equal(req(receiptOp, p).reason, 'pending-conflict')
  assert.deepEqual(snapshot(c), before)
  // Both stores must fail closed in WAL mode without creating sidecars.
  for (const candidate of [ledgerPath, db(c)]) {
    python(
      'import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute("PRAGMA journal_mode=WAL").fetchone();c.close()',
      candidate,
    )
    before = snapshot(c)
    req(receiptOp, p, undefined, true)
    assert.deepEqual(snapshot(c), before)
    python(
      'import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute("PRAGMA journal_mode=DELETE").fetchone();c.close()',
      candidate,
    )
  }
})

test('已有回执的结果必须与实际落盘字节匹配，手工来源与缺目录身份保守待核', (t) => {
  const c = setup(t)
  const { req, a, input } = c
  const { row } = stage(req, {
    ...input,
    start: '2030-01-05T09:30',
    end: '2030-01-05T10:30',
    source: { kind: 'manual', note: '虚构人工依据' },
  })
  const event = {
    revision: 0,
    branchId: input.branchId,
    kind: '庭审',
    title: input.title,
    start: '2030-01-05T09:30',
    end: '2030-01-05T10:30',
  }
  const p = receiptArgs(row, 'register', 'manual-formal-fixture', event)
  const m = saveFixture(req, a, event, p.requestId)
  let before = snapshot(c)
  const manual = req(receiptOp, p)
  assert.equal(manual.receiptState, 'receipt-confirmed')
  assert.equal(manual.status, 'needs_review')
  assert.equal(manual.sourceStatus, 'manual')
  assert.equal(manual.adoptionConfirmed, false)
  assert.deepEqual(snapshot(c), before)
  const ledgerPath = join(c.home, 'personal', 'ledger.sqlite')
  python(
    `import sqlite3,sys,json
with sqlite3.connect(sys.argv[1]) as c:
    row=json.loads(c.execute("SELECT result FROM receipts WHERE request_id=?",(sys.argv[2],)).fetchone()[0])
    row["events"][0]["notes"]="不同虚构回执备注"
    c.execute("UPDATE receipts SET result=? WHERE request_id=?",(json.dumps(row,ensure_ascii=False),sys.argv[2]))
`,
    ledgerPath,
    p.requestId,
  )
  before = snapshot(c)
  const wrong = req(receiptOp, p)
  assert.equal(wrong.receiptState, 'conflict')
  assert.equal(wrong.reason, 'receipt-result-bytes-mismatch')
  assert.equal(wrong.eventSetVerified, false)
  assert.ok(!('after' in wrong))
  assert.deepEqual(snapshot(c), before)
  python(
    'import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute("DELETE FROM directory_identity WHERE matter_id=?",(sys.argv[2],));c.execute("DELETE FROM directory_stable_identity WHERE matter_id=?",(sys.argv[2],));c.commit();c.close()',
    ledgerPath,
    a.id,
  )
  before = snapshot(c)
  const unbound = req(receiptOp, p)
  assert.equal(unbound.receiptState, 'unknown')
  assert.equal(unbound.reason, 'directory-identity-unverified')
  assert.deepEqual(snapshot(c), before)
  assert.equal(m.events.length, 1)
})

test('真实重新定位后的原回执不自动变成已核来源证据', (t) => {
  const c = setup(t)
  const { req, a, input } = c
  const { row } = stage(req, { ...input, start: '2030-01-05T09:30', end: '2030-01-05T10:30' })
  const event = {
    revision: 0,
    branchId: input.branchId,
    kind: '庭审',
    title: input.title,
    start: '2030-01-05T09:30',
    end: '2030-01-05T10:30',
  }
  const p = receiptArgs(row, 'register', 'relocation-formal-fixture', event)
  const m = saveFixture(req, a, event, p.requestId)
  assert.equal(req(receiptOp, p).status, 'receipt-evidence-matched')
  const moved = join(c.home, 'fictional-relocated-case')
  renameSync(a.path, moved)
  const plan = req('matter.rebind.preview', { id: a.id, revision: m.revision, path: moved })
  const rebound = req('matter.rebind', {
    id: a.id,
    revision: m.revision,
    path: plan.path,
    previousPath: plan.previousPath,
    hash: plan.hash,
    targetIdentity: plan.targetIdentity,
    requestId: 'fixture-rebind',
  })
  const scoped = { ...c, a: { ...a, path: rebound.path } }
  const before = snapshot(scoped)
  const out = req(receiptOp, p)
  assert.equal(out.receiptState, 'unknown')
  assert.equal(out.status, 'needs_review')
  assert.equal(out.reason, 'case-binding-changed')
  assert.equal(out.adoptionConfirmed, false)
  assert.deepEqual(snapshot(scoped), before)
})

function lockSnapshot(c) {
  const root = join(c.home, 'personal')
  const files = [join(c.home, 'writer.sqlite'), join(root, 'workspace-writer.sqlite')]
  return {
    homeItems: readdirSync(c.home).sort(),
    rootItems: readdirSync(root).sort(),
    locks: files.map((p) => (existsSync(p) ? readFileSync(p) : null)),
    cases: snapshot(c),
  }
}
test('回执只读入口不会初始化空工作区、演示种子或访问库；现有锁也不创建辅助文件', (t) => {
  const fakeArgs = {
    id: 'fictional-missing-case',
    proposalId: 'calendar-proposal-00000000-0000-4000-8000-000000000000',
    revision: 1,
    proposalStamp: 'fictional',
    action: 'register',
    requestId: 'fictional',
    event: { revision: 0 },
  }
  for (const demo of [false, true]) {
    const c = client(t, demo)
    const root = join(c.home, demo ? 'demo' : 'personal')
    assert.deepEqual(readdirSync(c.home), [])
    c.req(receiptOp, fakeArgs, undefined, true)
    assert.deepEqual(readdirSync(c.home), [])
    mkdirSync(root)
    c.req(receiptOp, fakeArgs, undefined, true)
    c.req(receiptOp, fakeArgs, 'fictional-unauthorized-grant', true)
    assert.deepEqual(readdirSync(c.home), [demo ? 'demo' : 'personal'])
    assert.deepEqual(readdirSync(root), [])
  }
  const c = setup(t)
  const { req, a, input } = c
  const { row } = stage(req, { ...input, start: '2030-01-05T09:30', end: '2030-01-05T10:30' })
  const event = {
    revision: 0,
    branchId: input.branchId,
    kind: '庭审',
    title: input.title,
    start: '2030-01-05T09:30',
    end: '2030-01-05T10:30',
  }
  const p = receiptArgs(row, 'register', 'gate-formal-fixture', event)
  saveFixture(req, a, event, p.requestId)
  let before = lockSnapshot(c)
  assert.equal(req(receiptOp, p).status, 'receipt-evidence-matched')
  req(receiptOp, p, 'fictional-unauthorized-grant', true)
  assert.deepEqual(lockSnapshot(c), before)
  const root = join(c.home, 'personal')
  for (const file of [join(c.home, 'writer.sqlite'), join(root, 'workspace-writer.sqlite')]) {
    renameSync(file, file + '.away')
    before = lockSnapshot(c)
    req(receiptOp, p, undefined, true)
    assert.deepEqual(lockSnapshot(c), before)
    assert.ok(!existsSync(file))
    renameSync(file + '.away', file)
  }
  const file = join(root, 'workspace-writer.sqlite')
  python(
    'import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute("CREATE TABLE fixture(x)");c.execute("PRAGMA journal_mode=WAL").fetchone();c.close()',
    file,
  )
  before = lockSnapshot(c)
  req(receiptOp, p, undefined, true)
  assert.deepEqual(lockSnapshot(c), before)
})

test('回执核对不绕过在途写队列，辅助文件存在时保守拒绝', async (t) => {
  const c = setup(t)
  const { req, a, input } = c
  const { row } = stage(req, { ...input, start: '2030-01-05T09:30', end: '2030-01-05T10:30' })
  const event = {
    revision: 0,
    branchId: input.branchId,
    kind: '庭审',
    title: input.title,
    start: '2030-01-05T09:30',
    end: '2030-01-05T10:30',
  }
  const p = receiptArgs(row, 'register', 'concurrent-gate-fixture', event)
  saveFixture(req, a, event, p.requestId)
  const lock = join(c.home, 'personal', 'workspace-writer.sqlite')
  const released = join(c.home, 'fixture-lock-released')
  const child = spawn(
    'python3',
    [
      '-c',
      `import sqlite3,sys,time
from pathlib import Path
c=sqlite3.connect(sys.argv[1]);c.execute("BEGIN IMMEDIATE")
print("locked",flush=True)
time.sleep(0.7)
Path(sys.argv[2]).write_text("released")
c.rollback();c.close()
`,
      lock,
      released,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  t.after(() => {
    if (child.exitCode === null) child.kill()
  })
  const closed = new Promise((resolve) => {
    child.on('error', () => resolve(null))
    child.on('close', (code) => resolve(code))
  })
  await new Promise((resolve, reject) => {
    child.on('error', reject)
    child.stdout.once('data', (buf) =>
      String(buf).includes('locked') ? resolve() : reject(new Error('锁夹具未就绪')),
    )
  })
  const env = { ...process.env, SUITAGENT_HOME: c.home }
  delete env.SUITAGENT_GRANT
  const attempt = spawnSync(cli, [receiptOp, '-'], { input: JSON.stringify(p), encoding: 'utf8', env })
  assert.ifError(attempt.error)
  if (attempt.status === 0) {
    // On a backend without an auxiliary file the same gate must wait.
    assert.ok(existsSync(released))
    assert.equal(JSON.parse(attempt.stdout).result.status, 'receipt-evidence-matched')
  } else {
    assert.equal(attempt.status, 2)
    assert.match(JSON.parse(attempt.stderr).error, /工作区锁|本地写入队列/)
  }
  assert.equal(await closed, 0)
  assert.ok(existsSync(released))
  assert.equal(req(receiptOp, p).status, 'receipt-evidence-matched')
})

function inspectionSnapshot(c) {
  // The entire synthetic workspace and case fixture tree, including lock,
  // access database, original notice and any auxiliary entries.
  const entries = []
  function walk(path, relative = '') {
    for (const name of readdirSync(path).sort()) {
      const full = join(path, name),
        rel = join(relative, name),
        stat = lstatSync(full)
      if (stat.isDirectory()) {
        entries.push([rel, 'dir'])
        walk(full, rel)
      } else if (stat.isSymbolicLink()) entries.push([rel, 'link', readlinkSync(full)])
      else if (stat.isFile())
        entries.push([rel, 'file', createHash('sha256').update(readFileSync(full)).digest('hex')])
      else entries.push([rel, 'other'])
    }
  }
  walk(c.home)
  return entries
}
const inspectOp = 'calendar.proposal.inspect'
const inspectArgs = (c, m) => ({
  id: m.id,
  matterRevision: m.revision,
  expectedWorkspace: join(c.home, 'personal'),
  expectedDemo: false,
})

test('严格庭期候选核对：当前同案、待核历史、撤回与源变化均不写入', (t) => {
  const c = setup(t),
    { req, a, b, input, path, text } = c
  let before = inspectionSnapshot(c)
  const empty = req(inspectOp, inspectArgs(c, a))
  assert.deepEqual(empty, {
    id: a.id,
    matterRevision: a.revision,
    pending: 0,
    items: [],
    truncated: false,
    previewOnly: true,
    canApply: false,
    adoptionConfirmed: false,
  })
  assert.deepEqual(inspectionSnapshot(c), before)
  assert.ok(!existsSync(db(c)))
  const formal = saveFixture(
    req,
    a,
    {
      revision: 0,
      branchId: input.branchId,
      kind: '庭审',
      title: '虚构原场',
      start: '2030-01-05T08:00',
      end: '2030-01-05T09:00',
    },
    'inspect-original',
  )
  const target = formal.events.at(-1)
  const first = stage(
    req,
    { ...input, eventId: target.id, location: '虚构一庭', notes: '虚构旧备注' },
    'inspect-first',
  )
  const nextInput = {
    ...input,
    eventId: target.id,
    start: '2030-01-05T09:30',
    end: '2030-01-05T10:30',
    proposalId: first.row.proposalId,
    revision: first.row.revision,
    location: null,
  }
  const nextPreview = req('calendar.proposal.preview', nextInput)
  const next = req('calendar.proposal.revise', {
    ...nextInput,
    stamp: nextPreview.stamp,
    requestId: 'inspect-next',
    confirm: true,
  })
  const manual = stage(req, { ...input, source: { kind: 'manual', note: '虚构手工依据' } }, 'inspect-manual')
  const withdrawn = req('calendar.proposal.withdraw', {
    id: a.id,
    proposalId: manual.row.proposalId,
    revision: manual.row.revision,
    requestId: 'inspect-withdraw',
    confirm: true,
  })
  const other = stage(
    req,
    {
      id: b.id,
      branchId: b.branches[0].id,
      title: '另一案件候选',
      source: { kind: 'manual', note: '另一虚构备注' },
    },
    'inspect-other',
  )
  const grant = req('grant.create', { id: a.id, label: '虚构授权', scope: 'record', hours: 1 })
  before = inspectionSnapshot(c)
  const args = inspectArgs(c, formal),
    result = req(inspectOp, args)
  assert.equal(result.id, a.id)
  assert.equal(result.matterRevision, formal.revision)
  assert.equal(result.pending, 1)
  assert.equal(result.truncated, false)
  assert.equal(result.canApply, false)
  assert.equal(result.adoptionConfirmed, false)
  assert.equal(result.previewOnly, true)
  assert.equal(result.items.length, 2)
  assert.ok(!JSON.stringify(result).includes(c.home))
  assert.ok(!JSON.stringify(result).includes(other.row.proposalId))
  const active = result.items.find((r) => r.proposalId === next.proposalId),
    old = result.items.find((r) => r.proposalId === withdrawn.proposalId)
  assert.equal(active.revision, 2)
  assert.equal(active.status, 'pending')
  assert.equal(active.sourceStatus, 'verified-current-file')
  assert.equal(active.matterChanged, false)
  assert.equal(active.branchAvailable, true)
  assert.equal(active.preview.start, '2030-01-05T09:30')
  assert.equal(active.preview.end, '2030-01-05T10:30')
  assert.equal(active.preview.location, null)
  assert.equal(active.preview.locationRecorded, true)
  assert.equal(active.preview.notes, '虚构旧备注')
  assert.equal(active.preview.notesBasis.revision, 1)
  assert.equal(active.preview.source.quote, text)
  assert.equal(active.preview.stamp, next.preview.stamp)
  assert.equal(active.preview.formalOriginal.id, target.id)
  assert.equal(active.preview.formalOriginal.start, target.start)
  assert.equal(active.historyCoverageComplete, true)
  assert.deepEqual(
    active.sourceHistory.map((x) => [x.revision, x.start, x.location, x.sourceStatus]),
    [
      [1, input.start, '虚构一庭', 'historical-not-rechecked'],
      [2, '2030-01-05T09:30', null, 'historical-not-rechecked'],
    ],
  )
  assert.equal(old.status, 'withdrawn')
  assert.equal(old.revision, 2)
  assert.equal(old.sourceStatus, 'manual')
  assert.deepEqual(
    old.sourceHistory.map((x) => x.revision),
    [1],
  )
  assert.deepEqual(req(inspectOp, args), result)
  assert.equal(req(inspectOp, inspectArgs(c, b)).items[0].proposalId, other.row.proposalId)
  for (const p of [
    { ...args, expectedWorkspace: c.b.path },
    { ...args, expectedDemo: true },
    { ...args, expectedDemo: 0 },
    { ...args, matterRevision: formal.revision - 1 },
    { ...args, proposalId: other.row.proposalId },
    { ...args, id: 'fictional-missing-case' },
  ])
    req(inspectOp, p, undefined, true)
  req(inspectOp, args, grant.token, true)
  assert.deepEqual(inspectionSnapshot(c), before)
  writeFileSync(join(a.path, path), text.replace('09:30', '09:31'))
  before = inspectionSnapshot(c)
  const changed = req(inspectOp, args).items.find((r) => r.proposalId === next.proposalId)
  assert.equal(changed.sourceStatus, 'unverified')
  assert.equal(changed.preview.source.quote, text)
  assert.equal(changed.status, 'pending')
  assert.deepEqual(inspectionSnapshot(c), before)
  const revisedMatter = req('matter.update', {
    id: a.id,
    revision: formal.revision,
    requestId: 'inspect-later-matter',
    status: 'watching',
  })
  before = inspectionSnapshot(c)
  req(inspectOp, args, undefined, true)
  const later = req(inspectOp, inspectArgs(c, revisedMatter)).items.find(
    (r) => r.proposalId === next.proposalId,
  )
  assert.equal(later.matterChanged, true)
  assert.equal(later.preview.matterRevision, formal.revision)
  assert.equal(later.status, 'pending')
  assert.deepEqual(inspectionSnapshot(c), before)
})

test('严格庭期候选核对不初始化空工作区、未知锁、演示种子或受托访问库', (t) => {
  for (const demo of [false, true]) {
    const c = client(t, demo),
      root = join(c.home, demo ? 'demo' : 'personal')
    const args = {
      id: 'fictional-missing-case',
      matterRevision: 1,
      expectedWorkspace: root,
      expectedDemo: demo,
    }
    c.req(inspectOp, args, undefined, true)
    assert.deepEqual(readdirSync(c.home), [])
    mkdirSync(root)
    c.req(inspectOp, args, undefined, true)
    c.req(inspectOp, args, 'fictional-unauthorized-grant', true)
    assert.deepEqual(readdirSync(c.home), [demo ? 'demo' : 'personal'])
    assert.deepEqual(readdirSync(root), [])
  }
  const c = setup(t),
    { req, a, input } = c
  const args = inspectArgs(c, a)
  writeFileSync(db(c) + '-wal', '虚构未知辅助文件')
  const absentBefore = inspectionSnapshot(c)
  req(inspectOp, args, undefined, true)
  assert.deepEqual(inspectionSnapshot(c), absentBefore)
  renameSync(db(c) + '-wal', db(c) + '.fixture-orphan')
  stage(req, input)
  for (const file of [join(c.home, 'writer.sqlite'), join(c.home, 'personal', 'workspace-writer.sqlite')]) {
    renameSync(file, file + '.away')
    const before = inspectionSnapshot(c)
    req(inspectOp, args, undefined, true)
    assert.deepEqual(inspectionSnapshot(c), before)
    assert.ok(!existsSync(file))
    renameSync(file + '.away', file)
  }
  const candidate = db(c)
  writeFileSync(candidate + '-journal', '虚构未确认辅助文件')
  let before = inspectionSnapshot(c)
  req(inspectOp, args, undefined, true)
  assert.deepEqual(inspectionSnapshot(c), before)
  assert.equal(readFileSync(candidate + '-journal', 'utf8'), '虚构未确认辅助文件')
  renameSync(candidate + '-journal', candidate + '.fixture-journal')
  python(
    'import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute("PRAGMA journal_mode=WAL");c.close()',
    candidate,
  )
  before = inspectionSnapshot(c)
  req(inspectOp, args, undefined, true)
  assert.deepEqual(inspectionSnapshot(c), before)
})

test('严格庭期核对保留旧记录已知字段、不补造来源，过多记录明确截断、未确认台账不恢复', (t) => {
  const c = setup(t),
    { req, a, input } = c
  const row = stage(req, { ...input, source: { kind: 'manual', note: '虚构历史依据' } }, 'inspect-legacy').row
  const args = inspectArgs(c, a),
    legacy = { ...row }
  delete legacy.sourceHistory
  delete legacy.historyCoverageComplete
  python(
    'import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute("UPDATE proposals SET body=? WHERE proposal_id=?",(sys.argv[2],sys.argv[3]));c.commit();c.close()',
    db(c),
    JSON.stringify(legacy),
    row.proposalId,
  )
  let before = inspectionSnapshot(c)
  const read = req(inspectOp, args).items[0]
  assert.equal(read.preview.source.note, '虚构历史依据')
  assert.equal(read.historyCoverageComplete, false)
  assert.deepEqual(read.sourceHistory, [])
  assert.equal(read.previousPreview, null)
  assert.deepEqual(inspectionSnapshot(c), before)
  // Ordinary volume boundary using many synthetic rows with the same saved
  // manual-source shape, each independently identified in the isolated DB.
  python(
    `import sqlite3,sys,json,uuid
c=sqlite3.connect(sys.argv[1]);row=json.loads(sys.argv[2])
for i in range(100):
  row["proposalId"]="calendar-proposal-"+str(uuid.uuid4())
  c.execute("INSERT INTO proposals(proposal_id,matter_id,revision,body) VALUES(?,?,?,?)",(row["proposalId"],row["id"],row["revision"],json.dumps(row,ensure_ascii=False)))
c.commit();c.close()
`,
    db(c),
    JSON.stringify(legacy),
  )
  before = inspectionSnapshot(c)
  const many = req(inspectOp, args)
  assert.equal(many.items.length, 100)
  assert.equal(many.pending, 100)
  assert.equal(many.truncated, true)
  assert.equal(new Set(many.items.map((r) => r.proposalId)).size, 100)
  assert.deepEqual(inspectionSnapshot(c), before)
  const ledger = join(c.home, 'personal', 'ledger.sqlite')
  python(
    `import sqlite3,sys
from pathlib import Path
c=sqlite3.connect(sys.argv[1]);matter,case=sys.argv[2:4]
h=c.execute("SELECT hash FROM matters WHERE id=?",(matter,)).fetchone()[0]
content=(Path(case)/"案卷台账.json").read_bytes()
c.execute("INSERT INTO pending VALUES(?,?,?,?,?,?,?,?,?,?)",("inspection-interrupted","{}","matter.update",matter,2,case,h,"future-hash",content,"{}"))
c.commit();c.close()
`,
    ledger,
    a.id,
    a.path,
  )
  before = inspectionSnapshot(c)
  req(inspectOp, args, undefined, true)
  assert.deepEqual(inspectionSnapshot(c), before)
})

test('严格庭期核对拒绝缺失已登记目录身份，不在读取时补登记', (t) => {
  const c = setup(t)
  const { req, a, input } = c
  stage(req, input)
  const args = inspectArgs(c, a)
  assert.equal(req(inspectOp, args).pending, 1)
  python(
    'import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute("DELETE FROM directory_identity WHERE matter_id=?",(sys.argv[2],));c.execute("DELETE FROM directory_stable_identity WHERE matter_id=?",(sys.argv[2],));c.commit();c.close()',
    join(c.home, 'personal', 'ledger.sqlite'),
    a.id,
  )
  const before = inspectionSnapshot(c)
  assert.match(req(inspectOp, args, undefined, true), /目录身份/)
  assert.deepEqual(inspectionSnapshot(c), before)
})

test('严格庭期核对实际等待同一工作区写队列或保守拒绝，不绕锁且不留下写入', async (t) => {
  const c = setup(t),
    { req, a, input } = c
  stage(req, input)
  const args = inspectArgs(c, a)
  const original = inspectionSnapshot(c)
  const lock = join(c.home, 'personal', 'workspace-writer.sqlite')
  const released = join(c.home, 'fixture-inspection-released')
  const child = spawn(
    'python3',
    [
      '-c',
      `import sqlite3,sys,time
from pathlib import Path
c=sqlite3.connect(sys.argv[1]);c.execute("BEGIN IMMEDIATE")
print("locked",flush=True)
time.sleep(0.7)
Path(sys.argv[2]).write_text("released")
c.rollback();c.close()
`,
      lock,
      released,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  t.after(() => {
    if (child.exitCode === null) child.kill()
  })
  const closed = new Promise((resolve) => {
    child.on('error', () => resolve(null))
    child.on('close', resolve)
  })
  await new Promise((resolve, reject) => {
    child.on('error', reject)
    child.stdout.once('data', (buf) =>
      String(buf).includes('locked') ? resolve() : reject(new Error('锁夹具未就绪')),
    )
  })
  const env = { ...process.env, SUITAGENT_HOME: c.home }
  delete env.SUITAGENT_GRANT
  const attempt = spawnSync(cli, [inspectOp, '-'], { input: JSON.stringify(args), encoding: 'utf8', env })
  assert.ifError(attempt.error)
  if (attempt.status === 0) {
    assert.ok(existsSync(released))
    assert.equal(JSON.parse(attempt.stdout).result.pending, 1)
  } else {
    assert.equal(attempt.status, 2)
    assert.match(JSON.parse(attempt.stderr).error, /工作区锁|本地写入队列/)
  }
  assert.equal(await closed, 0)
  assert.ok(existsSync(released))
  unlinkSync(released)
  assert.deepEqual(inspectionSnapshot(c), original)
  assert.equal(req(inspectOp, args).pending, 1)
  assert.deepEqual(inspectionSnapshot(c), original)
})

test('工作台快照声明待核庭期只读协议，不探测或创建待核库', (t) => {
  const c = setup(t),
    { req, a, b } = c
  const grant = req('grant.create', { id: a.id, label: '虚构授权', scope: 'read', hours: 1 })
  const initial = req('app.snapshot')
  const before = inspectionSnapshot(c)
  const actual = req('app.snapshot')
  assert.deepEqual(actual, initial)
  assert.equal(actual.calendarProposalInspection, 1)
  assert.equal(actual.workspace, join(c.home, 'personal'))
  assert.equal(actual.demo, false)
  assert.ok(actual.matters.some((m) => m.id === a.id))
  assert.ok(actual.matters.some((m) => m.id === b.id))
  assert.deepEqual(inspectionSnapshot(c), before)
  assert.ok(!existsSync(db(c)))
  assert.ok(req('app.snapshot', {}, grant.token, true))
  assert.equal(req('capabilities', {}, grant.token).calendarProposalInspection, undefined)
  assert.deepEqual(inspectionSnapshot(c), before)
})
