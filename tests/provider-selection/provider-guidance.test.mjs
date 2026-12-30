import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const cli = process.env.SUITAGENT_GUIDANCE_CLI
if (!cli || !process.env.PROVIDER_SELECTION_BUNDLE || !process.env.LINKEDOM_ENTRY) {
  test('provider guidance requires matching isolated kernel and offline DOM', { skip: true }, () => {})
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
  const tick = () => new Promise((r) => setTimeout(r, 20))
  const waitFor = async (pred) => {
    for (let n = 0; n < 150; n++) {
      if (pred()) return
      await act(tick)
    }
    assert(pred(), document.body.textContent)
  }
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
  const button = (label, base = document) =>
    [...base.querySelectorAll('button')].find((b) => b.textContent.trim() === label)
  const sheet = () => document.querySelector('dialog.cn-dialog[open]')
  const guidance = () => sheet()?.querySelector('[data-provider-guidance]')
  const plan = 'https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic/v1/messages'
  const ordinary = 'https://api.openai.com/v1/responses'
  const custom = 'http://127.0.0.1:18881/v1'
  for (const [lang, add, label, restricted, unverified] of [
    ['zh-CN', '添加模型服务', '本地文档提示', '仅指定交互工具', '未核验'],
    [
      'en-US',
      'Add model service',
      'Local documentation guidance',
      'Approved interactive tools only',
      'Not verified',
    ],
    ['ja-JP', 'モデルサービスを追加', 'ローカル文書の案内', '指定の対話ツールのみ', '未確認'],
  ]) {
    test(
      'actual local inspect is displayed as unverified plan guidance: ' + lang,
      { timeout: 20000 },
      async (t) => {
        const home = mkdtempSync(join(tmpdir(), 'provider-guidance-ui-'))
        t.after(() => rmSync(home, { recursive: true, force: true }))
        const calls = []
        let delay, alter
        function localInspect(args) {
          const q = spawnSync(cli, ['--demo', 'connection.inspect', '-'], {
            input: JSON.stringify(args),
            encoding: 'utf8',
            env: {
              PATH: process.env.PATH,
              HOME: home,
              TMPDIR: home,
              SUITAGENT_HOME: home,
              XDG_CONFIG_HOME: home,
            },
          })
          assert.equal(q.status, 0, q.stderr)
          return JSON.parse(q.stdout).result
        }
        const execute = async (op, args) => {
          calls.push([op, structuredClone(args)])
          if (op === 'connection.list') return { profiles: [], presets: [], secureSupported: false }
          if (op === 'connection.discover') return { items: [], runtime: [] }
          if (op === 'connection.routes') return { revision: 1, routes: [] }
          if (op === 'agent.roles') return { roles: [] }
          assert.equal(op, 'connection.inspect')
          assert.deepEqual(Object.keys(args).sort(), ['baseUrl', 'preset', 'protocol'])
          const result = localInspect(args)
          if (delay) {
            const slot = delay
            delay = undefined
            return new Promise((r) => {
              slot.release = () => r(result)
            })
          }
          return alter ? alter(result) : result
        }
        const render = async (source, active = true) =>
          act(async () =>
            root.render(
              h(Settings, {
                active,
                demo: false,
                execute: source,
                onDirty() {},
                onChange() {},
                onChoose() {},
              }),
            ),
          )
        setLanguage(lang)
        const root = createRoot(document.querySelector('#root'))
        try {
          await render(execute)
          await waitFor(() => button(add))
          await click(button(add))
          const address = () => sheet().querySelector('input[placeholder="https://api.example.com/v1"]')
          const protocol = () => sheet().querySelectorAll('select')[1]
          await change(address(), plan)
          await waitFor(() => calls.some(([op, p]) => op === 'connection.inspect' && p.baseUrl === plan))
          await waitFor(() => guidance())
          assert(guidance().textContent.includes(label))
          assert(guidance().textContent.includes(restricted))
          assert(guidance().textContent.includes(unverified))
          assert(guidance().textContent.includes('2026-12-30'))
          assert(guidance().querySelectorAll('a').length >= 1)
          for (const link of guidance().querySelectorAll('a')) {
            assert.match(link.getAttribute('href'), /^https:\/\//)
            assert.equal(link.getAttribute('target'), '_blank')
          }
          assert.equal(sheet().querySelector('input[type=password]').value, '')
          assert.equal(address().value, plan)
          await change(address(), ordinary)
          assert(!guidance())
          await waitFor(() => guidance())
          assert(!guidance().textContent.includes(restricted))
          await change(address(), custom)
          assert(!guidance())
          await waitFor(() => calls.some(([op, p]) => op === 'connection.inspect' && p.baseUrl === custom))
          assert(!guidance())
          if (lang === 'zh-CN') {
            // A delayed previous form response cannot populate a newer form.
            const held = (delay = {})
            await change(address(), plan)
            await waitFor(() => held.release)
            await change(address(), custom)
            await act(async () => held.release())
            assert(!guidance())
            await waitFor(
              () =>
                calls.filter(([op, p]) => op === 'connection.inspect' && p.baseUrl === custom).length >= 2,
            )
            // A malformed response or a response with a different canonical endpoint is not advice.
            for (const mutate of [
              (result) => ({
                ...result,
                providerGuidance: { ...result.providerGuidance, billingStatus: 'confirmed' },
              }),
              (result) => ({
                ...result,
                baseUrl: 'https://api.openai.com/v1',
                protocol: 'responses',
                host: 'api.openai.com',
              }),
              (result) => ({
                ...result,
                providerGuidance: { ...result.providerGuidance, sourceUrl: 'javascript:fixture' },
              }),
              (result) => ({
                ...result,
                providerGuidance: { ...result.providerGuidance, checkedAt: '2026-02-31' },
              }),
              (result) => ({ ...result, providerGuidance: undefined }),
            ]) {
              alter = mutate
              await change(address(), plan)
              const n = calls.length
              await waitFor(() => calls.length > n)
              assert(!guidance())
              alter = undefined
              await change(address(), custom)
            }
            await change(address(), plan)
            await waitFor(() => guidance())
            await change(protocol(), 'chat') // suffix /messages mismatches protocol
            assert(!guidance())
            await waitFor(() =>
              calls.some(
                ([op, p]) => op === 'connection.inspect' && p.protocol === 'chat' && p.baseUrl === plan,
              ),
            )
            assert(!guidance())
            await change(protocol(), 'auto')
            await waitFor(() => guidance())
            await render(async (op, p) => execute(op, p))
            assert(!guidance())
          }
          assert(
            calls.every(([op]) =>
              [
                'connection.list',
                'connection.discover',
                'connection.routes',
                'agent.roles',
                'connection.inspect',
              ].includes(op),
            ),
          )
        } finally {
          await act(async () => root.unmount())
        }
      },
    )
  }
}
