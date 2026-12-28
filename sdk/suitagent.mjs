import { spawn } from 'node:child_process'
import path from 'node:path'

import { readFileSync } from 'node:fs'

const catalog = JSON.parse(readFileSync(new URL('./commands.v1.json', import.meta.url), 'utf8'))
const operations = new Set(Object.keys(catalog))
const confirmed = new Set([...operations].filter((op) => catalog[op].effect === 'request'))
const errorCodes = new Set([
  'access_denied',
  'usage',
  'unknown_operation',
  'invalid_json',
  'invalid_payload',
  'unsupported_protocol',
  'workspace_unavailable',
  'operation_failed',
  'check_delivery',
  'credential_input',
  'catalog_error',
])
function reasonFor(stderr) {
  try {
    const result = JSON.parse(stderr)
    if (result?.ok === false && errorCodes.has(result.code)) return result.code
  } catch {
    /* Never forward an arbitrary diagnostic. */
  }
  return null
}
const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
function validJson(x, seen = new Set()) {
  if (x === null || typeof x === 'string' || typeof x === 'boolean') return true
  if (typeof x === 'number') return Number.isFinite(x)
  if (typeof x !== 'object' || seen.has(x)) return false
  if (!Array.isArray(x) && Object.getPrototypeOf(x) !== Object.prototype && Object.getPrototypeOf(x) !== null)
    return false
  seen.add(x)
  const valid = Array.isArray(x)
    ? Array.from({ length: x.length }, (_, i) => Object.hasOwn(x, i) && validJson(x[i], seen)).every(Boolean)
    : Object.values(x).every((v) => validJson(v, seen))
  seen.delete(x)
  return valid
}
export class SuitAgentError extends Error {
  constructor(message, code = null, reason = null) {
    super(message)
    this.name = 'SuitAgentError'
    this.code = code
    this.reason = reason
  }
}
export class SuitAgent {
  constructor({
    executable = process.env.SUITAGENT_CLI || 'suitagent',
    home,
    demo = false,
    delegated = false,
  } = {}) {
    if (
      typeof executable !== 'string' ||
      !executable ||
      (executable !== 'suitagent' && !path.isAbsolute(executable))
    )
      throw new TypeError('executable must be an absolute path or suitagent')
    if (home !== undefined && (typeof home !== 'string' || !path.isAbsolute(home)))
      throw new TypeError('home must be an absolute path')
    if (typeof demo !== 'boolean') throw new TypeError('demo must be boolean')
    if (typeof delegated !== 'boolean') throw new TypeError('delegated must be boolean')
    this.delegated = delegated
    this.executable = executable
    this.home = home
    this.demo = demo
  }
  schema(op) {
    if (op !== undefined && !operations.has(op)) throw new TypeError('operation is not allowed')
    return structuredClone(op === undefined ? catalog : catalog[op])
  }
  async call(op, payload = {}) {
    if (typeof op !== 'string' || !operations.has(op)) throw new TypeError('operation is not allowed')
    if (!object(payload) || !validJson(payload)) throw new TypeError('payload must be a JSON object')
    if (confirmed.has(op) && payload.confirm !== true) throw new TypeError('explicit confirmation required')
    if (
      op === 'connection.generate' &&
      (typeof payload.approvalId !== 'string' ||
        !payload.approvalId ||
        typeof payload.sourceStamp !== 'string' ||
        !payload.sourceStamp)
    )
      throw new TypeError('preview approvalId and sourceStamp required')
    let input
    try {
      input = JSON.stringify(payload)
      if (!input || !object(JSON.parse(input))) throw Error()
    } catch {
      throw new TypeError('payload must be a JSON object')
    }
    const env = { ...process.env }
    if (this.home !== undefined) env.SUITAGENT_HOME = this.home
    const args = [
      '--protocol',
      '1',
      ...(this.demo ? ['--demo'] : []),
      ...(this.delegated ? ['--delegated'] : []),
      op,
      '-',
    ]
    return await new Promise((resolve, reject) => {
      const child = spawn(this.executable, args, { env, stdio: ['pipe', 'pipe', 'pipe'], shell: false })
      let stdout = '',
        tooLarge = false,
        ended = false
      const fail = (e) => {
        if (!ended) {
          ended = true
          reject(e)
        }
      }
      child.on('error', () => fail(new SuitAgentError('无法启动 SuitAgent CLI')))
      child.stdin.on('error', () => {})
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        stdout += chunk
        if (stdout.length > 64 * 1024 * 1024) {
          tooLarge = true
          child.kill()
        }
      })
      let stderr = ''
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => {
        if (stderr.length < 16384) stderr += chunk
      })
      child.on('close', (code) => {
        if (ended) return
        if (tooLarge || code !== 0)
          return fail(new SuitAgentError(tooLarge ? 'CLI 输出过大' : 'CLI 调用失败', code, reasonFor(stderr)))
        let reply
        try {
          reply = JSON.parse(stdout)
        } catch {
          return fail(new SuitAgentError('CLI 返回无效 JSON'))
        }
        if (
          !object(reply) ||
          reply.ok !== true ||
          reply.protocol !== 1 ||
          typeof reply.version !== 'string' ||
          reply.op !== op ||
          !Object.hasOwn(reply, 'result')
        )
          return fail(new SuitAgentError('CLI 返回结构无效'))
        ended = true
        resolve(reply.result)
      })
      child.stdin.end(input)
    })
  }
  capabilities() {
    return this.call('capabilities')
  }
  matters() {
    return this.call('matter.list')
  }
  matter(id) {
    return this.call('matter.get', { id })
  }
  connections() {
    return this.call('connection.list')
  }
  models(payload) {
    return this.call('connection.models', payload)
  }
  previewConnection(payload) {
    return this.call('connection.preview', payload)
  }
  generateConnection(payload) {
    return this.call('connection.generate', payload)
  }
}
