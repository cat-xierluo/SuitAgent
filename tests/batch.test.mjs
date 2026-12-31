import test from 'node:test'
import assert from 'node:assert/strict'
import { client, cli } from './support.mjs'
import { SuitAgent } from '../sdk/suitagent.mjs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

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
  assert.deepEqual(preview.addedRows, [])
  assert.equal(preview.additions, 0)
  const stale = req('project.batch.preview', plan(p, [{ rowId: 'r1', values: { note: '旧预览' } }]))
  const result = req('project.batch.apply', { previewId: preview.previewId, requestId: 'bulk-3000' })
  assert.equal(result.rows.length, 3000)
  assert.equal(result.rows[2999].values.note, '核对')
  req('project.batch.apply', { previewId: stale.previewId, requestId: 'stale' }, undefined, true)
  req('project.batch.preview', plan(result, [{ rowId: 'r1', values: { note: '核对' } }]), undefined, true)
})

test('新增行预览提供真实待新增内容，CLI 与两种 SDK 一致', async (t) => {
  const { req, home } = client(t)
  const p = create(req, [row('r1', '0001', { note: '原值', secret: '隐藏列保留' })])
  const payload = plan(
    p,
    [{ rowId: 'r1', values: { note: '更新' } }],
    [
      { id: 'r3', code: '0003', name: '虚构甲', values: { note: '', amount: '0' } },
      { id: 'r2', code: '0002', name: '虚构乙', values: { note: '資料・○' } },
    ],
  )
  const expected = payload.additions.map((r) => ({ ...r, matterId: '', closed: false }))
  const preview = req('project.batch.preview', payload)
  assert.equal(preview.additions, 2)
  assert.deepEqual(preview.addedRows, expected)
  assert.deepEqual(req('project.get', { id: p.id }), p)
  const updatesOnly = req('project.batch.preview', plan(p, payload.changes))
  assert.deepEqual(updatesOnly.addedRows, [])
  assert.equal(updatesOnly.additions, 0)

  const js = new SuitAgent({ executable: cli, home, demo: true })
  const jsPreview = await js.call('project.batch.preview', payload)
  assert.deepEqual(jsPreview.addedRows, expected)
  await t.test('Python SDK 读取真实新增行', (sub) => {
    const py = [
      'import json,sys',
      'sys.path.insert(0,sys.argv[1])',
      'from suitagent import SuitAgent',
      'c=SuitAgent(executable=sys.argv[2],home=sys.argv[3],demo=True)',
      'print(json.dumps(c.call("project.batch.preview",json.loads(sys.stdin.read())),ensure_ascii=True))',
    ].join('\n')
    const python = spawnSync('python3', ['-B', '-c', py, resolve('sdk'), cli, home], {
      encoding: 'utf8',
      input: JSON.stringify(payload),
    })
    if (python.error?.code === 'ENOENT') return sub.skip('python3 unavailable')
    assert.ifError(python.error)
    assert.equal(python.status, 0, python.stderr)
    assert.deepEqual(JSON.parse(python.stdout).addedRows, expected)
  })
  assert.deepEqual(req('project.get', { id: p.id }), p)

  const result = req('project.batch.apply', { previewId: preview.previewId, requestId: 'original-preview' })
  assert.deepEqual(result.rows.slice(p.rows.length), preview.addedRows)
  assert.deepEqual(
    req('project.batch.apply', { previewId: preview.previewId, requestId: 'original-preview' }),
    result,
  )
  req('project.batch.apply', { previewId: jsPreview.previewId, requestId: 'stale-preview' }, undefined, true)
  assert.deepEqual(req('project.get', { id: p.id }), result)
})

test('整册容量内的新增明细顺序与实际写入一致', (t) => {
  const { req } = client(t)
  const project = create(req, [])
  const additions = Array.from({ length: 3000 }, (_, i) => ({
    id: `r${i}`,
    code: String(i).padStart(4, '0'),
    name: `虚构行${i}`,
    values: { note: '核对' },
  }))
  const preview = req('project.batch.preview', plan(project, [], additions))
  assert.equal(preview.additions, 3000)
  assert.deepEqual(
    preview.addedRows,
    additions.map((r) => ({ ...r, matterId: '', closed: false })),
  )
  assert.deepEqual(req('project.get', { id: project.id }), project)
  const result = req('project.batch.apply', { previewId: preview.previewId, requestId: 'bulk-add' })
  assert.deepEqual(result.rows, preview.addedRows)
})
