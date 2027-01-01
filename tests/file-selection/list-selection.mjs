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
const { document, window } = parseHTML('<html><body><div id="root"></div></body></html>')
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
let calls = [],
  hold = null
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
  if (op === 'file.plan') return { items: p.items.map((x) => ({ ...x, problem: '' })), canApply: true }
  if (op === 'file.relocate') return { items: p.items.map((x) => ({ ...x, problem: '', moved: true })) }
  throw Error('unexpected ' + op)
}
const root = createRoot(document.getElementById('root'))
const props = (id) => ({
  matter: { id, name: id, writable: true, records: [] },
  execute,
  notify: () => {},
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
await render('A')
console.log(
  'initial rows',
  rows().length,
  'labels',
  rows().map((x) => x.textContent.trim()),
  'batch',
  document.querySelector('.sr-select-batch')?.textContent.trim(),
)
assert.equal(rows().length, 4)
assert.equal(rows().filter((x) => x.querySelector('input').disabled).length, 1)
assert.match(document.querySelector('.sr-select-batch').textContent, /3 项/)
await check(rows()[0].querySelector('input'))
console.log('single selected', selected())
const sorting = selects().find((x) => x.getAttribute('aria-label') === '排序')
sorting.querySelector('option[value="modified"]').selected = true
await act(async () => fire(sorting, 'change'))
console.log(
  'sorted selection',
  selected(),
  rows().map((x) => [x.textContent.trim(), x.querySelector('input').checked]),
)
const singleCall = await annotate()
console.log('annotation', JSON.stringify(singleCall))
assert.deepEqual(
  singleCall[1].items.map((x) => [x.path, x.version]),
  [['二/证据.pdf', versions[1]]],
)
await check(
  rows()
    .find((x) => x.textContent.includes('一 ·'))
    .querySelector('input'),
)
await click(button('移动 / 改名'))
let moveForm = document.querySelector('input[name="value"]').closest('form')
await act(async () => fire(moveForm, 'submit'))
await act(async () => {})
assert.deepEqual(
  calls
    .filter(([op]) => op === 'file.plan')
    .at(-1)[1]
    .items.map((x) => [x.path, x.version]),
  [['一/证据.pdf', versions[0]]],
)
moveForm = document.querySelector('dialog[open] form')
const scansBeforeMove = calls.filter(([op]) => op === 'library.scan').length
await act(async () => fire(moveForm, 'submit'))
await act(async () => {})
assert.equal(calls.filter(([op]) => op === 'library.scan').length, scansBeforeMove + 1)
assert.deepEqual(
  calls
    .filter(([op]) => op === 'file.relocate')
    .at(-1)[1]
    .items.map((x) => [x.path, x.version]),
  [['一/证据.pdf', versions[0]]],
)
await click(document.querySelector('.sr-select-batch'))
console.log(
  'all selection',
  selected(),
  'disabled',
  rows().filter((x) => x.querySelector('input').disabled).length,
)
const allCall = await annotate()
console.log('all annotation', JSON.stringify(allCall))
assert.deepEqual(
  allCall[1].items.map((x) => x.version),
  versions.slice(0, 3),
)
await check(
  rows()
    .find((x) => x.textContent.includes('一 ·'))
    .querySelector('input'),
)
assert.match(selected(), /已选 1 份/)
await click([...document.querySelectorAll('nav button')].find((x) => x.textContent.includes('收件')))
console.log('filtered selection', selected(), 'rows', rows().length)
assert.equal(selected(), '')
assert.equal(rows().length, 0)
await render('B')
console.log(
  'case B selection',
  selected(),
  'rows',
  rows().map((x) => x.textContent.trim()),
)
assert.equal(selected(), '')
assert.equal(rows().length, 1)
await render('A')
await check(
  rows()
    .find((x) => x.textContent.includes('一 ·'))
    .querySelector('input'),
)
data.A[0] = { ...data.A[0], version: version('虚构换版内容') }
console.log(
  'refresh button candidates',
  buttons()
    .filter((x) => (x.title || '').includes('刷新'))
    .map((x) => x.outerHTML.slice(0, 180)),
)
const ref = refresh()
if (ref) {
  await click(ref)
  console.log('after version rescan', selected())
  assert.equal(selected(), '')
  assert.equal(button('加标签').disabled, true)
} else console.log('refresh NOT FOUND')
let resolveLate
hold = (resolve) => {
  resolveLate = resolve
}
await click(refresh())
await render('B')
resolveLate()
await act(async () => {})
console.log(
  'late A scan under B',
  rows().map((x) => x.textContent.trim()),
  selected(),
)
assert.equal(rows().length, 1)
assert.equal(selected(), '')
await render('A')
await check(
  rows()
    .find((x) => x.textContent.includes('一 ·'))
    .querySelector('input'),
)
await click(button('加标签'))
const pendingForm = document.querySelector('input[name="value"]').closest('form')
pendingForm.querySelector('input').value = '迟到'
const count = calls.filter((x) => x[0] === 'library.annotate').length
await render('B')
await act(async () => fire(pendingForm, 'submit'))
await act(async () => {})
assert.equal(calls.filter((x) => x[0] === 'library.annotate').length, count)
await render('A')
await check(
  rows()
    .find((x) => x.textContent.includes('一 ·'))
    .querySelector('input'),
)
await click(button('加标签'))
const rescannedForm = document.querySelector('input[name="value"]').closest('form')
rescannedForm.querySelector('input').value = '旧确认'
await click(refresh())
await act(async () => fire(rescannedForm, 'submit'))
await act(async () => {})
assert.equal(calls.filter((x) => x[0] === 'library.annotate').length, count)
await check(
  rows()
    .find((x) => x.textContent.includes('一 ·'))
    .querySelector('input'),
)
await click(button('加标签'))
const filteredForm = document.querySelector('input[name="value"]').closest('form')
filteredForm.querySelector('input').value = '已过滤'
await click([...document.querySelectorAll('nav button')].find((x) => x.textContent.includes('收件')))
await act(async () => fire(filteredForm, 'submit'))
await act(async () => {})
assert.equal(calls.filter((x) => x[0] === 'library.annotate').length, count)
data.A = Array.from({ length: 501 }, (_, i) => ({
  ...row(`批/${String(i).padStart(3, '0')}.pdf`, `n${i}`, i),
  name: `${String(i).padStart(3, '0')}.pdf`,
}))
await render('A')
await click([...document.querySelectorAll('nav button')].find((x) => x.textContent.includes('所有材料')))
await click(refresh())
assert.match(document.querySelector('.sr-select-batch').textContent, /选前 500/)
await click(document.querySelector('.sr-select-batch'))
assert.match(selected(), /已选 500 份/)
const cap = await annotate()
assert.equal(cap[1].items.length, 500)
assert.equal(
  cap[1].items.some((x) => x.version === 'n0'),
  false,
)
assert.equal(
  cap[1].items.some((x) => x.version === 'n500'),
  true,
)
console.log('PASS stale confirmation and 500-item boundary')
await act(async () => root.unmount())
