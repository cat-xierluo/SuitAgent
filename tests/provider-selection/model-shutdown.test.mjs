import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

// Actual Settings component, synthetic local bridge; no vendor or account access.
if (!process.env.PROVIDER_SELECTION_BUNDLE || !process.env.LINKEDOM_ENTRY) {
  test('model shutdown declarations need offline DOM fixture', { skip: true }, () => {})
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
    preset: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    keyMode: 'session',
    hasKey: true,
    keyState: 'session',
    model: 'fictional-model',
    models: ['fictional-model', 'future-model', 'unknown-model', 'undated-model'],
    status: 'listed',
    verifiedAt: null,
    servedModel: null,
    id: 'fixture-profile',
    name: 'Synthetic profile',
    modelsReadAt: '2026-12-29T12:00:00.123Z',
    modelShutdownDates: {
      'fictional-model': '2000-02-29',
      'future-model': '2096-02-29',
      'undated-model': null,
    },
  }
  const fresh = {
    ...profile,
    revision: 2,
    modelsReadAt: '2026-12-30T12:00:00.456Z',
    modelShutdownDates: { 'fictional-model': '2090-01-01' },
  }
  const tick = () => new Promise((r) => setTimeout(r, 10))
  const summary = () => document.querySelector('[data-model-shutdown]')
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

  for (const [lang, date, undated, disclaimer] of [
    ['zh-CN', '上次目录公告停用日期', '上次目录明确未公布停用日期', '不代表当前状态'],
    [
      'en-US',
      'Last catalog announced shutdown date',
      'Last catalog explicitly reports no announced shutdown date',
      'not current status',
    ],
    [
      'ja-JP',
      '前回の一覧で告知された停止日',
      '前回の一覧では停止日の告知なしと明示',
      '現在の状態を示すものではありません',
    ],
  ]) {
    test('selected model historical dates, null and unknown: ' + lang, async () => {
      setLanguage(lang)
      const root = createRoot(document.querySelector('#root'))
      try {
        await render(root, bridge(profile))
        assert(summary()?.textContent.includes(date))
        assert(summary()?.textContent.includes('2000-02-29'))
        assert(summary()?.textContent.includes(profile.modelsReadAt))
        assert(summary()?.textContent.includes(disclaimer))
        const picker = document.querySelector('.cn-model input')
        await change(picker, 'future-model')
        assert(summary()?.textContent.includes('2096-02-29'))
        await change(picker, 'undated-model')
        assert(summary()?.textContent.includes(undated))
        await change(picker, 'unknown-model')
        assert.equal(summary(), null)
        await change(picker, 'manual-model')
        assert.equal(summary(), null)
      } finally {
        await act(async () => root.unmount())
      }
    })
  }
  test('date mismatch, failure, clear, exact and late results preserve current snapshot', async () => {
    setLanguage('zh-CN')
    for (const mode of ['mismatch', 'failure', 'clear', 'exact', 'late', 'invalid']) {
      let observed = profile,
        finish,
        read = false
      const initial = bridge(profile)
      const next =
        mode === 'clear'
          ? { ...fresh, modelShutdownDates: undefined }
          : mode === 'invalid'
            ? { ...fresh, modelShutdownDates: { 'fictional-model': '2027-02-29' } }
            : fresh
      const execute = async (op, p) => {
        if (op === 'connection.list' && read)
          return { profiles: [observed], presets: [], secureSupported: false }
        if (op !== 'connection.models') return initial(op, p)
        assert.deepEqual(p, { id: profile.id, revision: profile.revision, confirm: true })
        if (mode === 'failure') throw Error('synthetic failure')
        read = true
        observed = mode === 'mismatch' ? { ...fresh, modelShutdownDates: profile.modelShutdownDates } : next
        if (mode === 'late')
          return new Promise((resolve) => {
            finish = () => resolve(fresh)
          })
        return next
      }
      const root = createRoot(document.querySelector('#root'))
      try {
        await render(root, execute)
        assert(summary()?.textContent.includes('2000-02-29'))
        await click(button('读取模型'))
        await click(button('确认读取', document.querySelector('dialog.cn-notice[open]')))
        if (mode === 'late') {
          assert(finish)
          await render(root, bridge({ ...profile, id: 'different-profile', modelShutdownDates: undefined }))
          await act(async () => {
            finish()
            await tick()
          })
          assert.equal(summary(), null)
        } else if (mode === 'clear') assert.equal(summary(), null)
        else if (mode === 'exact') {
          assert(summary()?.textContent.includes('2090-01-01'))
          assert(summary()?.textContent.includes(fresh.modelsReadAt))
        } else {
          assert(summary()?.textContent.includes('2000-02-29'))
          assert(summary()?.textContent.includes(profile.modelsReadAt))
        }
      } finally {
        await act(async () => root.unmount())
      }
    }
  })
  test('legacy, cross-scope, malformed or un-timed metadata provides no apparent announcement', async () => {
    setLanguage('zh-CN')
    for (const bad of [
      { ...profile, modelShutdownDates: undefined },
      { ...profile, baseUrl: 'https://fiction.invalid/v1' },
      { ...profile, protocol: 'anthropic' },
      { ...profile, modelsReadAt: undefined },
      { ...profile, modelShutdownDates: { 'fictional-model': '2027-02-29' } },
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
