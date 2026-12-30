import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

// Build in an isolated copy with role-label-build.mjs, then point ROLE_DISPLAY_BUNDLE
// to the output and LINKEDOM_ENTRY to a locally available LinkeDOM ESM entry.
if (!process.env.ROLE_DISPLAY_BUNDLE || !process.env.LINKEDOM_ENTRY) {
  test('role label needs offline DOM fixture', { skip: true }, () => {})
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
  const store = new Map()
  window.localStorage = globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  }
  globalThis.fetch = () => {
    throw Error('network forbidden')
  }
  const { createElement: h, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { RoleRoutes, setLanguage, connectionMarker } = await import(
    pathToFileURL(process.env.ROLE_DISPLAY_BUNDLE).href
  )
  const root = createRoot(document.querySelector('#root'))
  const common = {
    revision: 1,
    kind: 'api',
    protocol: 'chat',
    preset: 'custom',
    baseUrl: 'https://fiction.invalid',
    keyMode: 'session',
    hasKey: true,
    keyState: 'session',
    model: 'model',
    models: ['model'],
    status: 'verified',
  }
  const a = { ...common, id: 'same-a', name: '同名' }
  const b = { ...common, id: 'same-b', name: '同名' }
  const bad = { ...common, id: 'other-id', name: '/fictional/private/path' }
  const calls = []
  const routes = {
    revision: 4,
    routes: [
      {
        roleId: 'writer',
        profileId: a.id,
        profileRevision: 1,
        name: bad.name,
        protocol: 'chat',
        model: 'model',
        state: 'ready',
      },
    ],
  }
  const execute = async (op, params) => {
    calls.push({ op, params })
    if (op === 'agent.roles')
      return { roles: [{ roleId: 'writer', name: '虚构岗位', instruction: '', revision: 1 }] }
    if (op === 'connection.routes') return routes
    if (op === 'connection.route') return routes
    throw Error('unexpected op')
  }
  const props = { execute, active: true, profiles: [a, b, bad], blocked: false, onDirty: () => {} }
  const render = async (profiles) =>
    act(async () => {
      root.render(h(RoleRoutes, { ...props, profiles }))
      await Promise.resolve()
    })
  const click = async (node) =>
    act(async () => {
      node.dispatchEvent(new window.Event('click', { bubbles: true }))
      await Promise.resolve()
    })
  const button = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === text)
  const change = async (node, value) => {
    const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
    await act(async () => {
      node[key].onChange({ target: { value } })
      await Promise.resolve()
    })
  }

  test('role labels use stable safe connection labels without changing route action', async () => {
    for (const [locale, setup, save, confirm] of [
      ['zh-CN', '设置', '保存设置', '确认更改'],
      ['en-US', 'Settings', 'Save settings', 'Confirm change'],
      ['ja-JP', '設定', '設定を保存', '変更を確認'],
    ]) {
      setLanguage(locale)
      await render([a, b, bad])
      const edit = button(setup)
      assert(edit, locale)
      await click(edit)
      let select = document.querySelector('.cn-route-editor select')
      let options = [...select.querySelectorAll('option')]
      const first = options.find((o) => o.value === a.id).textContent
      const second = options.find((o) => o.value === b.id).textContent
      const third = options.find((o) => o.value === bad.id).textContent
      assert(first.includes(connectionMarker(a.id)) && second.includes(connectionMarker(b.id)))
      assert.notEqual(first, second)
      assert(!third.includes(bad.name))
      assert(
        select.parentElement.textContent.includes(first) && select.parentElement.textContent.includes(second),
      )
      assert(!document.querySelector('.cn-route').textContent.includes(bad.name))
      await render([bad, b, a])
      options = [...document.querySelector('.cn-route-editor select').querySelectorAll('option')]
      assert.equal(options.find((o) => o.value === a.id).textContent, first)
      await render([bad, b, { ...a, name: '改名' }])
      options = [...document.querySelector('.cn-route-editor select').querySelectorAll('option')]
      assert(options.find((o) => o.value === a.id).textContent.includes(connectionMarker(a.id)))
      await change(document.querySelector('.cn-route-editor select'), b.id)
      await click(button(save))
      assert(document.querySelector('[role="alert"]').textContent.includes(connectionMarker(b.id)))
      assert.equal(calls.filter((c) => c.op === 'connection.route').length, 0)
      await click(button(confirm))
      const sent = calls.filter((c) => c.op === 'connection.route')
      assert.equal(sent.length, 1)
      assert.equal(sent[0].params.profileId, b.id)
      assert.equal(sent[0].params.profileRevision, b.revision)
      assert.deepEqual(sent[0].params, {
        roleId: 'writer',
        profileId: b.id,
        profileRevision: b.revision,
        model: b.model,
        revision: routes.revision,
        confirm: true,
      })
      calls.splice(0)
      await render([b, bad])
      assert(!document.querySelector('.cn-route').textContent.includes(bad.name))
      assert(!document.querySelector('.cn-route').textContent.includes(connectionMarker(a.id)))
    }
    setLanguage('zh-CN')
    await render([a, { ...a }])
    assert(document.querySelector('.cn-route').textContent.includes('历史接入说明待核'))
    await click(button('设置'))
    assert(
      [...document.querySelectorAll('.cn-route-editor option')]
        .filter((o) => o.value === a.id)
        .every((o) => o.textContent.includes('历史接入说明待核')),
    )
    assert.equal(calls.filter((c) => c.op === 'connection.route').length, 0)
    for (const [language, unset, unknown] of [
      ['zh-CN', '未设置，交办时选择', '历史接入说明待核'],
      ['en-US', 'Not set', 'connection not verified'],
      ['ja-JP', '未設定', '接続先は未確認'],
    ]) {
      setLanguage(language)
      await act(async () => root.render(null))
      routes.routes = []
      const missing = { ...common, name: '/fictional/private/path' }
      await render([a, b, missing])
      assert(document.querySelector('.cn-route').textContent.includes(unset))
      assert(!document.querySelector('.cn-route').textContent.includes(missing.name))
      for (const partial of [
        { profileRevision: 1 },
        { profileId: '', profileRevision: 1 },
        { profileId: 'same-a' },
      ]) {
        await act(async () => root.render(null))
        routes.routes = [
          {
            roleId: 'writer',
            ...partial,
            name: missing.name,
            protocol: 'chat',
            model: 'model',
            state: 'ready',
          },
        ]
        await render([a, b, missing])
        assert(document.querySelector('.cn-route').textContent.includes(unknown))
        assert(!document.querySelector('.cn-route').textContent.includes(missing.name))
        assert.equal(calls.filter((c) => c.op === 'connection.route').length, 0)
      }
    }
    await act(async () => root.unmount())
  })
}
