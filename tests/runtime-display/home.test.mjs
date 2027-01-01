import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

// In an isolated copy, set RUNTIME_LABEL_BUNDLE to a temporary .mjs within that copy,
// run node tests/runtime-display/build.mjs, then run this test with the same variable
// and LINKEDOM_ENTRY pointing to a locally available LinkeDOM ESM entry.
// The synthetic DOM does not measure CSS layout or native accessibility.
if (!process.env.RUNTIME_LABEL_BUNDLE || !process.env.LINKEDOM_ENTRY) {
  test('home long selection label requires the offline DOM fixture', { skip: true }, () => {})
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
  const storage = new Map()
  window.localStorage = globalThis.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, v),
    removeItem: (k) => storage.delete(k),
  }
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.requestAnimationFrame = () => 0
  globalThis.cancelAnimationFrame = () => {}
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  globalThis.fetch = () => {
    throw Error('network forbidden')
  }
  const React = await import('react')
  const { act, createElement: h } = React
  const { createRoot } = await import('react-dom/client')
  const { AgentHome, setLanguage, connectionMarker } = await import(
    pathToFileURL(process.env.RUNTIME_LABEL_BUNDLE).href
  )
  const root = createRoot(document.querySelector('#root'))
  const noop = () => {}
  const common = {
    revision: 1,
    kind: 'api',
    protocol: 'chat',
    keyMode: 'session',
    hasKey: true,
    keyState: 'session',
    model: 'fictional',
    models: ['fictional'],
    status: 'saved',
    preset: 'custom',
  }
  const long = '长名称'.repeat(20)
  const a = { ...common, id: 'long-one', name: long }
  const b = { ...common, id: 'long-two', name: long }
  const short = { ...common, id: 'short', name: '普通名称' }
  const short2 = { ...common, id: 'short-two', name: '普通名称' }
  const sensitive = { ...common, id: 'sensitive', name: '/fictional/private/path' }
  let calls = 0
  const props = {
    active: true,
    execute: async (op) => {
      if (op === 'agent.roles') return { roles: [] }
      calls++
      throw Error('unexpected operation')
    },
    notify: noop,
    onDraftChange: noop,
    refreshIfCurrent: async () => {},
    homeMemory: { drafts: new Map(), turns: new Map(), requests: new Map(), assignments: new Map() },
    rolesRevision: 0,
    actions: [],
    data: { matters: [], events: [], demo: false, workspace: '/fictional', version: 'fixture' },
    connections: {
      profiles: [a, b, short, sensitive],
      profileRead: 'ready',
      onConnections: noop,
      reloadProfiles: async () => {},
      requestState: noop,
    },
    onCases: noop,
    onCalendar: noop,
    onAttention: noop,
    onToday: noop,
    onDemo: noop,
    onConnect: noop,
    onTasks: noop,
    onOpen: noop,
    onPeek: noop,
    onFiles: noop,
    onProject: noop,
    onLibrary: noop,
  }
  const render = async (profiles) =>
    act(async () => {
      root.render(h(AgentHome, { ...props, connections: { ...props.connections, profiles } }))
      await Promise.resolve()
    })
  const select = async (id) => {
    const node = document.querySelector('.ah-method select')
    const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
    await act(async () => {
      node[key].onChange({ target: { value: 'external:' + id }, currentTarget: { value: 'external:' + id } })
      await Promise.resolve()
    })
  }
  const text = () =>
    [...document.querySelector('.ah-method').children]
      .filter((e) => e.tagName === 'SPAN')
      .map((e) => e.textContent)
      .join(' ')

  test('long selected names retain visible stable marker across locales and membership', async () => {
    for (const locale of ['zh-CN', 'en-US', 'ja-JP']) {
      setLanguage(locale)
      await render([a, b, short, sensitive])
      const options = [...document.querySelectorAll('.ah-method option')]
      assert(options.find((o) => o.value === 'external:' + a.id).textContent.includes(connectionMarker(a.id)))
      assert(options.find((o) => o.value === 'external:' + b.id).textContent.includes(connectionMarker(b.id)))
      await select(a.id)
      const marker = document.querySelector('.ah-method [data-connection-marker]')
      assert.equal(marker.textContent, connectionMarker(a.id))
      assert.equal(marker.style.flexShrink, '0')
      assert.equal(document.querySelector('.ah-method').style.minWidth, '150px')
      assert(text().indexOf(connectionMarker(a.id)) < text().indexOf(long))
      await render([short, b, a, sensitive])
      assert.equal(
        document.querySelector('.ah-method [data-connection-marker]').textContent,
        connectionMarker(a.id),
      )
      await select(b.id)
      assert.equal(
        document.querySelector('.ah-method [data-connection-marker]').textContent,
        connectionMarker(b.id),
      )
      await render([a, short, sensitive])
      assert.equal(
        document.querySelector('.ah-method [data-connection-marker]').textContent,
        connectionMarker(b.id),
      )
      assert(document.querySelector('.ah-method option:disabled').textContent)
      const missingLong = document.querySelector(`.ah-method option[value="stale-selection"]`)
      assert.equal(missingLong.textContent.split(connectionMarker(b.id)).length - 1, 1)
      assert.equal(
        document.querySelector('.ah-method').getAttribute('title').split(connectionMarker(b.id)).length - 1,
        1,
      )
      await render([a, b, short, sensitive])
      await select(short.id)
      assert.equal(
        document.querySelector('.ah-method [data-connection-marker]').textContent,
        connectionMarker(short.id),
      )
      assert(text().includes(short.name))
      await render([short2, short, b, a, sensitive])
      assert.equal(
        document.querySelector('.ah-method [data-connection-marker]').textContent,
        connectionMarker(short.id),
      )
      await render([short2, b, a, sensitive])
      const removed = document.querySelector(`.ah-method option[value="stale-selection"]`)
      const oldMarker = connectionMarker(short.id)
      assert(removed.hasAttribute('disabled'))
      assert.equal(removed.textContent.split(oldMarker).length - 1, 1)
      assert.equal(document.querySelector('.ah-method').getAttribute('title').split(oldMarker).length - 1, 1)
      assert(!removed.textContent.includes(short.name))
      const liveShort = document.querySelector(`.ah-method option[value="external:${short2.id}"]`)
      assert(!liveShort.hasAttribute('disabled'))
      assert.notEqual(removed.textContent, liveShort.textContent)
      await render([a, b, short, sensitive])
      await select(sensitive.id)
      assert.equal(
        document.querySelector('.ah-method [data-connection-marker]').textContent,
        connectionMarker(sensitive.id),
      )
      assert(!text().includes(sensitive.name))
      await render([a, b, short])
      assert(!document.querySelector('.ah-method').getAttribute('title').includes(sensitive.name))
      assert(
        !document
          .querySelector(`.ah-method option[value="stale-selection"]`)
          .textContent.includes(sensitive.name),
      )
      await render([a, b, short, sensitive])
      await select(a.id)
      await render([{ ...a, hasKey: false }, b, short, sensitive])
      assert(document.querySelector(`.ah-method option[value="external:${a.id}"]`).hasAttribute('disabled'))
      assert.equal(
        document.querySelector('.ah-method [data-connection-marker]').textContent,
        connectionMarker(a.id),
      )
    }
    assert.equal(calls, 0)
    await act(async () => root.unmount())
  })
}
