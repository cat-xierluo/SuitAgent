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
const localeCase = process.env.ROLE_SETTINGS_LOCALE
if (localeCase) window.localStorage = { getItem: () => localeCase, setItem() {}, removeItem() {} }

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
  if (result.status !== 0) throw Error(reply.error || 'CLI failure')
  assert.equal(reply.ok, true)
  return reply.result
}
for (const role of cli('agent.roles', {}).roles.slice(0, 2))
  cli('agent.role', { ...role, name: '虚构-' + role.roleId, instruction: '初始-' + role.roleId })

let hold,
  readbackFault,
  badSaveReceipt,
  failRead = false
const calls = []
const execute = async (op, params) => {
  calls.push({ op, params: structuredClone(params) })
  if (op === 'agent.roles' && readbackFault) {
    const fault = readbackFault
    readbackFault = undefined
    if (fault === 'throw') throw Error('虚构读回故障')
    const data = cli(op, params)
    if (fault === 'duplicate') return { roles: [...data.roles, data.roles[0]] }
    if (fault === 'missing') return { roles: data.roles.filter((role) => role.roleId !== 'manager') }
    if (fault === 'old')
      return {
        roles: data.roles.map((role) =>
          role.roleId === 'manager' ? { ...role, revision: role.revision - 1 } : role,
        ),
      }
    if (fault === 'contradictory')
      return {
        roles: data.roles.map((role) =>
          role.roleId === 'manager' ? { ...role, instruction: '虚构不一致' } : role,
        ),
      }
  }
  if (op === 'agent.roles' && failRead) {
    failRead = false
    throw Error('读取故障')
  }
  if (hold?.op === op) {
    const pending = hold
    hold = undefined
    const saved = pending.message && !pending.commit ? undefined : cli(op, params)
    return await new Promise((resolve, reject) => {
      pending.success = () => resolve(saved)
      pending.fail = () => reject(Error(pending.message))
    })
  }
  if (op === 'agent.role' && badSaveReceipt) {
    badSaveReceipt = false
    const saved = cli(op, params)
    return { ...saved, revision: saved.revision - 1 }
  }
  return cli(op, params)
}
const root = createRoot(document.getElementById('root'))
const notices = []
const props = {
  execute,
  active: true,
  notify(...args) {
    notices.push(args)
  },
  onDirty() {},
  onSaved() {},
  refresh() {},
}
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

const savedLabel = () => document.querySelector('.role-settings-actions span').textContent
const manager = () => cli('agent.roles', {}).roles.find((role) => role.roleId === 'manager')
const countWrites = () => calls.filter((x) => x.op === 'agent.role').length
if (localeCase) {
  const [saveLabel, currentLabel, historicalText] = {
    'en-US': [
      'Save role',
      'Current revision unconfirmed',
      'This save completed, but the current role was updated.',
    ],
    'ja-JP': ['役割を保存', '現在の版は未確認', '今回の保存は完了しましたが、現在の役割は更新されています。'],
  }[localeCase]
  await render(true)
  await edit('fictional historical draft')
  const held = (hold = { op: 'agent.role' })
  await click(saveLabel)
  const saved = manager()
  cli('agent.role', { ...saved, instruction: 'fictional newer draft' })
  await act(async () => held.success())
  assert.equal(savedLabel(), currentLabel)
  assert(text().includes(historicalText))
  assert(button(saveLabel).disabled)
  assert.equal(value('textarea'), 'fictional historical draft')
  await act(async () => root.unmount())
  console.log('PASS localized historical receipt status: ' + localeCase)
  process.exit(0)
}
await render(true)
// Retain another role's draft throughout a saved historical receipt.
await click('虚构-research')
await edit('虚构其他岗位草稿')
await click('虚构-manager')
await edit('虚构本次编辑')
const pending = (hold = { op: 'agent.role' })
await click('保存岗位')
const first = manager()
assert.equal(first.instruction, '虚构本次编辑')
const later = cli('agent.role', { ...first, instruction: '虚构另一客户端更新' })
const before = countWrites()
await act(async () => pending.success())
assert.equal(value('textarea'), first.instruction)
assert.equal(manager().revision, later.revision)
assert.notEqual(savedLabel(), '已保存')
assert.match(text(), /当前岗位已更新/)
assert(!notices.some((n) => n[0] === '岗位已保存'))
assert(button('保存岗位').disabled)
await edit('虚构之后的输入')
assert(button('保存岗位').disabled)
assert.equal(countWrites(), before)
await click('虚构-research未保存')
assert.equal(value('textarea'), '虚构其他岗位草稿')
await click('虚构-manager未保存')
assert.equal(value('textarea'), '虚构之后的输入')
await click('重新载入')
await click('确认重新载入')
assert.equal(value('textarea'), later.instruction)
assert.equal(savedLabel(), '已保存')
assert.equal(countWrites(), before)
console.log(
  'PASS late historical receipt keeps original text and other role draft, blocks write until explicit reload',
)

for (const fault of ['throw', 'duplicate', 'missing']) {
  await edit('虚构保存-' + fault)
  readbackFault = fault
  const n = countWrites()
  await click('保存岗位')
  assert.equal(manager().instruction, '虚构保存-' + fault)
  assert.equal(value('textarea'), '虚构保存-' + fault)
  assert.notEqual(savedLabel(), '已保存')
  assert.match(text(), /当前岗位版本待核/)
  assert(button('保存岗位').disabled)
  assert.equal(countWrites(), n + 1)
  if (fault === 'throw') {
    for (const stale of ['old', 'contradictory']) {
      readbackFault = stale
      await click('重新载入')
      assert.match(text(), /当前岗位版本仍未确认/)
      assert.equal(value('textarea'), '虚构保存-' + fault)
      assert(button('保存岗位').disabled)
      assert.equal(countWrites(), n + 1)
    }
  }
  await click('重新载入')
  assert.equal(savedLabel(), '已保存')
  assert.doesNotMatch(text(), /重新核对失败/)
  assert.equal(countWrites(), n + 1)
}
console.log('PASS failed or ambiguous readback does not erase history, claim current or resend')

await edit('虚构失联后重试')
const lost = (hold = { op: 'agent.role', message: '虚构回执失联', commit: true })
await click('保存岗位')
await act(async () => lost.fail())
assert.equal(value('textarea'), '虚构失联后重试')
const written = manager()
await click('保存岗位')
assert.equal(manager().revision, written.revision)
assert.equal(savedLabel(), '已保存')
console.log('PASS lost write receipt manual identical retry is idempotent and readback confirmed')

await edit('虚构回执版本错误')
badSaveReceipt = true
const malformedCount = countWrites()
await click('保存岗位')
assert.match(text(), /岗位保存回执未确认/)
assert.equal(value('textarea'), '虚构回执版本错误')
assert.notEqual(savedLabel(), '已保存')
assert.equal(countWrites(), malformedCount + 1)
const malformedWritten = manager()
await click('保存岗位')
assert.equal(manager().revision, malformedWritten.revision)
assert.equal(savedLabel(), '已保存')
console.log(
  'PASS invalid old revision receipt retains edit; explicit identical retry confirms without rewriting',
)

await edit('虚构读回迟到')
const read = (hold = { op: 'agent.roles' })
await click('保存岗位')
assert.equal(button('保存中').disabled, true)
const replacement = async (op, params) => {
  if (op === 'agent.roles')
    return {
      roles: [{ roleId: 'manager', name: '虚构第二工作区', instruction: '第二工作区内容', revision: 1 }],
    }
  throw Error('no write in other workspace')
}
await act(async () =>
  root.render(h(RoleSettings, { ...props, execute: replacement, key: 'second-workspace' })),
)
assert.equal(value('textarea'), '第二工作区内容')
await act(async () => read.success())
assert.equal(value('textarea'), '第二工作区内容')
assert(!text().includes('虚构读回迟到'))
console.log('PASS pending readback cannot publish after workspace remount')
await act(async () => root.unmount())
