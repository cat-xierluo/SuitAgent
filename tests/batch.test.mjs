import test from 'node:test'
import assert from 'node:assert/strict'
import { client } from './support.mjs'

const fields = [
  { id: 'amount', name: '金额', type: 'money' },
  { id: 'note', name: '备注', type: 'text' },
  { id: 'node', name: '立案', type: 'node', required: true },
  { id: 'secret', name: '隐藏', type: 'text', hidden: true },
]
const row = (id, code, values = {}, closed = false) => ({
  id,
  code,
  name: `虚构${code}`,
  matterId: '',
  values,
  closed,
})
const create = (req, rows, requestId = 'create') =>
  req('project.create', { requestId, name: '虚构银行', client: '', kind: '', category: '', fields, rows })
const plan = (p, changes, additions = []) => ({ id: p.id, revision: p.revision, changes, additions })

test('清册批量预览、原子更新、回执重放和边界', (t) => {
  const { req } = client(t)
  const p = create(req, [
    row('r1', '0017', { amount: '10', note: '保留', secret: '私有' }),
    row('r2', '0018', { node: 'done' }, true),
    row('r3', '0019'),
  ])
  const reportPreview = req('project.report.preview', {
    id: p.id,
    revision: p.revision,
    rowIds: ['r1'],
    fieldIds: ['amount', 'note', 'node'],
    recipient: '虚构收件方',
    deadline: '2027-01-31',
  })
  const report = req('project.report.confirm', { previewId: reportPreview.previewId })
  const payload = plan(
    p,
    [{ rowId: 'r1', name: '虚构更正', values: { amount: '0', note: '' } }],
    [{ id: 'r4', code: '0020', name: '虚构新增', values: { amount: '12' } }],
  )
  const preview = req('project.batch.preview', payload)
  assert.equal(preview.cells.length, 3)
  assert.equal(preview.additions, 1)
  const command = { previewId: preview.previewId, requestId: 'apply-1' }
  const updated = req('project.batch.apply', command)
  assert.deepEqual(req('project.batch.apply', command), updated)
  assert.equal(updated.revision, p.revision + 1)
  assert.deepEqual(updated.rows[0], {
    ...p.rows[0],
    name: '虚构更正',
    values: { ...p.rows[0].values, amount: '0', note: '' },
  })
  assert.deepEqual(updated.rows.slice(1, 3), p.rows.slice(1))
  assert.equal(updated.rows[3].code, '0020')
  assert.equal(updated.rows[3].matterId, '')
  assert.deepEqual(req('project.report.get', { id: p.id, reportId: report.id }), report)
  req('project.batch.apply', { ...command, requestId: 'different-request' }, undefined, true)
  req('project.batch.apply', { previewId: 'unknown', requestId: 'apply-1' }, undefined, true)
  req('project.batch.preview', payload, undefined, true)
  req('project.batch.preview', plan(updated, [{ rowId: 'r2', values: { node: '' } }]), undefined, true)
  req('project.batch.preview', plan(updated, [{ rowId: 'r1', values: { secret: '篡改' } }]), undefined, true)
  req(
    'project.batch.preview',
    plan(updated, [{ rowId: 'foreign', values: { amount: '1' } }]),
    undefined,
    true,
  )
  req(
    'project.batch.preview',
    plan(updated, [
      { rowId: 'r1', values: { amount: '1' } },
      { rowId: 'r1', values: { note: '冲突' } },
    ]),
    undefined,
    true,
  )
  req(
    'project.batch.preview',
    plan(updated, [], [{ id: 'r5', code: '0017', name: '重复编号', values: {} }]),
    undefined,
    true,
  )
  assert.deepEqual(req('project.get', { id: p.id }), updated)
})

test('3000 行一行多字段、旧预览冲突和无变化拒绝', (t) => {
  const { req } = client(t)
  const p = create(
    req,
    Array.from({ length: 3000 }, (_, i) => row(`r${i}`, String(i).padStart(4, '0'))),
  )
  const changes = p.rows.map((r) => ({ rowId: r.id, values: { amount: '0', note: '核对' } }))
  const preview = req('project.batch.preview', plan(p, changes))
  assert.equal(preview.cells.length, 6000)
  const stale = req('project.batch.preview', plan(p, [{ rowId: 'r1', values: { note: '旧预览' } }]))
  const result = req('project.batch.apply', { previewId: preview.previewId, requestId: 'bulk-3000' })
  assert.equal(result.rows.length, 3000)
  assert.equal(result.rows[2999].values.note, '核对')
  req('project.batch.apply', { previewId: stale.previewId, requestId: 'stale' }, undefined, true)
  req('project.batch.preview', plan(result, [{ rowId: 'r1', values: { note: '核对' } }]), undefined, true)
})
