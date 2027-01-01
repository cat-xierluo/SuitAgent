import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const requireDependency = createRequire(import.meta.url)
const dependency = (name) => {
  try {
    return requireDependency(
      process.env.FILE_SELECTION_MODULES ? resolve(process.env.FILE_SELECTION_MODULES, name) : name,
    )
  } catch (cause) {
    throw new Error(`Cannot load ${name} from the selected dependencies; check FILE_SELECTION_MODULES.`, {
      cause,
    })
  }
}
let parseHTML
try {
  ;({ parseHTML } = process.env.FILE_SELECTION_LINKEDOM
    ? await import(pathToFileURL(resolve(process.env.FILE_SELECTION_LINKEDOM)).href)
    : await import('linkedom'))
} catch (cause) {
  throw new Error(
    'LinkeDOM is required: supply FILE_SELECTION_LINKEDOM as an existing ESM entry or provide linkedom locally.',
    { cause },
  )
}
const { document, window } = parseHTML(
  '<html><body><div class="sa-view"><div class="sa-read"><div id="root"></div></div></div></body></html>',
)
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
window.HTMLElement.prototype.scrollIntoView = function () {}
window.HTMLElement.prototype.showModal = function () {
  this.setAttribute('open', '')
}
window.HTMLElement.prototype.close = function () {
  this.removeAttribute('open')
}
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
globalThis.cancelAnimationFrame = clearTimeout
const fire = (el, type) => el.dispatchEvent(new window.Event(type, { bubbles: true, cancelable: true }))
window.innerWidth = 1000
window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
globalThis.MutationObserver = window.MutationObserver
globalThis.FormData = class {
  constructor(form) {
    this.form = form
  }
  get(n) {
    return this.form.querySelector(`[name="${n}"]`)?.value ?? null
  }
}
const { createElement: h, act } = dependency('react')
const { createRoot } = dependency('react-dom/client')
const { default: Library } = await import(process.env.FILE_SELECTION_BUNDLE)
const version = (text) => 'sha256:' + createHash('sha256').update(text).digest('hex')
const versions = ['虚构甲材料一', '虚构甲材料二', '虚构甲材料三', '虚构待核材料', '虚构乙材料'].map(version)
assert.equal(new Set(versions).size, 5)
const row = (path, version, modified, state = 'ok', tag = '') => ({
  path,
  name: '证据.pdf',
  isDir: false,
  extension: 'pdf',
  size: modified,
  modified,
  version,
  favorite: false,
  tags: tag ? [tag] : [],
  groups: [],
  note: '',
  state,
  linkedVersion: null,
  revision: 1,
})
let data = {
  A: [
    row('一/证据.pdf', versions[0], 1, 'ok', '甲'),
    row('二/证据.pdf', versions[1], 2, 'ok', '乙'),
    row('三/证据.pdf', versions[2], 3),
    row('禁/证据.pdf', versions[3], 4, 'changed'),
  ],
  B: [row('一/证据.pdf', versions[4], 5)],
}
let notices = []
let calls = [],
  hold = null,
  planGate = null,
  moveGate = null
const execute = async (op, p) => {
  calls.push([op, structuredClone(p)])
  if (op === 'library.scan') {
    const result = { items: structuredClone(data[p.id]), views: [], skipped: 0, truncated: false }
    if (hold) {
      const fn = hold
      hold = null
      return new Promise((resolve) => fn(() => resolve(result)))
    }
    return result
  }
  if (op === 'library.annotate') return {}
  if (op === 'file.plan') {
    const result = { items: p.items.map((x) => ({ ...x, problem: '' })), canApply: true }
    if (planGate) return new Promise((resolve) => planGate(() => resolve(result)))
    return result
  }
  if (op === 'file.relocate') {
    const result = { items: p.items.map((x) => ({ ...x, problem: '', moved: true })) }
    if (moveGate) return new Promise((resolve) => moveGate(() => resolve(result)))
    return result
  }
  throw Error('unexpected ' + op)
}
const root = createRoot(document.getElementById('root'))
const props = (id) => ({
  matter: { id, name: id, writable: true, records: [] },
  execute,
  notify: (...args) => notices.push(args),
  open: async () => {},
  drafts: new Map(),
  onLabels: () => {},
  refreshLabels: { current: undefined },
  labelsPending: false,
  setLabelsPending: () => {},
  children: null,
})
async function render(id) {
  await act(async () => root.render(h(Library, props(id))))
}
async function click(el) {
  assert.ok(el)
  await act(async () => el.click())
}
async function check(el) {
  el.checked = !el.checked
  await act(async () => fire(el, 'click'))
}
const rows = () => [...document.querySelectorAll('.sr-file-row')]
const buttons = () => [...document.querySelectorAll('button')]
const button = (t) => buttons().find((x) => x.textContent.trim() === t)
const selects = () => [...document.querySelectorAll('select')]
const selected = () => document.querySelector('.sr-selection')?.textContent || ''
const refresh = () => document.querySelector('button[title="重新扫描目录"]')
async function annotate() {
  await click(button('加标签'))
  const input = document.querySelector('input[name="value"]')
  assert.ok(input)
  input.value = '测试'
  await act(async () => fire(input.closest('form'), 'submit'))
  await act(async () => {})
  return calls.filter((x) => x[0] === 'library.annotate').at(-1)
}
async function startMove() {
  await check(
    rows()
      .find((x) => x.textContent.includes('一 ·'))
      .querySelector('input'),
  )
  await click(button('移动 / 改名'))
  const form = document.querySelector('input[name="value"]').closest('form')
  await act(async () => fire(form, 'submit'))
  await act(async () => {})
}
const observed = {}
await render('A')
let releasePlan
planGate = (release) => {
  releasePlan = release
}
await startMove()
await click(refresh())
await act(async () => releasePlan())
observed.rescanPortal = !!document.querySelector('dialog[open]')
if (observed.rescanPortal) await click(button('取消'))
planGate = null
await render('B')
await render('A')
planGate = (release) => {
  releasePlan = release
}
await startMove()
await act(async () => {
  document.querySelector('.sa-view').hidden = true
})
await act(async () => releasePlan())
observed.hiddenPortal = !!document.querySelector('dialog[open]')
if (observed.hiddenPortal) await click(button('取消'))
await act(async () => {
  document.querySelector('.sa-view').hidden = false
})
planGate = null
await render('B')
await render('A')
planGate = (release) => {
  releasePlan = release
}
await startMove()
await render('B')
await act(async () => releasePlan())
observed.switchPortal = !!document.querySelector('dialog[open]')
if (observed.switchPortal) await click(button('取消'))
planGate = null
await render('A')
let releaseMove
moveGate = (release) => {
  releaseMove = release
}
await startMove()
await act(async () => fire(document.querySelector('dialog[open] form'), 'submit'))
await act(async () => {})
await click(refresh())
await click(document.querySelector('.sr-select-batch'))
observed.beforeReceipt = selected()
await act(async () => releaseMove())
observed.afterReceipt = selected()
observed.relocates = calls.filter(([op]) => op === 'file.relocate').length
observed.receiptNotice = notices.at(-1)?.[0]
moveGate = null
if (button('清空选择')) await click(button('清空选择'))
moveGate = (release) => {
  releaseMove = release
}
await startMove()
await act(async () => fire(document.querySelector('dialog[open] form'), 'submit'))
await act(async () => {})
await click([...document.querySelectorAll('nav button')].find((x) => x.textContent.includes('收件')))
const scanCount = calls.filter(([op]) => op === 'library.scan').length
await act(async () => releaseMove())
observed.directoryKept = document.querySelector('.sr-library-top h2')?.textContent === '收件'
observed.receiptRescanned = calls.filter(([op]) => op === 'library.scan').length !== scanCount
moveGate = null
await click([...document.querySelectorAll('nav button')].find((x) => x.textContent.includes('所有材料')))
data.A = Array.from({ length: 501 }, (_, i) => ({
  ...row(`批/${String(i).padStart(3, '0')}.pdf`, `n${i}`, i),
  name: `${String(i).padStart(3, '0')}.pdf`,
}))
await click(refresh())
await click(document.querySelector('.sr-select-batch'))
const extra = rows()
  .find((x) => !x.querySelector('input').checked)
  .querySelector('input')
observed.extraDisabled = extra.disabled
if (!extra.disabled) await check(extra)
observed.capSelection = selected().slice(0, 30)
console.log('RACE OBSERVATIONS', JSON.stringify(observed))
if (process.env.FILE_SELECTION_BASELINE === '1') {
  assert.equal(observed.rescanPortal, true)
  assert.equal(observed.switchPortal, true)
  assert.equal(observed.hiddenPortal, true)
  assert.match(observed.beforeReceipt, /已选 3 份/)
  assert.equal(observed.afterReceipt, '')
  assert.equal(observed.directoryKept, false)
  assert.equal(observed.receiptRescanned, true)
  assert.match(observed.capSelection, /已选 501 份/)
} else {
  assert.equal(observed.rescanPortal, false)
  assert.equal(observed.switchPortal, false)
  assert.equal(observed.hiddenPortal, false)
  assert.match(observed.beforeReceipt, /已选 3 份/)
  assert.match(observed.afterReceipt, /已选 3 份/)
  assert.equal(observed.relocates, 1)
  assert.equal(observed.directoryKept, true)
  assert.equal(observed.receiptRescanned, false)
  assert.equal(observed.extraDisabled, true)
  assert.match(observed.receiptNotice, /A/)
  assert.match(document.querySelector('[role="status"]').textContent, /500.*上限/)
  const checked = rows()
    .find((x) => x.querySelector('input').checked)
    .querySelector('input')
  await check(checked)
  assert.equal(extra.disabled, false)
  await check(extra)
  assert.match(selected(), /已选 500 份/)
  const sent = await annotate()
  assert.equal(sent[1].items.length, 500)
}
await act(async () => root.unmount())
