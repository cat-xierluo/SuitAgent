import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { SuitAgent } from '../sdk/suitagent.mjs'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const cli =
  process.env.SUITAGENT_CLI ||
  resolve('target/debug', process.platform === 'win32' ? 'suitagent.exe' : 'suitagent')
const bind = ({ id, taskId, revision }) => ({ id, taskId, revision })
const profileBind = ({ id, revision }) => ({ id, revision })
const connectionBind = (p) => ({ connectionId: p.id, connectionRevision: p.revision })

function client(t) {
  const home = mkdtempSync(join(tmpdir(), 'suitagent-connection-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  async function call(op, params = {}, { token, fail = false } = {}) {
    const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: home, SUITAGENT_HOME: home }
    delete env.SUITAGENT_GRANT
    if (token) env.SUITAGENT_GRANT = token
    const result = await new Promise((accept, reject) => {
      const child = spawn(cli, ['--demo', op, '-'], { env, stdio: ['pipe', 'pipe', 'pipe'] })
      let stdout = '',
        stderr = ''
      child.stdout.setEncoding('utf8').on('data', (s) => {
        stdout += s
      })
      child.stderr.setEncoding('utf8').on('data', (s) => {
        stderr += s
      })
      child.on('error', reject)
      child.on('close', (code) => accept({ code, stdout, stderr }))
      child.stdin.end(JSON.stringify(params))
    })
    if (fail) {
      assert.equal(result.code, 2, `${op} should fail`)
      assert.equal(result.stdout, '')
      const error = JSON.parse(result.stderr).error
      assert.ok(error)
      return error
    }
    assert.equal(result.code, 0, `${op}: ${result.stderr}`)
    return JSON.parse(result.stdout).result
  }
  return { call, home }
}

async function server(t, protocol, models = ['demo-model']) {
  const requests = []
  let mode = 'ok'
  let directoryReply
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    requests.push({ method: req.method, url: req.url, body: raw ? JSON.parse(raw) : null })
    if (mode === 'redirect' && req.url !== '/redirect-target') {
      res.writeHead(302, { location: '/redirect-target' }).end('fictional-sensitive-response')
      return
    }
    if (mode === 'error') {
      res.writeHead(500).end('fictional-sensitive-response')
      return
    }
    if (req.method === 'GET' && directoryReply) {
      const { status = 200, body } = directoryReply(new URL(req.url, 'http://127.0.0.1'))
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
      return
    }
    let body
    if (req.method === 'GET') {
      body =
        protocol === 'gemini'
          ? { models: [{ name: 'models/demo-model', supportedGenerationMethods: ['generateContent'] }] }
          : { data: models.map((id) => ({ id })) }
    } else {
      body = {
        chat: {
          model: requests.at(-1).body?.model || 'demo-model',
          choices: [{ finish_reason: 'stop', message: { content: '虚构答复' } }],
        },
        responses: {
          model: 'demo-model',
          status: 'completed',
          output: [
            {
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: '虚构答复' }],
            },
          ],
        },
        anthropic: {
          model: 'demo-model',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: '虚构答复' }],
        },
        gemini: {
          modelVersion: 'demo-model',
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '虚构答复' }] } }],
        },
      }[protocol]
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  await new Promise((accept) => server.listen(0, '127.0.0.1', accept))
  t.after(() => new Promise((accept, reject) => server.close((err) => (err ? reject(err) : accept()))))
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    requests,
    setMode: (value) => {
      mode = value
    },
    setDirectoryReply: (value) => {
      directoryReply = value
    },
  }
}

async function setup(t, protocol, models) {
  const { call } = client(t)
  const fixture = await server(t, protocol, models)
  const settings = {
    kind: 'api',
    name: `fixture-${protocol}`,
    preset: 'custom',
    protocol,
    baseUrl: fixture.baseUrl,
    keyMode: 'none',
    model: '',
  }
  const profile = await call('connection.save', settings)
  const [matter] = await call('matter.list')
  const ledger = () => readFileSync(join(matter.path, '案卷台账.json'), 'utf8')
  return { call, fixture, settings, profile, matter, ledger }
}

test(
  '岗位推荐可共用一个服务。指定型号只用于本次预览，不能替换已确认的型号或更改默认值',
  { timeout: 200000 },
  async (t) => {
    const { call, fixture, profile, matter, ledger } = await setup(t, 'chat', ['demo-model', 'writing-model'])
    const before = ledger()
    let p = await call('connection.select', { ...profileBind(profile), model: 'demo-model' })
    p = await call('connection.models', { ...profileBind(p), confirm: true })
    assert.ok(p.models.includes('writing-model') && p.models.includes('demo-model'))
    const original = await call('connection.routes')
    assert.deepEqual(original.routes, [])
    const input = {
      revision: original.revision,
      roleId: 'research',
      profileId: p.id,
      profileRevision: p.revision,
      model: 'demo-model',
      confirm: true,
    }
    await call('connection.route', { ...input, model: 'missing' }, { fail: true })
    const first = await call('connection.route', input)
    await call('connection.route', { ...input, roleId: 'writer' }, { fail: true })
    const next = await call('connection.route', {
      ...input,
      roleId: 'writer',
      model: 'writing-model',
      revision: first.revision,
    })
    const current = await call('connection.routes')
    assert.deepEqual(current, next)
    assert.equal(current.routes.find((r) => r.roleId === 'writer').model, 'writing-model')
    assert.equal(current.routes.find((r) => r.roleId === 'research').model, 'demo-model')
    assert.ok(current.routes.every((r) => r.state === 'ready'))
    const read = await call('grant.create', { id: matter.id, scope: 'read', label: '演示', hours: 1 })
    for (const [op, args] of [
      ['connection.routes', {}],
      ['connection.route', { ...input, revision: current.revision }],
    ]) {
      await call(op, args, { token: read.token, fail: true })
    }
    const task = await call('agent.assign', {
      id: matter.id,
      branchId: matter.branches.find((b) => !b.done).id,
      roleId: 'writer',
      requestId: 'role-model-fixture',
      prompt: '起草一份虚构要点',
    })
    const base = { ...bind(task), ...connectionBind(p) }
    const full = { ...base, modelOverride: 'writing-model' }
    const count = fixture.requests.length
    await call('connection.preview', { ...base, modelOverride: 'not-in-directory' }, { fail: true })
    const preview = await call('connection.preview', full)
    assert.equal(preview.model, full.modelOverride)
    assert.equal(preview.body.model, preview.model)
    const approval = { approvalId: preview.approvalId, sourceStamp: preview.sourceStamp, confirm: true }
    await call('connection.generate', { ...base, ...approval }, { fail: true })
    await call('connection.generate', { ...base, ...approval, modelOverride: 'demo-model' }, { fail: true })
    assert.equal(fixture.requests.length, count)
    const fresh = await call('connection.preview', full)
    const cleared = await call('connection.route', {
      revision: current.revision,
      roleId: 'writer',
      profileId: null,
      confirm: true,
    })
    assert.ok(cleared.routes.every((r) => r.roleId !== 'writer'))
    const result = await call('connection.generate', {
      ...full,
      sourceStamp: fresh.sourceStamp,
      approvalId: fresh.approvalId,
      confirm: true,
    })
    assert.equal(result.status, 'review')
    assert.deepEqual(fixture.requests.at(-1).body, fresh.body)
    assert.equal(fixture.requests.length, count + 1)
    assert.equal((await call('connection.list')).profiles.find((v) => v.id === p.id).model, 'demo-model')
    assert.equal(ledger(), before)
    await call('connection.select', { ...profileBind(p), model: 'writing-model' })
    assert.equal((await call('connection.routes')).routes[0].state, 'changed')
  },
)

test('Python 创建并预览，Node 只发送一次，按案读回待复核结果', async (t) => {
  const gateway = await server(t, 'chat')
  const { call, home } = client(t)
  const before = await call('matter.list')
  const env = { ...process.env, SUITAGENT_HOME: home, SUITAGENT_CLI: cli }
  delete env.SUITAGENT_GRANT
  // Never put the preview, credentials or matter data in the process arguments.
  const prepare = `
import json, sys
sys.path.insert(0, sys.argv[1])
from suitagent import SuitAgent
c = SuitAgent(demo=True)
m = c.matters()[0]
p = c.call('connection.save', dict(kind='api', name='SDK fixture', protocol='chat',
    baseUrl=sys.argv[2], keyMode='none', model='demo-model'))
t = c.call('agent.assign', dict(id=m['id'], branchId=m['branches'][0]['id'],
    roleId='research', prompt='demo', requestId='sdk-preview'))
args = dict(id=m['id'], taskId=t['taskId'], revision=t['revision'],
    connectionId=p['id'], connectionRevision=p['revision'])
print(json.dumps([args, c.preview_connection(args)]))
`
  const python = spawnSync('python3', ['-B', '-c', prepare, resolve('sdk'), gateway.baseUrl], {
    env,
    encoding: 'utf8',
    timeout: 30000,
  })
  if (python.error?.code === 'ENOENT') return t.skip('python3 unavailable')
  assert.ifError(python.error)
  assert.equal(python.status, 0, python.stderr)
  const [args, preview] = JSON.parse(python.stdout)
  assert.equal(gateway.requests.length, 0)
  assert.equal(preview.uncertain, false)
  const params = { ...args, approvalId: preview.approvalId, sourceStamp: preview.sourceStamp, confirm: true }
  const previous = process.env.SUITAGENT_GRANT
  delete process.env.SUITAGENT_GRANT
  try {
    const sdk = new SuitAgent({ executable: cli, home, demo: true })
    const task = await sdk.generateConnection(params)
    assert.equal(task.status, 'review')
    assert.equal((await call('agent.list', { id: args.id })).tasks[0].taskId, task.taskId)
    await assert.rejects(sdk.generateConnection(params), (e) => e.reason === 'check_delivery')
  } finally {
    if (previous !== undefined) process.env.SUITAGENT_GRANT = previous
  }
  assert.deepEqual(gateway.requests, [{ method: 'POST', url: '/v1/chat/completions', body: preview.body }])
  assert.deepEqual(await call('matter.list'), before)
})

for (const protocol of ['chat', 'responses', 'anthropic', 'gemini']) {
  test(`${protocol}: 目录、无案情试答和按案预览后一次发送`, async (t) => {
    const { call, fixture, profile, matter, ledger } = await setup(t, protocol)
    const before = ledger()
    const originalMatters = (await call('app.snapshot')).matters
    await call('connection.models', profileBind(profile), { fail: true })
    assert.equal(fixture.requests.length, 0)
    let p = await call('connection.models', { ...profileBind(profile), confirm: true })
    assert.deepEqual(p.models, ['demo-model'])
    assert.equal(p.model, 'demo-model')
    assert.equal(fixture.requests[0].method, 'GET')
    assert.equal(fixture.requests[0].url, '/v1/models')
    await call('connection.test', profileBind(p), { fail: true })
    p = await call('connection.test', { ...profileBind(p), confirm: true })
    assert.equal(p.status, 'verified')
    const probe = fixture.requests[1]
    assert.equal(probe.method, 'POST')
    assert.ok(JSON.stringify(probe.body).includes('仅回复 OK'))
    assert.ok(!JSON.stringify(probe.body).includes(matter.name))
    const ref = matter.records.find((r) => r.reference?.page === 2).reference
    const task = await call('agent.assign', {
      id: matter.id,
      branchId: matter.branches.find((b) => !b.done).id,
      roleId: 'research',
      requestId: `protocol-${protocol}`,
      prompt: '虚构签收事实',
      reference: ref,
    })
    const args = { ...bind(task), ...connectionBind(p) }
    const count = fixture.requests.length
    const preview = await call('connection.preview', args)
    assert.equal(fixture.requests.length, count)
    assert.ok(preview.prompt.includes('虚构签收事实'))
    assert.ok(preview.sources.length > 0)
    assert.equal(preview.model, 'demo-model')
    const send = { ...args, approvalId: preview.approvalId, sourceStamp: preview.sourceStamp, confirm: true }
    await call('connection.generate', { ...send, confirm: false }, { fail: true })
    assert.equal(fixture.requests.length, count)
    const attempts = await Promise.allSettled([
      call('connection.generate', send),
      call('connection.generate', send),
    ])
    assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1)
    assert.equal(attempts.filter((a) => a.status === 'rejected').length, 1)
    const done = attempts.find((a) => a.status === 'fulfilled').value
    assert.equal(done.status, 'review')
    assert.match(done.output, /虚构答复/)
    assert.equal(fixture.requests.length, count + 1)
    const actual = fixture.requests.at(-1)
    const routes = {
      chat: '/v1/chat/completions',
      responses: '/v1/responses',
      anthropic: '/v1/messages',
      gemini: '/v1/models/demo-model:generateContent',
    }
    assert.equal(actual.url, routes[protocol])
    assert.equal(actual.url, new URL(preview.destination).pathname)
    assert.deepEqual(actual.body, preview.body)
    await call('connection.generate', send, { fail: true })
    assert.equal(fixture.requests.length, count + 1)
    assert.equal(ledger(), before)
    assert.equal((await call('matter.get', { id: matter.id })).revision, matter.revision)
    assert.deepEqual((await call('app.snapshot')).matters, originalMatters)
  })
}

test('取消、换版、连接变更、受托授权和替换预览均不能发出旧批准', async (t) => {
  const { call, fixture, profile, matter, ledger } = await setup(t, 'chat')
  let p = await call('connection.select', { ...profileBind(profile), model: 'demo-model' })
  const before = ledger()
  const path = '虚构材料.txt'
  writeFileSync(join(matter.path, path), '虚构材料第一版。')
  const { version } = await call('file.read', { id: matter.id, path })
  const task = await call('agent.assign', {
    id: matter.id,
    branchId: matter.branches.find((b) => !b.done).id,
    roleId: 'research',
    requestId: 'approval-boundaries',
    prompt: '核查虚构材料',
    reference: { path, version },
  })
  let args = { ...bind(task), ...connectionBind(p) }
  const send = (a, preview) => ({
    ...a,
    approvalId: preview.approvalId,
    sourceStamp: preview.sourceStamp,
    confirm: true,
  })
  let preview = await call('connection.preview', args)
  assert.equal((await call('connection.dismiss', { approvalId: preview.approvalId })).dismissed, true)
  await call('connection.generate', send(args, preview), { fail: true })
  preview = await call('connection.preview', args)
  const newer = await call('connection.preview', args)
  await call('connection.generate', send(args, preview), { fail: true })
  p = await call('connection.select', { ...profileBind(p), model: 'other-model' })
  await call('connection.generate', send(args, newer), { fail: true })
  args = { ...bind(task), ...connectionBind(p) }
  preview = await call('connection.preview', args)
  writeFileSync(join(matter.path, path), '虚构材料第二版。')
  await call('connection.generate', send(args, preview), { fail: true })
  const grant = await call('grant.create', { id: matter.id, label: '虚构协作', scope: 'record', hours: 1 })
  for (const op of [
    'connection.list',
    'connection.models',
    'connection.test',
    'connection.preview',
    'connection.generate',
    'connection.dismiss',
  ]) {
    await call(op, { ...args, ...send(args, preview) }, { token: grant.token, fail: true })
  }
  await call('grant.revoke', { grantId: grant.grantId })
  await call('connection.preview', args, { token: grant.token, fail: true })
  await call('agent.review', { ...bind(task), action: 'cancel' })
  await call('connection.generate', send(args, preview), { fail: true })
  assert.equal(fixture.requests.length, 0)
  assert.equal(ledger(), before)
})

// No provider network or credentials: this fixture exercises the actual CLI against loopback.
for (const protocol of ['chat', 'responses']) {
  test(`${protocol}: 模型目录分页按 after 刷新完整结果`, async (t) => {
    const { call, fixture, profile } = await setup(t, protocol, ['old-model'])
    const previous = await call('connection.models', { ...profileBind(profile), confirm: true })
    fixture.setDirectoryReply((url) => ({
      body: url.searchParams.has('after')
        ? { data: [{ id: 'group/page:2' }, { id: 'final-model' }], has_more: false, last_id: 'final-model' }
        : { data: [{ id: 'first-model' }, { id: 'group/page:2' }], has_more: true, last_id: 'group/page:2' },
    }))
    const updated = await call('connection.models', { ...profileBind(previous), confirm: true })
    assert.deepEqual(updated.models, ['first-model', 'group/page:2', 'final-model'])
    assert.equal(updated.model, 'old-model')
    assert.equal(updated.revision, previous.revision + 1)
    assert.equal(fixture.requests.length, 3)
    assert.deepEqual(
      fixture.requests.map((r) => r.method),
      ['GET', 'GET', 'GET'],
    )
    const afterUrl = new URL(fixture.requests[2].url, 'http://127.0.0.1')
    assert.equal(afterUrl.pathname, '/v1/models')
    assert.deepEqual([...afterUrl.searchParams], [['after', 'group/page:2']])
    const current = await call('connection.list')
    assert.deepEqual(
      current.profiles.find((p) => p.id === updated.id),
      updated,
    )
  })
}

test('不能确认完整的兼容目录只能读一次并保留配置', async (t) => {
  const cases = [
    ['meta.next/more', () => ({ meta: { more: true, next: 'page-two' } })],
    ['next_token', () => ({ next_token: 'page-two' })],
    ['nextToken', () => ({ nextToken: 'page-two' })],
    ['links.next', (baseUrl) => ({ links: { next: `${baseUrl}/other-models` } })],
    ['pagination', () => ({ pagination: { has_more: true, next_cursor: 'page-two' } })],
    ['total', () => ({ total: 2 })],
    ['truncated', () => ({ truncated: true })],
    ['nextLink', (baseUrl) => ({ nextLink: `${baseUrl}/elsewhere` })],
    ['unknown pagination declaration', () => ({ pagination: { page: 1, pages: 2 } })],
    ['empty pagination declaration', () => ({ pagination: {} })],
    ['null pagination declaration', () => ({ pagination: null })],
    ['invalid pagination declaration', () => ({ pagination: 'page-two' })],
    ['invalid flag', () => ({ meta: { more: 'false' } })],
    ['invalid cursor', () => ({ nextToken: false })],
    ['invalid total', () => ({ total: '1' })],
  ]
  for (const [label, fields] of cases) {
    await t.test(label, async (t) => {
      const { call, fixture, profile, settings } = await setup(t, 'chat', ['old-model', 'older-model'])
      const previous = await call('connection.models', { ...profileBind(profile), confirm: true })
      fixture.setDirectoryReply(() => ({
        body: { data: [{ id: 'partial-model' }], ...fields(fixture.baseUrl) },
      }))
      const error = await call(
        'connection.models',
        { ...profileBind(previous), confirm: true },
        { fail: true },
      )
      assert.match(error, /无法确认完整模型目录。旧目录已保留/)
      const current = await call('connection.list')
      assert.deepEqual(
        current.profiles.find((p) => p.id === previous.id),
        previous,
      )
      const updated = await call('connection.save', {
        ...settings,
        ...profileBind(previous),
        model: 'manual-model',
      })
      assert.equal(updated.model, 'manual-model')
      assert.deepEqual(updated.models, previous.models)
      assert.equal(updated.revision, previous.revision + 1)
      assert.deepEqual(fixture.requests, [
        { method: 'GET', url: '/v1/models', body: null },
        { method: 'GET', url: '/v1/models', body: null },
      ])
    })
  }
})

test('明确的单页目录接受终结值、原始条目计数和无关元数据', async (t) => {
  const { call, fixture, profile } = await setup(t, 'responses')
  fixture.setDirectoryReply(() => ({
    body: {
      data: [{ id: 'demo-model', nextToken: 'metadata' }, { id: 'demo-model' }],
      has_more: false,
      last_id: null,
      nextToken: '',
      links: { self: '/v1/models', next: null },
      pagination: { has_more: false, next_cursor: null },
      total: 2,
      truncated: false,
      meta: { more: false, trace: { next: 'unrelated' } },
    },
  }))
  const updated = await call('connection.models', { ...profileBind(profile), confirm: true })
  assert.deepEqual(updated.models, ['demo-model'])
  assert.equal(updated.revision, profile.revision + 1)
  assert.deepEqual(fixture.requests, [{ method: 'GET', url: '/v1/models', body: null }])
})

test('模型目录分页异常保留上次完整目录且不追加不明网络请求', async (t) => {
  const { call, fixture, profile } = await setup(t, 'chat', ['old-model'])
  const previous = await call('connection.models', { ...profileBind(profile), confirm: true })
  const firstPage = { data: [{ id: 'new-model' }], has_more: true, last_id: 'new-model' }
  const cases = [
    ['missing-cursor', () => ({ body: { data: firstPage.data, has_more: true } }), 1],
    ['empty-cursor', () => ({ body: { ...firstPage, last_id: '' } }), 1],
    ['numeric-cursor', () => ({ body: { ...firstPage, last_id: 12 } }), 1],
    ['wrong-type', () => ({ body: { ...firstPage, has_more: 'true' } }), 1],
    ['null-state', () => ({ body: { data: firstPage.data, has_more: null } }), 1],
    ['invalid-terminal-cursor', () => ({ body: { ...firstPage, has_more: false, last_id: 12 } }), 1],
    ['wrong-id', () => ({ body: { ...firstPage, last_id: 'different' } }), 1],
    ['missing-state', () => ({ body: { data: firstPage.data, last_id: 'new-model' } }), 1],
    ['unknown-pagination', () => ({ body: { data: firstPage.data, nextPageToken: 'other' } }), 1],
    ['unknown-next-url', () => ({ body: { data: firstPage.data, next_url: '/other-models' } }), 1],
    ['contradictory-pagination', () => ({ body: { ...firstPage, nextPageToken: 'other' } }), 1],
    ['repeated-cursor', () => ({ body: firstPage }), 2],
    [
      'later-page-unknown-state',
      (url) =>
        url.searchParams.has('after') ? { body: { data: [{ id: 'last-model' }] } } : { body: firstPage },
      2,
    ],
    [
      'later-page-null-state',
      (url) =>
        url.searchParams.has('after')
          ? { body: { data: [{ id: 'last-model' }], has_more: null } }
          : { body: firstPage },
      2,
    ],
    [
      'later-page-conflicting-end',
      (url) =>
        url.searchParams.has('after')
          ? { body: { data: [{ id: 'last-model' }], has_more: false, meta: { next: 'third-page' } } }
          : { body: firstPage },
      2,
    ],
    [
      'page-limit',
      (url) => {
        const n = Number(url.searchParams.get('after')?.split('-').at(-1) || 0) + 1
        const id = `page-${n}`
        return { body: { data: [{ id }], has_more: true, last_id: id } }
      },
      12,
    ],
    [
      'model-limit',
      (url) => ({
        body: url.searchParams.has('after')
          ? { data: [{ id: 'last-allowed-model' }], has_more: false }
          : {
              data: Array.from({ length: 3000 }, (_, i) => ({ id: `model-${i}` })),
              has_more: true,
              last_id: 'model-2999',
            },
      }),
      2,
    ],
    [
      'later-page-failure',
      (url) =>
        url.searchParams.has('after')
          ? { status: 500, body: { error: 'fixture failure' } }
          : { body: firstPage },
      2,
    ],
    [
      'response-size-limit',
      (url) =>
        url.searchParams.has('after')
          ? { body: { data: firstPage.data, has_more: false, padding: 'x'.repeat(2 * 1024 * 1024) } }
          : { body: firstPage },
      2,
    ],
  ]
  for (const [label, reply, count] of cases) {
    fixture.setDirectoryReply(reply)
    const before = fixture.requests.length
    assert.ok(
      await call('connection.models', { ...profileBind(previous), confirm: true }, { fail: true }),
      label,
    )
    assert.equal(fixture.requests.length - before, count, label)
    assert.ok(
      fixture.requests.slice(before).every((request) => request.method === 'GET'),
      label,
    )
    const current = await call('connection.list')
    assert.deepEqual(
      current.profiles.find((p) => p.id === previous.id),
      previous,
      label,
    )
  }
})

for (const protocol of ['anthropic', 'gemini']) {
  test(`${protocol}: 模型目录分页保持原协议游标参数`, async (t) => {
    const { call, fixture, profile } = await setup(t, protocol)
    const key = protocol === 'anthropic' ? 'after_id' : 'pageToken'
    fixture.setDirectoryReply((url) => ({
      body:
        protocol === 'anthropic'
          ? url.searchParams.has(key)
            ? { data: [{ id: 'second-model' }], has_more: false }
            : { data: [{ id: 'first-model' }], has_more: true, last_id: 'cursor' }
          : url.searchParams.has(key)
            ? { models: [{ name: 'models/second-model', supportedGenerationMethods: ['generateContent'] }] }
            : {
                models: [{ name: 'models/first-model', supportedGenerationMethods: ['generateContent'] }],
                nextPageToken: 'cursor',
              },
    }))
    const updated = await call('connection.models', { ...profileBind(profile), confirm: true })
    assert.deepEqual(updated.models, ['first-model', 'second-model'])
    assert.equal(fixture.requests.length, 2)
    assert.deepEqual(
      [...new URL(fixture.requests[1].url, 'http://127.0.0.1').searchParams],
      [[key, 'cursor']],
    )
  })
}

test('Anthropic 模型目录生命周期按显式状态区分历史退役与其他型号', async (t) => {
  const { call, fixture, profile } = await setup(t, 'anthropic')
  fixture.setDirectoryReply((url) => ({
    body: url.searchParams.has('after_id')
      ? { data: [{ id: 'future-marker', lifecycle: 'new-vendor-state' }], has_more: false }
      : {
          data: [
            { id: 'retired-first', lifecycle: 'retired' },
            { id: 'available', lifecycle: 'active' },
            { id: 'deprecated', lifecycle: 'deprecated', retires_at: '2000-01-01T00:00:00Z' },
            { id: 'old-field-absent' },
          ],
          has_more: true,
          last_id: 'old-field-absent',
        },
  }))
  const updated = await call('connection.models', { ...profileBind(profile), confirm: true })
  assert.deepEqual(updated.models, ['available', 'deprecated', 'old-field-absent', 'future-marker'])
  assert.equal(updated.model, 'available')
  assert.deepEqual(updated.modelLifecycle, {
    'retired-first': 'retired',
    available: 'active',
    deprecated: 'deprecated',
    'old-field-absent': 'unknown',
    'future-marker': 'unknown',
  })
  assert.equal(fixture.requests.length, 2)
  assert.deepEqual(
    [...new URL(fixture.requests[1].url, 'http://127.0.0.1').searchParams],
    [['after_id', 'old-field-absent']],
  )
  await call('connection.select', { ...profileBind(updated), model: 'retired-first' }, { fail: true })
  const current = await call('connection.list')
  assert.deepEqual(
    current.profiles.find((p) => p.id === updated.id),
    updated,
  )
  assert.equal(fixture.requests.length, 2)
  // A refresh error cannot clear the previous complete catalog or its lifecycle evidence.
  fixture.setDirectoryReply(() => ({ status: 500, body: { error: 'fictional failure' } }))
  await call('connection.models', { ...profileBind(updated), confirm: true }, { fail: true })
  assert.deepEqual(
    (await call('connection.list')).profiles.find((p) => p.id === updated.id),
    updated,
  )
  // The same ID explicitly describes conflicting known lifecycle states in one complete read.
  fixture.setDirectoryReply((url) => ({
    body: url.searchParams.has('after_id')
      ? { data: [{ id: 'contested', lifecycle: 'active' }], has_more: false }
      : { data: [{ id: 'contested', lifecycle: 'retired' }], has_more: true, last_id: 'contested' },
  }))
  await call('connection.models', { ...profileBind(updated), confirm: true }, { fail: true })
  assert.deepEqual(
    (await call('connection.list')).profiles.find((p) => p.id === updated.id),
    updated,
  )
})

test('Anthropic 模型目录生命周期全退役不抹去手填默认和旧试答', async (t) => {
  const { call, fixture, profile } = await setup(t, 'anthropic')
  // Old manually supplied/default model and historical trial are independent of the fresh directory.
  let previous = await call('connection.select', { ...profileBind(profile), model: 'historical-model' })
  previous = await call('connection.test', { ...profileBind(previous), confirm: true })
  fixture.setDirectoryReply(() => ({
    body: {
      data: [
        { id: 'historical-model', lifecycle: 'retired' },
        { id: 'other-retired', lifecycle: 'retired' },
      ],
      has_more: false,
    },
  }))
  const updated = await call('connection.models', { ...profileBind(previous), confirm: true })
  assert.deepEqual(updated.models, [])
  assert.deepEqual(updated.modelLifecycle, { 'historical-model': 'retired', 'other-retired': 'retired' })
  assert.equal(updated.model, previous.model)
  assert.equal(updated.status, previous.status)
  assert.equal(updated.verifiedAt, previous.verifiedAt)
  assert.equal(updated.servedModel, previous.servedModel)
  assert.equal(updated.revision, previous.revision + 1)
  assert.deepEqual(
    await call('connection.select', { ...profileBind(updated), model: updated.model }),
    updated,
  )
  await call('connection.select', { ...profileBind(updated), model: 'other-retired' }, { fail: true })
  assert.deepEqual(
    (await call('connection.list')).profiles.find((p) => p.id === updated.id),
    updated,
  )
  assert.equal(fixture.requests.length, 2)
})

test('Anthropic 模型目录生命周期全退役且无默认时不自动选择，普通空仍失败', async (t) => {
  const { call, fixture, profile } = await setup(t, 'anthropic')
  fixture.setDirectoryReply(() => ({
    body: { data: [{ id: 'retired-only', lifecycle: 'retired' }], has_more: false },
  }))
  const updated = await call('connection.models', { ...profileBind(profile), confirm: true })
  assert.deepEqual(updated.models, [])
  assert.equal(updated.model, '')
  assert.equal(updated.status, 'listed')
  assert.deepEqual(updated.modelLifecycle, { 'retired-only': 'retired' })
  fixture.setDirectoryReply(() => ({ body: { data: [], has_more: false } }))
  await call('connection.models', { ...profileBind(updated), confirm: true }, { fail: true })
  assert.deepEqual(
    (await call('connection.list')).profiles.find((p) => p.id === updated.id),
    updated,
  )
  // The user may intentionally specify a model that was not in the returned directory.
  const manual = await call('connection.select', { ...profileBind(updated), model: 'outside-list' })
  assert.equal(manual.model, 'outside-list')
  assert.deepEqual(manual.modelLifecycle, updated.modelLifecycle)
  // An endpoint/credential boundary change cannot reuse old catalog evidence.
  const moved = await call('connection.save', {
    ...profileBind(manual),
    kind: 'api',
    name: manual.name,
    preset: 'custom',
    protocol: 'anthropic',
    baseUrl: fixture.baseUrl.replace('/v1', '/v2'),
    keyMode: 'none',
    model: 'outside-list',
  })
  assert.equal(moved.model, 'outside-list')
  assert.deepEqual(moved.models, [])
  assert.equal(Object.hasOwn(moved, 'modelLifecycle'), false)
  assert.equal(fixture.requests.length, 2)
})

test('同一连接保存不能新选目录明确已退役型号，失败保留完整资料', async (t) => {
  const { call, fixture, settings, profile } = await setup(t, 'anthropic')
  fixture.setDirectoryReply(() => ({
    body: {
      data: [
        { id: 'available-model', lifecycle: 'active' },
        { id: 'retired-model', lifecycle: 'retired' },
        { id: 'old-model', lifecycle: 'deprecated' },
        { id: 'unclassified-model' },
      ],
      has_more: false,
    },
  }))
  let updated = await call('connection.models', { ...profileBind(profile), confirm: true })
  updated = await call('connection.test', { ...profileBind(updated), confirm: true })
  for (const equivalent of [
    settings,
    { ...settings, protocol: 'auto', baseUrl: fixture.baseUrl + '/messages' },
  ]) {
    await call(
      'connection.save',
      {
        ...equivalent,
        ...profileBind(updated),
        name: '未保存的名称',
        model: 'retired-model',
      },
      { fail: true },
    )
    assert.deepEqual(
      (await call('connection.list')).profiles.find((p) => p.id === updated.id),
      updated,
    )
    assert.equal(fixture.requests.length, 2)
  }
  for (const model of ['old-model', 'unclassified-model', 'outside-list']) {
    updated = await call('connection.save', { ...settings, ...profileBind(updated), model })
    assert.equal(updated.model, model)
    assert.equal(updated.modelLifecycle['retired-model'], 'retired')
    assert.equal(updated.verifiedAt, null)
    assert.equal(updated.servedModel, null)
    assert.equal(fixture.requests.length, 2)
  }
})

test('同配置保存原已退役默认保留历史，连接范围变化不沿用旧目录证据', async (t) => {
  const { call, fixture, settings, profile } = await setup(t, 'anthropic')
  let previous = await call('connection.select', { ...profileBind(profile), model: 'historical-model' })
  previous = await call('connection.test', { ...profileBind(previous), confirm: true })
  fixture.setDirectoryReply(() => ({
    body: {
      data: [
        { id: 'historical-model', lifecycle: 'retired' },
        { id: 'other-retired', lifecycle: 'retired' },
      ],
      has_more: false,
    },
  }))
  let updated = await call('connection.models', { ...profileBind(previous), confirm: true })
  const renamed = await call('connection.save', {
    ...settings,
    ...profileBind(updated),
    name: '仅改名称',
    model: updated.model,
  })
  assert.equal(renamed.model, updated.model)
  assert.equal(renamed.verifiedAt, updated.verifiedAt)
  assert.equal(renamed.servedModel, updated.servedModel)
  assert.equal(renamed.status, updated.status)
  assert.deepEqual(renamed.modelLifecycle, updated.modelLifecycle)
  // Protocol, canonical base, and preset are part of the current catalog identity.
  for (const changed of [
    { ...settings, baseUrl: fixture.baseUrl + '/other' },
    { ...settings, protocol: 'chat' },
    { ...settings, preset: 'anthropic' },
  ]) {
    const source = await call('connection.save', {
      ...settings,
      name: '新合成连接',
      model: 'historical-model',
    })
    updated = await call('connection.models', { ...profileBind(source), confirm: true })
    const moved = await call('connection.save', {
      ...changed,
      ...profileBind(updated),
      model: 'other-retired',
    })
    assert.equal(moved.model, 'other-retired')
    assert.deepEqual(moved.models, [])
    assert.equal(Object.hasOwn(moved, 'modelLifecycle'), false)
    assert.equal(moved.verifiedAt, null)
  }
  assert.equal(fixture.requests.length, 5)
})

for (const protocol of ['chat', 'responses', 'gemini']) {
  test(`${protocol}: 模型目录生命周期不臆测其他协议字段语义`, async (t) => {
    const { call, fixture, profile } = await setup(t, protocol)
    fixture.setDirectoryReply(() => ({
      body:
        protocol === 'gemini'
          ? {
              models: [
                {
                  name: 'models/another-model',
                  supportedGenerationMethods: ['generateContent'],
                  lifecycle: 'retired',
                },
              ],
            }
          : { data: [{ id: 'another-model', lifecycle: 'retired' }] },
    }))
    const updated = await call('connection.models', { ...profileBind(profile), confirm: true })
    assert.deepEqual(updated.models, ['another-model'])
    assert.equal(updated.model, 'another-model')
    assert.equal(Object.hasOwn(updated, 'modelLifecycle'), false)
    assert.equal(fixture.requests.length, 1)
  })
}

test('跳转与上游失败不自动重试，错误不暴露上游响应', async (t) => {
  const { call, fixture, profile } = await setup(t, 'chat')
  fixture.setMode('redirect')
  let error = await call('connection.models', { ...profileBind(profile), confirm: true }, { fail: true })
  assert.match(error, /跳转/)
  assert.doesNotMatch(error, /fictional-sensitive-response/)
  assert.equal(fixture.requests.length, 1)
  assert.equal(fixture.requests[0].url, '/v1/models')
  fixture.setMode('error')
  error = await call('connection.models', { ...profileBind(profile), confirm: true }, { fail: true })
  assert.match(error, /HTTP 500/)
  assert.doesNotMatch(error, /fictional-sensitive-response/)
  assert.equal(fixture.requests.length, 2)
})

test('上次答复不明，重新预览并再次明确确认才允许发送', async (t) => {
  const { call, fixture, profile, matter, ledger } = await setup(t, 'chat')
  const before = ledger()
  const p = await call('connection.select', { ...profileBind(profile), model: 'demo-model' })
  const task = await call('agent.assign', {
    id: matter.id,
    branchId: matter.branches.find((b) => !b.done).id,
    requestId: 'uncertain-1',
    roleId: 'research',
    prompt: '核实虚构材料',
  })
  const args = { ...bind(task), ...connectionBind(p) }
  const send = ({ approvalId, sourceStamp }) => ({ ...args, approvalId, sourceStamp, confirm: true })
  const preview = await call('connection.preview', args)
  assert.equal(preview.uncertain, false)
  fixture.setMode('error')
  await call('connection.generate', send(preview), { fail: true })
  assert.equal(fixture.requests.length, 1)
  fixture.setMode('ok')
  const retry = await call('connection.preview', args)
  assert.equal(retry.uncertain, true)
  await call('connection.generate', send(retry), { fail: true })
  assert.equal(fixture.requests.length, 1)
  const output = await call('connection.generate', { ...send(retry), acknowledgeUncertain: true })
  assert.equal(output.status, 'review')
  assert.equal(fixture.requests.length, 2)
  assert.equal(ledger(), before)
})

test(
  'model directory read time is recorded only for complete acquisition and survives reopen',
  { timeout: 60000 },
  async (t) => {
    const { call, fixture, settings, profile } = await setup(t, 'anthropic')
    assert(!Object.hasOwn(profile, 'modelsReadAt'))
    const manual = await call('connection.select', { ...profileBind(profile), model: 'manual-model' })
    assert(!Object.hasOwn(manual, 'modelsReadAt'))
    fixture.setDirectoryReply((url) => ({
      body: url.searchParams.has('after_id')
        ? { data: [{ id: 'next-model', lifecycle: 'active' }], has_more: false }
        : { data: [{ id: 'first-model', lifecycle: 'active' }], has_more: true, last_id: 'first-model' },
    }))
    const before = Date.now()
    const listed = await call('connection.models', {
      ...profileBind(manual),
      confirm: true,
      modelsReadAt: '2000-01-01T00:00:00.000Z',
    })
    const after = Date.now()
    assert.match(listed.modelsReadAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    assert(Date.parse(listed.modelsReadAt) >= before && Date.parse(listed.modelsReadAt) <= after)
    assert.deepEqual(listed.models, ['first-model', 'next-model'])
    assert.equal(listed.verifiedAt, null)
    assert.equal(listed.model, manual.model)
    // Each CLI call is a fresh process; the exact receipt survives reopening the profile store.
    assert.deepEqual(
      (await call('connection.list')).profiles.find((p) => p.id === listed.id),
      listed,
    )
    fixture.setDirectoryReply((url) =>
      url.searchParams.has('after_id')
        ? { status: 500, body: {} }
        : { body: { data: [{ id: 'partial-model' }], has_more: true, last_id: 'partial-model' } },
    )
    await call('connection.models', { ...profileBind(listed), confirm: true }, { fail: true })
    assert.deepEqual(
      (await call('connection.list')).profiles.find((p) => p.id === listed.id),
      listed,
    )
    fixture.setDirectoryReply(() => ({ body: { data: [], has_more: false } }))
    await call('connection.models', { ...profileBind(listed), confirm: true }, { fail: true })
    assert.deepEqual(
      (await call('connection.list')).profiles.find((p) => p.id === listed.id),
      listed,
    )
    const tested = await call('connection.test', { ...profileBind(listed), confirm: true })
    assert(tested.verifiedAt)
    assert.equal(tested.modelsReadAt, listed.modelsReadAt)
    const renamed = await call('connection.save', {
      ...settings,
      ...profileBind(tested),
      name: 'Fictional rename',
      model: tested.model,
      modelsReadAt: '2000-01-01T00:00:00.000Z',
    })
    assert.equal(renamed.modelsReadAt, tested.modelsReadAt)
    const selected = await call('connection.select', { ...profileBind(renamed), model: 'next-model' })
    assert.equal(selected.modelsReadAt, listed.modelsReadAt)
    assert.equal(selected.verifiedAt, null)
    // Complete all-retired directory is not an ordinary empty or failed response.
    fixture.setDirectoryReply(() => ({
      body: { data: [{ id: 'next-model', lifecycle: 'retired' }], has_more: false },
    }))
    const restart = Date.now()
    const retired = await call('connection.models', { ...profileBind(selected), confirm: true })
    assert.deepEqual(retired.models, [])
    assert.deepEqual(retired.modelLifecycle, { 'next-model': 'retired' })
    assert.equal(retired.model, selected.model)
    assert(Date.parse(retired.modelsReadAt) >= restart && Date.parse(retired.modelsReadAt) <= Date.now())
    assert.deepEqual(
      (await call('connection.list')).profiles.find((p) => p.id === retired.id),
      retired,
    )
    const moved = await call('connection.save', {
      ...settings,
      ...profileBind(retired),
      baseUrl: fixture.baseUrl.replace('/v1', '/v2'),
      model: retired.model,
      modelsReadAt: retired.modelsReadAt,
    })
    assert(!Object.hasOwn(moved, 'modelsReadAt'))
    assert.deepEqual(moved.models, [])
    assert(!Object.hasOwn(moved, 'modelLifecycle'))
  },
)

test(
  'model directory read time does not publish after another client changes revision',
  { timeout: 60000 },
  async (t) => {
    const { call } = client(t)
    let held = false,
      release,
      entered
    const pending = new Promise((r) => {
      entered = r
    })
    const server = createServer(async (req, res) => {
      assert.equal(req.method, 'GET')
      if (held)
        await new Promise((r) => {
          release = r
          entered()
        })
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ data: [{ id: 'fictional-model' }], has_more: false }))
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    t.after(() => {
      release?.()
      return new Promise((r) => server.close(r))
    })
    const settings = {
      kind: 'api',
      name: 'fictional',
      preset: 'custom',
      keyMode: 'none',
      protocol: 'chat',
      baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
      model: 'fictional-model',
    }
    const profile = await call('connection.save', settings)
    const previous = await call('connection.models', { ...profileBind(profile), confirm: true })
    assert(previous.modelsReadAt)
    held = true
    const refreshing = call('connection.models', { ...profileBind(previous), confirm: true }, { fail: true })
    try {
      await pending
      const updated = await call('connection.save', {
        ...settings,
        ...profileBind(previous),
        name: 'fictional rename',
      })
      assert.equal(updated.modelsReadAt, previous.modelsReadAt)
      release()
      await refreshing
      assert.deepEqual(
        (await call('connection.list')).profiles.find((p) => p.id === updated.id),
        updated,
      )
    } finally {
      release?.()
    }
  },
)

test('compatible local model directory does not claim standard Kimi capability declarations', async (t) => {
  const { call } = client(t)
  const remote = await server(t, 'chat')
  const profile = await call('connection.save', {
    kind: 'api',
    name: 'Synthetic compatible directory',
    baseUrl: remote.baseUrl,
    protocol: 'chat',
    preset: 'kimi',
    keyMode: 'none',
    model: 'manual-model',
    modelCapabilities: { 'manual-model': { supportsImageInput: true } },
  })
  assert.equal(Object.hasOwn(profile, 'modelCapabilities'), false)
  remote.setDirectoryReply(() => ({
    body: {
      object: 'list',
      data: [
        {
          object: 'model',
          id: 'fictional-model',
          context_length: 64000,
          supports_image_in: false,
        },
      ],
    },
  }))
  const read = await call('connection.models', { ...profileBind(profile), confirm: true })
  assert.deepEqual(read.models, ['fictional-model'])
  assert.equal(read.model, 'manual-model')
  assert.equal(Object.hasOwn(read, 'modelCapabilities'), false)
  assert.equal(typeof read.modelsReadAt, 'string')
  assert.deepEqual((await call('connection.list')).profiles[0], read)
})

test('compatible local Gemini directory does not claim standard Google model declarations', async (t) => {
  const { call } = client(t)
  const remote = await server(t, 'gemini')
  const profile = await call('connection.save', {
    kind: 'api',
    name: 'Synthetic compatible directory',
    baseUrl: remote.baseUrl,
    protocol: 'gemini',
    preset: 'gemini',
    keyMode: 'none',
    model: 'manual-model',
    modelCapabilities: { 'manual-model': { supportsThinking: true } },
  })
  assert.equal(Object.hasOwn(profile, 'modelCapabilities'), false)
  remote.setDirectoryReply(() => ({
    body: {
      models: [
        {
          name: 'models/fictional-model',
          inputTokenLimit: 64000,
          outputTokenLimit: 2048,
          thinking: false,
          supportedGenerationMethods: ['generateContent'],
        },
        {
          name: 'models/embed-only',
          supportedGenerationMethods: ['embedContent'],
        },
      ],
    },
  }))
  const listed = await call('connection.models', { ...profileBind(profile), confirm: true })
  assert.deepEqual(listed.models, ['fictional-model'])
  assert.equal(listed.model, 'manual-model')
  assert.equal(Object.hasOwn(listed, 'modelCapabilities'), false)
  assert.equal(typeof listed.modelsReadAt, 'string')
  assert.deepEqual((await call('connection.list')).profiles[0], listed)
})

test('compatible local Anthropic directory retains lifecycle but not standard model declarations', async (t) => {
  const { call } = client(t)
  const remote = await server(t, 'anthropic')
  const profile = await call('connection.save', {
    kind: 'api',
    name: 'Synthetic compatible directory',
    baseUrl: remote.baseUrl,
    protocol: 'anthropic',
    preset: 'anthropic',
    keyMode: 'none',
    model: 'manual-model',
    modelCapabilities: { 'manual-model': { supportsThinking: true } },
  })
  assert.equal(Object.hasOwn(profile, 'modelCapabilities'), false)
  remote.setDirectoryReply(() => ({
    body: {
      data: [
        {
          type: 'model',
          id: 'fictional-model',
          lifecycle: 'active',
          max_input_tokens: 64000,
          max_tokens: 2048,
          capabilities: { thinking: { supported: false } },
        },
        { type: 'model', id: 'retired-model', lifecycle: 'retired', max_tokens: 2048 },
      ],
      has_more: false,
    },
  }))
  const listed = await call('connection.models', { ...profileBind(profile), confirm: true })
  assert.deepEqual(listed.models, ['fictional-model'])
  assert.deepEqual(listed.modelLifecycle, { 'fictional-model': 'active', 'retired-model': 'retired' })
  assert.equal(listed.model, 'manual-model')
  assert.equal(Object.hasOwn(listed, 'modelCapabilities'), false)
  assert.equal(typeof listed.modelsReadAt, 'string')
  assert.deepEqual((await call('connection.list')).profiles[0], listed)
})

test('local OpenAI-compatible directory cannot claim official announced shutdown dates', async (t) => {
  const { call } = client(t)
  const remote = await server(t, 'responses')
  const profile = await call('connection.save', {
    kind: 'api',
    name: 'Synthetic compatible directory',
    baseUrl: remote.baseUrl,
    protocol: 'responses',
    preset: 'openai',
    keyMode: 'none',
    model: 'manual-model',
    modelShutdownDates: { 'manual-model': '2030-01-01' },
  })
  assert.equal(Object.hasOwn(profile, 'modelShutdownDates'), false)
  remote.setDirectoryReply(() => ({
    body: {
      object: 'list',
      data: [
        { object: 'model', id: 'historical-model', shutdown_date: '2000-01-01' },
        { object: 'model', id: 'not-announced', shutdown_date: null },
      ],
      has_more: false,
    },
  }))
  const listed = await call('connection.models', { ...profileBind(profile), confirm: true })
  assert.deepEqual(listed.models, ['historical-model', 'not-announced'])
  assert.equal(listed.model, 'manual-model')
  assert.equal(Object.hasOwn(listed, 'modelShutdownDates'), false)
  assert.equal(Object.hasOwn(listed, 'modelLifecycle'), false)
  assert.equal(typeof listed.modelsReadAt, 'string')
  assert.deepEqual((await call('connection.list')).profiles[0], listed)
})
