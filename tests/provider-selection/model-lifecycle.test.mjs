import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const cli = process.env.SUITAGENT_CATALOG_CLI
if (!cli || !process.env.PROVIDER_SELECTION_BUNDLE || !process.env.LINKEDOM_ENTRY) {
  test('model lifecycle requires matching isolated kernel and offline DOM', { skip: true }, () => {})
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
  const tick = () => new Promise((r) => setTimeout(r, 15))
  const button = (text, base = document) =>
    [...base.querySelectorAll('button')].find((x) => x.textContent.trim() === text)
  const waitFor = async (pred) => {
    for (let n = 0; n < 300; n++) {
      if (pred()) return
      await act(tick)
    }
    assert(pred(), document.querySelector('.cn-row')?.textContent || document.body.textContent)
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
  const languages = [
    ['zh-CN', '读取模型', '确认读取', '保存模型', '目录已刷新，但没有可选择的模型', '已退役'],
    ['zh-CN', '读取模型', '确认读取', '保存模型', '目录已刷新，但没有可选择的模型', '已退役', true],
    [
      'en-US',
      'Fetch models',
      'Confirm fetch',
      'Save model',
      'Catalog refreshed, but no selectable models',
      'retired',
    ],
    [
      'ja-JP',
      'モデルを取得',
      '取得を確認',
      'モデルを保存',
      '一覧を更新しましたが、選択可能なモデルはありません',
      '退役',
    ],
  ]
  for (const [
    lang,
    fetchLabel,
    confirmLabel,
    saveLabel,
    emptyHint,
    retiredHint,
    initiallyEmpty,
  ] of languages) {
    test(
      'complete retirement and ordinary empty directory through matching CLI + Settings: ' +
        lang +
        (initiallyEmpty ? ' (no prior default)' : ''),
      { timeout: 30000 },
      async (t) => {
        const home = mkdtempSync(join(tmpdir(), 'catalog-lifecycle-ui-'))
        t.after(() => rmSync(home, { recursive: true, force: true }))
        let directory = [
          { id: 'existing-model', lifecycle: 'active' },
          { id: 'other-model', lifecycle: 'active' },
        ]
        const calls = [],
          requests = []
        const server = createServer((req, res) => {
          requests.push([req.method, req.url])
          assert.equal(req.method, 'GET')
          assert.equal(req.url, '/v1/models')
          res
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ data: directory, has_more: false }))
        })
        await new Promise((r) => server.listen(0, '127.0.0.1', r))
        t.after(() => new Promise((r) => server.close(r)))
        const call = (op, params = {}) =>
          new Promise((resolve, reject) => {
            const child = spawn(cli, ['--demo', op, '-'], {
              env: {
                PATH: process.env.PATH,
                HOME: home,
                SUITAGENT_HOME: home,
                XDG_CONFIG_HOME: home,
                TMPDIR: home,
              },
              stdio: ['pipe', 'pipe', 'pipe'],
            })
            let out = '',
              err = ''
            child.stdout.on('data', (s) => (out += s))
            child.stderr.on('data', (s) => (err += s))
            child.on('error', reject)
            child.on('close', (code) => {
              if (code !== 0) reject(Error(err))
              else resolve(JSON.parse(out).result)
            })
            child.stdin.end(JSON.stringify(params))
          })
        let prior = await call('connection.save', {
          kind: 'api',
          name: 'fictional',
          preset: 'custom',
          protocol: 'anthropic',
          baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
          keyMode: 'none',
          model: initiallyEmpty ? '' : 'existing-model',
        })
        if (!initiallyEmpty)
          prior = await call('connection.models', { id: prior.id, revision: prior.revision, confirm: true })
        const execute = (op, params) => {
          calls.push(op)
          if (op === 'connection.discover') return Promise.resolve({ items: [], runtime: [] })
          if (op === 'connection.routes') return Promise.resolve({ revision: 1, routes: [] })
          if (op === 'agent.roles') return Promise.resolve({ roles: [] })
          assert(['connection.list', 'connection.models', 'connection.select'].includes(op), op)
          return call(op, params)
        }
        setLanguage(lang)
        const root = createRoot(document.querySelector('#root'))
        try {
          await act(async () =>
            root.render(
              h(Settings, { active: true, demo: false, execute, onDirty() {}, onChange() {}, onChoose() {} }),
            ),
          )
          await waitFor(() => button(fetchLabel))
          if (process.env.SUITAGENT_CATALOG_TIME && !initiallyEmpty) {
            assert.match(prior.modelsReadAt, /^\d{4}-\d{2}-\d{2}T.*Z$/)
            assert(document.querySelector('.cn-catalog-time')?.textContent.includes(prior.modelsReadAt))
          }
          if (process.env.SUITAGENT_CATALOG_TIME && initiallyEmpty)
            assert(document.querySelector('.cn-catalog-time')?.textContent.includes('暂无完整目录读取记录'))
          directory = directory.map((item) => ({ ...item, lifecycle: 'retired' }))
          await click(button(fetchLabel))
          await click(button(confirmLabel, document.querySelector('dialog.cn-notice[open]')))
          await waitFor(() => document.querySelector('.cn-success') || document.querySelector('.cn-alert'))
          const refreshed = (await call('connection.list')).profiles.find((p) => p.id === prior.id)
          assert.deepEqual(refreshed.models, [])
          assert.deepEqual(refreshed.modelLifecycle, {
            'existing-model': 'retired',
            'other-model': 'retired',
          })
          assert.equal(refreshed.model, prior.model)
          assert.equal(refreshed.revision, prior.revision + 1)
          if (!refreshed.modelsReadAt) {
            const shown = document.querySelector('.cn-catalog-time')?.textContent || ''
            assert(
              shown.includes(
                {
                  'zh-CN': '目录读取时间未知',
                  'en-US': 'Catalog read time unknown',
                  'ja-JP': '一覧取得日時不明',
                }[lang],
              ),
              shown,
            )
          }
          if (process.env.SUITAGENT_CATALOG_TIME) {
            assert.match(refreshed.modelsReadAt, /^\d{4}-\d{2}-\d{2}T.*Z$/)
            const shown = document.querySelector('.cn-catalog-time')?.textContent || ''
            assert(shown.includes(refreshed.modelsReadAt), shown)
            assert(
              shown.includes(
                {
                  'zh-CN': '上次完整读取',
                  'en-US': 'Last complete read',
                  'ja-JP': '前回の完全取得',
                }[lang],
              ),
              shown,
            )
            assert(
              shown.includes(
                {
                  'zh-CN': '不代表当前可用性或试答结果',
                  'en-US': 'not current availability or a trial result',
                  'ja-JP': '現在の利用可否や試行結果を示すものではありません',
                }[lang],
              ),
              shown,
            )
          }
          assert(
            document.querySelector('.cn-success')?.textContent.includes(emptyHint),
            document.body.textContent,
          )
          if (!initiallyEmpty) assert(document.querySelector('.cn-row').textContent.includes(retiredHint))
          const input = document.querySelector('.cn-model input')
          assert.equal(input.value, prior.model)
          assert.equal(document.querySelectorAll('.cn-model datalist option').length, 0)
          await change(input, 'other-model')
          assert(button(saveLabel).disabled)
          assert(!calls.includes('connection.select'))
          await change(input, prior.model)
          assert(!button(fetchLabel).disabled)
          const before = requests.length
          directory = []
          await click(button(fetchLabel))
          await click(button(confirmLabel, document.querySelector('dialog.cn-notice[open]')))
          await waitFor(() => document.querySelector('.cn-alert'))
          assert(!document.querySelector('.cn-success'))
          assert.equal(requests.length, before + 1)
          assert.deepEqual(
            (await call('connection.list')).profiles.find((p) => p.id === prior.id),
            refreshed,
          )
          assert.equal(document.querySelector('.cn-model input').value, prior.model)
          if (process.env.SUITAGENT_CATALOG_TIME)
            assert(document.querySelector('.cn-catalog-time')?.textContent.includes(refreshed.modelsReadAt))
          if (!initiallyEmpty && lang === 'zh-CN') {
            directory = [
              { id: 'existing-model', lifecycle: 'retired' },
              { id: 'other-model', lifecycle: 'retired' },
              { id: 'active-model', lifecycle: 'active' },
              { id: 'unknown-model' },
            ]
            await click(button(fetchLabel))
            await click(button(confirmLabel, document.querySelector('dialog.cn-notice[open]')))
            await waitFor(() => document.querySelector('.cn-success'))
            const mixed = (await call('connection.list')).profiles.find((p) => p.id === prior.id)
            assert.deepEqual(mixed.models, ['active-model', 'unknown-model'])
            assert.equal(document.querySelector('.cn-model input').value, prior.model)
            const select = document.querySelector('.cn-model-picker select')
            assert(select)
            const options = [...select.querySelectorAll('option')]
            assert(options.find((o) => o.value === prior.model)?.hasAttribute('disabled'), select.outerHTML)
            assert(!options.some((o) => o.value === 'other-model'))
            assert.equal(options.find((o) => o.value === 'active-model')?.hasAttribute('disabled'), false)
            assert.equal(options.find((o) => o.value === 'unknown-model')?.hasAttribute('disabled'), false)
            await change(select, 'other-model')
            assert.equal(document.querySelector('.cn-model input').value, prior.model)
            await change(select, 'active-model')
            assert.equal(document.querySelector('.cn-model input').value, 'active-model')
            assert(!button(saveLabel).disabled)
            assert(!calls.includes('connection.select'))
            if (process.env.SUITAGENT_CATALOG_TIME) {
              await click(button(saveLabel))
              await waitFor(() => document.querySelector('.cn-success'))
              const selected = (await call('connection.list')).profiles.find((p) => p.id === prior.id)
              assert.equal(selected.model, 'active-model')
              assert.equal(selected.modelsReadAt, mixed.modelsReadAt)
              assert(document.querySelector('.cn-catalog-time')?.textContent.includes(mixed.modelsReadAt))
            }
          }
        } finally {
          await act(async () => root.unmount())
        }
      },
    )
  }
}
