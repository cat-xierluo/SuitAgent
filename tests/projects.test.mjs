import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { client } from './support.mjs'

const fields = [
  { id: 'amount', name: '欠款金额', type: 'money' },
  { id: 'count', name: '期数', type: 'number' },
  { id: 'date', name: '到期日', type: 'date' },
  { id: 'stage', name: '办理阶段', type: 'select', options: ['待起诉', '执行中'] },
  { id: 'filing', name: '立案', type: 'node', required: true },
  { id: 'reminder', name: '提醒联系', type: 'node', required: false },
]
const row = (id, code, matterId = '') => ({
  id,
  code,
  name: `虚构客户${code}`,
  matterId,
  values: {},
  closed: false,
})
const input = (rows) => ({
  requestId: 'create-bank',
  name: '虚构银行清册',
  client: '虚构银行',
  kind: '诉讼',
  category: '批量',
  fields,
  rows,
})
const patch = (p, rowId, requestId, values, closed) => ({
  id: p.id,
  revision: p.revision,
  rowId,
  requestId,
  values,
  ...(closed === undefined ? {} : { closed }),
})

test('银行清册保留编号、缺卷与自定义节点，专项更新不改关联案卷', (t) => {
  const { req } = client(t)
  const [a, b] = req('matter.list')
  const beforeA = req('matter.get', { id: a.id })
  const beforeB = req('matter.get', { id: b.id })
  const filesBefore = [a, b].map((m) => readFileSync(join(m.path, '案卷台账.json')))
  const created = req(
    'project.create',
    input([row('r17', '0017', a.id), row('r18', '0018', b.id), row('r19', '0019')]),
  )
  assert.deepEqual(
    created.rows.map(({ code, matterId }) => [code, matterId]),
    [
      ['0017', a.id],
      ['0018', b.id],
      ['0019', ''],
    ],
  )
  const summary = req('project.list').find((p) => p.id === created.id)
  assert.equal(summary.rowCount, 3)
  assert.equal(summary.missingCount, 1)
  assert.equal(summary.closedCount, 0)
  const values = {
    amount: '0',
    count: '0',
    date: '2024-02-29',
    stage: '执行中',
    filing: 'done',
    reminder: '',
  }
  const updated = req('project.patch', patch(created, 'r18', 'progress-18', values, true))
  assert.deepEqual(updated.rows.find((r) => r.id === 'r18').values, values)
  assert.equal(updated.rows.find((r) => r.id === 'r18').closed, true)
  assert.deepEqual(
    updated.rows.find((r) => r.id === 'r17'),
    created.rows[0],
  )
  assert.deepEqual(
    updated.rows.find((r) => r.id === 'r19'),
    created.rows[2],
  )
  assert.deepEqual(req('project.get', { id: created.id }), updated)
  assert.equal(req('project.list').find((p) => p.id === created.id).closedCount, 1)
  for (const [index, matter] of [a, b].entries()) {
    assert.deepEqual(req('matter.get', { id: matter.id }), [beforeA, beforeB][index])
    assert.deepEqual(readFileSync(join(matter.path, '案卷台账.json')), filesBefore[index])
  }
})

test('同修订并发仅一笔成功，重放返回原回执并拒绝请求号改意', async (t) => {
  const { req, parallel } = client(t)
  const create = input([row('r17', '0017'), row('r18', '0018')])
  const p = req('project.create', create)
  assert.deepEqual(req('project.create', create), p)
  const left = patch(p, 'r17', 'race-17', { stage: '待起诉' })
  const right = patch(p, 'r18', 'race-18', { stage: '执行中' })
  const results = await Promise.allSettled([
    parallel('project.patch', left),
    parallel('project.patch', right),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(results.filter((r) => r.status === 'rejected').length, 1)
  const winnerIndex = results.findIndex((r) => r.status === 'fulfilled')
  const winning = [left, right][winnerIndex]
  const saved = results[winnerIndex].value
  assert.equal(saved.revision, p.revision + 1)
  assert.deepEqual(req('project.patch', winning), saved)
  req('project.patch', { ...winning, values: { stage: '待起诉', amount: '1' } }, undefined, true)
  assert.deepEqual(req('project.get', { id: p.id }), saved)
  const loser = [left, right][1 - winnerIndex]
  const next = req('project.patch', { ...loser, revision: saved.revision })
  assert.equal(next.revision, saved.revision + 1)
  assert.equal(next.rows.find((r) => r.id === 'r17').values.stage, '待起诉')
  assert.equal(next.rows.find((r) => r.id === 'r18').values.stage, '执行中')
  assert.deepEqual(req('project.patch', winning), saved)
  assert.deepEqual(req('project.get', { id: p.id }), next)
})

test('无效字段、缺必经节点及错误关联均拒绝且不留下项目或回执', (t) => {
  const { req } = client(t)
  const badCreate = input([row('r19', '0019', 'no-such-matter')])
  req('project.create', badCreate, undefined, true)
  assert.deepEqual(req('project.list'), [])
  const create = input([row('r19', '0019')])
  const p = req('project.create', create)
  for (const [i, values, closed] of [
    [0, { date: '2025-02-29' }],
    [1, { stage: '未列选项' }],
    [2, { amount: '1.001' }],
    [3, { unknown: '值' }],
    [4, { reminder: 'done' }, true],
  ]) {
    const invalid = patch(p, 'r19', `bad-${i}`, values, closed)
    req('project.patch', invalid, undefined, true)
    assert.deepEqual(req('project.get', { id: p.id }), p)
  }
  // A rejected write must not consume its requestId.
  const fixed = req('project.patch', patch(p, 'r19', 'bad-4', { filing: 'done', reminder: 'done' }, true))
  assert.equal(fixed.rows[0].closed, true)
  assert.equal(fixed.rows[0].values.reminder, 'done')
  assert.equal(fixed.revision, p.revision + 1)
})

test('筛选导出只写指定行和明示的列，编号保留，工作表须点选，拒绝同名覆盖', (t) => {
  const { req, home } = client(t)
  const first = {
    ...row('r1', '0017'),
    name: '=1+2 & <原告> _x0041_ / _x005F_ / _X0019_',
    values: { amount: '0', internal: '不向外提供' },
  }
  const selection = input([first, row('r2', '0019')])
  selection.fields = [...fields, { id: 'internal', name: '底稿', type: 'text', hidden: true }]
  const { id, revision } = req('project.create', selection)
  const path = join(home, '虚构清册.xlsx')
  const args = { id, revision, path, rowIds: ['r1'] }
  req('project.export', { ...args, revision: revision + 1 }, undefined, true)
  req('project.export', { ...args, rowIds: ['bad'] }, undefined, true)
  req('project.export', { ...args, rowIds: [] }, undefined, true)
  const r = req('project.export', args)
  assert.equal(r.rowCount, 1)
  const bytes = readFileSync(path)
  const base64 = bytes.toString('base64')
  const names = req('project.preview', { base64 })
  assert.deepEqual(names, { sheets: ['专项清册'] })
  req('project.preview', { base64, sheet: '工作表2' }, undefined, true)
  const read = req('project.preview', { base64, sheet: names.sheets[0] })
  assert.deepEqual(read.table.headers, ['编号', '标题', ...fields.map((f) => f.name)])
  assert.deepEqual(read.table.rows, [['0017', first.name, '0', '', '', '', '', '']])
  assert.ok(!JSON.stringify(read).includes('不向外提供'))
  req('project.export', { ...args, rowIds: ['r2'] }, undefined, true)
  assert.deepEqual(readFileSync(path), bytes)
})

test('按案授权不能读取或修改专项，也不能借专项跨案', (t) => {
  const { req } = client(t)
  const [a, b] = req('matter.list')
  const p = req('project.create', input([row('r17', '0017', a.id), row('r18', '0018', b.id)]))
  const { token } = req('grant.create', { label: '虚构助理', id: a.id, hours: 1, scope: 'record' })
  assert.equal(req('matter.get', { id: a.id }, token).id, a.id)
  req('matter.get', { id: b.id }, token, true)
  req('project.list', {}, token, true)
  assert.ok(!req('capabilities', {}, token).operations.some((op) => op.startsWith('project.')))
  assert.ok(!req('capabilities', {}, token).operations.includes('file.intake'))
  req('project.get', { id: p.id }, token, true)
  req('project.create', { ...input([row('r19', '0019')]), requestId: 'delegated-create' }, token, true)
  req('project.patch', patch(p, 'r18', 'delegated-patch', { filing: 'done' }), token, true)
  req('project.save', { ...p, requestId: 'delegated-save' }, token, true)
  assert.deepEqual(req('project.get', { id: p.id }), p)
})
