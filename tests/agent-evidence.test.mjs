import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { appendFileSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:http'
import { Document, Packer, Paragraph } from 'docx'
import { client } from './support.mjs'

const bind = ({ id, taskId, revision }) => ({ id, taskId, revision })
const evidenceKey = ({ id, taskId }) => ({ id, taskId })
function assign(q, m, requestId, extra = {}) {
  return q('agent.assign', {
    id: m.id,
    branchId: m.branches[0].id,
    requestId,
    roleId: 'research',
    prompt: '虚构签收待核',
    ...extra,
  })
}

test('读证据不会创建任务库；同名案卷及受托身份不能读取另一案的历史', (t) => {
  const { req: q, home } = client(t)
  const [m] = q('matter.list')
  const db = join(home, 'demo', 'agents.sqlite')
  assert.ok(!existsSync(db))
  q('agent.evidence', { id: m.id, taskId: 'fictional-absent' }, undefined, true)
  assert.ok(!existsSync(db))
  const createdOther = q('matter.create', {
    name: '虚构同名测试初始目录',
    kind: '非诉',
    client: '虚构同名案',
    branchName: '咨询',
    requestId: 'fictional-other',
  })
  const other = q('matter.update', {
    id: createdOther.id,
    revision: createdOther.revision,
    requestId: 'fictional-same-name',
    name: m.name,
  })
  assert.equal(other.name, m.name)
  const task = assign(q, m, 'fictional-original')
  const unrelated = assign(q, other, 'fictional-other-task')
  assert.notEqual(task.id, unrelated.id)
  assert.equal(q('agent.evidence', evidenceKey(task)).adoption.status, 'unrecorded')
  q('agent.evidence', { id: other.id, taskId: task.taskId }, undefined, true)
  const token = q('grant.create', { id: m.id, hours: 1, label: '虚构委托', scope: 'record' }).token
  q('agent.evidence', evidenceKey(task), token, true)
  q('agent.evidence', { ...evidenceKey(task), beforeRevision: 0 }, undefined, true)
})

test('超过50次运行仍可逐页找回，采用恰一条记录且不创建文件；历史导出无任务回执不猜', (t) => {
  const { req: q, home } = client(t)
  const [m] = q('matter.list')
  const dir = () => readdirSync(m.path).sort()
  let task = assign(q, m, 'fictional-history', { roleId: 'manager' })
  const revisions = []
  const before = dir()
  for (let i = 0; i < 51; i++) {
    task = q('agent.run', bind(task))
    revisions.push(task.revision)
    if (i < 50) task = q('agent.review', { ...bind(task), action: 'return', feedback: '再次核对' })
  }
  const accepted = q('agent.review', { ...bind(task), action: 'accept' })
  assert.deepEqual(dir(), before)
  const current = q('matter.get', { id: m.id })
  assert.equal(current.records.length, m.records.length + 1)
  const baseline = readFileSync(join(home, 'demo', 'agents.sqlite'))
  const e = q('agent.evidence', evidenceKey(accepted))
  assert.equal(e.adoption.status, 'recorded')
  assert.equal(e.adoption.recordId, accepted.recordId)
  assert.equal(e.adoption.runRevision, task.revision)
  assert.equal(e.adoption.runStatus, 'recorded')
  assert.equal(e.runs.items.length, 50)
  const next = q('agent.evidence', { ...evidenceKey(accepted), beforeRevision: e.runs.nextBeforeRevision })
  assert.equal(next.runs.nextBeforeRevision, null)
  assert.deepEqual(
    [...e.runs.items, ...next.runs.items].map((r) => r.revision),
    revisions.toReversed(),
  )
  assert.equal(next.adoption.recordId, accepted.recordId)
  assert.equal(next.runs.items[0].externalReceipt.status, 'not_applicable')
  assert.ok(!('output' in next.runs.items[0]))
  assert.deepEqual(readFileSync(join(home, 'demo', 'agents.sqlite')), baseline)
  q('agent.export', { ...bind(accepted), path: '外部无法猜归属.docx' })
  assert.deepEqual(q('agent.evidence', evidenceKey(accepted)).exports, { status: 'unrecorded', items: [] })
  assert.deepEqual(q('matter.get', { id: m.id }), current)
  const olderStore = new DatabaseSync(join(home, 'demo', 'agents.sqlite'))
  try {
    olderStore.prepare('DELETE FROM outcomes WHERE task_id=? AND revision=?').run(task.taskId, task.revision)
  } finally {
    olderStore.close()
  }
  const missingRun = q('agent.evidence', evidenceKey(accepted))
  assert.equal(missingRun.adoption.status, 'recorded')
  assert.equal(missingRun.adoption.runStatus, 'unrecorded')
  assert.equal(missingRun.adoption.runRevision, null)
})

test('登记中断时仅显示待核，读证据不能自动恢复采用', (t) => {
  const { req: q, home } = client(t)
  const [m] = q('matter.list')
  const task = q('agent.run', bind(assign(q, m, 'fictional-interrupted')))
  const db = new DatabaseSync(join(home, 'demo', 'agents.sqlite'))
  try {
    db.exec(
      "CREATE TRIGGER interrupt_accept BEFORE UPDATE ON tasks BEGIN SELECT RAISE(FAIL,'interrupted'); END;",
    )
    q('agent.review', { ...bind(task), action: 'accept' }, undefined, true)
    db.exec('DROP TRIGGER interrupt_accept')
  } finally {
    db.close()
  }
  const written = q('matter.get', { id: m.id })
  const evidence = q('agent.evidence', evidenceKey(task))
  assert.equal(evidence.taskStatus, 'review')
  assert.equal(evidence.adoption.status, 'needs_review')
  assert.deepEqual(q('matter.get', { id: m.id }), written)
  const recovered = q('agent.review', { ...bind(task), action: 'accept' })
  assert.equal(q('agent.evidence', evidenceKey(recovered)).adoption.recordId, recovered.recordId)
  assert.deepEqual(q('matter.get', { id: m.id }), written)
})

test('仅本人登记后的改稿有凭据；之后的换件、移走、改稿及原件变更保留历史并待核', async (t) => {
  const { req: q } = client(t)
  const [m] = q('matter.list')
  const path = '虚构待核工作稿.docx'
  const file = { id: m.id, path }
  const encode = async (phrase) =>
    (
      await Packer.toBuffer(
        new Document({ sections: [{ children: [new Paragraph('前文。' + phrase + '。结尾')] }] }),
      )
    ).toString('base64')
  const original = '已验收',
    revised = '仅确认签收，仍待核验'
  const ref = m.records.find((r) => r.reference?.page === 2).reference
  q('doc.create', { ...file, base64: await encode(original) })
  const originalFile = q('doc.stat', file)
  const task = assign(q, m, 'fictional-correction', {
    reference: ref,
    correction: { path, version: 'sha256:' + originalFile.sha256, quote: original },
  })
  const run = q('agent.run', bind(task))
  const accepted = q('agent.review', { ...bind(run), action: 'accept' })
  const change = q('doc.save', {
    ...file,
    expectedSha256: originalFile.sha256,
    expectedFileId: originalFile.fileId,
    base64: await encode(revised),
  })
  const checked = q('agent.correction.inspect', bind(accepted))
  assert.equal(checked.after.version, 'sha256:' + change.sha256)
  assert.equal(q('agent.evidence', evidenceKey(task)).correction.status, 'unrecorded')
  const enrolled = q('agent.correction.record', { ...bind(accepted), stamp: checked.stamp, confirm: true })
  const read = () => q('agent.evidence', evidenceKey(enrolled))
  const verified = read()
  assert.equal(verified.adoption.recordId, accepted.recordId)
  assert.equal(verified.adoption.sourceStatus, 'matches_version')
  assert.equal(verified.correction.recordId, enrolled.correctionReceipt.recordId)
  assert.equal(verified.correction.status, 'recorded')
  assert.equal(verified.correction.fileStatus, 'matches_identity_and_version')
  assert.deepEqual(read(), verified)
  const saved = readFileSync(join(m.path, path))
  const displaced = join(m.path, '虚构暂存.docx')
  renameSync(join(m.path, path), displaced)
  const unknown = read()
  assert.equal(unknown.correction.status, 'needs_review')
  assert.equal(unknown.correction.recordStatus, 'recorded')
  writeFileSync(join(m.path, path), saved, { flag: 'wx' })
  assert.equal(read().correction.fileStatus, 'needs_review')
  renameSync(displaced, join(m.path, path))
  assert.equal(read().correction.status, 'recorded')
  appendFileSync(join(m.path, ref.path), '\n% synthetic change\n')
  assert.equal(read().adoption.sourceStatus, 'needs_review')
  assert.equal(read().correction.sourceStatus, 'needs_review')
  assert.equal(read().correction.recordId, enrolled.correctionReceipt.recordId)
  writeFileSync(join(m.path, path), Buffer.from(await encode('后续改稿'), 'base64'))
  assert.equal(read().correction.fileStatus, 'needs_review')
})

test('合成外接对话只返回连接元数据，读历史不发请求或声称外部业务已经交付', async (t) => {
  const { req: q, parallel } = client(t)
  let count = 0
  const fake = createServer((req, res) => {
    count++
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        model: 'fictional-model',
        choices: [{ finish_reason: 'stop', message: { content: '合成答复' } }],
      }),
    )
  })
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve, reject) => fake.close((err) => (err ? reject(err) : resolve()))))
  const p = q('connection.save', {
    kind: 'api',
    name: '虚构连接',
    preset: 'custom',
    protocol: 'chat',
    baseUrl: 'http://127.0.0.1:' + fake.address().port + '/v1',
    keyMode: 'none',
    model: 'fictional-model',
  })
  const [m] = q('matter.list')
  const task = assign(q, m, 'fictional-external')
  const arg = { ...bind(task), connectionId: p.id, connectionRevision: p.revision }
  const preview = q('connection.preview', arg)
  assert.equal(count, 0)
  const result = await parallel('connection.generate', {
    ...arg,
    approvalId: preview.approvalId,
    sourceStamp: preview.sourceStamp,
    confirm: true,
  })
  assert.equal(result.status, 'review')
  assert.equal(count, 1)
  const e = q('agent.evidence', evidenceKey(task))
  assert.equal(e.adoption.status, 'unrecorded')
  assert.equal(e.runs.items[0].externalReceipt.status, 'metadata_only')
  assert.equal(e.runs.items[0].externalReceipt.connectionId, p.id)
  assert.equal(e.runs.items[0].externalReceipt.reportedModel, 'fictional-model')
  assert.ok(!('output' in e.runs.items[0]))
  assert.equal(count, 1)
})
