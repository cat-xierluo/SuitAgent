import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(process.env.SKILL_PICKER_REACT_ROOT + '/package.json')
const React = require('react')
const { act } = React
const { createRoot } = require('react-dom/client')
const { parseHTML } = await import(process.env.SKILL_PICKER_DOM)
const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
window.localStorage = { getItem: () => process.env.SKILL_PICKER_LOCALE, setItem() {} }
globalThis.window = window
globalThis.document = window.document
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { default: Picker } = await import(process.env.SKILL_PICKER_BUNDLE)
const { setLanguage, useLanguage } = await import(process.env.SKILL_PICKER_I18N)
const demoItem = {
  id: 'demo-intake-check',
  kind: 'skill',
  example: true,
  enabled: false,
  installed: null,
  name: 'Fixture skill',
  summary: 'Synthetic demo skill',
  maintainer: 'Fixture maintainer',
  license: 'Fixture license',
  reason: '仅在演示工作区提供',
}
const personal = {
  source: 'SuitAgent Demo',
  origin: 'bundled',
  serial: 1,
  commit: 'fixture-catalog',
  expired: false,
  items: [demoItem],
}
const demo = { ...personal, items: [{ ...demoItem, reason: null }] }
const hints = {
  'zh-CN': '目录中的演示技能仅在演示工作区提供。',
  'en-US': 'The demo skill in this catalog is available only in the demo workspace.',
  'ja-JP': 'このカタログのデモスキルはデモワークスペースでのみ利用できます。',
}
const language = process.env.SKILL_PICKER_LOCALE
const hint = hints[language]

function LocalizedPicker(props) {
  useLanguage()
  return React.createElement(Picker, props)
}

const root = createRoot(document.getElementById('root'))
let scenario = personal
let fail = false
let calls = []
let inserted = ''
let writes = 0
let pendingUse
const execute = async (operation) => {
  calls.push(operation)
  if (operation === 'extensions.use')
    return {
      id: 'demo-intake-check',
      version: '1',
      name: 'fixture',
      sha256: 'fixture-hash',
      content: 'fixture text',
    }
  assert.equal(operation, 'extensions.list')
  if (fail) throw new Error('fixture read failed')
  return scenario
}
async function mount(catalog, isDemo = false, throws = false) {
  scenario = catalog
  fail = throws
  calls = []
  await act(async () => {
    root.render(
      React.createElement(LocalizedPicker, {
        execute,
        active: true,
        demo: isDemo,
        disabled: false,
        prompt: '',
        append: (text) => {
          writes++
          inserted = text
          return true
        },
      }),
    )
  })
  await act(async () => {
    document.querySelector('[data-skill-toggle]').click()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}
const content = () => document.querySelector('[data-skill-picker]').textContent
async function clear() {
  await act(async () => root.render(null))
}
await mount(personal)
assert.ok(content().includes(hint))
assert.ok(content().includes('SuitAgent Demo'))
assert.equal(document.querySelectorAll('[data-skill-item]').length, 0)
assert.deepEqual(calls, ['extensions.list'])
await clear()
await mount(demo, true)
assert.ok(!content().includes(hint))
assert.ok(document.querySelector('[data-skill-empty]'))
await clear()
await mount({ ...personal, items: [] })
assert.ok(!content().includes(hint))
assert.ok(document.querySelector('[data-skill-empty]'))
await clear()
await mount({ ...personal, items: [{ ...personal.items[0], reason: 'other' }] })
assert.ok(!content().includes(hint))
await clear()
await mount(personal, false, true)
assert.ok(!document.querySelector('[data-skill-empty]'))
assert.ok(content().includes('fixture read failed'))
fail = false
await act(async () => {
  document.querySelector('[data-skill-reload]').click()
  await new Promise((resolve) => setTimeout(resolve, 0))
})
assert.ok(content().includes(hint))
assert.ok(!content().includes('fixture read failed'))
assert.deepEqual(calls, ['extensions.list', 'extensions.list'])
await clear()
await mount({
  ...personal,
  items: [{ ...personal.items[0], example: false, enabled: true, installed: '1', reason: null }],
})
assert.equal(document.querySelectorAll('[data-skill-item]').length, 1)
assert.ok(!content().includes(hint))
await act(async () => {
  document.querySelector('[data-skill-item]').click()
  await new Promise((resolve) => setTimeout(resolve, 0))
})
await act(async () => {
  document.querySelector('[data-skill-insert]').click()
  await new Promise((resolve) => setTimeout(resolve, 0))
})
assert.equal(writes, 1)
assert.ok(inserted.includes('SuitAgent Demo') && inserted.includes('fixture text'))
assert.deepEqual(calls, [
  'extensions.list',
  'extensions.list',
  'extensions.use',
  'extensions.list',
  'extensions.use',
])
await clear()

const toggle = () => act(async () => document.querySelector('[data-skill-toggle]').click())
await mount(personal)
for (const [nextLanguage, nextHint] of Object.entries(hints)) {
  await act(async () => setLanguage(nextLanguage))
  assert.ok(content().includes(nextHint))
  assert.equal(document.documentElement.lang, nextLanguage)
  assert.deepEqual(calls, ['extensions.list'])
}
await act(async () => setLanguage(language))
await toggle()
assert.equal(document.querySelector('[data-skill-empty]'), null)
await toggle()
assert.ok(content().includes(hint))
assert.deepEqual(calls, ['extensions.list', 'extensions.list'])
assert.equal(writes, 1)
await clear()

const enabled = { ...demoItem, example: false, enabled: true, installed: '1', reason: null }
await mount({ ...personal, items: [demoItem, enabled] })
assert.equal(document.querySelectorAll('[data-skill-item]').length, 1)
let finishUse
pendingUse = new Promise((resolve) => {
  finishUse = resolve
})
await act(async () => document.querySelector('[data-skill-item]').click())
assert.deepEqual(calls, ['extensions.list', 'extensions.list', 'extensions.use'])
await toggle()
assert.equal(document.querySelector('[data-skill-preview]'), null)
await toggle()
await act(async () => finishUse())
assert.equal(document.querySelector('[data-skill-preview]'), null)
assert.equal(document.querySelectorAll('[data-skill-item]').length, 1)
assert.deepEqual(calls, ['extensions.list', 'extensions.list', 'extensions.use', 'extensions.list'])
assert.equal(writes, 1)
await clear()
await act(async () => root.unmount())
console.log(
  process.env.SKILL_PICKER_LOCALE +
    ': demo restriction, empty list, retry, enabled skill, locale switch, reopen and cancel OK',
)
