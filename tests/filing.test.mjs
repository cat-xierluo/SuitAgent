import test from 'node:test'
import assert from 'node:assert/strict'
import { client } from './support.mjs'
import { join } from 'node:path'
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs'

test('演练单据不通过链接写入其他库，旧的普通请求号可继续用', { skip: process.platform === 'win32' }, (t) => {
  const {
    req,
    home,
    prepare: { id, revision, branchId },
  } = fixture(t)
  const target = join(home, 'unrelated.sqlite')
  writeFileSync(target, '')
  symlinkSync(target, join(home, 'demo', 'intake.sqlite'))
  assert.match(req('filing.list', { id }, undefined, true), /链接/)
  assert.equal(readFileSync(target).length, 0)
  req('work.record', {
    id,
    revision,
    branchId,
    requestId: 'filing-receipt-manual',
    note: '测试旧的请求号',
    minutes: 0,
  })
})

function fixture(t) {
  const { req, parallel, home } = client(t)
  const [a, b] = req('matter.list')
  const { id, revision } = a
  const { path, version } = a.records.find((r) => r.reference?.page === 2).reference
  const prepare = {
    id,
    branchId: a.branches[0].id,
    revision,
    requestId: 'firm-demo-01',
    counterparty: '虚构相对方',
    scope: '一审代理，仅演练',
    fee: '模拟固定费用 8,000 元',
    attachments: [{ path, version }],
  }
  return { req, parallel, home, a, b, prepare }
}
const confirmed = ({ filingId, snapshot: { id }, stamp }) => ({ filingId, id, stamp, confirm: true })

test('本人确认、模拟中断、同号查回、回执单独登记。不会重复收件或自动改变受托状态', async (t) => {
  const { req, parallel, a, b, prepare } = fixture(t)
  const { id, revision, branchId } = prepare
  const f = req('filing.prepare', prepare)
  assert.equal(f.status, 'prepared')
  assert.ok(f.stamp.startsWith('sha256:'))
  assert.equal(f.snapshot.client, a.client)
  assert.equal(f.snapshot.branchId, branchId)
  assert.doesNotMatch(JSON.stringify(f), /签收数量|案件分析报告正文/)
  assert.equal(JSON.stringify(f).includes(a.path), false)
  assert.deepEqual(f, req('filing.prepare', prepare))
  req('filing.prepare', { ...prepare, fee: '另一费用' }, undefined, true)
  const yes = confirmed(f)
  const query = { id, filingId: f.filingId }
  req('filing.reconcile', query, undefined, true)
  req('filing.confirm', { ...yes, id: b.id }, undefined, true)
  req('filing.confirm', { ...yes, stamp: yes.stamp + 'x' }, undefined, true)
  req('filing.confirm', { ...yes, confirm: false }, undefined, true)
  req('filing.confirm', { ...yes, account: '另一个账号' }, undefined, true)
  req('filing.record', { ...yes, revision }, undefined, true)
  const waiting = req('filing.confirm', { ...yes, simulateInterruption: true })
  assert.equal(waiting.status, 'checking')
  assert.equal(waiting.receipt, null)
  assert.ok(waiting.confirmedAt)
  assert.deepEqual(req('filing.list', { id, branchId }), [waiting])
  assert.deepEqual(req('filing.list', { id, branchId: a.branches[1].id }), [])
  assert.deepEqual(req('filing.list', { id: b.id }), [])
  req('filing.prepare', { ...prepare, requestId: 'retry' }, undefined, true)
  req('filing.confirm', yes, undefined, true)
  req('filing.discard', yes, undefined, true)
  const received = req('filing.reconcile', query)
  assert.equal(received.status, 'received')
  assert.match(received.receipt.number, /^DEMO-/)
  assert.equal(received.receipt.stamp, f.stamp)
  assert.equal(received.receipt.filingId, f.filingId)
  assert.deepEqual(req('filing.reconcile', query), received)
  assert.deepEqual(req('filing.confirm', yes), received)
  assert.deepEqual(req('matter.get', { id }), a)
  req('filing.record', { ...yes, revision: revision + 1 }, undefined, true)
  req(
    'work.record',
    { id, branchId, revision, requestId: 'filing-receipt-' + f.filingId, minutes: 0, note: '假收件' },
    undefined,
    true,
  )
  const record = await Promise.all(
    Array.from({ length: 3 }, () => parallel('filing.record', { ...yes, revision })),
  )
  assert.ok(record[0].recordId)
  assert.deepEqual(record[0], record[2])
  const updated = req('matter.get', { id })
  assert.equal(updated.revision, revision + 1)
  assert.equal(updated.records.length, a.records.length + 1)
  assert.equal(updated.records[0].id, record[0].recordId)
  assert.ok(updated.records[0].note.includes(received.receipt.number))
  assert.equal(updated.records[0].minutes, 0)
  assert.deepEqual(updated.engagement, a.engagement)
  assert.equal(updated.accepted, a.accepted)
  assert.deepEqual(updated.branches, a.branches)
  assert.deepEqual(req('matter.get', { id: b.id }), b)
})
test('同名换件、跨案、缺少字段和旧版拒绝。撤单后可重做，原单仍可查', async (t) => {
  const { req, parallel, a, b, prepare: p } = fixture(t)
  const { id, branchId, revision, attachments } = p
  for (const delta of [
    { revision: revision - 1 },
    { branchId: b.branches[0].id },
    { fee: '' },
    { attachments: [] },
    { attachments: [...attachments, ...attachments] },
    { attachments: [{ ...attachments[0], path: '../' + attachments[0].path }] },
    { destination: '未知' },
  ]) {
    req('filing.prepare', { ...p, ...delta }, undefined, true)
  }
  const f = req('filing.prepare', p)
  req('filing.prepare', { ...p, requestId: 'parallel' }, undefined, true)
  writeFileSync(join(a.path, attachments[0].path), '换版演示')
  assert.match(req('filing.confirm', confirmed(f), undefined, true), /换版/)
  assert.equal(req('filing.list', { id })[0].status, 'prepared')
  assert.equal(req('filing.discard', confirmed(f)).status, 'discarded')
  req('filing.confirm', confirmed(f), undefined, true)
  const material = req('library.scan', { id, deep: true }).items.find((it) => it.path === attachments[0].path)
  const [newer, other] = await Promise.all(
    [1, 2].map(() =>
      parallel('filing.prepare', {
        ...p,
        requestId: 'new',
        attachments: [{ path: material.path, version: material.version }],
      }),
    ),
  )
  assert.deepEqual(newer, other)
  req('work.record', { id, branchId, revision, requestId: 'change', minutes: 0, note: '代理范围待核' })
  req('filing.confirm', confirmed(newer), undefined, true)
  assert.deepEqual(
    req('filing.list', { id }).map((f) => f.status),
    ['prepared', 'discarded'],
  )
})
test('模拟收案只在演示区对本人开放，原卷受托人不能查看收费、准备或提交', async (t) => {
  const { req, parallel, a, prepare } = fixture(t)
  const { id } = a
  const { token } = req('grant.create', { id, scope: 'record', hours: 1, label: '仅登记' })
  const personal = client(t, false).req
  const caps = personal('capabilities')
  assert.ok(!caps.operations.some((name) => name.startsWith('filing.')))
  const f = req('filing.prepare', prepare)
  const yes = confirmed(f)
  for (const operation of ['prepare', 'confirm', 'reconcile', 'record', 'discard', 'list']) {
    const op = 'filing.' + operation
    const p = operation === 'prepare' ? prepare : operation === 'list' ? { id } : yes
    req(op, p, token, true)
    personal(op, p, undefined, true)
  }
  const [one, two] = await Promise.all([parallel('filing.confirm', yes), parallel('filing.confirm', yes)])
  assert.equal(one.status, 'received')
  assert.deepEqual(one, two)
  assert.equal(req('filing.list', { id }).length, 1)
})

test('大于正文预览上限的材料仍按选件摘要流式复验', (t) => {
  const { a, req, prepare } = fixture(t)
  const path = '大图扫描样本.bin'
  writeFileSync(join(a.path, path), Buffer.alloc(25 * 1024 * 1024, 5))
  const item = req('library.scan', { id: a.id }).items.find((it) => it.path === path)
  assert.ok(item.version, '案卷扫描可核验 25 MiB 材料')
  const f = req('filing.prepare', { ...prepare, attachments: [{ path, version: item.version }] })
  assert.equal(req('filing.confirm', confirmed(f)).status, 'received')
})
