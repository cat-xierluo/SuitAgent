import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

// Actual Settings component, synthetic local bridge; no vendor or account access.
if (!process.env.PROVIDER_SELECTION_BUNDLE || !process.env.LINKEDOM_ENTRY) {
  test('model capability declarations need offline DOM fixture', { skip: true }, () => {})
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
    preset: 'kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    keyMode: 'session',
    hasKey: true,
    keyState: 'session',
    model: 'fictional-model',
    models: ['fictional-model', 'other-model', 'unknown-model'],
    status: 'listed',
    verifiedAt: null,
    servedModel: null,
    id: 'fictional-profile',
    name: 'Synthetic Kimi',
    modelCapabilities: {
      'fictional-model': { contextWindow: 64000, supportsImageInput: false, supportsReasoning: true },
      'other-model': { supportsVideoInput: false },
    },
    modelsReadAt: '2026-12-29T12:00:00.123Z',
  }
  const fresh = {
    ...profile,
    revision: 2,
    modelsReadAt: '2026-12-30T12:00:00.456Z',
    modelCapabilities: { 'fictional-model': { contextWindow: 128000, supportsImageInput: true } },
  }
  const tick = () => new Promise((r) => setTimeout(r, 10))
  const summary = () => document.querySelector('[data-model-capabilities]')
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
  for (const [lang, heading, image, video, negative, positive, disclaimer] of [
    [
      'zh-CN',
      '上次目录的型号声明',
      '图片输入',
      '视频输入',
      '声明不支持',
      '声明支持',
      '不代表当前可调用、套餐权限或本应用支持',
    ],
    [
      'en-US',
      'Last catalog model declarations',
      'Image input',
      'Video input',
      'Declared unsupported',
      'Declared supported',
      'not current callability, plan access or app support',
    ],
    [
      'ja-JP',
      '前回の一覧のモデル宣言',
      '画像入力',
      '動画入力',
      '非対応との宣言',
      '対応との宣言',
      '現在の呼出可否、プラン権限、本アプリの対応を示すものではありません',
    ],
  ]) {
    test('shows only directory-declared selected model facts: ' + lang, async () => {
      setLanguage(lang)
      const root = createRoot(document.querySelector('#root'))
      try {
        await render(root, bridge(profile))
        assert(summary(), 'directory declaration panel missing')
        assert(summary().textContent.includes(heading))
        assert(summary().textContent.includes('64000'))
        assert(summary().textContent.includes(profile.modelsReadAt))
        assert(summary().textContent.includes(image))
        assert(summary().textContent.includes(negative))
        assert(summary().textContent.includes(positive))
        assert(summary().textContent.includes(disclaimer))
        assert(!summary().textContent.includes(video))
        const picker = document.querySelector('.cn-model input')
        await change(picker, 'other-model')
        assert(summary().textContent.includes(video))
        assert(!summary().textContent.includes(image))
        assert(!summary().textContent.includes('64000'))
        await change(picker, 'unknown-model')
        assert.equal(summary(), null)
        await change(picker, 'manual-not-listed')
        assert.equal(summary(), null)
      } finally {
        await act(async () => root.unmount())
      }
    })
  }

  test('readback mismatch and request failure preserve old verified directory; exact clear removes declarations', async () => {
    setLanguage('zh-CN')
    for (const mode of ['mismatch', 'failure', 'clear', 'exact', 'late']) {
      let observed = profile,
        finish
      const initial = bridge(profile)
      const next = mode === 'clear' ? { ...fresh, modelCapabilities: undefined } : fresh
      let read = false
      const execute = async (op, p) => {
        if (op === 'connection.list' && read)
          return { profiles: [observed], presets: [], secureSupported: false }
        if (op !== 'connection.models') return initial(op, p)
        assert.deepEqual(p, { id: profile.id, revision: profile.revision, confirm: true })
        if (mode === 'failure') throw Error('synthetic failure')
        read = true
        observed = mode === 'mismatch' ? { ...fresh, modelCapabilities: profile.modelCapabilities } : next
        if (mode === 'late')
          return new Promise((resolve) => {
            finish = () => resolve(fresh)
          })
        return next
      }
      const root = createRoot(document.querySelector('#root'))
      try {
        await render(root, execute)
        assert(summary()?.textContent.includes('64000'))
        await click(button('读取模型'))
        await click(button('确认读取', document.querySelector('dialog.cn-notice[open]')))
        if (mode === 'late') {
          assert(finish)
          const legacy = {
            ...profile,
            id: 'another-profile',
            name: 'Another profile',
            modelCapabilities: undefined,
          }
          await render(root, bridge(legacy))
          await act(async () => {
            finish()
            await tick()
          })
          assert.equal(summary(), null)
        } else if (mode === 'clear') {
          assert.equal(summary(), null)
        } else if (mode === 'exact') {
          assert(summary()?.textContent.includes('128000'))
          assert(summary()?.textContent.includes(fresh.modelsReadAt))
        } else {
          assert(summary()?.textContent.includes('64000'))
          assert(summary()?.textContent.includes(profile.modelsReadAt))
          assert(!summary()?.textContent.includes('128000'))
        }
      } finally {
        await act(async () => root.unmount())
      }
    }
  })

  test('unconfirmed refresh can recover by explicitly reloading local settings without another provider request', async () => {
    setLanguage('zh-CN')
    let observed = profile
    let requests = 0
    let reads = 0
    const initial = bridge(profile)
    const execute = async (op, params) => {
      if (op === 'connection.list') {
        reads++
        return { profiles: [observed], presets: [], secureSupported: false }
      }
      if (op !== 'connection.models') return initial(op, params)
      requests++
      observed = { ...fresh, modelCapabilities: profile.modelCapabilities }
      return fresh
    }
    const root = createRoot(document.querySelector('#root'))
    try {
      await render(root, execute)
      await click(button('读取模型'))
      await click(button('确认读取', document.querySelector('dialog.cn-notice[open]')))
      assert(summary()?.textContent.includes(profile.modelsReadAt))
      assert(document.querySelector('.cn-alert')?.textContent.includes('模型目录刷新未确认'))
      assert.equal(requests, 1)
      const before = reads
      await click(button('重新读取配置'))
      assert.equal(reads, before + 1)
      assert.equal(requests, 1)
      assert(summary()?.textContent.includes(fresh.modelsReadAt))
      assert(!document.querySelector('.cn-alert'))
      assert(document.querySelector('.cn-success')?.textContent.includes('未请求模型目录'))
      assert(!document.body.textContent.includes('本次目录未确认刷新'))
    } finally {
      await act(async () => root.unmount())
    }
  })
  test('old host, scope mismatch, malformed timestamp and malformed map do not imply capabilities', async () => {
    setLanguage('zh-CN')
    for (const bad of [
      { ...profile, modelCapabilities: undefined },
      { ...profile, baseUrl: 'https://api.kimi.com/coding/v1' },
      { ...profile, baseUrl: 'http://127.0.0.1:18081/v1' },
      { ...profile, protocol: 'responses' },
      { ...profile, modelsReadAt: undefined },
      { ...profile, modelCapabilities: { 'fictional-model': { supportsImageInput: 'false' } } },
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
  const gemini = {
    ...profile,
    protocol: 'gemini',
    preset: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    modelCapabilities: {
      'fictional-model': {
        inputTokenLimit: 64000,
        outputTokenLimit: 2048,
        supportsThinking: false,
        generationMethods: ['countTokens', 'generateContent'],
      },
      'other-model': { outputTokenLimit: 1024 },
    },
  }
  const geminiFresh = {
    ...gemini,
    revision: 2,
    modelsReadAt: fresh.modelsReadAt,
    modelCapabilities: {
      'fictional-model': {
        inputTokenLimit: 128000,
        supportsThinking: true,
        generationMethods: ['generateContent'],
      },
    },
  }
  for (const [lang, input, output, thinking, methods, negative, separate] of [
    [
      'zh-CN',
      '声明输入上限',
      '声明输出上限',
      '思考能力',
      '声明方法',
      '声明不支持',
      '不代表本应用支持这些方法',
    ],
    [
      'en-US',
      'Declared input limit',
      'Declared output limit',
      'Thinking capability',
      'Declared methods',
      'Declared unsupported',
      'not methods supported by this app',
    ],
    [
      'ja-JP',
      '宣言された入力上限',
      '宣言された出力上限',
      '思考能力',
      '宣言されたメソッド',
      '非対応との宣言',
      '本アプリの対応メソッドを示すものではありません',
    ],
  ]) {
    test('Gemini shows separate declared input/output limits, thinking and methods: ' + lang, async () => {
      setLanguage(lang)
      const root = createRoot(document.querySelector('#root'))
      try {
        await render(root, bridge(gemini))
        assert(summary(), 'Gemini declaration panel missing')
        const text = summary().textContent
        for (const value of [
          input,
          output,
          thinking,
          methods,
          negative,
          separate,
          '64000',
          '2048',
          'countTokens',
          'generateContent',
          gemini.modelsReadAt,
        ])
          assert(text.includes(value), value)
        assert(!text.includes('context limit'))
        await change(document.querySelector('.cn-model input'), 'other-model')
        assert(summary().textContent.includes(output))
        assert(summary().textContent.includes('1024'))
        assert(!summary().textContent.includes(input))
        assert(!summary().textContent.includes(thinking))
        assert(!summary().textContent.includes(methods))
        await change(document.querySelector('.cn-model input'), 'unknown-model')
        assert.equal(summary(), null)
      } finally {
        await act(async () => root.unmount())
      }
    })
  }

  test('Gemini exact copied methods readback succeeds; mismatched or late retains prior declarations', async () => {
    setLanguage('zh-CN')
    for (const mode of ['exact', 'mismatch', 'late', 'clear', 'failure']) {
      let observed = gemini,
        finish,
        read = false
      const initial = bridge(gemini)
      const result = mode === 'clear' ? { ...geminiFresh, modelCapabilities: undefined } : geminiFresh
      const execute = async (op, p) => {
        if (op === 'connection.list' && read)
          return { profiles: [structuredClone(observed)], presets: [], secureSupported: false }
        if (op !== 'connection.models') return initial(op, p)
        assert.deepEqual(p, { id: gemini.id, revision: gemini.revision, confirm: true })
        if (mode === 'failure') throw Error('synthetic failure')
        read = true
        observed =
          mode === 'mismatch' ? { ...geminiFresh, modelCapabilities: gemini.modelCapabilities } : result
        if (mode === 'late')
          return new Promise((resolve) => {
            finish = () => resolve(structuredClone(result))
          })
        return structuredClone(result)
      }
      const root = createRoot(document.querySelector('#root'))
      try {
        await render(root, execute)
        assert(summary()?.textContent.includes('64000'))
        await click(button('读取模型'))
        await click(button('确认读取', document.querySelector('dialog.cn-notice[open]')))
        if (mode === 'late') {
          assert(finish)
          await render(root, bridge({ ...gemini, id: 'another-profile', modelCapabilities: undefined }))
          await act(async () => {
            finish()
            await tick()
          })
          assert.equal(summary(), null)
        } else if (mode === 'exact') {
          assert(summary()?.textContent.includes('128000'))
          assert(summary()?.textContent.includes(geminiFresh.modelsReadAt))
          assert(!summary()?.textContent.includes('countTokens'))
        } else if (mode === 'clear') {
          assert.equal(summary(), null)
        } else {
          assert(summary()?.textContent.includes('64000'))
          assert(summary()?.textContent.includes(gemini.modelsReadAt))
        }
      } finally {
        await act(async () => root.unmount())
      }
    }
  })

  test('Gemini declarations are not shown for unsupported scopes or invalid fields', async () => {
    setLanguage('zh-CN')
    for (const bad of [
      { ...gemini, baseUrl: 'https://generativelanguage.googleapis.com/v1' },
      { ...gemini, baseUrl: 'http://127.0.0.1:18081/v1' },
      { ...gemini, protocol: 'chat' },
      { ...gemini, modelsReadAt: undefined },
      { ...gemini, modelCapabilities: { 'fictional-model': { contextWindow: 64000 } } },
      { ...gemini, modelCapabilities: { 'fictional-model': { generationMethods: ['embedContent'] } } },
      { ...gemini, modelCapabilities: undefined },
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
  const anthropic = {
    ...profile,
    protocol: 'anthropic',
    preset: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    modelLifecycle: {
      'fictional-model': 'deprecated',
      'other-model': 'active',
      'unknown-model': 'unknown',
      'retired-model': 'retired',
    },
    modelCapabilities: {
      'fictional-model': {
        inputTokenLimit: 64000,
        maxOutputTokensParameter: 2048,
        supportsImageInput: false,
        supportsPdfInput: true,
        supportsThinking: false,
        supportsStructuredOutputs: true,
      },
      'other-model': { supportsPdfInput: false },
    },
  }
  const anthropicFresh = {
    ...anthropic,
    revision: 2,
    modelsReadAt: fresh.modelsReadAt,
    modelCapabilities: {
      'fictional-model': { inputTokenLimit: 128000, supportsThinking: true },
    },
  }
  const allRetired = {
    ...anthropicFresh,
    models: [],
    modelLifecycle: {
      'fictional-model': 'retired',
      'other-model': 'retired',
      'unknown-model': 'retired',
      'retired-model': 'retired',
    },
    modelCapabilities: undefined,
  }
  for (const [lang, input, parameter, pdf, structured, thinking, negative, positive] of [
    [
      'zh-CN',
      '声明输入上限',
      '声明 max_tokens 参数上限',
      'PDF 输入',
      '结构化输出',
      '思考能力',
      '声明不支持',
      '声明支持',
    ],
    [
      'en-US',
      'Declared input limit',
      'Declared max_tokens parameter limit',
      'PDF input',
      'Structured outputs',
      'Thinking capability',
      'Declared unsupported',
      'Declared supported',
    ],
    [
      'ja-JP',
      '宣言された入力上限',
      '宣言された max_tokens パラメータ上限',
      'PDF 入力',
      '構造化出力',
      '思考能力',
      '非対応との宣言',
      '対応との宣言',
    ],
  ]) {
    test(
      'Anthropic input and request parameter limits remain distinct, explicit capability flags: ' + lang,
      async () => {
        setLanguage(lang)
        const root = createRoot(document.querySelector('#root'))
        try {
          await render(root, bridge(anthropic))
          assert(summary(), 'Anthropic declaration panel missing')
          const text = summary().textContent
          for (const value of [
            input,
            parameter,
            pdf,
            structured,
            thinking,
            negative,
            positive,
            '64000',
            '2048',
            anthropic.modelsReadAt,
          ])
            assert(text.includes(value), value)
          assert(!text.includes('Declared output limit'))
          await change(document.querySelector('.cn-model input'), 'other-model')
          assert(summary().textContent.includes(pdf))
          assert(summary().textContent.includes(negative))
          assert(!summary().textContent.includes(thinking))
          assert(!summary().textContent.includes(parameter))
          await change(document.querySelector('.cn-model input'), 'unknown-model')
          assert.equal(summary(), null)
          await change(document.querySelector('.cn-model input'), 'retired-model')
          assert.equal(summary(), null)
        } finally {
          await act(async () => root.unmount())
        }
      },
    )
  }

  test('Anthropic exact current refresh, mismatch failure, late view and complete retired catalog', async () => {
    setLanguage('zh-CN')
    for (const mode of ['exact', 'mismatch', 'failure', 'late', 'retired', 'clear']) {
      let observed = anthropic,
        finish,
        read = false
      const result =
        mode === 'retired'
          ? allRetired
          : mode === 'clear'
            ? { ...anthropicFresh, modelCapabilities: undefined }
            : anthropicFresh
      const initial = bridge(anthropic)
      const execute = async (op, p) => {
        if (op === 'connection.list' && read)
          return { profiles: [structuredClone(observed)], presets: [], secureSupported: false }
        if (op !== 'connection.models') return initial(op, p)
        assert.deepEqual(p, { id: anthropic.id, revision: anthropic.revision, confirm: true })
        if (mode === 'failure') throw Error('synthetic failure')
        read = true
        observed =
          mode === 'mismatch' ? { ...anthropicFresh, modelCapabilities: anthropic.modelCapabilities } : result
        if (mode === 'late')
          return new Promise((resolve) => {
            finish = () => resolve(structuredClone(result))
          })
        return structuredClone(result)
      }
      const root = createRoot(document.querySelector('#root'))
      try {
        await render(root, execute)
        assert(summary()?.textContent.includes('64000'))
        await click(button('读取模型'))
        await click(button('确认读取', document.querySelector('dialog.cn-notice[open]')))
        if (mode === 'late') {
          assert(finish)
          await render(root, bridge({ ...anthropic, id: 'another-profile', modelCapabilities: undefined }))
          await act(async () => {
            finish()
            await tick()
          })
          assert.equal(summary(), null)
        } else if (mode === 'exact') {
          assert(summary()?.textContent.includes('128000'))
          assert(summary()?.textContent.includes(anthropicFresh.modelsReadAt))
          assert(!summary()?.textContent.includes('2048'))
        } else if (mode === 'clear' || mode === 'retired') {
          assert.equal(summary(), null)
          if (mode === 'retired') assert(document.body.textContent.includes('目录已刷新，但没有可选择的模型'))
        } else {
          assert(summary()?.textContent.includes('64000'))
          assert(summary()?.textContent.includes(anthropic.modelsReadAt))
        }
      } finally {
        await act(async () => root.unmount())
      }
    }
  })

  test('all-retired historical directory is distinct from an old successful trial', async () => {
    setLanguage('zh-CN')
    const root = createRoot(document.querySelector('#root'))
    try {
      await render(
        root,
        bridge({
          ...allRetired,
          status: 'verified',
          verifiedAt: '2026-12-30T00:00:00Z',
          servedModel: 'fictional-model',
        }),
      )
      assert.equal(document.querySelector('.cn-badge')?.textContent, '目录无可选模型')
      assert(!document.querySelector('.cn-badge')?.classList.contains('cn-verified'))
      assert(document.querySelector('.cn-warning')?.textContent.includes('原保存型号已退役'))
      assert.equal(document.querySelector('.cn-model input')?.value, 'fictional-model')
      assert.equal(summary(), null)
    } finally {
      await act(async () => root.unmount())
    }
  })
  test('Anthropic declarations require exact selectable lifecycle evidence and correct scope', async () => {
    setLanguage('zh-CN')
    for (const bad of [
      { ...anthropic, baseUrl: 'https://api.anthropic.com/v2' },
      { ...anthropic, baseUrl: 'http://127.0.0.1:18081/v1' },
      { ...anthropic, protocol: 'chat' },
      { ...anthropic, modelsReadAt: undefined },
      { ...anthropic, modelLifecycle: undefined },
      { ...anthropic, modelLifecycle: { ...anthropic.modelLifecycle, 'fictional-model': 'retired' } },
      { ...anthropic, modelCapabilities: { 'fictional-model': { outputTokenLimit: 1024 } } },
      { ...anthropic, modelCapabilities: undefined },
      { ...allRetired, modelCapabilities: { 'fictional-model': { supportsThinking: true } } },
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
