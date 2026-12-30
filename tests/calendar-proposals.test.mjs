import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, symlinkSync } from 'node:fs'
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
