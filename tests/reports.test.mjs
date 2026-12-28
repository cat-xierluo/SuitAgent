import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { client } from './support.mjs'

const row = (id, code, matterId, value) => ({
  id,
  code,
  name: `虚构${code}`,
  matterId,
  values: { stage: value, secret: '内部秘密' },
  closed: false,
})
const selection = (p, rowIds = p.rows.map((r) => r.id)) => ({
  id: p.id,
  revision: p.revision,
  rowIds,
  fieldIds: p.fields.filter((f) => !f.hidden).map((f) => f.id),
  recipient: '虚构银行',
  deadline: '2027-01-31',
})

test('预演、单次冻结、跨进程回读及冻结 Excel 不暴露隐藏字段', async (t) => {
  const { req, parallel, home } = client(t)
  const [a] = req('matter.list')
  const before = req('matter.get', { id: a.id })
  const ledger = readFileSync(join(a.path, '案卷台账.json'))
  const p = req('project.create', {
    requestId: 'create-report',
    name: '虚构清册',
    client: '',
    kind: '',
    category: '',
    fields: [
      { id: 'stage', name: '进展', type: 'text' },
      { id: 'secret', name: '内部', type: 'text', hidden: true },
    ],
    rows: [row('r17', '0017', a.id, '=1+2'), row('r19', '0019', '', '待核')],
  })
  const s = selection(p)
  for (const invalid of [
    { ...s, rowIds: [] },
    { ...s, rowIds: ['r17', 'r17'] },
    { ...s, rowIds: ['bad'] },
    { ...s, fieldIds: [] },
    { ...s, fieldIds: ['stage', 'secret'] },
    { ...s, deadline: '2027-02-30' },
    { ...s, recipient: '' },
    { ...s, revision: 2 },
  ])
    req('project.report.preview', invalid, undefined, true)
  req('project.report.confirm', { previewId: 'forged' }, undefined, true)
  const draft = req('project.report.preview', s)
  assert.equal(draft.snapshot.rows[0].missing, '已关联')
  assert.equal(draft.snapshot.rows[1].missing, '缺卷')
  assert.ok(!JSON.stringify(draft).includes('内部秘密'))
  const [first, retry] = await Promise.all([
    parallel('project.report.confirm', { previewId: draft.previewId }),
    parallel('project.report.confirm', { previewId: draft.previewId }),
  ])
  assert.deepEqual(first, retry)
  assert.equal(first.status, '未发送')
  assert.equal(first.version, 1)
  assert.match(first.sha256, /^[a-f0-9]{64}$/)
  assert.equal(req('project.report.list', { id: p.id }).length, 1)
  assert.deepEqual(req('project.report.get', { id: p.id, reportId: first.id }), first)
  req('project.report.get', { id: 'other', reportId: first.id }, undefined, true)
  const path = join(home, '冻结.xlsx')
  req('project.report.export', { id: p.id, reportId: first.id, path })
  const bytes = readFileSync(path)
  const base64 = bytes.toString('base64')
  assert.deepEqual(req('project.preview', { base64 }).sheets, ['专项清册', '报送摘要'])
  const summary = req('project.preview', { base64, sheet: '报送摘要' }).table
  assert.deepEqual(summary.rows[0], [
    '虚构清册',
    '虚构银行',
    '2027-01-31',
    '1',
    '未发送',
    first.createdAt,
    '1',
    first.sha256,
  ])
  const workbook = req('project.preview', { base64, sheet: '专项清册' })
  assert.deepEqual(workbook.table.headers, ['编号', '标题', '进展', '缺卷状态'])
  assert.deepEqual(workbook.table.rows, [
    ['0017', '虚构0017', '=1+2', '已关联'],
    ['0019', '虚构0019', '待核', '缺卷'],
  ])
  assert.ok(!JSON.stringify(workbook).includes('内部秘密'))
  req('project.report.export', { id: p.id, reportId: first.id, path }, undefined, true)
  assert.deepEqual(readFileSync(path), bytes)
  assert.deepEqual(req('project.get', { id: p.id }), p)
  assert.deepEqual(req('matter.get', { id: a.id }), before)
  assert.deepEqual(readFileSync(join(a.path, '案卷台账.json')), ledger)
  const { token } = req('grant.create', { label: '虚构助理', id: a.id, hours: 1, scope: 'record' })
  for (const [op, args] of [
    ['preview', s],
    ['confirm', { previewId: draft.previewId }],
    ['list', { id: p.id }],
    ['get', { id: p.id, reportId: first.id }],
    ['export', { id: p.id, reportId: first.id, path: join(home, 'unauthorized.xlsx') }],
  ])
    req(`project.report.${op}`, args, token, true)
})

test('修订与上期变化使预演失效，历史保留原始选行列', (t) => {
  const { req } = client(t)
  const p = req('project.create', {
    requestId: 'create-2',
    name: '两期',
    client: '',
    kind: '',
    category: '',
    fields: [
      { id: 'a', name: '旧表头', type: 'text' },
      { id: 'b', name: '隐藏', type: 'text', hidden: true },
    ],
    rows: [
      { id: 'r1', code: '01', name: '第一行', matterId: '', values: { a: '旧值', b: '秘密' }, closed: false },
      { id: 'r2', code: '02', name: '第二行', matterId: '', values: {}, closed: false },
    ],
  })
  const stale = req('project.report.preview', selection(p, ['r1']))
  const another = req('project.report.preview', selection(p, ['r1']))
  const first = req('project.report.confirm', { previewId: another.previewId })
  req('project.report.confirm', { previewId: stale.previewId }, undefined, true)
  const oldDraft = req('project.report.preview', selection(p))
  const revised = req('project.save', {
    ...p,
    requestId: 'change-2',
    fields: [{ ...p.fields[0], name: '新表头' }, p.fields[1]],
    rows: [{ ...p.rows[0], values: { a: '新值', b: '秘密' } }, p.rows[1]],
  })
  req('project.report.confirm', { previewId: oldDraft.previewId }, undefined, true)
  const next = req('project.report.preview', selection(revised, ['r1', 'r2']))
  assert.equal(next.snapshot.previousId, first.id)
  const second = req('project.report.confirm', { previewId: next.previewId })
  assert.equal(second.version, 2)
  assert.equal(second.snapshot.columns[0].name, '新表头')
  assert.equal(second.snapshot.rows[0].values.a, '新值')
  assert.ok(!JSON.stringify(second).includes('秘密'))
  assert.deepEqual(req('project.report.get', { id: p.id, reportId: first.id }), first)
  assert.equal(first.snapshot.columns[0].name, '旧表头')
  assert.equal(first.snapshot.rows[0].values.a, '旧值')
  assert.equal(req('project.report.list', { id: p.id }).length, 2)
})

test('案卷可用状态在预演后变化时拒绝确认，恢复后需重新预演', (t) => {
  const { req } = client(t)
  const [a] = req('matter.list')
  const p = req('project.create', {
    requestId: 'create-status',
    name: '状态',
    client: '',
    kind: '',
    category: '',
    fields: [{ id: 'a', name: '进展', type: 'text' }],
    rows: [{ id: 'r1', code: '01', name: '虚构', matterId: a.id, values: {}, closed: false }],
  })
  const draft = req('project.report.preview', selection(p))
  const moved = `${a.path}-暂时离线`
  renameSync(a.path, moved)
  try {
    req('project.report.confirm', { previewId: draft.previewId }, undefined, true)
    assert.deepEqual(req('project.report.list', { id: p.id }), [])
    const offline = req('project.report.preview', selection(p))
    assert.equal(offline.snapshot.rows[0].missing, '不可用')
    renameSync(moved, a.path)
    req('project.report.confirm', { previewId: offline.previewId }, undefined, true)
    req('project.report.confirm', { previewId: draft.previewId }, undefined, true)
    const restored = req('project.report.preview', selection(p))
    assert.equal(
      req('project.report.confirm', { previewId: restored.previewId }).snapshot.rows[0].missing,
      '已关联',
    )
  } finally {
    try {
      renameSync(moved, a.path)
    } catch {
      /* already restored */
    }
  }
})

test('冻结内容损坏后摘要校验阻止回读和导出', (t) => {
  const { req, home } = client(t)
  const p = req('project.create', {
    requestId: 'integrity',
    name: '完整性',
    client: '',
    kind: '',
    category: '',
    fields: [{ id: 'a', name: '进展', type: 'text' }],
    rows: [{ id: 'r1', code: '01', name: '虚构', matterId: '', values: { a: '原值' }, closed: false }],
  })
  const draft = req('project.report.preview', selection(p))
  const report = req('project.report.confirm', { previewId: draft.previewId })
  const db = new DatabaseSync(join(home, 'demo', 'projects.sqlite'))
  const body = JSON.parse(db.prepare('SELECT body FROM project_reports WHERE id=?').get(report.id).body)
  body.snapshot.rows[0].values.a = '伪造值'
  db.prepare('UPDATE project_reports SET body=? WHERE id=?').run(JSON.stringify(body), report.id)
  db.close()
  req('project.report.list', { id: p.id }, undefined, true)
  req('project.report.preview', selection(p), undefined, true)
  req('project.report.get', { id: p.id, reportId: report.id }, undefined, true)
  req(
    'project.report.export',
    { id: p.id, reportId: report.id, path: join(home, '损坏.xlsx') },
    undefined,
    true,
  )
  req('project.report.confirm', { previewId: draft.previewId }, undefined, true)
})
