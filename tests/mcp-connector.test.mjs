import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { bind, inspectDemo } from '../docs/examples/mcp/inspect.mjs'

const server = resolve('docs/examples/mcp/oa-demo.mjs')
const init = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'test-client', version: '1' },
  },
}
const ready = { jsonrpc: '2.0', method: 'notifications/initialized' }
const request = (id, method, params = {}) => ({ jsonrpc: '2.0', id, method, params })

// 拦截常见 Node 网络入口。若示例尝试外发，进程立即失败。
const guard = `
import net from 'node:net'; import dns from 'node:dns'; import http from 'node:http';
import https from 'node:https'; import dgram from 'node:dgram'; import { syncBuiltinESMExports } from 'node:module';
const deny = () => { throw new Error('network forbidden') };
net.connect = net.createConnection = deny; net.Socket.prototype.connect = deny;
dns.lookup = dns.resolve = deny; http.request = http.get = https.request = https.get = deny;
dgram.createSocket = deny; globalThis.fetch = deny; syncBuiltinESMExports();
`
async function run(lines) {
  const preload = `data:text/javascript,${encodeURIComponent(guard)}`
  const child = spawn(process.execPath, ['--import', preload, server], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {},
  })
  let stdout = '',
    stderr = ''
  child.stdout.setEncoding('utf8').on('data', (part) => {
    stdout += part
  })
  child.stderr.setEncoding('utf8').on('data', (part) => {
    stderr += part
  })
  const exit = new Promise((accept, reject) => {
    child.on('error', reject)
    child.on('close', (code, signal) => accept({ code, signal }))
  })
  child.stdin.end(
    lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n',
  )
  const result = await exit
  assert.deepEqual(result, { code: 0, signal: null }, stderr)
  assert.equal(stderr, '')
  return stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

test('真实 stdio 进程发现工具并查询虚构记录', async () => {
  const replies = await run([
    init,
    ready,
    request(2, 'tools/list'),
    ...['17', '18', '19'].flatMap((number, i) => [
      request(3 + i * 2, 'tools/call', { name: 'oa_check', arguments: { number } }),
      request(4 + i * 2, 'tools/call', { name: 'oa_status', arguments: { number } }),
    ]),
    request(9, 'ping'),
  ])
  assert.equal(replies.length, 9)
  assert.equal(replies[0].result.protocolVersion, '2025-11-25')
  const tools = replies[1].result.tools
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['oa_check', 'oa_status'],
  )
  assert.doesNotThrow(() => bind('demo', replies[0].result, { tools }))
  assert.deepEqual(replies[2].result.structuredContent, { number: '17', missing: [] })
  assert.deepEqual(replies[4].result.structuredContent, { number: '18', missing: [] })
  assert.deepEqual(replies[6].result.structuredContent, { number: '19', missing: ['案卷'] })
  assert.deepEqual(replies[7].result.structuredContent, { number: '19', status: '缺卷' })
  assert.deepEqual(JSON.parse(replies[6].result.content[0].text), replies[6].result.structuredContent)
  assert.deepEqual(replies[8].result, {})
})

test('拒绝错误请求和越界参数且不回显输入', async () => {
  const secret = 'secret-example-do-not-repeat'
  const replies = await run([
    '{broken',
    request(1, 'tools/list'),
    init,
    request(2, 'tools/list'),
    ready,
    request(3, 'tools/call', { name: 'oa_check', arguments: { number: '20' } }),
    request(4, 'tools/call', { name: 'oa_check', arguments: { number: '19', extra: secret } }),
    request(5, 'tools/call', { name: 'oa_check', arguments: { number: 19 } }),
    request(6, 'tools/call', { name: 'unknown', arguments: { number: '19', secret } }),
    request(7, 'unknown/method', { secret }),
    { jsonrpc: '2.0', id: 8, method: 'tools/call', params: secret },
    { jsonrpc: '2.0', method: 'notifications/unknown', params: { secret } },
  ])
  assert.deepEqual(
    replies.filter((reply) => reply.error).map((reply) => reply.error.code),
    [-32700, -32002, -32002, -32602, -32602, -32602, -32602, -32601, -32600],
  )
  assert.equal(JSON.stringify(replies).includes(secret), false)
})

test('协议版本协商及初始化参数校验', async () => {
  const bad = { ...init, params: { ...init.params, clientInfo: {} } }
  const alternate = { ...init, params: { ...init.params, protocolVersion: 'older-version' } }
  const replies = await run([bad, alternate, ready, request(2, 'tools/list')])
  assert.equal(replies[0].error.code, -32602)
  assert.equal(replies[1].result.protocolVersion, '2025-11-25')
  assert.equal(replies[2].result.tools.length, 2)
})

test('两套服务先协商和发现，再将不同工具和输入映射为同一份缺项清单', async () => {
  const expected = [
    { number: '17', missing: [], status: '待核对' },
    { number: '18', missing: [], status: '待核对' },
    { number: '19', missing: ['案卷'], status: '缺卷' },
  ]
  for (const profile of ['demo', 'partner']) assert.deepEqual(await inspectDemo(profile), expected)
  await assert.rejects(inspectDemo('other'), /未配置/)
})
test('配置不符时拒绝绑定，不向其他工具发送，回包错号或含多余字段不采信', async () => {
  const [initReply, listReply] = await run([init, ready, request(2, 'tools/list')])
  const hello = initReply.result
  const { tools } = listReply.result
  const changed = structuredClone(tools)
  changed[0].inputSchema.additionalProperties = true
  for (const listing of [
    { tools: [] },
    { tools: changed },
    { tools: [tools[0], tools[0]] },
    { tools, nextCursor: 'more' },
  ])
    assert.throws(() => bind('demo', hello, listing), /工具约定不匹配/)
  assert.throws(() => bind('partner', hello, { tools }), /服务或版本/)
  assert.throws(
    () => bind('demo', { ...hello, serverInfo: { ...hello.serverInfo, version: '2' } }, { tools }),
    /服务或版本/,
  )
  const check = bind('demo', hello, { tools })
  let calls = 0
  await assert.rejects(
    check('20', async () => {
      calls++
    }),
    /虚构编号/,
  )
  assert.equal(calls, 0)
  for (const row of [
    { number: '18', missing: [] },
    { number: '19', missing: [], extra: '其他字段' },
    { number: '19', missing: ['其他信息'] },
  ]) {
    calls = 0
    await assert.rejects(
      check('19', async (req) => {
        calls++
        assert.deepEqual(req, { name: 'oa_check', arguments: { number: '19' } })
        return { structuredContent: row }
      }),
      /返回结果/,
    )
    assert.equal(calls, 1)
  }
  await assert.rejects(
    check('19', async ({ name }) => ({
      structuredContent: {
        number: '19',
        ...(name === 'oa_check' ? { missing: ['案卷'] } : { status: '待核对' }),
      },
    })),
    /状态冲突/,
  )
})
