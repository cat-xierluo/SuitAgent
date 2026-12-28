import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { existsSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { client } from './support.mjs'

const binding = ({ id, taskId, revision }) => ({ id, taskId, revision })
const review = (t, action, feedback) => ({ ...binding(t), action, feedback })
function start(t) {
  const { req: q, parallel } = client(t)
  const [m, other] = q('matter.list')
  const { id } = m
  const branchId = m.branches.find((b) => !b.done).id
  const ref = m.records.find((r) => r.reference?.page === 2).reference
  const args = (roleId, requestId, opts = {}) => ({
    id,
    branchId,
    roleId,
    requestId,
    prompt: '签收与回单相关事实',
    ...opts,
  })
  const assign = (...a) => q('agent.assign', args(...a))
  const run = (t) => q('agent.run', binding(t))
  const snapshot = () => q('app.snapshot')
  const list = () => q('agent.list', { id }).tasks
  const deny = (op, p, token) => q(op, p, token, true)
  const ledger = () => readFileSync(join(m.path, '案卷台账.json'), 'utf8')
  return { q, parallel, deny, m, other, id, branchId, ref, args, assign, run, snapshot, list, ledger }
}

test('预览、收件、阅读和交办共用同一版，已换件、越权和归档拒绝收件', (t) => {
  const { req: q, home } = client(t)
  const m = q('matter.list')[0]
  const binding = { id: m.id, revision: m.revision }
  const source = join(realpathSync(home), '签收材料.txt')
  const sources = [source]
  writeFileSync(source, '验收前版本')
  const old = q('file.intake', { sources }).items
  assert.ok(!existsSync(join(m.path, '00 收件', '签收材料.txt')))
  writeFileSync(source, '签收回单只确认数量。')
  q('file.import', { ...binding, sources, expected: old }, undefined, true)
  const expected = q('file.intake', { sources }).items
  const { saved } = q('file.import', { ...binding, sources, expected })
  const { path, version } = saved[0]
  assert.equal(version, expected[0].version)
  assert.equal(version, q('file.read', { id: m.id, path }).version)
  assert.ok(!q('file.import', { ...binding, sources, expected }).saved[0].created)
  const task = q('agent.assign', {
    id: m.id,
    branchId: m.branches[0].id,
    requestId: 'intake-1',
    prompt: '摘录数量',
    reference: { path, version },
    roleId: 'research',
  })
  const result = q('agent.run', { id: m.id, taskId: task.taskId, revision: task.revision })
  assert.equal(result.sources[0].version, version)
  assert.equal(result.status, 'review')
  assert.equal(q('matter.get', { id: m.id }).revision, m.revision)
  const { token } = q('grant.create', { scope: 'record', hours: 1, label: '虚构助理', id: m.id })
  q('file.intake', { sources }, token, true)
  q('file.import', { ...binding, expected, sources }, token, true)
  const archived = q('matter.update', { ...binding, requestId: 'archive-1', status: 'archived' })
  q('file.import', { ...binding, revision: archived.revision, expected, sources }, undefined, true)
})
test('仅采用后可新建 Word 工作稿，保留出处和文本，拒绝同名、换件与跨案', (t) => {
  const { q, m, other, id, ref, assign, run, deny, ledger } = start(t)
  const prompt = '核对签收与验收 <附件 A & B>，<w:br/>'
  const first = run(assign('writer', 'writer-for-docx', { reference: ref, prompt }))
  const path = '交回工作稿.docx'
  deny('agent.export', { ...binding(first), path })
  const accepted = q('agent.review', review(first, 'accept'))
  const params = { ...binding(accepted), path }
  deny('agent.export', { ...params, id: other.id })
  deny('agent.export', { ...params, path: '../错误.docx' })
  const before = ledger()
  const file = q('agent.export', params)
  const saved = readFileSync(join(m.path, path))
  assert.equal(file.sha256, q('doc.stat', { id, path }).sha256)
  const content = q('file.read', { id, path }).text
  for (const part of [m.name, prompt, ref.path, ref.version, accepted.recordId, '页码：2', '待律师复核'])
    assert.ok(content.includes(part), part + ' 应保留')
  deny('agent.export', params)
  assert.deepEqual(readFileSync(join(m.path, path)), saved)
  writeFileSync(join(m.path, ref.path), '替换原件')
  deny('agent.export', { ...params, path: '旧材料.docx' })
  assert.ok(!existsSync(join(m.path, '旧材料.docx')))
  assert.equal(ledger(), before)
})

test('三个岗位同时交办、同时交回、接连采纳。同一回执并发重试只落一次，桌面投影不包含报告', async (t) => {
  const { q, parallel, m, id, ref, args, snapshot, list, ledger } = start(t)
  const before = ledger()
  assert.deepEqual(snapshot().agentInbox, [])
  assert.ok(!existsSync(join(snapshot().workspace, 'agents.sqlite')))
  const queue = await Promise.all(
    ['manager', 'research', 'writer'].map((role) =>
      parallel('agent.assign', args(role, role, { reference: { ...ref, quote: '签收' } })),
    ),
  )
  assert.equal(new Set(queue.map((q) => q.taskId)).size, 3)
  assert.equal(queue[0].reference.page, 2)
  assert.equal(
    q('agent.assign', args('research', 'research', { reference: { ...ref, quote: '签收' } })).taskId,
    queue[1].taskId,
  )
  const done = await Promise.all(queue.map((t) => parallel('agent.run', binding(t))))
  assert.equal(ledger(), before)
  const first = snapshot()
  assert.equal(first.agentProblem, false)
  assert.equal(first.agentInbox.filter((v) => v.status === 'review').length, 3)
  assert.ok(first.agentInbox.every((v) => v.id === id && v.prompt && !v.output && !v.sources))
  assert.match(done[0].output, /案管行动清单/)
  assert.match(done[1].output, /签收/)
  assert.match(done[2].output, /编辑提纲/)
  for (const t of done) {
    assert.equal(t.engine, 'local')
    assert.equal(t.sources[0].version, ref.version)
    assert.equal(t.sources[0].quote, '签收')
    assert.equal(t.sources[0].page, 2)
  }
  const receipts = await Promise.all(
    [...done, done[1]].map((t) => parallel('agent.review', review(t, 'accept'))),
  )
  assert.equal(receipts[3].recordId, receipts[1].recordId)
  assert.equal(new Set(receipts.map((t) => t.recordId)).size, 3)
  const current = q('matter.get', { id })
  assert.equal(current.revision, m.revision + 3)
  assert.equal(current.records.length, m.records.length + 3)
  for (const a of receipts) {
    const record = current.records.find((r) => r.id === a.recordId)
    assert.equal(record.reference.page, 2)
    assert.equal(record.reference.path, ref.path)
    assert.ok(record.note.includes(a.output))
    assert.equal(record.actor, '我')
  }
  assert.equal(snapshot().agentInbox.length, 0)
  assert.ok(list().every((t) => t.status === 'accepted'))
})

test('两个 CLI 用同一修订并发采用和退回，只有一个决定生效，案卷记录与任务一致', async (t) => {
  const { q, parallel, m, id, assign, run, list } = start(t)
  let recorded = 0
  for (let i = 0; i < 4; i++) {
    const task = run(assign('manager', 'race-' + i))
    const commands = [review(task, 'accept'), review(task, 'return', '请补充原件依据')]
    if (i % 2) commands.reverse()
    const results = await Promise.allSettled(commands.map((p) => parallel('agent.review', p)))
    const ok = results.filter((r) => r.status === 'fulfilled')
    const failed = results.filter((r) => r.status === 'rejected')
    assert.equal(ok.length, 1)
    assert.equal(failed.length, 1)
    assert.equal(failed[0].reason.code, 2)
    const final = list().find((r) => r.taskId === task.taskId)
    assert.equal(final.status, ok[0].value.status)
    assert.equal(final.revision, task.revision + 1)
    const current = q('matter.get', { id })
    if (final.status === 'accepted') {
      recorded++
      assert.ok(current.records.some((r) => r.id === final.recordId))
    } else {
      assert.equal(final.status, 'returned')
      assert.ok(!final.recordId)
    }
    assert.equal(current.records.length, m.records.length + recorded)
    assert.equal(current.revision, m.revision + recorded)
  }
})

test('退回换版后重新核对。旧产出和来源可查，结论、交接与角色各按原版本处理', (t) => {
  const { q, m, id, ref, other, assign, run, deny, ledger } = start(t)
  const before = ledger()
  const path = '签收说明.txt'
  const f = join(m.path, path)
  writeFileSync(f, '交接时已签收。\n首版独有标志')
  const version = q('file.read', { id, path }).version
  const original = assign('research', 'query', { reference: { path, version, quote: '首版独有标志' } })
  const role = q('agent.list').roles.find((x) => x.roleId === 'research')
  q('agent.role', { ...role, name: '材料复核', instruction: '检查签收时间并标出疑点' })
  const first = run(original)
  assert.equal(first.roleName, role.name)
  assert.equal(first.sources[0].quote, '首版独有标志')
  const child = assign('writer', 'child', { parentId: first.taskId })
  const prompt = q('agent.preview', binding(child))
  assert.match(prompt.prompt, /首版独有标志/)
  const draft = run(child)
  assert.match(draft.output, /首版独有标志/)
  const returned = q('agent.review', review(first, 'return', '核对第二版签收人'))
  assert.match(deny('agent.review', review(draft, 'accept')), /上游/)
  writeFileSync(f, '第二版独有标志，签收需要复核。')
  const next = run(returned)
  assert.notEqual(next.sources[0].version, version)
  assert.doesNotMatch(next.output, /首版独有标志/)
  assert.match(next.output, /第二版独有标志/)
  const { runs, events } = q('agent.history', binding(next))
  assert.deepEqual(
    runs.map((v) => v.output),
    [next.output, first.output],
  )
  assert.ok(events.some((e) => e.detail === '核对第二版签收人'))
  assert.equal(ledger(), before)
  const second = assign('research', 'fresh', { reference: { ...ref, quote: '杜撰的用户文本' } })
  assert.equal(second.roleName, '材料复核')
  const real = run(second)
  assert.doesNotMatch(real.output, /杜撰的用户文本/)
  assert.notEqual(real.sources[0].quote, '杜撰的用户文本')
  deny('agent.history', { ...binding(next), id: other.id })
  deny('agent.review', review(first, 'accept'))
  writeFileSync(f, '后续材料刚替换')
  deny('agent.review', review(next, 'accept'))
  assert.equal(ledger(), before)
})

test('非助理的同案新增记录会使旧结果过期，撤权、换案、结束程序及归档阻断交办', (t) => {
  const { q, m, id, other, args, branchId, assign, run, deny, snapshot, list } = start(t)
  const grant = q('grant.create', { id, label: '协作', scope: 'record', hours: 1 })
  deny(
    'work.record',
    { id, branchId, revision: m.revision, requestId: 'agent-accept-reserved', note: '受托登记', minutes: 1 },
    grant.token,
  )
  const first = run(assign('manager', 'first'))
  const base = binding(first)
  for (const op of [
    'app.snapshot',
    'agent.models',
    'agent.list',
    'agent.assign',
    'agent.role',
    'agent.history',
    'agent.run',
    'agent.review',
    'agent.preview',
    'agent.generate',
  ]) {
    assert.match(deny(op, { ...base, action: 'accept' }, grant.token), /授权/)
  }
  deny('agent.assign', args('manager', 'wrong', { branchId: other.branches[0].id }))
  const saved = q(
    'work.record',
    { id, branchId, revision: m.revision, requestId: 'human-first', note: '客户确认已收。', minutes: 6 },
    grant.token,
  )
  assert.equal(saved.revision, m.revision + 1)
  q('grant.revoke', { grantId: grant.grantId })
  deny('matter.get', { id }, grant.token)
  assert.match(deny('agent.review', review(first, 'accept')), /变化/)
  deny('agent.assign', args('writer', 'stale-parent', { parentId: first.taskId }))
  const returned = q('agent.review', review(first, 'return', '先核对新记录'))
  const current = run(returned)
  assert.equal(current.matterRevision, saved.revision)
  const ended = q('branch.update', { id, branchId, done: true, requestId: 'done', revision: saved.revision })
  deny('agent.review', review(current, 'accept'))
  assert.equal(q('agent.review', review(current, 'cancel')).status, 'cancelled')
  deny('agent.assign', args('research', 'ended'))
  const branch = m.branches.find((b) => b.id !== branchId && !b.done)
  const next = assign('writer', 'other-proc', { branchId: branch.id })
  const archive = q('matter.update', {
    id,
    revision: ended.revision,
    requestId: 'archive',
    status: 'archived',
  })
  assert.equal(archive.status, 'archived')
  assert.deepEqual(list(), [])
  assert.deepEqual(snapshot().agentInbox, [])
  deny('agent.run', binding(next))
  deny('agent.history', binding(next))
})

test('预览不联网、不改卷。单次确认与案卷快照绑定，撤单释放真实文件的移动保护', (t) => {
  const { q, m, id, assign, branchId, deny, ledger } = start(t)
  const path = '移动材料.txt'
  writeFileSync(join(m.path, path), '本地试验材料，签收。')
  const version = q('file.read', { id, path }).version
  const plan = { id, items: [{ path, version, target: '可移动.txt' }] }
  assert.equal(q('file.plan', plan).canApply, true)
  const before = ledger()
  const item = assign('writer', 'guard', { reference: { path, version } })
  assert.equal(q('file.plan', plan).canApply, false)
  const preview = q('agent.preview', binding(item))
  assert.match(preview.prompt, /本地试验材料/)
  assert.ok(preview.system && preview.sourceStamp)
  assert.equal(ledger(), before)
  const request = {
    ...binding(item),
    model: 'fixture',
    modelDigest: 'fixture',
    sourceStamp: preview.sourceStamp,
  }
  assert.match(deny('agent.generate', request), /未确认/)
  q('branch.update', { id, branchId, revision: m.revision, requestId: 'after-preview', next: '补一份新材料' })
  assert.match(deny('agent.generate', { ...request, confirm: true }), /未确认/)
  assert.notEqual(q('agent.preview', binding(item)).sourceStamp, preview.sourceStamp)
  q('agent.review', review(item, 'cancel'))
  assert.equal(q('file.plan', plan).canApply, true)
})

test('助理数据库故障不会使案件和日历不可读，也不会默认放行移动', (t) => {
  const { q, snapshot, id, m, deny } = start(t)
  const { workspace, matters, events } = snapshot()
  writeFileSync(join(workspace, 'agents.sqlite'), 'broken fixture')
  const data = snapshot()
  assert.equal(data.agentProblem, true)
  assert.deepEqual(data.matters, matters)
  assert.deepEqual(data.events, events)
  assert.equal(q('matter.get', { id }).revision, m.revision)
  deny('agent.list', {})
  const path = '普通.txt'
  writeFileSync(join(m.path, path), '新件')
  const { version } = q('file.read', { id, path })
  assert.match(deny('file.plan', { id, items: [{ path, version, target: '其他.txt' }] }), /核对助理任务/)
})
