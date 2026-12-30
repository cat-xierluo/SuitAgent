import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const rootDir = process.env.ROLE_SETTINGS_ROOT
assert.ok(rootDir && process.env.ROLE_SETTINGS_BUNDLE, 'set ROLE_SETTINGS_ROOT and ROLE_SETTINGS_BUNDLE')
const modules = rootDir + '/node_modules'
const { parseHTML } = await import(pathToFileURL(modules + '/linkedom/esm/index.js'))
const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
for (const name of [
  'window',
  'document',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'HTMLIFrameElement',
  'navigator',
])
  Object.defineProperty(globalThis, name, {
    value: name === 'window' ? window : window[name],
    configurable: true,
  })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
window.location = { protocol: 'file:' }
window.HTMLElement.prototype.focus = function () {}
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
globalThis.cancelAnimationFrame = clearTimeout
const { createElement: h, act } = await import(pathToFileURL(modules + '/react/index.js'))
const { createRoot } = await import(pathToFileURL(modules + '/react-dom/client.js'))
const { default: RoleSettings } = await import(pathToFileURL(process.env.ROLE_SETTINGS_BUNDLE))
const workspace = rootDir + '/workspace-' + process.pid
mkdirSync(workspace, { recursive: true })
const env = {
  PATH: '/usr/bin:/bin',
  HOME: rootDir + '/home',
  TMPDIR: rootDir + '/home',
  SUITAGENT_HOME: rootDir + '/data',
}
function cli(op, params) {
  const result = spawnSync(rootDir + '/suitagent', ['--workspace', workspace, op, '-'], {
    input: JSON.stringify(params),
    encoding: 'utf8',
    env,
  })
  const reply = JSON.parse(result.stdout || result.stderr)
  console.log('CLI', JSON.stringify({ op, params, exit: result.status, reply }))
  assert.equal(result.status, 0)
  assert.equal(reply.ok, true)
  return reply.result
}
for (const role of cli('agent.roles', {}).roles.slice(0, 2))
  cli('agent.role', { ...role, name: '虚构-' + role.roleId, instruction: '初始-' + role.roleId })

let hold,
  failRead = false
const calls = []
const execute = async (op, params) => {
  calls.push({ op, params: structuredClone(params) })
  if (op === 'agent.roles' && failRead) {
    failRead = false
    throw Error('读取故障')
  }
  if (hold?.op === op) {
    const pending = hold
    hold = undefined
    const saved = pending.message ? undefined : cli(op, params)
    return await new Promise((resolve, reject) => {
      pending.success = () => resolve(saved)
      pending.fail = () => reject(Error(pending.message))
    })
  }
  return cli(op, params)
}
const root = createRoot(document.getElementById('root'))
const props = { execute, active: true, notify() {}, onDirty() {}, onSaved() {}, refresh() {} }
async function render(active) {
  await act(async () => root.render(h(RoleSettings, { ...props, active })))
}
const text = () => document.body.textContent
function button(name) {
  const el = [...document.querySelectorAll('button')].find((e) => e.textContent.trim() === name)
  assert.ok(el, 'missing ' + name + ' in ' + text())
  return el
}
async function click(name) {
  await act(async () => button(name).click())
}
function value(selector) {
  const el = document.querySelector(selector)
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps$'))
  return el[key].value
}
async function edit(value) {
  const el = document.querySelector('textarea')
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps$'))
  await act(async () => el[key].onChange({ target: { value } }))
}
async function failSave(message) {
  const pending = (hold = { op: 'agent.role', message })
  await click('保存岗位')
  assert.equal(button('保存中').disabled, true)
  await act(async () => pending.fail())
}

await render(true)
await edit('甲未保存')
await failSave('甲保存故障')
assert.match(text(), /甲保存故障/)
await click('虚构-research')
assert.doesNotMatch(text(), /甲保存故障/)
assert.equal(value('textarea'), '初始-research')
await edit('乙未保存')
await failSave('乙保存故障')
assert.match(text(), /乙保存故障/)
await click('虚构-manager未保存')
assert.match(text(), /甲保存故障/)
assert.doesNotMatch(text(), /乙保存故障/)
assert.equal(value('textarea'), '甲未保存')
await click('取消修改')
assert.doesNotMatch(text(), /甲保存故障/)
assert.equal(value('textarea'), '初始-manager')
await click('虚构-research未保存')
assert.match(text(), /乙保存故障/)
await click('重新载入')
await click('保留输入')
assert.match(text(), /乙保存故障/)
assert.equal(value('textarea'), '乙未保存')
await click('重新载入')
await click('确认重新载入')
assert.doesNotMatch(text(), /乙保存故障/)
assert.equal(value('textarea'), '初始-research')
console.log('PASS per-role failures, switching, cancellation and explicit reload')

await edit('乙再次编辑')
await failSave('乙再次故障')
await click('虚构-manager')
await edit('甲等待重载')
await failSave('甲重载前故障')
await click('重新载入')
await click('确认重新载入')
assert.doesNotMatch(text(), /甲重载前故障/)
await click('虚构-research未保存')
assert.match(text(), /乙再次故障/)
await click('虚构-manager')
await edit('甲新编辑')
const pending = (hold = { op: 'agent.role' })
await click('保存岗位')
assert.equal(button('虚构-research未保存').disabled, true)
assert.equal(cli('agent.roles', {}).roles.find((role) => role.roleId === 'manager').instruction, '甲新编辑')
await act(async () => pending.success())
assert.equal(value('textarea'), '甲新编辑')
assert.doesNotMatch(text(), /乙再次故障/)
await click('虚构-research未保存')
assert.match(text(), /乙再次故障/)
assert.equal(value('textarea'), '乙再次编辑')
const roles = cli('agent.roles', {}).roles
assert.equal(roles.find((role) => role.roleId === 'manager').instruction, '甲新编辑')
assert.equal(roles.find((role) => role.roleId === 'research').instruction, '初始-research')
console.log('PASS pending save excludes switch, persists original role and leaves other error')

failRead = true
await render(false)
await render(true)
assert.match(text(), /读取故障/)
assert.match(text(), /乙再次故障/)
await click('重新载入')
await click('确认重新载入')
assert.doesNotMatch(text(), /乙再次故障/)
assert.match(text(), /读取故障/)
await edit('乙取消修改')
await failSave('乙取消前故障')
await click('取消修改')
assert.doesNotMatch(text(), /乙取消前故障/)
assert.match(text(), /读取故障/)
await click('虚构-manager')
await edit('甲再保存')
await click('保存岗位')
assert.match(text(), /读取故障/)
await render(false)
await render(true)
assert.doesNotMatch(text(), /读取故障/)
assert.equal(value('textarea'), '甲再保存')
assert.equal(cli('agent.roles', {}).roles.find((role) => role.roleId === 'manager').instruction, '甲再保存')
console.log('PASS global load error remains across unrelated cancel and save; reopening reads CLI')
await click('虚构-research')
await edit('乙成功重试')
await failSave('乙重试前故障')
assert.match(text(), /乙重试前故障/)
await click('保存岗位')
assert.doesNotMatch(text(), /乙重试前故障/)
assert.equal(
  cli('agent.roles', {}).roles.find((role) => role.roleId === 'research').instruction,
  '乙成功重试',
)
console.log('PASS successful retry clears only the saved role error')
assert.ok(calls.some((call) => call.op === 'agent.role' && call.params.roleId === 'manager'))
await act(async () => root.unmount())
