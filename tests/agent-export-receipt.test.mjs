import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import {
  appendFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { client } from './support.mjs'

const bind = ({ id, taskId, revision }) => ({ id, taskId, revision })
const evidence = (q, { id, taskId }) => q('agent.evidence', { id, taskId }).exports
function accepted(q, m, requestId = 'fictional-assignment') {
  const task = q('agent.assign', {
    id: m.id,
    branchId: m.branches[0].id,
    roleId: 'manager',
    prompt: '虚构任务',
    requestId,
  })
  const result = q('agent.run', bind(task))
  return q('agent.review', { ...bind(result), action: 'accept' })
}
const exportArgs = (task, path, requestId) => ({ ...bind(task), path, requestId, confirmed: true })
function sql(home, statement) {
  const db = new DatabaseSync(join(home, 'demo', 'agents.sqlite'))
  try {
    db.exec(statement)
  } finally {
    db.close()
  }
}

test('same request concurrently creates exactly one verified receipt, replay across process restart', async (t) => {
  const { req: q, parallel, home } = client(t)
  const [m] = q('matter.list')
  const a = accepted(q, m)
  const before = q('matter.get', { id: m.id })
  const files = readdirSync(m.path).sort()
  const p = exportArgs(a, 'fictional-export.docx', 'fictional-export')
  q('agent.export', { ...p, confirmed: false }, undefined, true)
  assert.deepEqual(evidence(q, a), { status: 'unrecorded', items: [] })
  const [x, y] = await Promise.all([parallel('agent.export', p), parallel('agent.export', p)])
  assert.equal(x.recordStatus, 'confirmed')
  assert.equal(x.status, 'recorded')
  assert.deepEqual(x, y)
  assert.equal(x.recordId, a.recordId)
  assert.equal(x.taskRevision, a.revision)
  assert.equal(x.file.identity.fileId, q('doc.stat', { id: m.id, path: p.path }).fileId)
  assert.deepEqual(readdirSync(m.path).sort(), [...files, p.path].sort())
  const beforeRead = readFileSync(join(home, 'demo', 'agents.sqlite'))
  assert.deepEqual(evidence(q, a), { status: 'recorded', items: [x] })
  assert.deepEqual(readFileSync(join(home, 'demo', 'agents.sqlite')), beforeRead)
  assert.deepEqual(q('agent.export', p), x)
  q('agent.export', { ...p, path: 'other.docx' }, undefined, true)
  q('agent.export', { ...p, revision: a.revision + 1 }, undefined, true)
  const other = accepted(q, m, 'fictional-other')
  q('agent.export', { ...p, ...bind(other) }, undefined, true)
  assert.deepEqual(evidence(q, other), { status: 'unrecorded', items: [] })
  assert.equal(q('matter.get', { id: m.id }).records.length, before.records.length + 1)
})

test('confirmed history is preserved but file moved, changed, or same-byte replacement needs review', (t) => {
  const { req: q } = client(t)
  const [m] = q('matter.list')
  const a = accepted(q, m)
  for (const [index, modify] of [
    [0, (path) => renameSync(path, path + '.moved')],
    [1, (path) => appendFileSync(path, 'fictional edit')],
    [
      2,
      (path) => {
        const bytes = readFileSync(path)
        renameSync(path, path + '.old')
        writeFileSync(path, bytes, { flag: 'wx' })
      },
    ],
  ]) {
    const p = exportArgs(a, `fictional-change-${index}.docx`, `fictional-change-${index}`)
    const receipt = q('agent.export', p)
    modify(join(m.path, p.path))
    const replay = q('agent.export', p)
    assert.equal(replay.status, 'needs_review')
    assert.equal(replay.recordStatus, 'confirmed')
    assert.deepEqual(replay.file, receipt.file)
    assert.equal(replay.sha256, receipt.sha256)
    assert.equal(evidence(q, a).items.find((x) => x.requestId === p.requestId).status, 'needs_review')
    if (index === 0) assert.equal(existsSync(join(m.path, p.path)), false)
  }
})

test('intent write failure prevents new file; confirmation failure leaves durable pending and never recreates', (t) => {
  const { req: q, home } = client(t)
  const [m] = q('matter.list')
  const a = accepted(q, m)
  const notCreated = exportArgs(a, 'fictional-no-write.docx', 'fictional-no-write')
  sql(
    home,
    "CREATE TRIGGER interrupt_intent BEFORE INSERT ON export_receipts BEGIN SELECT RAISE(FAIL,'interrupted'); END;",
  )
  q('agent.export', notCreated, undefined, true)
  assert.equal(existsSync(join(m.path, notCreated.path)), false)
  assert.deepEqual(evidence(q, a), { status: 'unrecorded', items: [] })
  sql(home, 'DROP TRIGGER interrupt_intent;')
  const pending = exportArgs(a, 'fictional-pending.docx', 'fictional-pending')
  sql(
    home,
    "CREATE TRIGGER interrupt_confirmation BEFORE UPDATE ON export_receipts BEGIN SELECT RAISE(FAIL,'interrupted'); END;",
  )
  q('agent.export', pending, undefined, true)
  const path = join(m.path, pending.path)
  assert.ok(existsSync(path))
  const bytes = readFileSync(path)
  sql(home, 'DROP TRIGGER interrupt_confirmation;')
  const r = q('agent.export', pending)
  assert.equal(r.recordStatus, 'pending')
  assert.equal(r.status, 'needs_review')
  assert.equal(r.file, undefined)
  assert.deepEqual(readFileSync(path), bytes)
  assert.deepEqual(evidence(q, a).items, [r])
  unlinkSync(path)
  assert.deepEqual(q('agent.export', pending), r)
  assert.equal(existsSync(path), false)
})

test('existing target never overwritten; failed create keeps pending, even if later removed', (t) => {
  const { req: q } = client(t)
  const [m] = q('matter.list')
  const a = accepted(q, m)
  const p = exportArgs(a, 'fictional-existing.docx', 'fictional-existing')
  const old = q('agent.export', { ...bind(a), path: p.path })
  const path = join(m.path, p.path)
  const bytes = readFileSync(path)
  q('agent.export', p, undefined, true)
  const prior = q('agent.export', p)
  assert.equal(prior.recordStatus, 'pending')
  assert.equal(prior.status, 'needs_review')
  assert.deepEqual(readFileSync(path), bytes)
  assert.equal(prior.file, undefined)
  assert.equal(old.path, p.path)
  unlinkSync(path)
  q('agent.export', p)
  assert.equal(existsSync(path), false)
})
