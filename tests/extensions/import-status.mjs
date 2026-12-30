// Run against a bundle of Extensions.tsx with React and a DOM implementation supplied by the caller.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const dom = await import(pathToFileURL(process.env.EXTENSION_IMPORT_DOM_MODULE).href)
const { window } = dom.parseHTML('<html><body><div id="root"></div></body></html>')
globalThis.window = window
globalThis.document = window.document
globalThis.HTMLElement = window.HTMLElement
globalThis.IS_REACT_ACT_ENVIRONMENT = true
if (process.env.EXTENSION_IMPORT_LOCALE) {
  Object.defineProperty(window, 'localStorage', {
    value: { getItem: () => process.env.EXTENSION_IMPORT_LOCALE, setItem: () => {} },
  })
}
const React = await import('react')
const { createRoot } = await import('react-dom/client')
const { default: Extensions } = await import(pathToFileURL(process.env.EXTENSION_IMPORT_BUNDLE).href)
const { act } = React
const sample = {
  id: 'sample',
  kind: 'skill',
  example: true,
  name: 'Example',
  summary: 'Practice',
  maintainer: 'Example maintainer',
  license: 'MIT',
  version: '1.0',
  permissions: ['read'],
  versions: [],
  installed: null,
  enabled: false,
  previous: null,
  canUpdate: false,
  installable: true,
  reason: null,
  changes: '',
}
const empty = {
  source: 'fixture',
  serial: 1,
  origin: 'bundled',
  commit: 'fixture',
  expired: true,
  minClient: '1',
  items: [],
}
const valid = { ...empty, expired: false, items: [sample] }
const calls = []
const execute = async (name, args) => {
  calls.push([name, args])
  if (name === 'extensions.list' || name === 'extensions.refresh') return empty
  if (name === 'extensions.import') {
    if (args.bundle === 'bridge-fail') throw new Error('import failed')
    return valid
  }
  throw new Error(`Unexpected call: ${name}`)
}
const root = createRoot(document.getElementById('root'))
const text = () => document.body.textContent
const button = (s) => [...document.querySelectorAll('button')].find((e) => e.textContent.includes(s))
const choose = async (file) => {
  const input = document.querySelector('input[type=file]')
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await act(async () => input.dispatchEvent(new window.Event('change', { bubbles: true })))
}
const deferred = () => {
  let resolve, reject
  const promise = new Promise((a, b) => {
    resolve = a
    reject = b
  })
  return { promise, resolve, reject }
}
if (process.env.EXTENSION_IMPORT_SOURCE_ONLY) {
  let mode = 'fail'
  const probe = async (name) => {
    if (name === 'extensions.list' && mode === 'fail') throw new Error('list failed')
    if (name === 'extensions.refresh' && mode === 'refresh-fail') throw new Error('refresh failed')
    return mode === 'cached' ? { ...empty, origin: 'cached' } : empty
  }
  const expected = {
    'zh-CN': '最近一次成功读取使用内置目录，当时本机缓存槽无记录。',
    'en-US': 'The last successful read used the bundled catalog; no local cache entry existed at that time.',
    'ja-JP':
      '前回の読み込み成功時は内蔵カタログを使用し、その時点でローカルキャッシュの記録はありませんでした。',
  }[process.env.EXTENSION_IMPORT_LOCALE || 'zh-CN']
  await act(async () => root.render(React.createElement(Extensions, { execute: probe, demo: false })))
  assert.match(text(), /list failed/)
  assert.doesNotMatch(text(), new RegExp(expected))
  mode = 'bundled'
  const retry = document.querySelector('.ext-error button')
  await act(async () => retry.click())
  assert.ok(text().includes(expected), 'bundled result must explain the last successful read')
  mode = 'refresh-fail'
  await act(async () => document.querySelector('.ext-header button').click())
  assert.match(text(), /refresh failed/)
  assert.ok(text().includes(expected), 'failed refresh keeps the historical wording')
  mode = 'cached'
  await act(async () => document.querySelector('.ext-header button').click())
  assert.ok(!text().includes(expected), 'cached results must not claim an absent entry')
  assert.ok(document.querySelector('.ext-source strong'), 'expired cache remains marked expired')
  const cachedSource = document.querySelector('.ext-source').textContent
  mode = 'refresh-fail'
  await act(async () => document.querySelector('.ext-header button').click())
  assert.match(text(), /refresh failed/)
  assert.equal(document.querySelector('.ext-source').textContent, cachedSource)
  assert.ok(!text().includes(expected), 'failed refresh must not relabel the cached result')
  mode = 'bundled'
  await act(async () =>
    root.render(React.createElement(Extensions, { execute: probe, demo: true, key: 'source-demo' })),
  )
  assert.ok(text().includes(expected), 'demo workspace gets the same historical wording')
  await act(async () => root.unmount())
  console.log(`Extension catalog source ${process.env.EXTENSION_IMPORT_LOCALE || 'zh-CN'} passed`)
  process.exit(0)
}
await act(async () => root.render(React.createElement(Extensions, { execute, demo: false })))
assert.match(text(), /没有符合条件的扩展/)
assert.match(text(), /目录已过期/)
await act(async () => button('刷新本机目录').click())
assert.match(text(), /已核对本机目录/)
await choose({ size: 1048577 })
assert.match(text(), /文件超过 1 MiB/)
assert.doesNotMatch(text(), /已核对本机目录/)
await choose({ size: 3, text: async () => 'new' })
assert.match(text(), /本机签名目录已导入/)
assert.doesNotMatch(text(), /文件超过 1 MiB/)
await act(async () => document.querySelector('[data-extension-id=sample]').click())
assert.match(text(), /示例仅可在演示工作区安装/)
assert.equal(document.querySelector('[data-ext-action=install]').disabled, true)
assert.match(text(), /Example maintainer/)
assert.match(text(), /read/)
const older = deferred()
const newer = deferred()
await choose({ size: 3, text: () => older.promise })
await choose({ size: 3, text: () => newer.promise })
await act(async () => newer.resolve('second'))
await act(async () => older.resolve('first'))
assert.deepEqual(
  calls.filter(([n]) => n === 'extensions.import').map(([, a]) => a.bundle),
  ['new', 'second'],
)
const late = deferred()
await choose({ size: 3, text: () => late.promise })
await choose({ size: 1048577 })
await act(async () => late.reject(new Error('old failure')))
assert.match(text(), /文件超过 1 MiB/)
assert.doesNotMatch(text(), /old failure/)
await act(async () => root.render(React.createElement(Extensions, { execute, demo: true, key: 'demo' })))
await choose({ size: 3, text: async () => 'demo' })
await act(async () => document.querySelector('[data-extension-id=sample]').click())
assert.equal(document.querySelector('[data-ext-action=install]').disabled, false)
assert.equal(
  calls.some(([n]) => n === 'extensions.plan' || n === 'extensions.apply'),
  false,
)
for (const target of ['row', 'installed']) {
  await act(async () => root.render(React.createElement(Extensions, { execute, demo: false, key: target })))
  await choose({ size: 3, text: async () => 'initial' })
  const pending = deferred()
  await choose({ size: 3, text: () => pending.promise })
  const control = target === 'row' ? document.querySelector('[data-extension-id=sample]') : button('已安装')
  assert.equal(control.disabled, true, `${target} must be unavailable during file reading`)
  assert.equal(document.querySelector('input[type=file]').disabled, false)
  assert.equal(document.querySelector('[data-testid=extensions]').getAttribute('aria-busy'), 'true')
  const before = calls.filter(([n]) => n === 'extensions.import').length
  await act(async () => pending.resolve(`next-${target}`))
  const imports = calls.filter(([n]) => n === 'extensions.import')
  assert.equal(imports.length, before + 1)
  assert.equal(imports.at(-1)[1].bundle, `next-${target}`)
  assert.match(text(), /本机签名目录已导入/)
}
await act(async () =>
  root.render(React.createElement(Extensions, { execute, demo: false, key: 'read-error' })),
)
await choose({
  size: 3,
  text: async () => {
    throw new Error('read failed')
  },
})
assert.match(text(), /read failed/)
assert.equal(button('已安装').disabled, false)
await choose({ size: 3, text: async () => 'recovered' })
assert.match(text(), /本机签名目录已导入/)
await choose({ size: 3, text: async () => 'bridge-fail' })
assert.match(text(), /import failed/)
assert.equal(button('已安装').disabled, false)
await choose({ size: 3, text: async () => 'retry' })
assert.match(text(), /本机签名目录已导入/)
assert.doesNotMatch(text(), /import failed/)
await act(async () => root.unmount())
console.log('Extension import simulated DOM scenarios passed')
