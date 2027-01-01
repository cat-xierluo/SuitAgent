import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const cli = process.env.SUITAGENT_GUIDANCE_CLI
if (!cli || !process.env.PROVIDER_GUIDANCE_BUNDLE || !process.env.LINKEDOM_ENTRY) {
  throw Error(
    'Set SUITAGENT_GUIDANCE_CLI, PROVIDER_GUIDANCE_BUNDLE and LINKEDOM_ENTRY to the isolated runner inputs.',
  )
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
  const { Settings, setLanguage } = await import(pathToFileURL(process.env.PROVIDER_GUIDANCE_BUNDLE).href)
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
      { timeout: 45000 },
      async (t) => {
        const home = mkdtempSync(join(tmpdir(), 'provider-guidance-ui-'))
        t.after(() => rmSync(home, { recursive: true, force: true }))
        const calls = []
        let delay, alter
        const saved = ['a', 'b'].map((id, i) => ({
          id,
          revision: i + 1,
          kind: 'api',
          name: 'Synthetic ' + id,
          preset: 'custom',
          baseUrl: 'https://api.minimax.cn/anthropic/v1',
          protocol: 'anthropic',
          keyMode: 'session',
          hasKey: false,
          keyState: 'missing',
          model: '',
          models: [],
          status: 'saved',
        }))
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
          if (op === 'connection.list') return { profiles: saved, presets: [], secureSupported: false }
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
          if (lang === 'zh-CN') {
            await waitFor(() => [...document.querySelectorAll('article.cn-row')].length >= 2)
            const rows = [...document.querySelectorAll('article.cn-row')]
            const held = (delay = {})
            await click(button('编辑', rows[0]))
            await waitFor(() => held.release)
            await click(button('取消', sheet()))
            await click(button('编辑', rows[1]))
            await act(async () => held.release())
            assert(!guidance(), 'stale receipt from another profile and revision at same address')
            await waitFor(() => guidance()?.textContent.includes('MiniMax'))
            await click(button('取消', sheet()))
          }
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
          await change(address(), 'https://api.minimax.cn/anthropic/v1')
          assert(!guidance())
          await waitFor(() => guidance()?.textContent.includes('MiniMax'))
          assert(guidance().textContent.includes(label))
          assert(guidance().textContent.includes(unverified))
          assert(guidance().textContent.includes('2027-01-01'))
          for (const [path, related] of [
            ['/chat/completions', 'https://api-docs.deepseek.com/'],
            ['/responses', 'https://api-docs.deepseek.com/guides/responses_api/'],
            ['/anthropic/v1', 'https://api-docs.deepseek.com/zh-cn/api/create-message/'],
            ['/v1', undefined],
          ]) {
            const url = 'https://api.deepseek.com' + path
            await change(address(), url)
            await waitFor(() => guidance()?.textContent.includes('DeepSeek'))
            assert(guidance().textContent.includes(label))
            assert(guidance().textContent.includes(unverified))
            const links = [...guidance().querySelectorAll('a')].map((a) => a.getAttribute('href'))
            assert.deepEqual(links, [
              'https://api-docs.deepseek.com/api/list-models/',
              ...(related ? [related] : []),
            ])
            assert.equal(sheet().querySelector('input[type=password]').value, '')
            assert.equal(address().value, url)
          }
          alter = (result) => ({ ...result, baseUrl: 'https://api.deepseek.com/v1' })
          const beforeWrongRoot = calls.length
          await change(address(), 'https://api.deepseek.com/chat/completions')
          await waitFor(() => calls.length > beforeWrongRoot)
          assert(!guidance(), 'root receipt cannot be replaced by explicit /v1')
          alter = undefined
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
                providerGuidance: {
                  ...result.providerGuidance,
                  sourceUrl: 'https://platform.minimax.cn/docs/m-plan/faq',
                },
              }),
              (result) => ({
                ...result,
                providerGuidance: {
                  ...result.providerGuidance,
                  provider: 'minimax',
                  sourceUrl: 'https://platform.minimax.cn/docs/m-plan/faq',
                  relatedSourceUrl: 'https://platform.minimax.cn/docs/m-plan/faq',
                },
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
            for (const addressValue of [
              'https://generativelanguage.googleapis.com/v1beta/models/model:generateContent',
              'https://generativelanguage.googleapis.com/v1beta/models/publisher/model:generateContent',
              'https://generativelanguage.googleapis.com/v1beta/models/publisher/model:streamGenerateContent',
            ]) {
              await change(address(), addressValue)
              await waitFor(() => guidance()?.textContent.includes('Gemini'))
              assert.equal(
                guidance().querySelector('a').getAttribute('href'),
                'https://aistudio.google.com/api-reference/models/list-models',
              )
              await change(address(), custom)
              assert(!guidance())
            }
            for (const [host, docHost] of [
              ['api.minimax.cn', 'platform.minimax.cn'],
              ['api.minimax.io', 'platform.minimax.io'],
              ['api-us.minimax.io', 'platform.minimax.io'],
            ]) {
              for (const path of ['/v1', '/anthropic/v1']) {
                await change(address(), 'https://' + host + path)
                await waitFor(() => guidance()?.textContent.includes('MiniMax'))
                assert(guidance().textContent.includes('2027-01-01'))
                assert(guidance().textContent.includes(unverified))
                assert(guidance().querySelectorAll('a').length >= 1)
                for (const link of guidance().querySelectorAll('a'))
                  assert.equal(new URL(link.getAttribute('href')).hostname, docHost)
                assert.equal(sheet().querySelector('input[type=password]').value, '')
                assert.equal(address().value, 'https://' + host + path)
                await change(address(), custom)
                assert(!guidance())
              }
            }
            await change(address(), plan)
            await waitFor(() => guidance())
            await render(execute, false)
            assert(!guidance())
            await render(execute)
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
            const before = calls.filter(([op]) => op === 'connection.inspect').length
            await render(async (op, p) => execute(op, p))
            assert(!guidance())
            await act(async () => new Promise((resolve) => setTimeout(resolve, 550)))
            assert(!guidance(), 'a prior-workspace form must not display a new-scope receipt')
            assert.equal(calls.filter(([op]) => op === 'connection.inspect').length, before)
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
