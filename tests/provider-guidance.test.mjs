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
