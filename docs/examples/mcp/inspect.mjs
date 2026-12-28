// Only the two bundled fictional servers can run. Never load commands from a
// workspace, a service's response or a model.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const profiles = {
  demo: { server: 'fictional-oa-demo', check: 'oa_check', status: 'oa_status', field: 'number' },
  partner: {
    server: 'fictional-partner-demo',
    check: 'intake_review',
    status: 'intake_track',
    field: 'ticket',
  },
}
const protocol = '2025-11-25'
const numbers = ['17', '18', '19']

// Bind by an explicitly selected profile. Discovery never grants permissions.
export function bind(profile, hello, listing) {
  if (!Object.hasOwn(profiles, profile)) throw Error('未配置此连接器')
  const { server, check, status, field } = profiles[profile]
  if (
    hello?.protocolVersion !== protocol ||
    hello.serverInfo?.name !== server ||
    hello.serverInfo?.version !== '1.0.0' ||
    !hello.capabilities?.tools
  )
    throw Error('服务或版本已改变')
  const tools = listing?.tools
  const schema = {
    type: 'object',
    properties: { [field]: { type: 'string', enum: numbers, description: '虚构编号' } },
    required: [field],
    additionalProperties: false,
  }
  if (
    !Array.isArray(tools) ||
    listing.nextCursor != null ||
    tools.length !== 2 ||
    ![check, status].every(
      (name) =>
        tools.filter((t) => t?.name === name && isDeepStrictEqual(t.inputSchema, schema)).length === 1,
    )
  )
    throw Error('工具约定不匹配')
  return async function inspect(number, call) {
    if (!numbers.includes(number)) throw Error('仅限虚构编号')
    async function get(name, key) {
      const result = await call({ name, arguments: { [field]: number } })
      const row = result?.structuredContent
      const value = row?.[key]
      const valid =
        key === 'missing'
          ? Array.isArray(value) && (value.length === 0 || isDeepStrictEqual(value, ['案卷']))
          : ['缺卷', '待核对'].includes(value)
      if (result?.isError || !valid || !isDeepStrictEqual(row, { [field]: number, [key]: value }))
        throw Error('返回结果与请求不匹配')
      return value
    }
    const missing = await get(check, 'missing')
    const state = await get(status, 'status')
    if ((state === '缺卷') !== Boolean(missing.length)) throw Error('缺项与状态冲突')
    return { number, missing, status: state }
  }
}

export async function inspectDemo(profile) {
  if (!Object.hasOwn(profiles, profile)) throw Error('未配置此连接器')
  const file = fileURLToPath(new URL('./oa-demo.mjs', import.meta.url))
  const child = spawn(process.execPath, [file, profile], {
    env: {},
    stdio: ['pipe', 'pipe', 'ignore'],
    timeout: 6000,
  })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const replies = lines[Symbol.asyncIterator]()
  const exit = new Promise((resolve) => {
    child.once('error', () => resolve(-1))
    child.once('close', (code) => resolve(code))
  })
  child.stdin.on('error', () => lines.close())
  let id = 0
  const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  async function request(method, params = {}) {
    send({ method, params, id: ++id })
    const { value, done } = await replies.next()
    if (done) throw Error('连接中断')
    const reply = JSON.parse(value)
    if (reply?.jsonrpc !== '2.0' || reply.id !== id || reply.error || !reply.result) throw Error('请求失败')
    return reply.result
  }
  try {
    const hello = await request('initialize', {
      protocolVersion: protocol,
      capabilities: {},
      clientInfo: { name: 'fictional-reader', version: '1' },
    })
    if (hello.protocolVersion !== protocol) throw Error('不兼容的协议')
    send({ method: 'notifications/initialized' })
    const inspect = bind(profile, hello, await request('tools/list'))
    const rows = []
    for (const number of numbers) rows.push(await inspect(number, (p) => request('tools/call', p)))
    return rows
  } finally {
    child.stdin.end()
    lines.close()
    if ((await exit) !== 0) throw Error('示例进程异常退出')
  }
}

if (import.meta.main) {
  for (const profile of Object.keys(profiles))
    console.log(JSON.stringify({ profile, rows: await inspectDemo(profile) }))
}
