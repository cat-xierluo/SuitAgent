import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

// Use the existing Settings bundle and a local synthetic bridge; no network or real credentials.
if (!process.env.PROVIDER_SELECTION_BUNDLE || !process.env.LINKEDOM_ENTRY) {
  test('canonical credential scope needs offline DOM fixture', { skip: true }, () => {})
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
    throw Error('Network forbidden')
  }
  const { createElement: h, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Settings, setLanguage } = await import(pathToFileURL(process.env.PROVIDER_SELECTION_BUNDLE).href)
  const original = {
    revision: 1,
    kind: 'api',
    protocol: 'chat',
    preset: 'one',
    baseUrl: 'https://fiction.invalid/v1',
    keyMode: 'session',
    hasKey: true,
    keyState: 'session',
    model: 'fixture-model',
    models: ['fixture-model'],
    status: 'saved',
    id: 'fixture-profile',
    name: '合成接入',
  }
  const presets = [
    { id: 'one', name: '虚构提供商', baseUrl: original.baseUrl, protocol: 'chat', hint: '' },
    { id: 'two', name: '另一虚构提供商', baseUrl: original.baseUrl, protocol: 'chat', hint: '' },
  ]
  const tick = (ms = 8) => new Promise((resolve) => setTimeout(resolve, ms))
  const button = (text, base = document) =>
    [...base.querySelectorAll('button')].find((x) => x.textContent.trim() === text)
  const click = async (node) => {
    assert(node)
    await act(async () => {
      node.dispatchEvent(new window.Event('click', { bubbles: true }))
      await tick()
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
  async function scenario(mode) {
    const saves = [],
      inspections = []
    let fresh = 0,
      reads = 0,
      release
    const requested =
      mode === 'origin' ? 'https://other.invalid/v1' : 'https://fiction.invalid/v1/chat/completions'
    const canonical = mode === 'origin' ? 'https://other.invalid/v1' : original.baseUrl
    const execute = async (op, params) => {
      if (op === 'connection.list') {
        const result = {
          profiles: [mode === 'revision' && fresh ? { ...original, revision: 2 } : original],
          presets,
          secureSupported: true,
        }
        if (fresh) {
          reads++
          if (mode === 'late-list')
            return new Promise((resolve) => {
              release = () => resolve(result)
            })
        }
        return result
      }
      if (op === 'connection.discover') return { items: [], runtime: [] }
      if (op === 'connection.routes') return { revision: 1, routes: [] }
      if (op === 'agent.roles') return { roles: [] }
      if (op === 'connection.inspect') {
        inspections.push(params)
        const result = {
          baseUrl: params.baseUrl === requested ? canonical : original.baseUrl,
          protocol: mode === 'protocol' ? 'responses' : 'chat',
          host: new URL(params.baseUrl).hostname,
          local: false,
        }
        // Debounced advisory calls include preset; fresh save-time inspection does not.
        if (!('preset' in params)) {
          fresh++
          if (mode === 'inspect-error') throw Error('synthetic inspect unavailable')
          if (mode === 'late-inspect')
            return new Promise((resolve) => {
              release = () => resolve(result)
            })
        }
        return result
      }
      if (op === 'connection.save') {
        saves.push(params)
        return { ...original, revision: 2, baseUrl: canonical }
      }
      throw new Error('unexpected ' + op)
    }
    const root = createRoot(document.querySelector('#root'))
    const render = async (source) =>
      act(async () => {
        root.render(
          h(Settings, {
            active: true,
            demo: false,
            execute: source,
            onDirty() {},
            onChange() {},
            onChoose() {},
          }),
        )
        await tick()
      })
    const dialog = () => document.querySelector('dialog.cn-dialog[open]')
    setLanguage('zh-CN')
    try {
      await render(execute)
      await click(button('编辑'))
      if (mode === 'preset') {
        await change(dialog().querySelector('select'), 'two')
      } else {
        await change(dialog().querySelectorAll('input')[1], requested)
        await change(dialog().querySelectorAll('select')[1], mode === 'protocol' ? 'responses' : 'auto')
        if (mode === 'key-mode') await change(dialog().querySelectorAll('select')[2], 'system')
      }
      await act(async () => {
        await tick(550)
      })
      await click(button('保存', dialog()))
      if (mode === 'late-inspect' || mode === 'late-list') {
        assert(release)
        const finishOld = release
        await render(async (...args) => execute(...args))
        await act(async () => {
          finishOld()
          await tick()
        })
      }
      return {
        saves,
        fresh,
        reads,
        inspections,
        error: document.querySelector('.cn-alert')?.textContent || '',
      }
    } finally {
      await act(async () => root.unmount())
    }
  }
  test('canonical equivalent full URL and auto protocol retain recorded credential after fresh inspect and readback', async () => {
    const result = await scenario('same')
    assert.equal(result.saves.length, 1, JSON.stringify(result))
    assert.equal(result.fresh, 1)
    assert(result.reads > 0)
    assert.equal(result.saves[0].id, original.id)
    assert.equal(result.saves[0].revision, original.revision)
    assert.equal(result.saves[0].protocol, 'auto')
    assert(!('key' in result.saves[0]))
  })
  test('different canonical origin or protocol still requires a fresh credential', async () => {
    for (const mode of ['origin', 'protocol']) {
      const result = await scenario(mode)
      assert.equal(result.saves.length, 0)
      assert(result.error.includes('重新填写密钥'))
    }
  })
  test('different provider preset or key mode still requires a fresh credential without a reuse inspection', async () => {
    for (const mode of ['preset', 'key-mode']) {
      const result = await scenario(mode)
      assert.equal(result.saves.length, 0)
      assert.equal(result.fresh, 0)
      assert(result.error.includes('重新填写密钥'))
    }
  })
  test('failed fresh inspection or changed stored revision cannot reuse previous advisory result', async () => {
    for (const mode of ['inspect-error', 'revision']) {
      const result = await scenario(mode)
      assert.equal(result.saves.length, 0)
      assert.equal(result.fresh, 1)
      assert(result.error.includes('重新填写密钥'))
    }
  })
  test('late save-time inspection or readback cannot save from the replaced form scope', async () => {
    for (const mode of ['late-inspect', 'late-list']) {
      const result = await scenario(mode)
      assert.equal(result.saves.length, 0)
      assert.equal(result.fresh, 1)
    }
  })
}
