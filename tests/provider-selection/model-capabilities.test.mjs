import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

// Actual Settings component, synthetic local bridge; no vendor or account access.
if (!process.env.PROVIDER_SELECTION_BUNDLE || !process.env.LINKEDOM_ENTRY) {
  test('model capability declarations need offline DOM fixture', { skip: true }, () => {})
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
    throw Error('No renderer network')
  }
  const { createElement: h, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Settings, setLanguage } = await import(pathToFileURL(process.env.PROVIDER_SELECTION_BUNDLE).href)
  const profile = {
    revision: 1,
    kind: 'api',
    protocol: 'chat',
    preset: 'kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    keyMode: 'session',
    hasKey: true,
    keyState: 'session',
    model: 'fictional-model',
    models: ['fictional-model', 'other-model', 'unknown-model'],
    status: 'listed',
    verifiedAt: null,
    servedModel: null,
    id: 'fictional-profile',
    name: 'Synthetic Kimi',
    modelCapabilities: {
      'fictional-model': { contextWindow: 64000, supportsImageInput: false, supportsReasoning: true },
      'other-model': { supportsVideoInput: false },
    },
    modelsReadAt: '2026-12-29T12:00:00.123Z',
  }
  const fresh = {
    ...profile,
    revision: 2,
    modelsReadAt: '2026-12-30T12:00:00.456Z',
    modelCapabilities: { 'fictional-model': { contextWindow: 128000, supportsImageInput: true } },
  }
  const tick = () => new Promise((r) => setTimeout(r, 10))
  const summary = () => document.querySelector('[data-model-capabilities]')
  const button = (text, base = document) =>
    [...base.querySelectorAll('button')].find((x) => x.textContent.trim() === text)
  const click = async (node) => {
    assert(node && !node.disabled)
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
      await tick()
    })
  }
  const bridge = (p) => async (op) => {
    if (op === 'connection.list') return { profiles: [p], presets: [], secureSupported: false }
    if (op === 'connection.discover') return { items: [], runtime: [] }
    if (op === 'connection.routes') return { revision: 1, routes: [] }
    if (op === 'agent.roles') return { roles: [] }
    throw Error('unexpected ' + op)
  }
  const render = (root, source) =>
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
  for (const [lang, heading, image, video, negative, positive, disclaimer] of [
    [
      'zh-CN',
      '上次目录的型号声明',
      '图片输入',
      '视频输入',
      '声明不支持',
      '声明支持',
      '不代表当前可调用、套餐权限或本应用支持',
    ],
    [
      'en-US',
      'Last catalog model declarations',
      'Image input',
      'Video input',
      'Declared unsupported',
      'Declared supported',
      'not current callability, plan access or app support',
    ],
    [
      'ja-JP',
      '前回の一覧のモデル宣言',
      '画像入力',
      '動画入力',
      '非対応との宣言',
      '対応との宣言',
      '現在の呼出可否、プラン権限、本アプリの対応を示すものではありません',
    ],
  ]) {
    test('shows only directory-declared selected model facts: ' + lang, async () => {
      setLanguage(lang)
      const root = createRoot(document.querySelector('#root'))
      try {
        await render(root, bridge(profile))
        assert(summary(), 'directory declaration panel missing')
        assert(summary().textContent.includes(heading))
        assert(summary().textContent.includes('64000'))
        assert(summary().textContent.includes(profile.modelsReadAt))
        assert(summary().textContent.includes(image))
        assert(summary().textContent.includes(negative))
        assert(summary().textContent.includes(positive))
        assert(summary().textContent.includes(disclaimer))
        assert(!summary().textContent.includes(video))
        const picker = document.querySelector('.cn-model input')
        await change(picker, 'other-model')
        assert(summary().textContent.includes(video))
        assert(!summary().textContent.includes(image))
        assert(!summary().textContent.includes('64000'))
        await change(picker, 'unknown-model')
        assert.equal(summary(), null)
        await change(picker, 'manual-not-listed')
        assert.equal(summary(), null)
      } finally {
        await act(async () => root.unmount())
      }
    })
  }

  test('readback mismatch and request failure preserve old verified directory; exact clear removes declarations', async () => {
    setLanguage('zh-CN')
    for (const mode of ['mismatch', 'failure', 'clear', 'exact', 'late']) {
      let observed = profile,
        finish
      const initial = bridge(profile)
      const next = mode === 'clear' ? { ...fresh, modelCapabilities: undefined } : fresh
      let read = false
      const execute = async (op, p) => {
        if (op === 'connection.list' && read)
          return { profiles: [observed], presets: [], secureSupported: false }
        if (op !== 'connection.models') return initial(op, p)
        assert.deepEqual(p, { id: profile.id, revision: profile.revision, confirm: true })
        if (mode === 'failure') throw Error('synthetic failure')
        read = true
        observed = mode === 'mismatch' ? { ...fresh, modelCapabilities: profile.modelCapabilities } : next
        if (mode === 'late')
          return new Promise((resolve) => {
            finish = () => resolve(fresh)
          })
        return next
      }
      const root = createRoot(document.querySelector('#root'))
      try {
        await render(root, execute)
        assert(summary()?.textContent.includes('64000'))
        await click(button('读取模型'))
        await click(button('确认读取', document.querySelector('dialog.cn-notice[open]')))
        if (mode === 'late') {
          assert(finish)
          const legacy = {
            ...profile,
            id: 'another-profile',
            name: 'Another profile',
            modelCapabilities: undefined,
          }
          await render(root, bridge(legacy))
          await act(async () => {
            finish()
            await tick()
          })
          assert.equal(summary(), null)
        } else if (mode === 'clear') {
          assert.equal(summary(), null)
        } else if (mode === 'exact') {
          assert(summary()?.textContent.includes('128000'))
          assert(summary()?.textContent.includes(fresh.modelsReadAt))
        } else {
          assert(summary()?.textContent.includes('64000'))
          assert(summary()?.textContent.includes(profile.modelsReadAt))
          assert(!summary()?.textContent.includes('128000'))
        }
      } finally {
        await act(async () => root.unmount())
      }
    }
  })

  test('old host, scope mismatch, malformed timestamp and malformed map do not imply capabilities', async () => {
    setLanguage('zh-CN')
    for (const bad of [
      { ...profile, modelCapabilities: undefined },
      { ...profile, baseUrl: 'https://api.kimi.com/coding/v1' },
      { ...profile, baseUrl: 'http://127.0.0.1:18081/v1' },
      { ...profile, protocol: 'responses' },
      { ...profile, modelsReadAt: undefined },
      { ...profile, modelCapabilities: { 'fictional-model': { supportsImageInput: 'false' } } },
    ]) {
      const root = createRoot(document.querySelector('#root'))
      try {
        await render(root, bridge(bad))
        assert.equal(summary(), null)
      } finally {
        await act(async () => root.unmount())
      }
    }
  })
}
