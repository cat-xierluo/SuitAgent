import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, existsSync, mkdtempSync, copyFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
if (!process.env.CASE_INTAKE_CLI || !process.env.CASE_INTAKE_LINKEDOM || !process.env.CASE_INTAKE_BUNDLE)
  throw Error('CASE_INTAKE_CLI, CASE_INTAKE_LINKEDOM and CASE_INTAKE_BUNDLE are required')
const { parseHTML } = await import(pathToFileURL(process.env.CASE_INTAKE_LINKEDOM).href)
const { document, window } = parseHTML('<html><body><div id="root"></div></body></html>')
for (const k of [
  'window',
  'document',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'HTMLIFrameElement',
  'navigator',
])
  Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
window.location = { protocol: 'file:' }
const store = new Map()
Object.defineProperty(window, 'localStorage', {
  value: {
    get length() {
      return store.size
    },
    key: (i) => [...store.keys()][i] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
  configurable: true,
})
const { createElement: h, act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { default: Intake } = await import(pathToFileURL(process.env.CASE_INTAKE_BUNDLE).href)
const rootdir = mkdtempSync(join(tmpdir(), 'case-intake-fixture-'))
copyFileSync(process.env.CASE_INTAKE_CLI, rootdir + '/suitagent')
const home = rootdir + '/home'
mkdirSync(home, { recursive: true })
const env = { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', SUITAGENT_HOME: rootdir + '/workspace' }
const cli = (op, p = {}) => {
  const q = spawnSync(rootdir + '/suitagent', [op, '-'], { input: JSON.stringify(p), encoding: 'utf8', env })
  if (q.status !== 0) throw Error(JSON.parse(q.stderr).error)
  return JSON.parse(q.stdout).result
}
const mk = (name, req) =>
  cli('matter.create', { name, kind: '诉讼', client: '虚构联系人', branchName: '一审', requestId: req })
const a = mk('甲案', 'a'),
  b = mk('乙案', 'b'),
  c = mk('丙案', 'c'),
  d = mk('丁案', 'd'),
  e = mk('戊案', 'e')
const file = rootdir + '/材料.txt'
writeFileSync(file, '虚构一')
const itempath = (m) => m.path + '/00 收件/材料.txt'
let mode = 'normal',
  calls = [],
  current = true,
  identity = {}
globalThis.__picker = async () => file
globalThis.__scope = {
  key: JSON.stringify([rootdir + '/workspace/personal', false]),
  identity,
  isCurrent: () => current,
  executeTracked: async (op, p, onIssued, isCurrent) => {
    calls.push(op)
    if (mode === 'old') throw Object.assign(Error('no guard'), { stage: 'not-issued' })
    if (!isCurrent()) throw Object.assign(Error('stale'), { stage: 'not-issued' })
    if (op === 'file.import') onIssued()
    if (op === 'file.import' && mode === 'lost') {
      cli(op, p)
      throw Object.assign(Error('lost'), { stage: 'issued' })
    }
    if (op === 'file.import' && mode === 'partial')
      return { saved: [], rejected: [{ name: '材料.txt', reason: '虚构失败' }] }
    try {
      return cli(op, p)
    } catch (e) {
      throw Object.assign(e, { stage: 'issued' })
    }
  },
}
const root = createRoot(document.getElementById('root'))
const step = (fn) =>
  act(async () => {
    fn?.()
    await new Promise((r) => setTimeout(r, 10))
  })
const btn = (s) => {
  let e = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === s)
  assert.ok(e, s)
  return e
}
const fire = (e, type) => e.dispatchEvent(new window.Event(type, { bubbles: true, cancelable: true }))
const render = (items = [a, b, c, d, e], active = true) =>
  step(() => root.render(h(Intake, { matters: items, active })))
const select = async (id) =>
  step(() => {
    const el = document.querySelector('select')
    Object.defineProperty(el, 'value', { value: id, writable: true, configurable: true })
    fire(el, 'change')
  })
const choose = () => step(() => fire(btn('选择并预览一个文件'), 'click'))
const confirm = () => step(() => fire(btn('确认收到本案'), 'click'))
await render()
await select(a.id)
await choose()
assert.ok(document.body.textContent.includes('目标案件: 甲案'))
assert.ok(!existsSync(itempath(a)))
await render([{ ...a, revision: a.revision + 1 }, b, c, d, e])
await render()
assert.ok(!document.body.textContent.includes('目标案件:'))
console.log('changed revision invalidates preview even if old revision returns')
await choose()
await step(() => fire(btn('取消预览'), 'click'))
assert.ok(!existsSync(itempath(a)))
console.log('preview cancellation: no case write')
await choose()
const originalScope = globalThis.__scope
globalThis.__scope = {
  ...originalScope,
  key: JSON.stringify([rootdir + '/workspace-b/personal', false]),
  identity: {},
}
await render()
globalThis.__scope = originalScope
await render()
assert.ok(!document.body.textContent.includes('目标案件:'))
console.log('workspace switch and return invalidates preview')
await choose()
await confirm()
assert.equal(readFileSync(itempath(a), 'utf8'), '虚构一')
assert.ok(!existsSync(itempath(b)))
console.log('confirmed receipt: correct case; other case unchanged')
await choose()
assert.ok(document.body.textContent.includes('同名同版文件'))
assert.ok(![...document.querySelectorAll('button')].some((x) => x.textContent.includes('确认收到本案')))
await step(() => fire(btn('结束核对'), 'click'))
console.log('repeat same source: read-only check, no confirmation')
writeFileSync(file, '虚构二')
await choose()
assert.ok(document.body.textContent.includes('同名内容不同'))
assert.ok(![...document.querySelectorAll('button')].some((x) => x.textContent.includes('确认收到本案')))
await step(() => fire(btn('取消预览'), 'click'))
console.log('same-name conflict: confirmation disabled')
await select(b.id)
await choose()
writeFileSync(file, '换件后')
await confirm()
assert.ok(!existsSync(itempath(b)))
assert.ok(document.body.textContent.includes('结果待核'))
console.log('changed source: kernel rejects; UI conservatively marks unconfirmed')
await select(a.id)
writeFileSync(file, '虚构一')
mode = 'old'
await choose()
assert.ok(!document.body.textContent.includes('目标案件:'))
console.log('old host: no fallback preview')
mode = 'normal'
await select(b.id)
assert.ok(document.body.textContent.includes('结果待核'))
console.log('uncertain case retained across case switch')
await step(() => fire(btn('已核对原案，继续处理'), 'click'))
assert.ok(document.body.textContent.includes('原请求仍未明'))
assert.ok(![...document.querySelectorAll('button')].some((x) => x.textContent.includes('确认收到本案')))
await choose()
assert.ok(document.body.textContent.includes('目标案件: 乙案'))
await step(() => fire(btn('取消预览'), 'click'))
console.log('explicit review ends uncertainty without reuse of old preview')
await select(c.id)
writeFileSync(file, '虚构丙')
await choose()
mode = 'partial'
await confirm()
assert.ok(document.body.textContent.includes('有文件未能收取'))
assert.ok(!existsSync(itempath(c)))
console.log('partial rejection is reported without success')
mode = 'normal'
await select(d.id)
await choose()
mode = 'lost'
await confirm()
assert.ok(existsSync(itempath(d)))
assert.ok(document.body.textContent.includes('结果待核'))
const n = calls.filter((x) => x === 'file.import').length
await select(a.id)
await select(d.id)
assert.ok(document.body.textContent.includes('结果待核'))
assert.equal(calls.filter((x) => x === 'file.import').length, n)
console.log('lost reply retained; no automatic retry after switching')
mode = 'normal'
writeFileSync(file, Buffer.alloc(25 * 1024 * 1024, 65))
const big = cli('file.intake', { sources: [file] }).items
cli('file.import', { id: e.id, revision: e.revision, sources: [file], expected: big })
await select(e.id)
await choose()
assert.ok(document.body.textContent.includes('尚未核实'))
assert.ok(!document.body.textContent.includes('目标案件:'))
console.log('same-name over read limit: unknown, no confirm')
await step(() => root.unmount())
console.log('PASS')
