import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

// Real Settings component, synthetic bridge and offline DOM only.
if (!process.env.PROVIDER_SELECTION_BUNDLE || !process.env.LINKEDOM_ENTRY) {
  test('catalog receipt needs offline DOM fixture', { skip: true }, () => {})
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
  const profile = {
    revision: 1,
    kind: 'api',
    protocol: 'chat',
    preset: 'custom',
    baseUrl: 'https://fiction.invalid/v1',
    keyMode: 'session',
    hasKey: true,
    keyState: 'session',
    model: 'manual-model',
    models: ['old-catalog'],
    status: 'listed',
    verifiedAt: null,
    servedModel: null,
    id: 'fixture-profile',
    name: '合成接入',
  }
  const models = ['new-catalog-a', 'new-catalog-b']
  const tick = () => new Promise((r) => setTimeout(r, 8))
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
  const oldTime = '2026-12-29T12:00:00.123Z'
  const freshTime = '2026-12-30T12:00:00.456Z'
  async function scenario(mode) {
    const original =
      mode === 'empty'
        ? { ...profile, model: '', models: [], status: 'saved' }
        : mode === 'verified'
          ? {
              ...profile,
              status: 'verified',
              verifiedAt: '2026-12-30T00:00:00Z',
              servedModel: 'manual-model',
            }
          : mode.startsWith('time-')
            ? { ...profile, modelsReadAt: oldTime }
            : profile
    const good = {
      ...original,
      revision: 2,
      models,
      ...(mode.startsWith('time-') ? { modelsReadAt: freshTime } : {}),
      model: original.model || models[0],
      status: original.status === 'verified' ? 'verified' : 'listed',
    }
    let observed = original,
      requested = false,
      release
    const requests = []
    const execute = async (op, params) => {
      if (op === 'connection.list') {
        if (requested && mode === 'readback-error') throw Error('synthetic local readback failure')
        return { profiles: [observed], presets: [], secureSupported: false }
      }
      if (op === 'connection.discover') return { items: [], runtime: [] }
      if (op === 'connection.routes') return { revision: 1, routes: [] }
      if (op === 'agent.roles') return { roles: [] }
      if (op === 'connection.models') {
        requested = true
        requests.push(params)
        if (mode === 'unchanged') return original
        if (mode === 'request-error' || mode === 'time-failed') throw Error('synthetic catalog failure')
        if (mode === 'old-readback' || mode === 'readback-error') return good
        if (mode === 'empty-list') return { ...good, models: [] }
        if (mode === 'switched') return { ...good, model: models[0] }
        if (mode === 'changed-readback') {
          observed = { ...good, model: models[0] }
          return good
        }
        if (mode === 'late' || mode === 'time-late')
          return new Promise((resolve) => {
            release = () => resolve(good)
          })
        observed = mode === 'time-mismatch' ? { ...good, modelsReadAt: oldTime } : good
        return good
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
    setLanguage('zh-CN')
    try {
      await render(execute)
      if (mode === 'pending-manual') {
        await change(document.querySelector('.cn-model input'), 'unsaved-model')
        assert(button('读取模型').disabled)
        assert.equal(requests.length, 0)
        return { model: document.querySelector('.cn-model input')?.value }
      }
      if (mode === 'reverted') {
        await change(document.querySelector('.cn-model input'), 'unsaved-model')
        assert(button('读取模型').disabled)
        await change(document.querySelector('.cn-model input'), original.model)
        assert(!button('读取模型').disabled)
      }
      await click(button('读取模型'))
      const dialog = document.querySelector('dialog.cn-notice[open]')
      assert(dialog)
      await click(button('确认读取', dialog))
      if (mode === 'late' || mode === 'time-late') {
        assert(
          [...document.querySelectorAll('.cn-row [role="status"]')].some((x) =>
            x.textContent.includes('正在读取模型目录'),
          ),
        )
        assert(release)
        const finishOld = release
        await render(async (op, params) => {
          if (op === 'connection.list')
            return {
              profiles: [
                {
                  ...profile,
                  id: 'replacement',
                  model: 'replacement-model',
                  models: ['replacement-catalog'],
                },
              ],
              presets: [],
              secureSupported: false,
            }
          return execute(op, params)
        })
        await act(async () => {
          finishOld()
          await tick()
        })
      }
      assert.deepEqual(requests, [{ id: original.id, revision: original.revision, confirm: true }])
      return {
        row: document.querySelector('.cn-row')?.textContent || '',
        notice: document.querySelector('.cn-success')?.textContent || '',
        error: document.querySelector('.cn-alert')?.textContent || '',
        model: document.querySelector('.cn-model input')?.value,
        modelDisabled: document.querySelector('.cn-model input')?.disabled,
        rowStatus: [...document.querySelectorAll('.cn-row [role="status"]')]
          .map((x) => x.textContent)
          .join(' '),
        badge: document.querySelector('.cn-badge')?.textContent,
        catalog: [...document.querySelectorAll('.cn-model datalist option')].map((x) => x.value),
      }
    } finally {
      await act(async () => root.unmount())
    }
  }
  for (const mode of ['unchanged', 'empty-list', 'old-readback', 'readback-error', 'changed-readback']) {
    test(mode + ' cannot turn an unconfirmed catalog into successful refresh', async () => {
      const result = await scenario(mode)
      assert(!result.notice.includes('模型目录已读取'), JSON.stringify(result))
      assert.equal(result.model, 'manual-model')
      assert.deepEqual(result.catalog, ['old-catalog'])
      assert(result.rowStatus.includes('本次目录未确认刷新'))
      assert(result.error.includes('模型目录刷新未确认'))
    })
  }
  test('a matching refreshed catalog preserves a manually selected model not in the directory', async () => {
    const result = await scenario('good')
    assert(result.notice.includes('模型目录已读取'), JSON.stringify(result))
    assert.equal(result.model, 'manual-model')
    assert.deepEqual(result.catalog, models)
    assert(!result.notice.includes('试答成功'))
    assert.equal(result.badge, '目录可用')
    assert(!result.rowStatus.includes('本次目录未确认刷新'))
  })
  test('refresh preserves old trial status without claiming a new trial', async () => {
    const result = await scenario('verified')
    assert(result.notice.includes('模型目录已读取'))
    assert(!result.notice.includes('试答成功'))
    assert.equal(result.model, 'manual-model')
    assert.deepEqual(result.catalog, models)
    assert.equal(result.badge, '试答成功')
  })
  test('a genuinely empty prior selection follows the first confirmed catalog entry', async () => {
    const result = await scenario('empty')
    assert(result.notice.includes('模型目录已读取'), JSON.stringify(result))
    assert.equal(result.model, models[0])
    assert.deepEqual(result.catalog, models)
  })
  test('an unexpected replacement of an existing model is not a successful refresh', async () => {
    const result = await scenario('switched')
    assert(!result.notice.includes('模型目录已读取'), JSON.stringify(result))
    assert.equal(result.model, 'manual-model')
  })
  test('failed requests preserve old catalog and do not report success or auto-retry', async () => {
    const result = await scenario('request-error')
    assert(!result.notice.includes('模型目录已读取'), JSON.stringify(result))
    assert.equal(result.model, 'manual-model')
    assert.deepEqual(result.catalog, ['old-catalog'])
    assert(result.error)
  })
  test('a genuinely unsaved manual model blocks directory refresh and remains in the input', async () => {
    const result = await scenario('pending-manual')
    assert.equal(result.model, 'unsaved-model')
  })
  test('a draft reverted to the saved model does not leave model input locked after refresh', async () => {
    const result = await scenario('reverted')
    assert(result.notice.includes('模型目录已读取'), JSON.stringify(result))
    assert.equal(result.model, 'manual-model')
    assert.equal(result.modelDisabled, false, JSON.stringify(result))
  })
  test('saved catalog time is rendered only from its matching profile and confirmed receipt', async () => {
    for (const mode of ['time-good', 'time-failed', 'time-mismatch', 'time-late']) {
      const result = await scenario(mode)
      if (mode === 'time-good') {
        assert(result.row.includes(freshTime))
        assert(!result.row.includes(oldTime))
      } else if (mode === 'time-late') {
        assert(!result.row.includes(oldTime) && !result.row.includes(freshTime))
        assert(result.row.includes('目录读取时间未知'))
      } else {
        assert(result.row.includes(oldTime))
        assert(!result.row.includes(freshTime))
        assert(result.rowStatus.includes('本次目录未确认刷新'))
      }
    }
  })
  test('legacy directory time stays unknown, independent of the trial time', async () => {
    const result = await scenario('verified')
    assert(result.row.includes('目录读取时间未知'))
    assert(!result.row.includes('2026-12-30T00:00:00Z'))
  })
  test('a late receipt cannot show success for a replacement view', async () => {
    const result = await scenario('late')
    assert(!result.notice.includes('模型目录已读取'), JSON.stringify(result))
    assert.equal(result.model, 'replacement-model')
    assert.deepEqual(result.catalog, ['replacement-catalog'])
  })
}
