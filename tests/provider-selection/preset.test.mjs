import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

// Build in an isolated copy with build.mjs. Supply PROVIDER_SELECTION_BUNDLE and
// LINKEDOM_ENTRY as paths to the built file and an existing LinkeDOM ESM entry.
if (!process.env.PROVIDER_SELECTION_BUNDLE || !process.env.LINKEDOM_ENTRY) {
  test('preset confirmation needs offline DOM fixture', { skip: true }, () => {})
} else {
  const { parseHTML } = await import(pathToFileURL(process.env.LINKEDOM_ENTRY).href)
  const { window } = parseHTML('<!doctype html><html><body><main id="root"></main></body></html>')
  Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  Object.defineProperty(globalThis, 'navigator', {
    value: { language: 'zh-CN', languages: ['zh-CN'], userAgent: 'offline-dom' },
    configurable: true,
  })
  window.localStorage = globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.requestAnimationFrame = () => 0
  globalThis.cancelAnimationFrame = () => {}
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.HTMLElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  window.HTMLElement.prototype.close = function () {
    this.removeAttribute('open')
  }
  globalThis.fetch = () => {
    throw Error('network forbidden')
  }
  const { createElement: h, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Settings, setLanguage } = await import(pathToFileURL(process.env.PROVIDER_SELECTION_BUNDLE).href)
  const profile = {
    revision: 1,
    kind: 'api',
    protocol: 'chat',
    preset: 'one',
    baseUrl: 'https://one.invalid',
    keyMode: 'session',
    hasKey: true,
    keyState: 'session',
    model: 'model-one',
    models: ['model-one'],
    status: 'saved',
    id: 'fake-profile',
    name: '虚构接入',
  }
  const presets = [
    { id: 'one', name: '甲', baseUrl: 'https://one.invalid', protocol: 'chat', hint: '' },
    { id: 'two', name: '乙', baseUrl: 'https://two.invalid', protocol: 'chat', hint: '' },
    { id: 'three', name: '丙', baseUrl: 'https://three.invalid', protocol: 'chat', hint: '' },
  ]
  const calls = []
  const execute = async (op) => {
    calls.push(op)
    if (op === 'connection.list') return { profiles: [profile], presets, secureSupported: false }
    if (op === 'connection.discover') return { items: [], runtime: [] }
    if (op === 'connection.routes') return { revision: 1, routes: [] }
    if (op === 'agent.roles') return { roles: [] }
    if (op === 'connection.inspect') return { protocol: 'chat', baseUrl: 'https://one.invalid', local: false }
    throw Error('unexpected operation')
  }
  const noop = () => {}
  const click = async (node) => {
    assert(node)
    await act(async () => {
      node.dispatchEvent(new window.Event('click', { bubbles: true }))
      await Promise.resolve()
    })
  }
  const change = async (node, value) => {
    const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
    assert(key)
    await act(async () => {
      node[key].onChange({ target: { value }, currentTarget: { value } })
      await Promise.resolve()
    })
  }
  const button = (text, root = document) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === text)

  test('provider switching protects unsaved inputs and invalidates old confirmations', async () => {
    for (const [language, edit, cancel, confirm] of [
      ['zh-CN', '编辑', '取消', '确认切换服务商'],
      ['en-US', 'Edit', 'Cancel', 'Confirm provider change'],
      ['ja-JP', '編集', 'キャンセル', '提供元の切り替えを確認'],
    ]) {
      setLanguage(language)
      const root = createRoot(document.querySelector('#root'))
      await act(async () => {
        root.render(
          h(Settings, { active: true, demo: false, execute, onDirty: noop, onChange: noop, onChoose: noop }),
        )
        await new Promise((r) => setTimeout(r, 5))
      })
      await click(button(edit))
      const dialog = () => document.querySelector('dialog.cn-dialog[open]')
      const inputs = () => [...dialog().querySelectorAll('input')]
      await change(inputs()[0], '虚构未保存名称')
      await change(inputs()[1], 'https://changed.invalid')
      await change(dialog().querySelectorAll('select')[1], 'responses')
      await change(dialog().querySelector('input[type="password"]'), 'fictional-secret')
      await change(inputs()[3], 'unsaved-model')
      const snapshot = () => [...dialog().querySelectorAll('input, select')].map((field) => field.value)
      const original = snapshot()
      await change(dialog().querySelector('select'), 'two')
      let notice = document.querySelector('dialog.cn-notice[open]')
      assert(notice && !notice.textContent.includes('fictional-secret'))
      assert.deepEqual(snapshot(), original)
      const description = {
        'zh-CN': '切换将覆盖未保存的名称、地址、协议、密钥和模型。取消可保留当前输入。',
        'en-US':
          'Switching will replace the unsaved name, address, protocol, key and model. Cancel to keep your inputs.',
        'ja-JP':
          '切り替えると未保存の名前、アドレス、プロトコル、キー、モデルが上書きされます。キャンセルすると入力を保持します。',
      }
      assert.equal(notice.querySelector('p').textContent, description[language])
      const oldConfirm = button(confirm, notice)
      const oldKey = Object.keys(oldConfirm).find((k) => k.startsWith('__reactProps$'))
      const oldHandler = oldConfirm[oldKey].onClick
      const oldCancel = button(cancel, notice)
      const oldCancelKey = Object.keys(oldCancel).find((k) => k.startsWith('__reactProps$'))
      const oldCancelHandler = oldCancel[oldCancelKey].onClick
      await click(oldCancel)
      assert.deepEqual(snapshot(), original)
      assert.equal(dialog().querySelector('select').value, 'one')
      await act(async () => {
        oldHandler()
        await Promise.resolve()
      })
      assert.deepEqual(snapshot(), original)
      await change(dialog().querySelector('select'), 'three')
      notice = document.querySelector('dialog.cn-notice[open]')
      await act(async () => {
        oldHandler()
        oldCancelHandler()
        await Promise.resolve()
      })
      assert(document.querySelector('dialog.cn-notice[open]'))
      assert.deepEqual(snapshot(), original)
      await click(button(confirm, notice))
      assert.equal(dialog().querySelector('select').value, 'three')
      assert.equal(dialog().querySelector('input[type="password"]').value, '')
      assert.equal(calls.filter((x) => x === 'connection.save').length, 0)
      await act(async () => root.unmount())
    }
  })

  test('unchanged choice is a no-op and old confirmation cannot cross identities', async () => {
    setLanguage('zh-CN')
    const root = createRoot(document.querySelector('#root'))
    const render = async (source) =>
      act(async () => {
        root.render(
          h(Settings, {
            active: true,
            demo: false,
            execute: source,
            onDirty: noop,
            onChange: noop,
            onChoose: noop,
          }),
        )
        await new Promise((r) => setTimeout(r, 5))
      })
    await render(execute)
    await click(button('编辑'))
    const dialog = () => document.querySelector('dialog.cn-dialog[open]')
    await change(dialog().querySelector('select'), 'one')
    assert(!document.querySelector('dialog.cn-notice[open]'))
    await change(dialog().querySelector('input'), '虚构草稿')
    await change(dialog().querySelector('select'), 'two')
    const notice = document.querySelector('dialog.cn-notice[open]')
    const oldConfirm = button('确认切换服务商', notice)
    const oldKey = Object.keys(oldConfirm).find((k) => k.startsWith('__reactProps$'))
    const oldHandler = oldConfirm[oldKey].onClick
    const sourceB = async (...args) => execute(...args)
    const sourceA2 = async (...args) => execute(...args)
    await render(sourceB)
    await act(async () => {
      oldHandler()
      await Promise.resolve()
    })
    assert.equal(dialog().querySelector('input').value, '虚构草稿')
    await render(sourceA2)
    await act(async () => {
      oldHandler()
      await Promise.resolve()
    })
    assert.equal(dialog().querySelector('input').value, '虚构草稿')
    assert.equal(calls.filter((x) => x === 'connection.save').length, 0)
    await act(async () => root.unmount())

    const root2 = createRoot(document.querySelector('#root'))
    await act(async () => {
      root2.render(
        h(Settings, { active: true, demo: false, execute, onDirty: noop, onChange: noop, onChoose: noop }),
      )
      await new Promise((r) => setTimeout(r, 5))
    })
    await click(button('编辑'))
    await change(dialog().querySelector('select'), 'two')
    assert(!document.querySelector('dialog.cn-notice[open]'))
    assert.equal(dialog().querySelector('select').value, 'two')
    assert.equal(calls.filter((x) => x === 'connection.save').length, 0)
    await change(dialog().querySelector('select'), 'one')
    const pending = document.querySelector('dialog.cn-notice[open]')
    const pendingConfirm = button('确认切换服务商', pending)
    const pendingKey = Object.keys(pendingConfirm).find((k) => k.startsWith('__reactProps$'))
    const pendingHandler = pendingConfirm[pendingKey].onClick
    await change(dialog().querySelector('input'), '较新虚构输入')
    await act(async () => {
      pendingHandler()
      await Promise.resolve()
    })
    assert(document.querySelector('dialog.cn-notice[open]'))
    assert.equal(dialog().querySelector('input').value, '较新虚构输入')
    await click(button('取消', document.querySelector('dialog.cn-notice[open]')))
    assert(!document.querySelector('dialog.cn-notice[open]'))
    await act(async () => root2.unmount())
  })
}
