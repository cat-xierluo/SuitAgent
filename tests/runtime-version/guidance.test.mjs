import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

if (!process.env.RUNTIME_VERSION_BUNDLE || !process.env.LINKEDOM_ENTRY) {
  test('Runtime version guidance needs offline DOM fixture', { skip: true }, () => {})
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
  const { RuntimeVersionCard, setLanguage } = await import(
    pathToFileURL(process.env.RUNTIME_VERSION_BUNDLE).href
  )
  const translations = [
    [
      'zh-CN',
      '本机版本与官方 latest 参考版本相同',
      '本机版本高于官方 latest 参考版本',
      '无法判断是否存在更新',
      '核实原安装来源',
      '重新确认程序身份',
      '官方上游参考版本较高',
      '上次版本观察已失效',
    ],
    [
      'en-US',
      'The installed version matches',
      'The installed version is higher',
      'Update availability is unknown',
      'verify the original installation source',
      'reconfirm the program identity',
      'The official reference version is higher',
      'The previous version observation is stale',
    ],
    [
      'ja-JP',
      'ローカル版は公式 latest 参考版と一致',
      'ローカル版は公式 latest 参考版より新しい',
      '更新の有無は不明',
      '元のインストール元を確認',
      'プログラムの識別情報を再確認',
      '公式の参考版の方が新しい',
      '前回のバージョン確認結果は失効',
    ],
  ]
  for (const [language, equal, lower, unknown, source, reconfirm, higher, stale] of translations) {
    test(`fresh reference interpretation and manual maintenance guidance: ${language}`, async () => {
      assert(setLanguage(language))
      const root = createRoot(document.querySelector('#root'))
      const scopeIdentity = {}
      const profile = { id: 'fixture', revision: 4, harnessId: 'codex', path: 'fixture-codex' }
      const requests = []
      let state = 'referenceEqual'
      const execute = async (op, params) => {
        requests.push({ op, params })
        assert.equal(op, 'connection.update.inspect')
        assert.deepEqual(params, {
          id: profile.id,
          revision: profile.revision,
          confirm: true,
          checkLatest: true,
        })
        return {
          profileId: profile.id,
          revision: profile.revision,
          harnessId: 'codex',
          state,
          current: '2.0.0',
          sourceHint: null,
          sourceVerified: false,
          managedUpdate: false,
          referenceChannel: 'latest',
          referenceSource: 'https://releases.openai.com/codex/channels/latest',
          officialReferenceVersion: {
            referenceEqual: '2.0.0',
            referenceLower: '1.0.0',
            referenceHigher: '3.0.0',
            unknown: null,
          }[state],
          checkedAt: new Date().toISOString(),
        }
      }
      const render = () =>
        act(async () =>
          root.render(
            h(RuntimeVersionCard, {
              profile,
              label: 'Fixture',
              execute,
              scopeIdentity,
              active: true,
              available: true,
              disabled: false,
              beginBusy: () => ({}),
              endBusy() {},
              onIdentityFailure() {},
            }),
          ),
        )
      const card = () => document.querySelector('.cn-version-card')
      const click = (node) =>
        act(async () => {
          assert(node && !node.disabled)
          node.dispatchEvent(new window.Event('click', { bubbles: true }))
        })
      try {
        await render()
        assert.equal(requests.length, 0)
        assert(!card().textContent.includes(source))
        // Cancel keeps the original zero-request behavior.
        await click(card().querySelectorAll('.cn-version-actions button')[1])
        await click(card().querySelector('dialog footer button'))
        assert.equal(requests.length, 0)
        for (const [next, text] of [
          ['referenceEqual', equal],
          ['referenceLower', lower],
          ['unknown', unknown],
          ['referenceHigher', higher],
        ]) {
          state = next
          const before = requests.length
          await click(card().querySelectorAll('.cn-version-actions button')[1])
          assert.equal(requests.length, before)
          await click(card().querySelector('dialog footer button.cn-action'))
          assert.equal(requests.length, before + 1)
          assert(card().textContent.includes(text), card().textContent)
          assert(card().textContent.includes(source))
          assert(card().textContent.includes(reconfirm))
          for (const other of [equal, lower, unknown, higher].filter((s) => s !== text))
            assert(!card().textContent.includes(other))
          assert.equal(card().querySelectorAll('button').length, 2, 'no updater actions')
        }
        const time = Date.now()
        const original = Date.now
        try {
          Date.now = () => time + 6 * 60 * 1000
          await render()
          assert(card().textContent.includes(stale))
          assert(!card().textContent.includes(source))
          assert(!card().textContent.includes(higher))
          assert.equal(requests.length, 4)
        } finally {
          Date.now = original
        }
      } finally {
        await act(async () => root.unmount())
      }
    })
  }
}
