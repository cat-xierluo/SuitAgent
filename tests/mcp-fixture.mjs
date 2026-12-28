import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { cli } from './support.mjs'

export async function start(t, home, token, flags = ['--demo'], requested = '2025-11-25', expected = {}) {
  const child = spawn(cli, [...flags, 'mcp', 'serve'], {
    env: { ...process.env, SUITAGENT_HOME: home, SUITAGENT_GRANT: token },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  t.after(() => {
    if (child.exitCode === null) child.kill()
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const write = (o) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
  let n = 0
  const rpc = async (method, params = {}) => {
    const id = ++n
    write({ method, params, id })
    const raw = await lines.next()
    assert.equal(raw.done, false)
    assert.ok(!raw.value.includes(token))
    const response = JSON.parse(raw.value)
    assert.equal(response.id, id)
    return response
  }
  const tool = async (name, args = {}) => {
    const res = await rpc('tools/call', { name, arguments: args })
    assert.ok(res.result)
    return res.result
  }
  assert.equal((await rpc('tools/list')).error.code, -32002)
  const v = await rpc('initialize', {
    clientInfo: { name: 'fixture', version: '1' },
    protocolVersion: requested,
    capabilities: {},
  })
  assert.equal(v.result.protocolVersion, requested === '2025-06-18' ? requested : '2025-11-25')
  if (expected.name) assert.equal(v.result.serverInfo.name, expected.name)
  write({ method: 'notifications/initialized' })
  assert.deepEqual(
    (await rpc('tools/list')).result.tools.map((v) => v.name),
    expected.tools ?? ['suitagent_intake_status', 'suitagent_prepare_intake'],
  )
  assert.deepEqual((await rpc('ping')).result, {})
  return {
    rpc,
    tool,
    getServerVersion: () => v.result.serverInfo,
    callTool: ({ name, arguments: args }) => tool(name, args),
    close: async () => {
      const end = once(child, 'exit')
      child.stdin.end()
      assert.deepEqual(await end, [0, null])
    },
  }
}
