import test from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  statSync,
  lstatSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { client, cli } from './support.mjs'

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

function publicationFixture(t) {
  const c = client(t, false)
  const { req, home, parallel } = c
  const out = join(home, 'exports')
  mkdirSync(out)
  const unrelated = join(out, '.suitagent-export-unrelated-fixture.tmp')
  writeFileSync(unrelated, '虚构已有临时文件')
  // Deterministic incompressible-enough fixture, not a real case or disk fill.
  const rows = Array.from({ length: 50 }, (_, i) => ({
    id: 'r' + i,
    code: String(i).padStart(4, '0'),
    name: '虚构标题',
    matterId: '',
    closed: false,
    values: {
      data: Array.from({ length: 16 }, (_, j) =>
        createHash('sha256')
          .update('fixture-' + i + '-' + j)
          .digest('hex'),
      ).join(''),
    },
  }))
  const p = req('project.create', {
    requestId: 'output-integrity-fixture',
    name: '虚构清册',
    client: '',
    kind: '',
    category: '',
    fields: [{ id: 'data', name: '合成数据', type: 'text' }],
    rows,
  })
  const selectionArgs = { id: p.id, revision: p.revision, rowIds: rows.map((r) => r.id) }
  const plan = req('project.report.preview', {
    ...selectionArgs,
    fieldIds: ['data'],
    recipient: '虚构接收方',
    deadline: '2030-01-01',
  })
  const frozen = req('project.report.confirm', { previewId: plan.previewId })
  const store = join(home, 'personal', 'projects.sqlite')
  const saved = readFileSync(store)
  const read = (path) =>
    req('project.preview', { base64: readFileSync(path).toString('base64'), sheet: '专项清册' }).table
  const operations = [
    ['project.export', selectionArgs],
    ['project.report.export', { id: p.id, reportId: frozen.id }],
  ]
  return {
    req,
    home,
    parallel,
    out,
    unrelated,
    rows,
    p,
    selectionArgs,
    frozen,
    store,
    saved,
    read,
    operations,
  }
}

test('清册和冻结报送完整读回，拒绝已有目标，并发发布不覆盖同名', async (t) => {
  const { req, parallel, out, unrelated, rows, p, selectionArgs, frozen, store, saved, read, operations } =
    publicationFixture(t)
  for (const [op, args] of operations) {
    const good = join(out, op + '-complete.xlsx')
    req(op, { ...args, path: good })
    const bytes = readFileSync(good)
    assert.ok(bytes.length > 8192)
    const table = read(good)
    const report = op === 'project.report.export'
    assert.deepEqual(
      table.headers,
      report ? ['编号', '标题', '合成数据', '缺卷状态'] : ['编号', '标题', '合成数据'],
    )
    assert.deepEqual(
      table.rows,
      rows.map((r) => [r.code, r.name, r.values.data, ...(report ? ['缺卷'] : [])]),
    )
    assert.equal(readFileSync(unrelated, 'utf8'), '虚构已有临时文件')
    req(op, { ...args, path: good }, undefined, true)
    assert.deepEqual(readFileSync(good), bytes)
    const missingParent = join(out, op + '-absent-parent')
    req(op, { ...args, path: join(missingParent, 'not-created.xlsx') }, undefined, true)
    assert.ok(!existsSync(missingParent))
    const dir = join(out, op + '-directory.xlsx')
    mkdirSync(dir)
    req(op, { ...args, path: dir }, undefined, true)
    assert.ok(statSync(dir).isDirectory())
  }
  assert.deepEqual(req('project.get', { id: p.id }), p)
  assert.deepEqual(req('project.report.get', { id: p.id, reportId: frozen.id }), frozen)
  assert.deepEqual(readFileSync(store), saved)
  // Different workspaces have independent write queues. The chosen filename
  // must still be occupied by exactly one complete workbook.
  const other = client(t, false)
  const q = other.req('project.create', {
    requestId: 'other-output-fixture',
    name: '另一虚构清册',
    client: '',
    kind: '',
    category: '',
    fields: [{ id: 'data', name: '合成数据', type: 'text' }],
    rows: [
      {
        id: 'r1',
        code: 'OTHER',
        name: '另一虚构标题',
        matterId: '',
        values: { data: '另一虚构值' },
        closed: false,
      },
    ],
  })
  const qDraft = other.req('project.report.preview', {
    id: q.id,
    revision: q.revision,
    rowIds: ['r1'],
    fieldIds: ['data'],
    recipient: '虚构接收方',
    deadline: '2030-01-01',
  })
  const qReport = other.req('project.report.confirm', { previewId: qDraft.previewId })
  const otherStore = join(other.home, 'personal', 'projects.sqlite')
  const otherBytes = readFileSync(otherStore)
  const race = join(out, 'same-destination.xlsx')
  const results = await Promise.allSettled([
    parallel('project.export', { ...selectionArgs, path: race }),
    other.parallel('project.report.export', { id: q.id, reportId: qReport.id, path: race }),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const winner = read(race)
  if (results[0].status === 'fulfilled') {
    assert.deepEqual(winner.headers, ['编号', '标题', '合成数据'])
    assert.deepEqual(
      winner.rows,
      rows.map((r) => [r.code, r.name, r.values.data]),
    )
  } else {
    assert.deepEqual(winner.headers, ['编号', '标题', '合成数据', '缺卷状态'])
    assert.deepEqual(winner.rows, [['OTHER', '另一虚构标题', '另一虚构值', '缺卷']])
  }
  const raceBytes = readFileSync(race)
  req('project.export', { ...selectionArgs, path: race }, undefined, true)
  assert.deepEqual(readFileSync(race), raceBytes)
  assert.deepEqual(req('project.get', { id: p.id }), p)
  assert.deepEqual(req('project.report.get', { id: p.id, reportId: frozen.id }), frozen)
  assert.deepEqual(readFileSync(store), saved)
  assert.deepEqual(other.req('project.report.get', { id: q.id, reportId: qReport.id }), qReport)
  assert.deepEqual(readFileSync(otherStore), otherBytes)
  assert.deepEqual(
    readdirSync(out).filter((n) => n.endsWith('.tmp')),
    ['.suitagent-export-unrelated-fixture.tmp'],
  )
})

test(
  '清册和冻结报送写入失败不发布半成品，原路径可重试并保留私有权限',
  {
    skip:
      process.platform === 'win32' && 'synthetic child file-size limit and POSIX permissions require Unix',
  },
  (t) => {
    const { req, home, out, unrelated, p, frozen, store, saved, read, operations } = publicationFixture(t)
    function limited(op, args) {
      const env = { ...process.env, SUITAGENT_HOME: home }
      delete env.SUITAGENT_GRANT
      const r = spawnSync(
        'python3',
        [
          '-c',
          `import os,resource,signal,sys
signal.signal(signal.SIGXFSZ,signal.SIG_IGN)
resource.setrlimit(resource.RLIMIT_FSIZE,(8192,8192))
os.execv(sys.argv[1],[sys.argv[1],sys.argv[2],"-"])
`,
          cli,
          op,
        ],
        { input: JSON.stringify(args), encoding: 'utf8', env },
      )
      assert.ifError(r.error)
      assert.equal(r.status, 2, r.stderr)
      assert.equal(r.stdout, '')
      assert.match(JSON.parse(r.stderr).error, /完整|准备|保存/)
    }
    for (const [op, args] of operations) {
      const good = join(out, op + '-complete.xlsx')
      req(op, { ...args, path: good })
      const bytes = readFileSync(good)
      assert.ok(bytes.length > 8192)
      const before = readdirSync(out).sort()
      const failed = join(out, op + '-retry.xlsx')
      limited(op, { ...args, path: failed })
      assert.ok(!existsSync(failed))
      assert.deepEqual(readdirSync(out).sort(), before)
      assert.equal(readFileSync(unrelated, 'utf8'), '虚构已有临时文件')
      assert.deepEqual(readFileSync(good), bytes)
      assert.deepEqual(readFileSync(store), saved)
      req(op, { ...args, path: failed })
      assert.deepEqual(read(failed), read(good))
      assert.equal(statSync(failed).mode & 0o777, 0o600)
    }
    assert.deepEqual(req('project.get', { id: p.id }), p)
    assert.deepEqual(req('project.report.get', { id: p.id, reportId: frozen.id }), frozen)
    assert.deepEqual(readFileSync(store), saved)
    assert.deepEqual(
      readdirSync(out).filter((n) => n.endsWith('.tmp')),
      ['.suitagent-export-unrelated-fixture.tmp'],
    )
  },
)

test(
  '清册和冻结报送拒绝已有及悬空符号链接',
  { skip: process.platform === 'win32' && 'creating file symlinks may require Windows-specific privileges' },
  (t) => {
    const { req, out, unrelated, p, frozen, store, saved, operations } = publicationFixture(t)
    for (const [op, args] of operations) {
      const good = join(out, op + '-complete.xlsx')
      req(op, { ...args, path: good })
      const bytes = readFileSync(good)
      assert.ok(bytes.length > 8192)
      const link = join(out, op + '-link.xlsx')
      symlinkSync(good, link)
      req(op, { ...args, path: link }, undefined, true)
      assert.ok(lstatSync(link).isSymbolicLink())
      assert.deepEqual(readFileSync(good), bytes)
      const missing = join(out, op + '-missing-target.xlsx')
      const dangling = join(out, op + '-dangling.xlsx')
      symlinkSync(missing, dangling)
      req(op, { ...args, path: dangling }, undefined, true)
      assert.ok(lstatSync(dangling).isSymbolicLink())
      assert.ok(!existsSync(missing))
      assert.equal(readFileSync(unrelated, 'utf8'), '虚构已有临时文件')
    }
    assert.deepEqual(req('project.get', { id: p.id }), p)
    assert.deepEqual(req('project.report.get', { id: p.id, reportId: frozen.id }), frozen)
    assert.deepEqual(readFileSync(store), saved)
    assert.deepEqual(
      readdirSync(out).filter((n) => n.endsWith('.tmp')),
      ['.suitagent-export-unrelated-fixture.tmp'],
    )
  },
)
