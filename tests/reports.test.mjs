import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, renameSync } from 'node:fs'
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

test('清册与冻结报送的显示表头唯一，系统列和自定义字段值完整保留，不改冻结摘要', (t) => {
  const { req, home } = client(t, false)
  const fields = [
    { id: 'custom_code', name: '编号', type: 'text' },
    { id: 'custom_title', name: ' 标题 ', type: 'text' },
    { id: 'report_missing', name: '缺卷状态', type: 'text' },
    { id: 'report_missing_', name: '编号（自定义）', type: 'text' },
    { id: 'hidden_alias', name: '编号（自定义 2）', type: 'text', hidden: true },
    { id: 'title_alias', name: '标题（自定义）', type: 'text' },
    { id: 'notes', name: ' 备注 ', type: 'text' },
    { id: 'blank', name: '其他', type: 'text' },
  ]
  const values = {
    custom_code: 'CUSTOM-99',
    custom_title: '自定义标题',
    report_missing: '自填状态',
    report_missing_: '已有别名',
    hidden_alias: '虚构隐藏值',
    title_alias: '已有标题别名',
    notes: '=文本,保留',
  }
  const p = req('project.create', {
    requestId: 'column-name-fixture',
    name: '虚构项目',
    client: '',
    kind: '',
    category: '',
    fields,
    rows: [
      { id: 'r1', code: '0017', name: '系统标题', matterId: '', values, closed: false },
      { id: 'r2', code: '0019', name: '空值行', matterId: '', values: {}, closed: false },
    ],
  })
  const draft = req('project.report.preview', selection(p, ['r2', 'r1']))
  const frozen = req('project.report.confirm', { previewId: draft.previewId })
  const store = join(home, 'personal', 'projects.sqlite')
  const before = readFileSync(store)
  const livePath = join(home, 'live.xlsx')
  const reportPath = join(home, 'frozen.xlsx')
  const liveArgs = { id: p.id, revision: p.revision, rowIds: ['r2', 'r1'], path: livePath }
  req('project.export', liveArgs)
  req('project.report.export', { id: p.id, reportId: frozen.id, path: reportPath })
  const read = (path, sheet = '专项清册') =>
    req('project.preview', { base64: readFileSync(path).toString('base64'), sheet }).table
  const live = read(livePath)
  const report = read(reportPath)
  assert.deepEqual(live.headers, [
    '编号',
    '标题',
    '编号（自定义 2）',
    '标题（自定义 2）',
    '缺卷状态',
    '编号（自定义）',
    '标题（自定义）',
    ' 备注 ',
    '其他',
  ])
  assert.deepEqual(report.headers, [
    '编号',
    '标题',
    '编号（自定义 2）',
    '标题（自定义 2）',
    '缺卷状态（自定义）',
    '编号（自定义）',
    '标题（自定义）',
    ' 备注 ',
    '其他',
    '缺卷状态',
  ])
  for (const t of [live, report]) {
    assert.equal(new Set(t.headers.map((h) => h.trim())).size, t.headers.length)
    assert.ok(!JSON.stringify(t).includes('虚构隐藏值'))
  }
  assert.deepEqual(live.rows, [
    ['0019', '空值行', '', '', '', '', '', '', ''],
    ['0017', '系统标题', 'CUSTOM-99', '自定义标题', '自填状态', '已有别名', '已有标题别名', '=文本,保留', ''],
  ])
  assert.deepEqual(
    report.rows,
    live.rows.map((row) => [...row, '缺卷']),
  )
  assert.equal(read(reportPath, '报送摘要').rows[0].at(-1), frozen.sha256)
  assert.deepEqual(req('project.get', { id: p.id }), p)
  assert.deepEqual(req('project.report.get', { id: p.id, reportId: frozen.id }), frozen)
  assert.deepEqual(readFileSync(store), before)
  const liveBytes = readFileSync(livePath),
    reportBytes = readFileSync(reportPath)
  req('project.export', liveArgs, undefined, true)
  req('project.report.export', { id: p.id, reportId: frozen.id, path: reportPath }, undefined, true)
  assert.deepEqual(readFileSync(livePath), liveBytes)
  assert.deepEqual(readFileSync(reportPath), reportBytes)
  for (const rowIds of [[], ['r1', 'r1']]) {
    const path = join(home, 'invalid-' + rowIds.length + '.xlsx')
    req('project.export', { ...liveArgs, path, rowIds }, undefined, true)
    assert.ok(!existsSync(path))
  }
  const revised = req('project.save', {
    ...p,
    requestId: 'fixture-live-revised',
    fields: p.fields.map((f) => (f.id === 'custom_code' ? { ...f, name: '已修改用户字段' } : f)),
    rows: p.rows.map((r) => (r.id === 'r1' ? { ...r, values: { ...r.values, custom_code: '后来值' } } : r)),
  })
  const reexportPath = join(home, 'frozen-again.xlsx')
  const revisedBytes = readFileSync(store)
  req('project.report.export', { id: p.id, reportId: frozen.id, path: reexportPath })
  assert.deepEqual(read(reexportPath), report)
  assert.deepEqual(req('project.report.get', { id: p.id, reportId: frozen.id }), frozen)
  assert.deepEqual(req('project.get', { id: p.id }), revised)
  assert.deepEqual(readFileSync(store), revisedBytes)
})
