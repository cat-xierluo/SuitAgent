import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
  symlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { client } from './support.mjs'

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
