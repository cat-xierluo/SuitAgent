import test from 'node:test'
import assert from 'node:assert/strict'
import { client } from './support.mjs'
import { join } from 'node:path'
import { readFileSync, readdirSync, mkdirSync } from 'node:fs'
test('四件五条，关窗登记回电，并行重试只落一次，按请求接手', async (t) => {
  const { req, parallel } = client(t)
  const list = req('matter.list')
  assert.equal(list.length, 4)
  assert.equal(list.flatMap((m) => m.branches).length, 5)
  const [a] = list
  const summary = req('client.summary', { client: a.client })
  const info = {
    id: a.id,
    revision: a.revision,
    branchId: a.branches[1].id,
    minutes: 15,
    note: '已回电，担保材料尚未齐备。',
    reviewAt: '2026-12-25',
    requestId: 'R8',
  }
  const results = await Promise.all(Array.from({ length: 6 }, () => parallel('work.record', info)))
  for (const r of results) assert.deepEqual(r, results[0])
  const next = req('matter.get', { id: a.id })
  assert.equal(next.revision, a.revision + 1)
  assert.equal(next.records.length, a.records.length + 1)
  assert.deepEqual(next.branches[0], a.branches[0])
  assert.equal(next.branches[1].reviewAt, info.reviewAt)
  assert.equal(req('client.summary', { client: a.client }).minutes, summary.minutes + 15)
  assert.deepEqual(req('receipt.get', { requestId: 'R8' }).result, next)
  assert.deepEqual(JSON.parse(readFileSync(join(next.path, '案卷台账.json'), 'utf8')).matter, next)
  req('work.record', { ...info, note: '相同号不同意思' }, undefined, true)
  req('work.record', { ...info, requestId: 'old' }, undefined, true)
  assert.equal(req('matter.get', { id: a.id }).revision, next.revision)
})
test('授权按案生效，不可冒用身份，撤权后原回执也拒绝', (t) => {
  const { req } = client(t)
  const [a, b] = req('matter.list')
  const g = { label: '案管助理', id: a.id, hours: 2 }
  const { token: read } = req('grant.create', { ...g, scope: 'read' })
  const { token, grantId } = req('grant.create', { ...g, scope: 'record' })
  const visible = req('matter.list', {}, read)
  assert.deepEqual(
    visible.map((m) => m.id),
    [a.id],
  )
  assert.equal(visible[0].path, undefined)
  req('matter.get', { id: b.id }, token, true)
  const q = {
    id: a.id,
    revision: a.revision,
    branchId: a.branches[1].id,
    minutes: 15,
    note: '回电',
    requestId: 'granttest',
  }
  req('work.record', q, read, true)
  req('work.record', { ...q, actor: '我' }, token, true)
  req('work.record', { ...q, done: true }, token, true)
  req('work.record', { ...q, id: b.id }, token, true)
  req('app.snapshot', {}, token, true)
  const changed = req('work.record', q, token)
  assert.match(changed.records[0].actor, /案管助理/)
  assert.equal(changed.path, undefined)
  assert.equal(req('receipt.get', { requestId: q.requestId }, token).result.path, undefined)
  req('receipt.get', { requestId: 'demo-v1-1-progress' }, token, true)
  req('grant.revoke', { grantId })
  req('work.record', q, token, true)
  req('receipt.get', { requestId: q.requestId }, token, true)
  req('matter.list', {}, token, true)
  req('matter.list', {}, '', true)
})
test('连接旧卷不改文件。接管、受托、立案、归档与续办独立', (t) => {
  const { req, home } = client(t, false)
  assert.deepEqual(req('matter.list'), [])
  const path = join(home, '外部测试案卷')
  mkdirSync(path)
  const a = req('matter.connect', { path, requestId: 'connect' })
  assert.equal(a.writable, false)
  assert.deepEqual(readdirSync(path), [])
  const b = req('matter.adopt', {
    id: a.id,
    revision: a.revision,
    name: '示例',
    client: '甲',
    branchName: '接谈',
    kind: '诉讼',
    requestId: 'adopt',
  })
  assert.equal(b.accepted, false)
  const c = req('matter.update', { id: b.id, revision: b.revision, accepted: true, requestId: 'accept' })
  assert.equal(c.engagement.firm, '待核')
  const d = req('matter.update', {
    id: b.id,
    revision: c.revision,
    status: 'archived',
    engagement: { firm: '已完成' },
    requestId: 'archive',
  })
  assert.equal(d.engagement.contract, '待核')
  const f = req('matter.update', { id: b.id, revision: d.revision, status: 'active', requestId: 'continue' })
  const g = req('branch.add', { id: b.id, revision: f.revision, name: '执行', requestId: 'execute' })
  assert.equal(g.id, a.id)
  assert.equal(g.path, a.path)
  assert.equal(g.branches.length, 2)
  assert.equal(req('matter.list').length, 1)
})
