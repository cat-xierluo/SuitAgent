import { createInterface } from 'node:readline'

// 所有数据均为虚构，不读取或修改外部状态。
const records = {
  17: { missing: [], status: '待核对' },
  18: { missing: [], status: '待核对' },
  19: { missing: ['案卷'], status: '缺卷' },
}
const profile = process.argv[2] ?? 'demo'
if (!['demo', 'partner'].includes(profile) || process.argv.length > 3) process.exit(2)
const partner = profile === 'partner'
const field = partner ? 'ticket' : 'number'
const check = partner ? 'intake_review' : 'oa_check'
const schema = {
  type: 'object',
  properties: { [field]: { type: 'string', enum: ['17', '18', '19'], description: '虚构编号' } },
  required: [field],
  additionalProperties: false,
}
const tools = [
  { name: check, description: '检查虚构记录的缺项', inputSchema: schema },
  { name: partner ? 'intake_track' : 'oa_status', description: '查询虚构记录的状态', inputSchema: schema },
]
let state = 'new'
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const has = (value, key) => Object.hasOwn(value, key)
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const error = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })

function handle(message) {
  if (
    !object(message) ||
    message.jsonrpc !== '2.0' ||
    typeof message.method !== 'string' ||
    (has(message, 'id') && typeof message.id !== 'string' && !Number.isSafeInteger(message.id)) ||
    (has(message, 'params') && !object(message.params))
  ) {
    return error(null, -32600, 'Invalid Request')
  }
  const { id, method, params = {} } = message
  if (!has(message, 'id')) {
    if (method === 'notifications/initialized' && state === 'initializing') state = 'ready'
    return
  }
  const reply = (result) => send({ jsonrpc: '2.0', id, result })
  if (method === 'initialize') {
    if (state !== 'new') return error(id, -32600, 'Already initialized')
    if (
      typeof params.protocolVersion !== 'string' ||
      !object(params.capabilities) ||
      !object(params.clientInfo) ||
      typeof params.clientInfo.name !== 'string' ||
      typeof params.clientInfo.version !== 'string'
    )
      return error(id, -32602, 'Invalid initialization parameters')
    state = 'initializing'
    return reply({
      protocolVersion: '2025-11-25',
      capabilities: { tools: {} },
      serverInfo: { name: partner ? 'fictional-partner-demo' : 'fictional-oa-demo', version: '1.0.0' },
    })
  }
  if (state !== 'ready') return error(id, -32002, 'Server not initialized')
  if (method === 'ping') return reply({})
  if (method === 'tools/list') {
    if (Object.keys(params).some((key) => key !== '_meta')) return error(id, -32602, 'Invalid parameters')
    return reply({ tools })
  }
  if (method !== 'tools/call') return error(id, -32601, 'Method not found')
  if (
    Object.keys(params).some((key) => !['name', 'arguments', '_meta'].includes(key)) ||
    typeof params.name !== 'string'
  ) {
    return error(id, -32602, 'Invalid parameters')
  }
  if (!tools.some((tool) => tool.name === params.name)) return error(id, -32602, 'Unknown tool')
  const args = params.arguments
  if (
    !object(args) ||
    Object.keys(args).length !== 1 ||
    !has(args, field) ||
    typeof args[field] !== 'string' ||
    !has(records, args[field])
  ) {
    return error(id, -32602, 'Invalid tool arguments')
  }
  const data =
    params.name === check
      ? { [field]: args[field], missing: records[args[field]].missing }
      : { [field]: args[field], status: records[args[field]].status }
  return reply({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data })
}

createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return error(null, -32700, 'Parse error')
  }
  handle(message)
})
