import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

// Same-lock isolated Settings bundle and LinkeDOM; the bridge is a synthetic test double.
if (!process.env.PROVIDER_SELECTION_BUNDLE || !process.env.LINKEDOM_ENTRY) {
  test('API trial receipt needs offline DOM fixture', { skip: true }, () => {})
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
    preset: 'custom',
    baseUrl: 'https://fiction.invalid',
    keyMode: 'session',
    hasKey: true,
    keyState: 'session',
    model: 'fixture-model',
    models: ['fixture-model'],
    status: 'saved',
    id: 'fixture-profile',
    name: '合成接入',
  }
  const tick = () => new Promise((resolve) => setTimeout(resolve, 8))
  const button = (text, base = document) =>
    [...base.querySelectorAll('button')].find((x) => x.textContent.trim() === text)
  const click = async (node) => {
    assert(node)
    await act(async () => {
      node.dispatchEvent(new window.Event('click', { bubbles: true }))
      await tick()
    })
  }

  async function scenario(mode) {
    let observed = original
    let release
    const requests = []
    const execute = async (op, params) => {
      if (op === 'connection.list') return { profiles: [observed], presets: [], secureSupported: false }
      if (op === 'connection.discover') return { items: [], runtime: [] }
      if (op === 'connection.routes') return { revision: 1, routes: [] }
      if (op === 'agent.roles') return { roles: [] }
      if (op === 'connection.test') {
        requests.push(params)
        const good = {
          ...original,
          revision: 2,
          status: 'verified',
          verifiedAt: new Date().toISOString(),
          servedModel: 'fixture-model',
        }
        if (mode === 'unchanged') return original
        if (mode === 'changed-model') return { ...good, model: 'other-model' }
        if (mode === 'error') throw new Error('synthetic test failure')
        if (mode === 'old-readback') return good
        if (mode === 'missing-key') {
          observed = { ...good, hasKey: false, keyState: 'missing', status: 'saved' }
          return good
        }
        if (mode === 'late')
          return new Promise((resolve) => {
            release = () => resolve(good)
          })
        observed = good
        return good
      }
      throw Error('unexpected ' + op)
    }
    const root = createRoot(document.querySelector('#root'))
    const render = async (source) =>
      act(async () => {
        root.render(
          h(Settings, {
            execute: source,
            active: true,
            demo: false,
            onDirty() {},
            onChange() {},
            onChoose() {},
          }),
        )
        await tick()
      })
    setLanguage('zh-CN')
    try {
      await render(execute)
      await click(button('试答'))
      const dialog = document.querySelector('dialog.cn-notice[open]')
      assert(dialog)
      await click(button('确认试答', dialog))
      if (mode === 'late') {
        assert(release)
        await render(async (...args) => execute(...args))
        await act(async () => {
          release()
          await tick()
        })
      }
      assert.equal(requests.length, 1)
      assert.deepEqual(requests[0], { id: original.id, revision: original.revision, confirm: true })
      return {
        notice: document.querySelector('.cn-success')?.textContent || '',
        error: document.querySelector('.cn-alert')?.textContent || '',
      }
    } finally {
      await act(async () => root.unmount())
    }
  }

  test('a stale unchanged result cannot be displayed as a successful API trial', async () => {
    const actual = await scenario('unchanged')
    assert(!actual.notice.includes('试答成功'), JSON.stringify(actual))
    assert(actual.error.includes('无法确认'))
  })
  test('a matching verified API result and matching readback may display success', async () => {
    const actual = await scenario('good')
    assert(actual.notice.includes('试答成功'), JSON.stringify(actual))
    assert.equal(actual.error, '')
  })
  test('a verified result without matching readback cannot be displayed as successful', async () => {
    const actual = await scenario('old-readback')
    assert(!actual.notice.includes('试答成功'), JSON.stringify(actual))
    assert(actual.error.includes('无法确认'))
  })
  test('mismatched model or unavailable credentials cannot establish a successful trial', async () => {
    for (const mode of ['changed-model', 'missing-key']) {
      const actual = await scenario(mode)
      assert(!actual.notice.includes('试答成功'), JSON.stringify(actual))
      assert(actual.error.includes('无法确认'))
    }
  })
  test('a late response for the previous view cannot display success in its replacement', async () => {
    const actual = await scenario('late')
    assert(!actual.notice.includes('试答成功'), JSON.stringify(actual))
  })
  test('test failures remain failures and do not cause a second request', async () => {
    const actual = await scenario('error')
    assert(!actual.notice.includes('试答成功'), JSON.stringify(actual))
    assert(actual.error.includes('synthetic test failure'))
  })
}
