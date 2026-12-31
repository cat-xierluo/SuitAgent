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
window.innerWidth = 1320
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
const { createElement: h, act, useState, useRef } = dependency('react')
const { createRoot } = dependency('react-dom/client')
const { default: Library } = await import(process.env.FILE_SELECTION_BUNDLE)
const version = (text) => 'sha256:' + createHash('sha256').update(text).digest('hex')

const fixture = (path, bytes, modified, state = 'ok') => ({
  path,
  name: path.split('/').at(-1),
  version: version(bytes),
  modified,
  size: modified,
  isDir: false,
  extension: 'pdf',
  state,
  linkedVersion: null,
  favorite: false,
  tags: [],
  groups: [],
  note: '',
  revision: 7,
})
const first = fixture('北/同名.pdf', 'north-old', 10)
const second = fixture('南/同名.pdf', 'south', 20)
const third = fixture('东/同名.pdf', 'east', 30)
const blocked = fixture('西/同名.pdf', 'blocked', 40, 'changed')
const other = fixture('北/同名.pdf', 'other-case', 50)
const root = createRoot(document.getElementById('root'))
let data,
  calls,
  hold,
  active,
  run = 0
let readHidden, notices, opens
const refreshLabels = { A: { current: undefined }, B: { current: undefined } }
const execute = async (op, p) => {
  calls.push([op, structuredClone(p)])
  let result
  if (op === 'library.scan')
    result = { items: structuredClone(data[p.id]), views: [], skipped: 0, truncated: false }
  else if (op === 'file.search') {
    const item = data[p.id][0]
    const hits = item
      ? [{ path: item.path, version: item.version, page: null, quote: '', matchType: 'name' }]
      : []
    result = { hits, total: hits.length, skipped: 0, truncated: false }
  } else if (op === 'file.plan')
    result = { canApply: true, items: p.items.map((x) => ({ ...x, problem: '' })) }
  else if (op === 'file.relocate')
    result = { items: p.items.map((x) => ({ ...x, problem: '', moved: true })) }
  else if (op === 'library.annotate') result = { updated: p.items.length }
  else if (op === 'workspace.revealFile') result = {}
  else throw Error('Unexpected request ' + op)
  if (hold?.op === op && hold.id === p.id) {
    const slot = hold
    hold = null
    return new Promise((resolve, reject) => {
      slot.release = () => resolve(result)
      slot.reject = () => reject(new Error('过期预览拒绝回执'))
    })
  }
  return result
}
// App keeps one keyed case per tab and Case keeps the busy flag and the refresh ref
// above the reader. A and B use independent actual React state and setter identities.
function CaseShell({ id, hidden }) {
  const [pending, setPending] = useState(false)
  const refresh = useRef()
  const drafts = useRef(new Map())
  refreshLabels[id] = refresh
  const file = id === 'A' ? first : other
  return h(
    'div',
    { id, className: 'sa-view', hidden, 'data-pending': String(pending) },
    h(
      'div',
      { className: 'sa-read', hidden: readHidden[id] },
      h(Library, {
        matter: { id, name: id, writable: true, records: [] },
        execute,
        notify: (...args) => notices.push([id, ...args]),
        open: async (ref) => opens.push([id, ref]),
        current: file.path,
        opened: { path: file.path, version: file.version },
        drafts: drafts.current,
        onLabels: () => {},
        refreshLabels: refresh,
        labelsPending: pending,
        setLabelsPending: setPending,
      }),
    ),
  )
}
const render = async (id) => {
  active = id
  await act(async () =>
    root.render(
      h(
        'main',
        { key: run },
        ['A', 'B'].map((key) => h(CaseShell, { key, id: key, hidden: key !== id })),
      ),
    ),
  )
  await act(async () => {})
}
const tab = () => document.getElementById(active)
const btn = (name) => [...tab().querySelectorAll('button')].find((e) => e.textContent.trim() === name)
const batch = () => tab().querySelector('.sr-select-batch')
const rows = () => [...tab().querySelectorAll('.sr-file-row')]
const checkbox = (x) => {
  const item =
    rows().find((e) => e.querySelector('input').getAttribute('aria-label') === '选择 ' + x.path) ||
    rows().find((e) => e.textContent.includes(x.path.split('/')[0] + ' ·'))
  assert.ok(item, x.path)
  return item.querySelector('input')
}
const click = async (el) => {
  assert.ok(el)
  await act(async () => el.click())
}
const choose = async (x) => {
  const box = checkbox(x)
  assert.equal(box.disabled, false, x.path)
  box.checked = true
  await act(async () => fire(box, 'click'))
}
const selected = () => tab().querySelector('.sr-selection > span')?.textContent.trim() ?? ''
const modal = () => [...document.querySelectorAll('dialog[open]')].at(-1)
const form = () => modal()?.querySelector('form')
const submit = async (el = form(), value) => {
  assert.ok(el)
  if (value !== undefined) el.querySelector('input[name="value"]').value = value
  const dir = el.querySelector('select[name="directory"]')
  if (dir) dir.querySelector('option[value=""]').selected = true
  await act(async () => fire(el, 'submit'))
}
const cancel = () =>
  click([...modal().querySelectorAll('button')].find((e) => e.textContent.trim() === '取消'))
const scan = async () =>
  act(async () => {
    void refreshLabels[active].current()
  })
const pause = (op, id = active) => (hold = { op, id })
const release = async (slot) => {
  assert.ok(slot.release, slot.op)
  await act(async () => slot.release())
}
const business = () => calls.filter(([name]) => name !== 'library.scan')
const assertNoNew = (n = 0) => assert.equal(business().length, n, JSON.stringify(business()))
const pick = (x) => ({
  path: x.path,
  version: x.version,
  revision: x.revision,
  favorite: false,
  tags: ['复验'],
  groups: [],
  note: '',
})
const move = (x) => ({ path: x.path, target: '移动后.pdf', version: x.version })
const sort = async () => {
  const s = tab().querySelector('select[aria-label="排序"]')
  s.querySelector('option[value="modified"]').selected = true
  await act(async () => fire(s, 'change'))
}
async function tag() {
  await click(btn('加标签'))
  await submit(form(), '复验')
}
let failures = 0
async function scenario(name, verify) {
  calls = []
  notices = []
  opens = []
  readHidden = { A: false, B: false }
  data = { A: [first, second, third, blocked], B: [other] }
  hold = null
  run++
  await render('A')
  try {
    await verify()
    console.log('PASS', name)
  } catch (error) {
    failures++
    console.log('FAIL', name, error.stack)
  }
}

const busy = (id) => document.getElementById(id ?? active).dataset.pending === 'true'
const header = () => tab().querySelector('.sr-library-top h2').textContent
const nScans = () => calls.filter(([op]) => op === 'library.scan').length
const inbox = () => [...tab().querySelectorAll('nav button')].find((e) => e.textContent.includes('收件'))
const plan = async () => {
  await click(btn('移动 / 改名'))
  await submit(form(), '移动后.pdf')
}
const confirmMove = async () => {
  assert.equal(modal()?.getAttribute('aria-label'), '确认移动原件')
  await submit()
}
const capRows = (n) =>
  Array.from({ length: n }, (_, i) => fixture('批/' + String(i).padStart(3, '0') + '.pdf', 'cap-' + i, i))
await scenario('normal applying held through plan, confirm, relocate and refresh', async () => {
  await choose(first)
  const p = pause('file.plan')
  await plan()
  assert.equal(busy(), true)
  assert.equal(checkbox(second).disabled, true)
  assert.equal(btn('加标签').disabled, true)
  await release(p)
  assert.equal(busy(), true)
  assert.equal(modal()?.getAttribute('aria-label'), '确认移动原件')
  const m = pause('file.relocate')
  await confirmMove()
  assert.equal(busy(), true)
  const s = pause('library.scan')
  await release(m)
  assert.equal(busy(), true)
  assert.equal(btn('新建目录').disabled, true)
  await release(s)
  assert.equal(busy(), false)
  assert.equal(checkbox(second).disabled, false)
  assert.deepEqual(
    business(),
    ['file.plan', 'file.relocate'].map((op) => [op, { id: 'A', items: [move(first)] }]),
  )
  assert.equal(opens.length, 1)
  assert.equal(opens[0][1].path, '移动后.pdf')
  assert.match(notices.at(-1)[1], /已移动/)
})
await scenario('normal cancel and ordinary bridge failure restore current applying', async () => {
  await choose(first)
  await plan()
  assert.equal(busy(), true)
  await cancel()
  assert.equal(busy(), false)
  assert.equal(btn('加标签').disabled, false)
  const p = pause('file.plan')
  await plan()
  assert.equal(busy(), true)
  await act(async () => p.reject())
  assert.equal(busy(), false)
  assert.equal(btn('加标签').disabled, false)
  assert.match(tab().textContent, /过期预览拒绝回执/)
  assert.deepEqual(
    business(),
    Array.from({ length: 2 }, () => ['file.plan', { id: 'A', items: [move(first)] }]),
  )
})
for (const boundary of ['rescan', 'hide reader', 'switch case']) {
  await scenario('stateful stale plan after ' + boundary, async () => {
    await choose(first)
    const old = pause('file.plan')
    await plan()
    assert.equal(busy('A'), true)
    if (boundary === 'rescan') await scan()
    if (boundary === 'hide reader') {
      readHidden.A = true
      await render('A')
    }
    if (boundary === 'switch case') {
      await render('B')
      await choose(other)
    }
    await release(old)
    const dialog = modal()?.getAttribute('aria-label')
    if (modal()) await cancel()
    assert.equal(busy('A'), false)
    if (boundary === 'switch case') assert.equal(selected(), '已选 1 份')
    assert.deepEqual(business(), [['file.plan', { id: 'A', items: [move(first)] }]])
    assert.equal(dialog, undefined, 'expired confirmation shown')
  })
}
await scenario('stateful late relocation preserves newer directory, material and scan count', async () => {
  await choose(first)
  await plan()
  const old = pause('file.relocate')
  await confirmMove()
  assert.equal(busy(), true)
  const incoming = fixture('00 收件/新选.pdf', 'new-inbox', 60)
  data.A = [...data.A, incoming]
  await scan()
  await click(inbox())
  await click(batch())
  assert.equal(selected(), '已选 1 份')
  assert.equal(header(), '收件')
  const scans = nScans()
  await release(old)
  const observed = {
    selected: selected(),
    header: header(),
    extraScans: nScans() - scans,
    opens,
    pending: busy(),
    notice: notices.at(-1),
    requests: business(),
  }
  console.log('stale move', JSON.stringify(observed))
  assert.equal(observed.selected, '已选 1 份')
  assert.equal(observed.header, '收件')
  assert.equal(observed.extraScans, 0)
  assert.deepEqual(observed.opens, [])
  assert.equal(observed.pending, false)
  assert.match(observed.notice[1], /^A · /)
  assert.deepEqual(
    business(),
    ['file.plan', 'file.relocate'].map((op) => [op, { id: 'A', items: [move(first)] }]),
  )
})
await scenario('A old reply does not unlock B new operation', async () => {
  await choose(first)
  await plan()
  const old = pause('file.relocate')
  await confirmMove()
  await render('B')
  await choose(other)
  const newer = pause('library.annotate')
  await tag()
  assert.equal(busy('A'), true)
  assert.equal(busy('B'), true)
  await release(old)
  const after = { a: busy('A'), b: busy('B'), choice: selected(), tagsDisabled: btn('加标签').disabled }
  await release(newer)
  assert.deepEqual(after, { a: false, b: true, choice: '已选 1 份', tagsDisabled: true })
  assert.equal(busy('B'), false)
  assert.deepEqual(business(), [
    ['file.plan', { id: 'A', items: [move(first)] }],
    ['file.relocate', { id: 'A', items: [move(first)] }],
    ['library.annotate', { id: 'B', items: [pick(other)] }],
  ])
})
await scenario('A ordinary controls cannot unlock a newer annotation when old move returns', async () => {
  await choose(first)
  await plan()
  const old = pause('file.relocate')
  await confirmMove()
  assert.equal(busy(), true)
  const reveal = btn('系统定位')
  if (!reveal || reveal.disabled) {
    await release(old)
    assert.equal(busy(), false)
    return
  }
  await click(reveal) // The execute bridge records and resolves in memory. No native location action.
  const afterReveal = busy()
  let afterOld
  if (!afterReveal) {
    await choose(second)
    const newer = pause('library.annotate')
    await tag()
    assert.equal(busy(), true)
    await release(old)
    afterOld = { busy: busy(), tagDisabled: btn('加标签').disabled, choice: selected() }
    console.log('same-case overlap', JSON.stringify({ afterReveal, afterOld, requests: business() }))
    await release(newer)
    assert.equal(busy(), false)
    assert.deepEqual(business(), [
      ['file.plan', { id: 'A', items: [move(first)] }],
      ['file.relocate', { id: 'A', items: [move(first)] }],
      ['workspace.revealFile', { id: 'A', path: first.path }],
      ['library.annotate', { id: 'A', items: [pick(second)] }],
    ])
    assert.deepEqual(afterOld, { busy: true, tagDisabled: true, choice: '已选 1 份' })
  } else {
    await release(old)
    assert.equal(busy(), false)
    assert.equal(business().filter(([op]) => op === 'file.relocate').length, 1)
  }
})
await scenario('501 limited, replace one and inspect full outgoing request', async () => {
  data.A = capRows(501)
  await scan()
  await sort()
  await click(batch())
  const last = checkbox(data.A[0])
  const removed = checkbox(data.A[1])
  let held = last.disabled
  if (!held) {
    last.checked = true
    await act(async () => fire(last, 'click'))
    console.log('allow extra', selected())
    last.checked = false
    await act(async () => fire(last, 'click'))
  }
  assert.equal(removed.disabled, false)
  removed.checked = false
  await act(async () => fire(removed, 'click'))
  await choose(data.A[0])
  assert.equal(selected(), '已选 500 份')
  await tag()
  assert.deepEqual(business(), [
    ['library.annotate', { id: 'A', items: [data.A[0], ...data.A.slice(2)].map(pick) }],
  ])
  assert.equal(held, true, '501st checkbox was enabled before replacement')
})
await scenario('reveal during a pending move neither refreshes nor releases its owner', async () => {
  await choose(first)
  await plan()
  const old = pause('file.relocate')
  await confirmMove()
  const scans = nScans()
  await click(btn('系统定位'))
  assert.equal(busy(), true)
  assert.equal(nScans(), scans)
  assert.equal(btn('加标签').disabled, true)
  await scan()
  assert.equal(busy(), true)
  await act(async () => {
    fire(btn('加标签'), 'click')
    fire(btn('移动 / 改名'), 'click')
  })
  assert.equal(business().filter(([op]) => op === 'library.annotate').length, 0)
  assert.equal(business().filter(([op]) => op === 'file.relocate').length, 1)
  await release(old)
  assert.equal(busy(), false)
  await choose(second)
  const next = pause('library.annotate')
  await tag()
  assert.equal(busy(), true)
  await release(next)
  assert.equal(busy(), false)
  assert.deepEqual(
    business().map(([op]) => op),
    ['file.plan', 'file.relocate', 'workspace.revealFile', 'library.annotate'],
  )
})
await scenario('rejected relocation releases its owner and permits a new write', async () => {
  await choose(first)
  await plan()
  const old = pause('file.relocate')
  await confirmMove()
  assert.equal(busy(), true)
  await act(async () => old.reject())
  assert.equal(busy(), false)
  await choose(second)
  const next = pause('library.annotate')
  await tag()
  assert.equal(busy(), true)
  await release(next)
  assert.equal(busy(), false)
  assert.equal(business().filter(([op]) => op === 'file.relocate').length, 1)
  assert.equal(business().filter(([op]) => op === 'library.annotate').length, 1)
})
await scenario('late reveal cannot unlock an unrelated later annotation', async () => {
  await choose(first)
  await plan()
  const movePending = pause('file.relocate')
  await confirmMove()
  const revealPending = pause('workspace.revealFile')
  await click(btn('系统定位'))
  await release(movePending)
  assert.equal(busy(), false)
  await choose(second)
  const annotation = pause('library.annotate')
  await tag()
  assert.equal(busy(), true)
  await release(revealPending)
  assert.equal(busy(), true)
  assert.equal(btn('加标签').disabled, true)
  await release(annotation)
  assert.equal(busy(), false)
  assert.equal(business().filter(([op]) => op === 'library.annotate').length, 1)
})
await scenario('duplicate confirm events do not submit a second write', async () => {
  await choose(first)
  await click(btn('加标签'))
  const pendingForm = form()
  pendingForm.querySelector('input[name="value"]').value = '复验'
  const next = pause('library.annotate')
  await act(async () => {
    fire(pendingForm, 'submit')
    fire(pendingForm, 'submit')
  })
  assert.equal(busy(), true)
  assert.equal(business().filter(([op]) => op === 'library.annotate').length, 1)
  await release(next)
  assert.equal(busy(), false)
})

const searchForm = () => tab().querySelector('.sr-filter')
const search = async (query) => {
  const input = searchForm().querySelector('input')
  // LinkeDOM does not drive React's text input value tracker.
  const propsKey = Object.keys(input).find((key) => key.startsWith('__reactProps$'))
  assert.ok(propsKey)
  await act(async () => input[propsKey].onChange({ target: { value: query } }))
  await submit(searchForm())
}
const writeCalls = () =>
  calls.filter(([op]) => ['library.annotate', 'file.plan', 'file.relocate'].includes(op))

for (const reply of ['release', 'reject']) {
  await scenario('late search ' + reply + ' cannot unlock a scan after switching away and back', async () => {
    const oldSearch = pause('file.search')
    await search('同名')
    assert.ok(oldSearch.release)
    await render('B')
    const updated = fixture('新扫描/同名.pdf', 'new-scan-material', 60)
    data.A = [updated]
    const currentScan = pause('library.scan', 'A')
    await render('A')
    assert.ok(currentScan.release)
    await click(
      [...tab().querySelectorAll('nav button')].find((button) => button.textContent.includes('所有材料')),
    )
    assert.equal(batch().disabled, true)
    assert.equal(checkbox(first).disabled, true)
    await act(async () => oldSearch[reply]())
    assert.equal(tab().querySelector('.sr-hit'), null)
    assert.doesNotMatch(tab().textContent, /过期预览拒绝回执/)
    assert.equal(tab().querySelector('[title="重新扫描目录"]').disabled, true, 'return scan still pending')
    assert.equal(batch().disabled, true)
    assert.equal(checkbox(first).disabled, true)
    assert.equal(btn('加标签').disabled, true)
    assert.equal(btn('移动 / 改名').disabled, true)
    await click(batch())
    await click(btn('加标签'))
    await click(btn('移动 / 改名'))
    assert.deepEqual(writeCalls(), [])
    assert.equal(modal(), undefined)

    await release(currentScan)
    assert.equal(rows().length, 1)
    assert.equal(batch().disabled, false)
    assert.equal(checkbox(updated).disabled, false)
    const newSearch = pause('file.search')
    await search('新扫描')
    assert.ok(newSearch.release)
    await submit(searchForm())
    assert.deepEqual(
      calls.filter(([op]) => op === 'file.search').map(([, request]) => [request.id, request.query]),
      [
        ['A', '同名'],
        ['A', '新扫描'],
      ],
    )
    await release(newSearch)
    const hit = tab().querySelector('.sr-hit')
    assert.match(hit?.textContent, /新扫描\/同名\.pdf/)
    await click(hit)
    assert.deepEqual(opens, [
      ['A', { path: updated.path, page: undefined, highlight: undefined, version: updated.version }],
    ])
    await scan()
    assert.equal(tab().querySelector('.sr-hit'), null)
    await choose(updated)
    await tag()
    await choose(updated)
    await plan()
    const confirmation = form()
    assert.equal(modal()?.getAttribute('aria-label'), '确认移动原件')
    await act(async () => {
      fire(confirmation, 'submit')
      fire(confirmation, 'submit')
    })
    assert.deepEqual(writeCalls(), [
      ['library.annotate', { id: 'A', items: [pick(updated)] }],
      ['file.plan', { id: 'A', items: [move(updated)] }],
      ['file.relocate', { id: 'A', items: [move(updated)] }],
    ])
  })
}
const staleNotice = () => tab().textContent.includes('显示上次扫描的目录')
const assertFrozen = () => {
  assert.equal(batch().disabled, true)
  assert.equal(checkbox(first).disabled, true)
  assert.equal(checkbox(second).disabled, true)
  for (const title of ['加标签', '加分组', '移动 / 改名']) assert.equal(btn(title).disabled, true)
}
await scenario('failed refresh freezes retained selection until successful rescan', async () => {
  await choose(first)
  const failed = pause('library.scan')
  await scan()
  assertFrozen()
  await act(async () => failed.reject())
  assert.match(tab().textContent, /扫描案卷失败/)
  assertFrozen()
  assert.equal(staleNotice(), true)
  assert.equal(selected(), '已选 1 份')
  assert.equal(checkbox(first).checked, true)
  await click(batch())
  await click(checkbox(second))
  for (const title of ['加标签', '加分组', '移动 / 改名']) await click(btn(title))
  assert.equal(selected(), '已选 1 份')
  assert.deepEqual(writeCalls(), [])
  assert.equal(modal(), undefined)
  const retry = pause('library.scan')
  await scan()
  assertFrozen()
  await release(retry)
  assert.equal(staleNotice(), false)
  assert.equal(selected(), '')
  assert.equal(checkbox(first).disabled, false)
  assert.equal(batch().disabled, false)
  await choose(first)
  await tag()
  assert.deepEqual(writeCalls(), [['library.annotate', { id: 'A', items: [pick(first)] }]])
})
await scenario('late successful old scan cannot thaw current failed scan', async () => {
  const old = pause('library.scan')
  await scan()
  const newest = pause('library.scan')
  await scan()
  await act(async () => newest.reject())
  await release(old)
  assertFrozen()
  assert.equal(staleNotice(), true)
  assert.deepEqual(writeCalls(), [])
  await scan()
  assert.equal(checkbox(first).disabled, false)
  assert.equal(staleNotice(), false)
})
await scenario('late failed old scan cannot freeze newer successful scan or other case', async () => {
  const old = pause('library.scan')
  await scan()
  await scan()
  assert.equal(checkbox(first).disabled, false)
  await act(async () => old.reject())
  assert.equal(checkbox(first).disabled, false)
  assert.equal(staleNotice(), false)
  await render('B')
  await choose(other)
  assert.equal(selected(), '已选 1 份')
  assert.equal(staleNotice(), false)
  assert.deepEqual(writeCalls(), [])
})
await act(async () => root.unmount())
console.log('Scenario failures:', failures)
process.exitCode = failures ? 1 : 0
