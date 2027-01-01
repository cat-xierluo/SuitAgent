import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'

const cli =
  process.env.SUITAGENT_CLI ||
  resolve('target/debug', process.platform === 'win32' ? 'suitagent.exe' : 'suitagent')
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'suitagent-guidance-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return (op, params = {}) => {
    const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: home, SUITAGENT_HOME: home }
    delete env.SUITAGENT_GRANT
    const result = spawnSync(cli, ['--demo', op, '-'], {
      env,
      encoding: 'utf8',
      input: JSON.stringify(params),
    })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout).result
  }
}
test('official ordinary endpoints have documented directory guidance only', (t) => {
  const call = fixture(t)
  for (const [baseUrl, protocol, provider, catalogMode] of [
    ['https://api.openai.com/v1/responses', 'auto', 'openai', 'sameEndpoint'],
    ['https://api.openai.com/v1/chat/completions/', 'auto', 'openai', 'sameEndpoint'],
    ['https://api.anthropic.com/v1/messages', 'anthropic', 'anthropic', 'sameEndpoint'],
    ['https://generativelanguage.googleapis.com/v1beta', 'gemini', 'gemini', 'sameEndpoint'],
    ['https://api.moonshot.cn/v1', 'chat', 'kimi', 'sameEndpoint'],
    ['https://api.deepseek.com/v1', 'chat', 'deepseek', 'separateDocumentedCatalog'],
    ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'chat', 'qwen', 'separateDocumentedCatalog'],
    ['https://open.bigmodel.cn/api/paas/v4', 'chat', 'zhipu', 'unknown'],
    ['http://localhost:11434/v1/', 'chat', 'ollama', 'sameEndpoint'],
    ['http://127.0.0.1:3425/v1', 'chat', 'magpie', 'sameEndpoint'],
  ]) {
    const v = call('connection.inspect', { baseUrl, protocol }).providerGuidance
    assert.ok(v, baseUrl)
    assert.equal(v.provider, provider)
    assert.equal(v.catalogMode, catalogMode)
    assert.equal(v.entitlementStatus, 'unknown')
    assert.equal(v.authenticationStatus, 'notChecked')
    assert.equal(v.billingStatus, 'unknown')
    assert.match(v.sourceUrl, /^https:\/\//)
    assert.ok(v.checkedAt)
  }
})
test('vendor plan guidance does not assert entitlement or add executable presets', (t) => {
  const call = fixture(t)
  for (const [baseUrl, protocol, scope, catalogMode] of [
    [
      'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
      'chat',
      'tokenPlanEndpoint',
      'unknown',
    ],
    [
      'https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic/v1/messages',
      'auto',
      'tokenPlanEndpoint',
      'manual',
    ],
    ['https://coding.dashscope.aliyuncs.com/v1', 'chat', 'codingPlanEndpoint', 'manual'],
    ['https://coding.dashscope.aliyuncs.com/apps/anthropic', 'anthropic', 'codingPlanEndpoint', 'manual'],
    ['https://api.kimi.com/coding/v1', 'chat', 'codingPlanEndpoint', 'unknown'],
    ['https://api.kimi.ai/coding/v1/messages', 'auto', 'codingPlanEndpoint', 'unknown'],
    ['https://open.bigmodel.cn/api/coding/paas/v4', 'chat', 'codingPlanEndpoint', 'unknown'],
    ['https://open.bigmodel.cn/api/anthropic/v1', 'anthropic', 'sharedEndpointUnknown', 'unknown'],
    ['https://open.bigmodel.cn/api/v1', 'responses', 'sharedEndpointUnknown', 'unknown'],
  ]) {
    const result = call('connection.inspect', { baseUrl, protocol })
    const g = result.providerGuidance
    assert.ok(g, baseUrl)
    assert.equal(g.billingScopeHint, scope)
    assert.equal(g.catalogMode, catalogMode)
    assert.equal(g.entitlementStatus, 'unknown')
    assert.equal(g.billingStatus, 'unknown')
    assert.equal(g.authenticationStatus, 'notChecked')
    assert.notEqual(g.allowedRuntimeGuidance, 'standardApi')
  }
  const list = call('connection.list')
  assert.doesNotMatch(JSON.stringify(list), /token-plan\.cn-beijing|coding\.dashscope|api\.kimi\.com\/coding/)
})
test('wrong protocol, host, port and path never inherit known endpoint guidance', (t) => {
  const call = fixture(t)
  for (const [baseUrl, protocol] of [
    ['https://api.openai.com.example.test/v1', 'chat'],
    ['https://api.openai.com:8443/v1', 'chat'],
    ['https://api.openai.com/v2', 'chat'],
    ['https://api.openai.com/v1/custom', 'chat'],
    ['https://api.openai.com/v1', 'anthropic'],
    ['https://api.anthropic.com/v1', 'chat'],
    ['https://open.bigmodel.cn/api/v1', 'chat'],
    ['http://127.0.0.1:3426/v1', 'chat'],
  ]) {
    const v = call('connection.inspect', { baseUrl, protocol })
    assert.equal(v.providerGuidance, undefined, baseUrl)
  }
})
test('local inspection sends zero network requests and has no provider data for custom port', async (t) => {
  let requests = 0
  const server = createServer((_req, res) => {
    requests++
    res.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const call = fixture(t)
  const url = `http://127.0.0.1:${server.address().port}/v1`
  assert.equal(call('connection.inspect', { baseUrl: url, protocol: 'chat' }).providerGuidance, undefined)
  assert.equal(requests, 0)
})

test('MiniMax default endpoints document the directory without inferring M Plan entitlement', (t) => {
  const call = fixture(t)
  for (const region of ['cn', 'io']) {
    const origin = `https://api.minimax.${region}`
    const docs = `https://platform.minimax.${region}/docs`
    for (const [suffix, requested, actual, base, family] of [
      ['/v1', 'auto', 'chat', '/v1', 'openai'],
      ['/v1/', 'responses', 'responses', '/v1', 'openai'],
      ['/v1/models', 'auto', 'chat', '/v1', 'openai'],
      ['/v1/chat/completions', 'auto', 'chat', '/v1', 'openai'],
      ['/v1/responses/', 'auto', 'responses', '/v1', 'openai'],
      ['/anthropic', 'auto', 'anthropic', '/anthropic/v1', 'anthropic'],
      ['/anthropic/v1/messages/', 'auto', 'anthropic', '/anthropic/v1', 'anthropic'],
    ]) {
      const result = call('connection.inspect', { baseUrl: origin + suffix, protocol: requested })
      assert.equal(result.protocol, actual, origin + suffix)
      assert.equal(result.baseUrl, origin + base)
      const g = result.providerGuidance
      assert.ok(g, origin + suffix)
      assert.equal(g.provider, 'minimax')
      assert.equal(g.catalogMode, 'sameEndpoint')
      assert.equal(g.billingScopeHint, 'sharedEndpointUnknown')
      assert.equal(g.allowedRuntimeGuidance, 'verifyVendorScope')
      assert.equal(g.sourceUrl, docs + `/api-reference/models/${family}/list-models`)
      assert.equal(g.relatedSourceUrl, docs + '/m-plan/faq')
      assert.equal(g.checkedAt, '2027-01-01')
      assert.equal(g.entitlementStatus, 'unknown')
      assert.equal(g.authenticationStatus, 'notChecked')
      assert.equal(g.billingStatus, 'unknown')
      assert.match(g.note, /M Plan/)
      assert.match(g.note, /不同凭据/)
      assert.match(g.note, /积分/)
    }
  }
  const list = call('connection.list')
  assert.doesNotMatch(JSON.stringify(list), /minimax/i)
  assert.equal(
    call('connection.inspect', {
      baseUrl: 'https://api.openai.com/v1',
      protocol: 'responses',
    }).providerGuidance.checkedAt,
    '2026-12-30',
  )
})

test('MiniMax optional US hosting remains a documented pay-as-you-go address, catalog unknown', (t) => {
  const call = fixture(t)
  for (const [suffix, requested, actual, base] of [
    ['/v1', 'auto', 'chat', '/v1'],
    ['/v1/responses', 'auto', 'responses', '/v1'],
    ['/anthropic', 'auto', 'anthropic', '/anthropic/v1'],
    ['/anthropic/v1/messages', 'anthropic', 'anthropic', '/anthropic/v1'],
  ]) {
    const origin = 'https://api-us.minimax.io'
    const result = call('connection.inspect', { baseUrl: origin + suffix, protocol: requested })
    assert.equal(result.protocol, actual)
    assert.equal(result.baseUrl, origin + base)
    const g = result.providerGuidance
    assert.ok(g, origin + suffix)
    assert.equal(g.provider, 'minimax')
    assert.equal(g.catalogMode, 'unknown')
    assert.equal(g.billingScopeHint, 'standardApiEndpoint')
    assert.equal(g.allowedRuntimeGuidance, 'standardApi')
    assert.equal(g.sourceUrl, 'https://platform.minimax.io/docs/guides/text-generation')
    assert.equal(g.checkedAt, '2027-01-01')
    assert.equal(g.entitlementStatus, 'unknown')
    assert.equal(g.authenticationStatus, 'notChecked')
    assert.equal(g.billingStatus, 'unknown')
    assert.match(g.note, /按量/)
    assert.match(g.note, /合作方/)
    assert.match(g.note, /指定模型/)
  }
})

test('MiniMax exact normalized Anthropic v1 recognition leaves other hosts and protocols unchanged', (t) => {
  const call = fixture(t)
  for (const host of ['api.minimax.cn', 'api.minimax.io', 'api-us.minimax.io']) {
    for (const suffix of ['/anthropic/v1', '/anthropic/v1/', '/anthropic/v1/models']) {
      const result = call('connection.inspect', { baseUrl: `https://${host}${suffix}` })
      assert.equal(result.baseUrl, `https://${host}/anthropic/v1`)
      assert.equal(result.protocol, 'anthropic', host + suffix)
      assert.equal(result.providerGuidance.provider, 'minimax')
    }
  }
  const normalized = call('connection.inspect', { baseUrl: 'https://API.MINIMAX.CN:443/anthropic/v1/' })
  assert.equal(normalized.baseUrl, 'https://api.minimax.cn/anthropic/v1')
  assert.equal(normalized.protocol, 'anthropic')
  for (const [baseUrl, protocol, actual] of [
    ['https://api.minimax.cn:8443/anthropic/v1', 'auto', 'chat'],
    ['https://api.minimax.io.example.test/anthropic/v1', 'auto', 'chat'],
    ['https://api-us.minimax.io.example.test/anthropic/v1', 'auto', 'chat'],
    ['https://example.test/anthropic/v1', 'auto', 'chat'],
    ['https://api.minimaxi.com/anthropic/v1', 'auto', 'chat'],
    ['https://api.minimaxi.com/v1', 'chat', 'chat'],
    ['https://api.minimax.cn/anthropic/v1/custom', 'auto', 'chat'],
    ['https://api.minimax.cn/anthropic/v2', 'auto', 'chat'],
    ['https://api.minimax.cn/anthropic/v1', 'chat', 'chat'],
    ['https://api.minimax.io/anthropic/v1', 'responses', 'responses'],
    ['https://api-us.minimax.io/v1', 'anthropic', 'anthropic'],
    ['https://api.minimax.io/v1', 'gemini', 'gemini'],
  ]) {
    const result = call('connection.inspect', { baseUrl, protocol })
    assert.equal(result.protocol, actual, baseUrl)
    assert.equal(result.providerGuidance, undefined, baseUrl)
  }
})

test('DeepSeek recognizes documented root routes without moving explicit v1 profiles', (t) => {
  const call = fixture(t)
  const origin = 'https://api.deepseek.com'
  for (const [baseUrl, requested, protocol, base, catalog, related, checkedAt] of [
    [origin, 'auto', 'chat', origin, 'sameEndpoint', 'https://api-docs.deepseek.com/', '2027-01-01'],
    [
      origin + '/',
      'responses',
      'responses',
      origin,
      'sameEndpoint',
      'https://api-docs.deepseek.com/guides/responses_api/',
      '2027-01-01',
    ],
    [
      origin + '/chat/completions/',
      'auto',
      'chat',
      origin,
      'sameEndpoint',
      'https://api-docs.deepseek.com/',
      '2027-01-01',
    ],
    [
      origin + '/responses',
      'auto',
      'responses',
      origin,
      'sameEndpoint',
      'https://api-docs.deepseek.com/guides/responses_api/',
      '2027-01-01',
    ],
    [
      origin + '/models',
      'auto',
      'chat',
      origin,
      'sameEndpoint',
      'https://api-docs.deepseek.com/',
      '2027-01-01',
    ],
    [
      'https://API.DEEPSEEK.COM:443/',
      'auto',
      'chat',
      origin,
      'sameEndpoint',
      'https://api-docs.deepseek.com/',
      '2027-01-01',
    ],
    [
      origin + '/anthropic/v1',
      'auto',
      'anthropic',
      origin + '/anthropic/v1',
      'separateDocumentedCatalog',
      'https://api-docs.deepseek.com/zh-cn/api/create-message/',
      '2027-01-01',
    ],
    [
      origin + '/anthropic/v1/messages/',
      'auto',
      'anthropic',
      origin + '/anthropic/v1',
      'separateDocumentedCatalog',
      'https://api-docs.deepseek.com/zh-cn/api/create-message/',
      '2027-01-01',
    ],
    [
      origin + '/v1/chat/completions',
      'auto',
      'chat',
      origin + '/v1',
      'separateDocumentedCatalog',
      undefined,
      '2026-12-30',
    ],
  ]) {
    const result = call('connection.inspect', { baseUrl, protocol: requested })
    assert.equal(result.baseUrl, base)
    assert.equal(result.protocol, protocol)
    const g = result.providerGuidance
    assert.equal(g.provider, 'deepseek')
    assert.equal(g.catalogMode, catalog)
    assert.equal(g.sourceUrl, 'https://api-docs.deepseek.com/api/list-models/')
    assert.equal(g.relatedSourceUrl, related)
    assert.equal(g.checkedAt, checkedAt)
    assert.equal(g.entitlementStatus, 'unknown')
    assert.equal(g.billingStatus, 'unknown')
    assert.equal(g.authenticationStatus, 'notChecked')
    assert.deepEqual(call('connection.inspect', { baseUrl: base, protocol }), result)
  }

  for (const [baseUrl, requested, protocol, base] of [
    [origin, 'anthropic', 'anthropic', origin + '/v1'],
    [origin, 'gemini', 'gemini', origin + '/v1beta'],
    [origin + '/anthropic/v1', 'chat', 'chat', origin + '/anthropic/v1'],
    [origin + '/anthropic/v1', 'responses', 'responses', origin + '/anthropic/v1'],
    [origin + '/v1', 'responses', 'responses', origin + '/v1'],
    ['https://api.deepseek.com:8443', 'auto', 'chat', 'https://api.deepseek.com:8443/v1'],
    [
      'https://api.deepseek.com:8443/anthropic/v1',
      'auto',
      'chat',
      'https://api.deepseek.com:8443/anthropic/v1',
    ],
    ['https://api.deepseek.com.example.test/', 'auto', 'chat', 'https://api.deepseek.com.example.test/v1'],
    ['https://example.test/anthropic/v1', 'auto', 'chat', 'https://example.test/anthropic/v1'],
  ]) {
    const result = call('connection.inspect', { baseUrl, protocol: requested })
    assert.equal(result.baseUrl, base)
    assert.equal(result.protocol, protocol)
    assert.equal(result.providerGuidance, undefined)
  }
  assert.equal(call('connection.list').presets.find((p) => p.id === 'deepseek').baseUrl, origin + '/v1')
})
