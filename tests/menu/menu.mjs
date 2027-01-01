import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const { parseHTML } = await import(pathToFileURL(process.env.MENU_LINKEDOM).href)

const { window } = parseHTML(
  '<html><body><div id="app"></div><select aria-label="筛选"><option value="all">全部</option><optgroup hidden label="隐藏"><option value="secret">隐藏项</option></optgroup><option disabled value="disabled">禁用</option><optgroup disabled label="禁用组"><option value="locked">禁用组项</option></optgroup><option value="pdf">PDF</option></select><button>下一项</button></body></html>',
)
const { document } = window
for (const k of [
  'window',
  'document',
  'HTMLElement',
  'HTMLSelectElement',
  'HTMLOptGroupElement',
  'Node',
  'Event',
  'MutationObserver',
])
  if (window[k]) globalThis[k] = window[k]
globalThis.HTMLOptGroupElement = class {
  static [Symbol.hasInstance](node) {
    return node?.localName === 'optgroup'
  }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.innerWidth = 1200
globalThis.innerHeight = 800
globalThis.matchMedia = () => ({ matches: false })
globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
}
const ep = window.HTMLElement.prototype
ep.showPopover = function () {}
ep.hidePopover = function () {}
ep.getBoundingClientRect = () => ({ width: 200, left: 20, top: 20, bottom: 50 })
const nativeMatches = ep.matches
ep.matches = function (q) {
  return q === ':popover-open' ? false : nativeMatches.call(this, q)
}
let focus = null
ep.focus = function () {
  focus = this
}
Object.defineProperty(document, 'activeElement', { get: () => focus })
class MouseEvent extends window.Event {
  constructor(t, o = {}) {
    super(t, o)
    this.button = o.button ?? 0
  }
}
class KeyboardEvent extends window.Event {
  constructor(t, o = {}) {
    super(t, o)
    for (const k of ['key', 'repeat', 'ctrlKey', 'metaKey', 'altKey'])
      this[k] = o[k] ?? (k === 'key' ? '' : false)
  }
}
Object.assign(globalThis, { MouseEvent, KeyboardEvent })
const s = document.querySelector('select')
const sp = Object.getPrototypeOf(s)
Object.defineProperty(sp, 'options', {
  get() {
    return [...this.querySelectorAll('option')]
  },
})
Object.defineProperty(sp, 'selectedIndex', {
  get() {
    return this._index ?? 0
  },
  set(x) {
    this._index = x
  },
})
for (const p of [
  Object.getPrototypeOf(document.querySelector('option')),
  Object.getPrototypeOf(document.querySelector('optgroup')),
]) {
  for (const name of ['hidden', 'disabled'])
    Object.defineProperty(p, name, {
      configurable: true,
      get() {
        return this.hasAttribute(name)
      },
      set(v) {
        v ? this.setAttribute(name, '') : this.removeAttribute(name)
      },
    })
}
Object.defineProperty(Object.getPrototypeOf(document.querySelector('option')), 'label', {
  get() {
    return this.getAttribute('label') || this.textContent
  },
})
const React = await import('react')
const { createRoot } = await import('react-dom/client')
const { act } = React
const { MenuLayer } = await import(pathToFileURL(process.env.MENU_BUNDLE).href)
const root = createRoot(document.querySelector('#app'))
await act(() => root.render(React.createElement(MenuLayer)))
let changes = 0,
  inputs = 0
s.addEventListener('change', () => changes++)
s.addEventListener('input', () => inputs++)
const send = async (el, type, opts = {}) =>
  act(() =>
    el.dispatchEvent(
      type === 'keydown'
        ? new KeyboardEvent(type, { bubbles: true, cancelable: true, ...opts })
        : new MouseEvent(type, { bubbles: true, cancelable: true, ...opts }),
    ),
  )
const open = async () => {
  await send(s, 'mousedown')
  let m = document.querySelector('[role=listbox]')
  assert.ok(m)
  return m
}
let menu = await open()
assert.equal(menu.querySelectorAll('[role=option]').length, 4)
await send(menu, 'keydown', { key: 'ArrowDown' })
assert.equal(menu.getAttribute('aria-activedescendant'), 'dm-opt-4')
await send(menu, 'keydown', { key: 'Enter' })
assert.equal(s.selectedIndex, 4)
assert.equal(changes, 1)
assert.equal(inputs, 1)
assert.equal(focus, s)
assert.equal(document.querySelector('[role=listbox]'), null)
menu = await open()
await send(menu, 'keydown', { key: 'Escape' })
assert.equal(changes, 1)
assert.equal(focus, s)
menu = await open()
await send(menu, 'keydown', { key: 'Tab' })
assert.equal(changes, 1)
assert.equal(focus, s)
assert.equal(document.querySelector('[role=listbox]'), null)
menu = await open()
await act(async () => {
  s.disabled = true
  await Promise.resolve()
})
assert.equal(document.querySelector('[role=listbox]'), null)
assert.equal(changes, 1)
await act(async () => {
  s.disabled = false
  await Promise.resolve()
})
// The same option changing meaning must never confirm the old display, before or after observers run.
for (const mode of ['immediate', 'immediate-enter', 'reverted', 'microtask', 'label']) {
  s.selectedIndex = 0
  menu = await open()
  await send(menu, 'keydown', { key: 'End' })
  const option = s.options[4]
  const before = changes
  await act(async () => {
    if (mode === 'label') option.setAttribute('label', '新名称')
    else option.setAttribute('value', 'replacement')
    if (mode === 'reverted') option.setAttribute('value', 'pdf')
    if (mode === 'immediate' || mode === 'reverted')
      menu.querySelector('#dm-opt-4').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    if (mode === 'immediate-enter')
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await Promise.resolve()
    if (document.querySelector('[role=listbox]'))
      document
        .querySelector('[role=listbox]')
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  assert.equal(changes, before)
  option.removeAttribute('label')
  option.setAttribute('value', 'pdf')
  menu = await open()
  await send(menu, 'keydown', { key: 'End' })
  await send(menu, 'keydown', { key: 'Enter' })
  assert.equal(s.selectedIndex, 4)
  assert.equal(changes, before + 1)
}
// A controlled update to the live selection is not a new selection.
s.selectedIndex = 0
menu = await open()
await send(menu, 'keydown', { key: 'End' })
s.selectedIndex = 4
let before = changes
await send(menu, 'keydown', { key: 'Enter' })
assert.equal(changes, before)
menu = await open()
s.selectedIndex = 0
await send(menu, 'keydown', { key: 'End' })
s.selectedIndex = 4
before = changes
await act(() => menu.querySelector('#dm-opt-4').dispatchEvent(new MouseEvent('click', { bubbles: true })))
assert.equal(changes, before)
// Disabled fieldsets block both entry and a previously open popup, except first legend descendants.
const fieldset = document.createElement('fieldset')
await act(() => {
  s.replaceWith(fieldset)
  fieldset.append(s)
})
s.selectedIndex = 0
menu = await open()
await send(menu, 'keydown', { key: 'End' })
before = changes
await act(async () => {
  fieldset.setAttribute('disabled', '')
  await Promise.resolve()
})
if (document.querySelector('[role=listbox]')) await send(menu, 'keydown', { key: 'Enter' })
assert.equal(changes, before)
await send(s, 'mousedown')
assert.equal(document.querySelector('[role=listbox]'), null)
fieldset.removeAttribute('disabled')
menu = await open()
await send(menu, 'keydown', { key: 'End' })
await send(menu, 'keydown', { key: 'Enter' })
assert.equal(changes, before + 1)
const legend = document.createElement('legend')
fieldset.prepend(legend)
legend.append(s)
fieldset.setAttribute('disabled', '')
s.selectedIndex = 0
menu = await open()
await send(menu, 'keydown', { key: 'End' })
before = changes
await send(menu, 'keydown', { key: 'Enter' })
assert.equal(changes, before + 1)
fieldset.removeAttribute('disabled')
await act(() => {
  fieldset.replaceWith(s)
})

menu = await open()
const stale = menu.querySelector('#dm-opt-0')
await act(async () => {
  s.options[0].replaceWith(document.createElement('option'))
  stale.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  await Promise.resolve()
})
assert.equal(changes, before + 1)
menu = await open()
const stale2 = menu.querySelector('#dm-opt-0')
await act(async () => {
  s.remove()
  stale2.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  await Promise.resolve()
})
assert.equal(changes, before + 1)
await act(() => document.body.append(s))
menu = await open()
await act(async () => {
  s.remove()
  await Promise.resolve()
})
assert.equal(document.querySelector('[role=listbox]'), null)
await act(() => document.body.append(s))
const setting = document.createElement('select')
setting.setAttribute('aria-label', '显示设置')
setting.innerHTML = '<option value=light>浅色</option><option value=dark>深色</option>'
await act(() => document.body.append(setting))
let settingsChanges = 0
setting.addEventListener('change', () => settingsChanges++)
await send(setting, 'keydown', { key: 'Enter' })
menu = document.querySelector('[role=listbox]')
assert.ok(menu)
await send(menu, 'keydown', { key: 'ArrowDown' })
await send(menu, 'keydown', { key: 'Enter' })
assert.equal(setting.selectedIndex, 1)
assert.equal(settingsChanges, 1)
assert.equal(focus, setting)
for (const query of ['forced', 'coarse']) {
  globalThis.matchMedia = () => ({ matches: true })
  await send(s, 'mousedown')
  assert.equal(document.querySelector('[role=listbox]'), null)
  console.log('native fallback', query)
}
globalThis.matchMedia = () => ({ matches: false })
const pop = ep.showPopover
delete ep.showPopover
await send(s, 'mousedown')
assert.equal(document.querySelector('[role=listbox]'), null)
ep.showPopover = pop
// Each opening has its own snapshot, even when multiple controls switch in one batch.
const a = document.createElement('select')
const b = document.createElement('select')
a.innerHTML = '<option value="a">甲</option><option value="b">乙</option>'
b.innerHTML = '<option value="c">丙</option><option value="d">丁</option>'
a.setAttribute('aria-label', 'A')
b.setAttribute('aria-label', 'B')
await act(() => document.body.append(a, b))
const switchEvents = []
for (const control of [a, b])
  for (const type of ['input', 'change'])
    control.addEventListener(type, () =>
      switchEvents.push([control.getAttribute('aria-label'), type, control.selectedIndex]),
    )
const switchTo = (target) => {
  target.dispatchEvent(new window.Event('pointerdown', { bubbles: true, cancelable: true }))
  target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
}
for (const timing of ['batched', 'separate'])
  for (const finish of ['Enter', 'pointer']) {
    a.selectedIndex = 0
    b.selectedIndex = 0
    switchEvents.length = 0
    await send(a, 'mousedown')
    const old = document.querySelector('[role=listbox]')
    assert.equal(old.getAttribute('aria-label'), 'A')
    if (timing === 'batched') {
      await act(async () => {
        switchTo(b)
        old.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        await Promise.resolve()
      })
    } else {
      await act(() => b.dispatchEvent(new window.Event('pointerdown', { bubbles: true, cancelable: true })))
      await send(b, 'mousedown')
    }
    const current = document.querySelector('[role=listbox]')
    assert.equal(current?.getAttribute('aria-label'), 'B')
    await send(current, 'keydown', { key: 'End' })
    if (finish === 'Enter') await send(current, 'keydown', { key: 'Enter' })
    else
      await act(() =>
        current.querySelector('#dm-opt-1').dispatchEvent(new MouseEvent('click', { bubbles: true })),
      )
    assert.equal(a.selectedIndex, 0)
    assert.equal(b.selectedIndex, 1)
    assert.deepEqual(switchEvents, [
      ['B', 'input', 1],
      ['B', 'change', 1],
    ])
  }
for (const timing of ['batched', 'separate'])
  for (const finish of ['Enter', 'pointer']) {
    a.selectedIndex = 0
    b.selectedIndex = 0
    switchEvents.length = 0
    await send(a, 'mousedown')
    const old = document.querySelector('[role=listbox]')
    await send(old, 'keydown', { key: 'End' })
    if (timing === 'batched') {
      await act(async () => {
        switchTo(b)
        switchTo(a)
        old.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        await Promise.resolve()
      })
    } else {
      await act(async () => {
        switchTo(b)
        await Promise.resolve()
      })
      await act(async () => {
        switchTo(a)
        await Promise.resolve()
      })
    }
    const current = document.querySelector('[role=listbox]')
    assert.equal(current?.getAttribute('aria-label'), 'A')
    await send(current, 'keydown', { key: 'End' })
    if (finish === 'Enter') await send(current, 'keydown', { key: 'Enter' })
    else
      await act(() =>
        current.querySelector('#dm-opt-1').dispatchEvent(new MouseEvent('click', { bubbles: true })),
      )
    assert.equal(a.selectedIndex, 1)
    assert.equal(b.selectedIndex, 0)
    assert.deepEqual(switchEvents, [
      ['A', 'input', 1],
      ['A', 'change', 1],
    ])
  }
await act(() => root.unmount())
console.log('PASS hidden group, disabled, confirmation, escape, tab, replacement, removal and fallback')
