import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
const exe =
  process.env.SUITAGENT_CLI ||
  resolve('target/debug', process.platform === 'win32' ? 'suitagent.exe' : 'suitagent')
const catalog = JSON.parse(readFileSync(new URL('../sdk/commands.v1.json', import.meta.url), 'utf8'))

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'suitagent-contract-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'new-root')
  function run(args, { error, token, raw = false, input } = {}) {
    const env = { ...process.env, SUITAGENT_HOME: home }
    delete env.SUITAGENT_GRANT
    if (token) env.SUITAGENT_GRANT = token
    // A rejected invocation may exit before Node writes its input pipe. Use a
    // seekable stdin for negative tests so we can also observe early rejection.
    let fd
    if (error && input !== undefined) {
      const file = join(root, 'synthetic-input')
      writeFileSync(file, input, { mode: 0o600 })
      fd = openSync(file, 'r')
    }
    let r
    try {
      r = spawnSync(exe, args, {
        env,
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 16 << 20,
        ...(fd === undefined ? { input } : { stdio: [fd, 'pipe', 'pipe'] }),
      })
      if (error === 'unsupported_protocol' && fd !== undefined) {
        assert.equal(readFileSync(fd, 'utf8'), input, 'unsupported protocol must not read stdin')
      }
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
    assert.ifError(r.error)
    assert.equal(r.status, error ? 2 : 0, r.stderr)
    if (error) {
      assert.equal(r.stdout, '')
      const reply = JSON.parse(r.stderr)
      assert.equal(reply.ok, false)
      assert.equal(reply.protocol, 1)
      assert.equal(reply.code, error)
      assert.equal(typeof reply.error, 'string')
      return reply
    }
    assert.equal(r.stderr, '')
    if (raw) return r.stdout
    const result = JSON.parse(r.stdout)
    assert.equal(result.protocol, 1)
    assert.equal(result.ok, true)
    assert.equal(typeof result.version, 'string')
    return result
  }
  return { run, home }
}
test('v1 静态帮助和命令目录无需工作区、凭据或输入', (t) => {
  const { run, home } = fixture(t)
  assert.match(run(['--version'], { raw: true }), /^SuitAgent /)
  assert.deepEqual(run(['--json', '--version']).result.supportedProtocols, [1])
  assert.deepEqual(run(['schema']).result.commands, catalog)
  assert.deepEqual(run(['--help', '--json']).result.commands, catalog)
  assert.deepEqual(run(['schema', 'matter', 'event']).result.commands, {
    'matter.event.delete': catalog['matter.event.delete'],
    'matter.event.save': catalog['matter.event.save'],
  })
  assert.match(
    run(['--demo', '--delegated', 'matter', 'event', 'save', '--help'], { raw: true }),
    /requestId/,
  )
  assert.match(run(['help', 'connection.test'], { raw: true }), /confirm/)
  assert.match(
    run(['--workspace', join(home, 'unknown'), 'work.record', '-', '-h'], { raw: true }),
    /minutes/,
  )
  for (const [name, detail] of Object.entries(catalog)) {
    assert.ok(detail.result && detail.summary)
    assert.ok(['read', 'write', 'export', 'request'].includes(detail.effect))
    assert.equal(
      new Set([...detail.required, ...detail.optional]).size,
      detail.required.length + detail.optional.length,
    )
    const help = run([...name.split('.'), '--help', '--json'])
    assert.equal(help.op, 'schema')
    assert.deepEqual(help.result.commands, { [name]: detail })
  }
  assert.equal(existsSync(home), false)
})
test('v1 不兼容版本、无效参数和凭据输入在写入前停止', (t) => {
  const { run, home } = fixture(t)
  const secret = 'sensitive-fixture-only'
  for (const [args, error] of [
    [['work.record', '-', '--protocol', '2'], 'unsupported_protocol'],
    [['--protocol=0', 'matter', 'create', '-'], 'unsupported_protocol'],
    [['--delegated', 'matter.list'], 'access_denied'],
    [['matter', 'list', '--bogus'], 'usage'],
    [['--workspace', home, '--demo', 'matter.get'], 'usage'],
    [['--json', 'nonexistent.action'], 'unknown_operation'],
    [['matter.list', '[1]'], 'invalid_payload'],
    [['matter.get', '-'], 'invalid_json'],
    [['connection.save', JSON.stringify({ key: secret })], 'credential_input'],
    [['connection.save', '-'], 'credential_input'],
  ]) {
    const input =
      args[0] === 'connection.save' ? JSON.stringify({ keyMode: 'session', key: secret }) : '{' + secret
    assert.ok(!JSON.stringify(run(args, { error, input })).includes(secret))
  }
  assert.equal(existsSync(home), false)
})
test('v1 兼容旧调用，权限与静态命令分离，同一请求只登记一次', (t) => {
  const { run } = fixture(t)
  const caps = run(['--demo', 'capabilities']).result
  assert.deepEqual([...caps.operations].sort(), Object.keys(catalog).sort())
  const list = run(['--demo', 'matter', 'list'])
  assert.deepEqual(list, run(['--demo', '--json', 'call', 'matter.list', '{}']))
  assert.deepEqual(list, run(['matter.list', '--stdin', '--protocol=1', '--demo', '--json'], { input: '{}' }))
  const m = list.result[0]
  const params = {
    id: m.id,
    branchId: m.branches[0].id,
    note: '试验 --help 保留为文字',
    minutes: 7,
    requestId: 'compat-01',
    revision: m.revision,
  }
  const q = JSON.stringify(params)
  const saved = run(['--demo', 'work.record', q])
  assert.deepEqual(saved, run(['--demo', '--protocol', '1', 'call', 'work', 'record', '-'], { input: q }))
  assert.equal(saved.result.revision, m.revision + 1)
  assert.equal(saved.result.records.length, m.records.length + 1)
  assert.equal(
    run(['--demo', 'receipt.get', '-'], { input: '{"requestId":"compat-01"}' }).result.result.revision,
    saved.result.revision,
  )
  const grant = run(['--demo', 'grant.create', '-'], {
    input: JSON.stringify({ id: m.id, scope: 'read', hours: 1, label: '只读验收' }),
  }).result
  const { token } = grant
  const ops = run(['--demo', '--delegated', 'capabilities'], { token }).result.operations
  assert.deepEqual([...ops].sort(), ['capabilities', 'matter.get', 'matter.list'])
  run(['--demo', 'connection.list'], { token, error: 'access_denied' })
  run(['--demo', 'work.record', q], { token, error: 'access_denied' })
  assert.equal(run(['--demo', 'matter.list'], { token }).result.length, 1)
  run(['--demo', 'grant.revoke', '-'], { input: JSON.stringify({ grantId: grant.grantId }) })
  run(['--demo', 'matter.list'], { token, error: 'access_denied' })
})

test('0.6 发布的 v1 调用仍可使用，允许增加操作和可选字段', (t) => {
  // Historical fixture only. Never regenerate it from the catalog under test.
  const baseline = JSON.parse(readFileSync(new URL('./cli-v1.compat.json', import.meta.url), 'utf8'))
  const { run } = fixture(t)
  const { commands } = run(['--protocol', '1', 'schema']).result
  const allowed = run(['--demo', '--protocol', '1', 'capabilities']).result.operations
  assert.equal(Object.keys(baseline).length, 78)
  const since061 = {
    'settings.sidebar.get': ['read', [], []],
    'settings.sidebar.update': ['write', ['revision'], ['hidden', 'showRecent']],
  }
  // Delta published in 0.7.0. This is a fixed fixture from that commit.
  const since070 = {
    'doc.inspect': ['read', ['id', 'path', 'expectedSha256', 'expectedFileId'], []],
    'doc.snapshot': ['write', ['id', 'path', 'expectedSha256', 'expectedFileId', 'mode'], []],
    'filing.confirm': ['write', ['id', 'filingId', 'stamp', 'confirm'], ['simulateInterruption']],
    'filing.discard': ['write', ['id', 'filingId', 'stamp', 'confirm'], []],
    'filing.list': ['read', ['id'], ['branchId']],
    'filing.prepare': [
      'write',
      ['id', 'branchId', 'revision', 'counterparty', 'scope', 'fee', 'attachments', 'requestId'],
      [],
    ],
    'filing.reconcile': ['write', ['id', 'filingId'], []],
    'filing.record': ['write', ['id', 'filingId', 'stamp', 'revision', 'confirm'], []],
    'project.report.confirm': ['write', ['previewId'], []],
    'project.report.export': ['export', ['id', 'reportId', 'path'], []],
    'project.report.get': ['read', ['id', 'reportId'], []],
    'project.report.list': ['read', ['id'], []],
    'project.report.preview': [
      'write',
      ['id', 'revision', 'rowIds', 'fieldIds', 'recipient', 'deadline'],
      [],
    ],
    'review.draft.delete': ['write', ['id', 'draftId', 'revision'], []],
    'review.draft.list': ['read', ['id'], []],
    'review.draft.put': [
      'write',
      ['id', 'draftId', 'revision', 'branchId', 'reference', 'action', 'fields'],
      ['recordId'],
    ],
    'settings.portfolio.get': ['read', [], []],
    'settings.portfolio.update': ['write', ['revision', 'views', 'defaultId'], []],
    'settings.session.get': ['read', [], []],
    'settings.session.update': ['write', ['revision', 'tabs', 'active'], []],
  }
  assert.equal(Object.keys(since070).length, 20)
  // Frozen operation delta from 0.8.0. Includes the new options on existing agent commands.
  const since080 = {
    'agent.correction.inspect': ['read', ['id', 'taskId', 'revision'], []],
    'agent.correction.rebind': ['write', ['id', 'taskId', 'revision', 'reference', 'confirm'], []],
    'agent.correction.record': [
      'write',
      ['id', 'taskId', 'revision', 'stamp', 'confirm'],
      ['acknowledgePriorSource'],
    ],
    'attention.list': ['read', [], []],
    'attention.put': ['write', ['id', 'branchId', 'revision', 'days', 'decision'], []],
    'calendar.exchange.decide': ['write', ['id', 'action', 'confirm'], []],
    'calendar.exchange.disconnect': ['write', ['confirm'], []],
    'calendar.exchange.export': ['write', ['items', 'includeTitle', 'path'], []],
    'calendar.exchange.import': ['write', ['path'], []],
    'calendar.exchange.list': ['read', [], []],
    'connector.bind': ['write', ['profile', 'revision'], []],
    'connector.get': ['read', [], []],
    'connector.probe': ['read', ['profile'], []],
    'handoff.create': [
      'write',
      ['id', 'branchId', 'revision', 'attachments', 'label', 'hours', 'service', 'bindingRevision'],
      [],
    ],
    'handoff.list': ['read', ['id'], []],
    'handoff.revoke': ['write', ['id', 'grantId'], []],
    'project.batch.apply': ['write', ['previewId', 'requestId'], []],
    'project.batch.preview': ['write', ['id', 'revision', 'changes', 'additions'], []],
    'agent.assign': [
      'write',
      ['id', 'branchId', 'roleId', 'prompt', 'requestId'],
      ['expectedMatterRevision', 'reference', 'parentId', 'correction'],
    ],
    'agent.review': ['write', ['id', 'taskId', 'revision', 'action'], ['feedback']],
  }
  assert.equal(Object.keys(since080).length, 20)
  for (const [name, [effect, required, optional]] of Object.entries({
    ...since070,
    ...since061,
    ...baseline,
    ...since080,
  })) {
    const current = commands[name]
    assert.ok(current && allowed.includes(name), name)
    assert.equal(current.effect, effect, name)
    for (const key of current.required)
      assert.ok(required.includes(key), name + ' added a mandatory field ' + key)
    for (const key of [...required, ...optional])
      assert.ok([...current.required, ...current.optional].includes(key), name + ' removed ' + key)
  }
})
