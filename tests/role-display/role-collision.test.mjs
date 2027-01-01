import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

// The dedicated build uses a test double for fixed IDs; no collision search.
if (!process.env.ROLE_DISPLAY_BUNDLE || !process.env.LINKEDOM_ENTRY) {
  test('role collision needs offline DOM fixture', { skip: true }, () => {})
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
  globalThis.fetch = () => {
    throw Error('network forbidden')
  }
  const { createElement: h, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { RoleRoutes, setLanguage } = await import(pathToFileURL(process.env.ROLE_DISPLAY_BUNDLE).href)
  const common = {
    kind: 'api',
    preset: 'custom',
    protocol: 'chat',
    baseUrl: 'http://127.0.0.1:1234/v1',
    keyMode: 'none',
    hasKey: false,
    keyState: 'none',
    model: 'fiction-model',
    models: ['fiction-model'],
    status: 'saved',
    name: '虚构同名',
  }
  const a = { ...common, id: 'fiction-collision-a', revision: 11 }
  const b = { ...common, id: 'fiction-collision-b', revision: 16 }
  const c = { ...common, id: 'fiction-collision-c', revision: 18 }
  const normal = { ...common, id: 'fiction-normal', revision: 20, name: '普通接入' }
  const writes = []
  const routes = {
    revision: 12,
    routes: [
      {
        roleId: 'writer',
        profileId: a.id,
        profileRevision: a.revision,
        name: a.name,
        model: a.model,
        protocol: a.protocol,
        state: 'ready',
      },
    ],
  }
  const execute = async (op, params) => {
    if (op === 'agent.roles')
      return { roles: [{ roleId: 'writer', name: '虚构岗位', instruction: '', revision: 1 }] }
    if (op === 'connection.routes') return routes
    if (op === 'connection.route') {
      writes.push(params)
      return routes
    }
    throw Error('unexpected op')
  }
  const root = createRoot(document.querySelector('#root'))
  const render = async (profiles) =>
    act(async () => {
      root.render(h(RoleRoutes, { active: true, execute, profiles, blocked: false, onDirty: () => {} }))
      await Promise.resolve()
    })
  const button = (text) => [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === text)
  const click = async (text) =>
    act(async () => {
      const x = button(text)
      assert(x)
      x.dispatchEvent(new window.Event('click', { bubbles: true }))
      await Promise.resolve()
    })
  const choose = async (id) => {
    const node = document.querySelector('.cn-route-editor select')
    const k = Object.keys(node).find((x) => x.startsWith('__reactProps$'))
    await act(async () => {
      node[k].onChange({ target: { value: id } })
      await Promise.resolve()
    })
  }
  const label = (id) =>
    [...document.querySelectorAll('.cn-route-editor option')].find((o) => o.value === id).textContent
  test('distinct fixed IDs with simulated short-marker collision remain distinguishable', async () => {
    for (const [locale, setup, save, confirm, cancel, unknown] of [
      ['zh-CN', '设置', '保存设置', '确认更改', '取消', '历史接入说明待核'],
      ['en-US', 'Settings', 'Save settings', 'Confirm change', 'Cancel', 'connection not verified'],
      ['ja-JP', '設定', '設定を保存', '変更を確認', 'キャンセル', '接続先は未確認'],
    ]) {
      setLanguage(locale)
      await render([a, b, c, normal])
      await click(setup)
      const beforeA = label(a.id),
        beforeB = label(b.id)
      assert.notEqual(beforeA, beforeB)
      const beforeC = label(c.id)
      assert.equal(new Set([beforeA, beforeB, beforeC]).size, 3)
      assert(!label(normal.id).includes('00000000'))
      const accessibleSource = document.querySelector('.cn-route-editor select').closest('label').textContent
      assert(
        accessibleSource.includes(beforeA) &&
          accessibleSource.includes(beforeB) &&
          accessibleSource.includes(beforeC),
      )
      assert(beforeA.includes('00000000') && beforeB.includes('00000000'))
      assert(!beforeA.includes(a.id) && !beforeB.includes(b.id))
      const summary = document.querySelector('.cn-route').textContent
      assert(summary.includes(beforeA.split(' · chat')[0]))
      await render([c, b, a])
      assert.equal(label(a.id), beforeA)
      assert.equal(label(b.id), beforeB)
      assert.equal(label(c.id), beforeC)
      await render([c, { ...b, name: '虚构改名' }, a])
      assert.equal(label(b.id).split(' · ').at(-2), beforeB.split(' · ').at(-2))
      await render([c, b])
      assert.notEqual(label(b.id), beforeB)
      assert.notEqual(label(b.id), label(c.id))
      await render([c, b, a])
      assert.equal(label(b.id), beforeB)
      await choose(a.id)
      await click(save)
      const first = document.querySelector('[role="alert"]').textContent
      assert(first.includes(beforeA.split(' · chat')[0]))
      await choose(b.id)
      await click(save)
      const second = document.querySelector('[role="alert"]').textContent
      assert.notEqual(first, second)
      assert(second.includes(beforeB.split(' · chat')[0]))
      assert(!second.includes(b.id))
      assert.equal(writes.length, 0)
      await render([c, b])
      assert(document.querySelector('[role="alert"]').textContent.includes(label(b.id).split(' · chat')[0]))
      await render([c, b, a])
      await click(cancel)
      assert.equal(writes.length, 0)
      await click(setup)
      await choose(b.id)
      await click(save)
      await render([c, a])
      assert(button(confirm).disabled)
      assert.equal(writes.length, 0)
      await render([c, b, a])
      await click(cancel)
      await click(setup)
      await choose(b.id)
      await click(save)
      await click(confirm)
      assert.equal(writes.length, 1)
      assert.equal(writes[0].profileId, b.id)
      assert.equal(writes[0].profileRevision, b.revision)
      assert.deepEqual(writes[0], {
        roleId: 'writer',
        profileId: b.id,
        profileRevision: b.revision,
        model: b.model,
        revision: routes.revision,
        confirm: true,
      })
      writes.length = 0
      await render([a, { ...a }])
      assert(document.querySelector('.cn-route').textContent.includes(unknown))
      await click(setup)
      assert(
        [...document.querySelectorAll('.cn-route-editor option')]
          .filter((o) => o.value === a.id)
          .every((o) => o.textContent.includes(unknown)),
      )
      await click(cancel)
      await render([a, { ...b, id: '' }])
      await click(setup)
      assert(
        [...document.querySelectorAll('.cn-route-editor option')].some((o) =>
          o.textContent.includes(unknown),
        ),
      )
      await click(cancel)
      assert.equal(writes.length, 0)
    }
    await act(async () => root.unmount())
  })
}
