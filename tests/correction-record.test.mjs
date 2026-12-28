import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { appendFileSync, renameSync, writeFileSync } from 'node:fs'
import { Document, Header, Packer, Paragraph } from 'docx'
import { client } from './support.mjs'

const header = '关于设备签收。'
const original = '买方已经验收合格'
const revised = '回单只记载签收，是否完成验收仍需核实'
const footer = '。以上仅供讨论。'
const encode = async (quote, prefix = header) =>
  (
    await Packer.toBuffer(
      new Document({ sections: [{ children: [new Paragraph(prefix + quote + footer)] }] }),
    )
  ).toString('base64')
const taskKey = ({ taskId, id, revision }) => ({ taskId, id, revision })

test('认可建议与实际改稿分别核对。全文其他变化、旧预览与代确认不能登记，回执中断可以恢复', async (t) => {
  const { req: q, home } = client(t)
  const [m, other] = q('matter.list')
  const branchId = m.branches[0].id
  const reference = m.records.find((r) => r.reference?.page === 2).reference
  const f = { id: m.id, path: '仅一处改稿.docx' }
  q('doc.create', { ...f, base64: await encode(original) })
  const read = () => q('doc.read', f)
  const change = async (quote, prefix) => {
    const before = read()
    q('doc.save', {
      ...f,
      expectedSha256: before.sha256,
      expectedFileId: before.fileId,
      base64: await encode(quote, prefix),
    })
    return read()
  }
  const correction = { path: f.path, version: 'sha256:' + read().sha256, quote: original }
  const task = q('agent.assign', {
    id: m.id,
    branchId,
    roleId: 'research',
    requestId: 'a-correction',
    prompt: '请核对',
    reference,
    correction,
  })
  const outcome = q('agent.run', taskKey(task))
  const inspect = 'agent.correction.inspect',
    record = 'agent.correction.record'
  q(inspect, taskKey(outcome), undefined, true)
  const accepted = q('agent.review', { ...taskKey(outcome), action: 'accept' })
  const key = taskKey(accepted)
  assert.ok(!accepted.correctionReceipt)
  assert.match(q(inspect, key, undefined, true), /交办版本/)
  const count = q('matter.get', { id: m.id }).records.length
  const token = q('grant.create', { id: m.id, hours: 1, label: '虚构', scope: 'record' }).token
  q(
    'work.record',
    {
      id: m.id,
      requestId: 'agent-correction-' + task.taskId,
      branchId,
      revision: q('matter.get', { id: m.id }).revision,
      note: '代写',
      minutes: 0,
    },
    undefined,
    true,
  )
  await change(revised, '另一个案卷。')
  assert.match(q(inspect, key, undefined, true), /选段外/)
  await change(revised)
  const first = q(inspect, key)
  assert.equal(first.after.quote, revised)
  q(inspect, key, token, true)
  q(inspect, { ...key, id: other.id }, undefined, true)
  const confirm = { ...key, stamp: first.stamp, confirm: true }
  q(record, confirm, token, true)
  q(record, { ...confirm, confirm: false }, undefined, true)
  q(record, { ...confirm, after: { quote: '伪造' } }, undefined, true)
  const actual = await change(revised + '并核原件')
  assert.match(q(record, confirm, undefined, true), /重新核对/)
  assert.equal(q('matter.get', { id: m.id }).records.length, count)
  const latest = q(inspect, key)
  assert.equal(latest.after.version, 'sha256:' + actual.sha256)
  const yes = { ...confirm, stamp: latest.stamp }
  const db = new DatabaseSync(join(home, 'demo', 'agents.sqlite'))
  try {
    db.exec(
      "CREATE TRIGGER simulate_stop BEFORE UPDATE ON tasks BEGIN SELECT RAISE(FAIL,'interrupted'); END;",
    )
    q(record, yes, undefined, true)
    db.exec('DROP TRIGGER simulate_stop')
  } finally {
    db.close()
  }
  const saved = q('matter.get', { id: m.id })
  assert.equal(saved.records.length, count + 1)
  const fresh = saved.records[0]
  assert.equal(fresh.reference.quote, revised + '并核原件')
  assert.equal(fresh.reference.version, latest.after.version)
  assert.ok(fresh.note.includes(original) && fresh.note.includes(reference.version))
  assert.deepEqual(read(), actual)
  const late = await change('后续修改')
  assert.equal(q(inspect, key).recordId, fresh.id)
  const done = q(record, yes)
  assert.equal(done.correctionReceipt.recordId, fresh.id)
  assert.equal(done.correctionReceipt.after.quote, fresh.reference.quote)
  assert.deepEqual(q(record, yes), done)
  q(record, confirm, undefined, true)
  assert.deepEqual(q('matter.get', { id: m.id }), saved)
  assert.deepEqual(read(), late)
})

async function savedCorrection(t, fileName = '复核用工作稿.docx', withHeader = false) {
  const { req: q, home } = client(t)
  const [m] = q('matter.list'),
    branchId = m.branches[0].id
  const file = { id: m.id, path: fileName }
  const pack = async (body, identity = '青禾采购争议') =>
    withHeader
      ? (
          await Packer.toBuffer(
            new Document({
              sections: [
                {
                  headers: { default: new Header({ children: [new Paragraph(identity)] }) },
                  children: [new Paragraph(header + body + footer)],
                },
              ],
            }),
          )
        ).toString('base64')
      : encode(body)
  q('doc.create', { ...file, base64: await pack(original) })
  const read = () => q('doc.read', file)
  const reference = m.records.find((r) => r.reference?.page === 2).reference
  const created = q('agent.assign', {
    id: m.id,
    branchId,
    roleId: 'research',
    requestId: 'review-working-copy',
    prompt: '请核对验收表述',
    reference,
    correction: { path: file.path, version: 'sha256:' + read().sha256, quote: original },
  })
  const run = q('agent.run', taskKey(created))
  const decision = q('agent.review', { ...taskKey(run), action: 'accept' })
  const key = taskKey(decision)
  const current = () => q('matter.get', { id: m.id })
  const replace = async (chapter, identity) => {
    const tmp = join(m.path, '替换工作稿.docx')
    writeFileSync(tmp, Buffer.from(await pack(chapter, identity), 'base64'), { flag: 'wx' })
    renameSync(tmp, join(m.path, file.path))
  }
  return { q, home, m, branchId, reference, key, current, replace, decision }
}

test('新文书的同路径和相同正文不能掩盖改过的页眉，身份更换须可见', async (t) => {
  const { q, key, replace, current } = await savedCorrection(t, '核对页眉.docx', true)
  const count = current().records.length
  await replace(revised, '另一宗案的当事人')
  assert.match(q('agent.correction.inspect', key, undefined, true), /页眉|正文外/)
  assert.equal(current().records.length, count)
  await replace(revised)
  const checked = q('agent.correction.inspect', key)
  assert.equal(checked.after.quote, revised)
  assert.equal(checked.fileIdentityChanged, true)
  const done = q('agent.correction.record', { ...key, stamp: checked.stamp, confirm: true })
  assert.equal(done.correctionReceipt.fileIdentityChanged, true)
  assert.match(current().records[0].note, /文件标识/)
})

for (const archive of [false, true]) {
  test(`台账成功后任务保存中断，${archive ? '案件归档' : '程序办结'}仍只补登记回执`, async (t) => {
    const { q, home, key, replace, current, m, branchId } = await savedCorrection(t)
    await replace(revised)
    const inspection = q('agent.correction.inspect', key)
    const payload = { ...key, stamp: inspection.stamp, confirm: true }
    const db = new DatabaseSync(join(home, 'demo', 'agents.sqlite'))
    try {
      db.exec(
        "CREATE TRIGGER fail_registration BEFORE UPDATE ON tasks BEGIN SELECT RAISE(FAIL,'interrupted'); END;",
      )
      q('agent.correction.record', payload, undefined, true)
      db.exec('DROP TRIGGER fail_registration')
    } finally {
      db.close()
    }
    const written = current()
    const recordId = written.records[0].id
    assert.equal(written.records[0].reference.quote, revised)
    const req = { id: m.id, revision: written.revision, requestId: 'close-after-receipt' }
    if (archive) q('matter.update', { ...req, status: 'archived' })
    else q('branch.update', { ...req, branchId, done: true })
    const closed = current()
    assert.equal(q('agent.correction.inspect', key).recordId, recordId)
    q('agent.correction.record', { ...payload, stamp: 'old' }, undefined, true)
    const restored = q('agent.correction.record', payload)
    assert.equal(restored.correctionReceipt.recordId, recordId)
    assert.deepEqual(q('agent.correction.record', payload), restored)
    assert.deepEqual(current(), closed)
  })
}

test('认可后 PDF 变化须重看，只有本人能按旧决定核定，不能声称依据新原件', async (t) => {
  const { q, m, reference, key, current, replace, decision } = await savedCorrection(t)
  const pdf = join(m.path, reference.path)
  const count = current().records.length
  await replace(revised)
  const fresh = q('agent.correction.inspect', key)
  appendFileSync(pdf, '\n% replacement two\n')
  const op = 'agent.correction.record'
  q(op, { ...key, stamp: fresh.stamp, confirm: true }, undefined, true)
  const changed = q('agent.correction.inspect', key)
  assert.equal(changed.needsSourceConfirmation, true)
  assert.equal(changed.sources[0].version, reference.version)
  assert.equal(changed.observedSourceVersion, q('file.read', { id: m.id, path: reference.path }).version)
  const request = { ...key, stamp: changed.stamp, confirm: true }
  q(op, request, undefined, true)
  q(op, { ...request, acknowledgePriorSource: false }, undefined, true)
  appendFileSync(pdf, '\n% replacement three\n')
  const ack = { ...request, acknowledgePriorSource: true }
  q(op, ack, undefined, true)
  assert.equal(current().records.length, count)
  const last = q('agent.correction.inspect', key)
  const ok = q(op, { ...ack, stamp: last.stamp }).correctionReceipt
  assert.equal(ok.sources[0].version, reference.version)
  assert.equal(ok.decision, decision.recordId)
  assert.equal(ok.needsSourceConfirmation, true)
  assert.notEqual(ok.observedSourceVersion, reference.version)
  assert.ok(current().records[0].note.includes('仅按原决定'))
  assert.equal(current().records.length, count + 1)
})
