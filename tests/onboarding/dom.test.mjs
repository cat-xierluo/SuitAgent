import assert from 'node:assert/strict'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const { ONBOARDING_DOM_BUNDLE, LINKEDOM_ENTRY } = process.env
if (!ONBOARDING_DOM_BUNDLE || !LINKEDOM_ENTRY) {
  test('Agent guide needs isolated offline DOM fixture', { skip: true }, () => {})
} else {
  const { parseHTML } = await import(pathToFileURL(LINKEDOM_ENTRY).href)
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
  const persisted = new Map()
  window.localStorage = globalThis.localStorage = {
    getItem: (key) => persisted.get(key) ?? null,
    setItem: (key, value) => persisted.set(key, value),
  }
  globalThis.requestAnimationFrame = () => 0
  globalThis.cancelAnimationFrame = () => {}
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  globalThis.fetch = () => {
    throw Error('Network forbidden')
  }
  const { createElement: h, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Desktop, setLanguage } = await import(pathToFileURL(ONBOARDING_DOM_BUNDLE).href)

  test('真实 Desktop React DOM：首次、预览、复核、重开和模式隔离，无业务动作', async () => {
    const calls = []
    const reject = (name) => () => calls.push(name)
    const container = document.querySelector('#root')
    let root = createRoot(container)
    let demo = false,
      compact = false,
      ready = true,
      arranging = false
    const render = async () => {
      await act(async () =>
        root.render(
          h(
            Desktop,
            {
              data: {
                demo,
                workspace: ready ? 'fictional' : '',
                matters: [],
                events: [],
                version: 'fixture',
              },
              actions: [],
              compact,
              arranging,
              close: reject('close'),
              onOpen: reject('open'),
              onFiles: reject('files'),
              onTasks: reject('tasks'),
              onCases: reject('cases'),
              onAttention: reject('attention'),
              onToday: reject('today'),
              onCalendar: reject('calendar'),
              onProject: reject('project'),
              onLibrary: reject('library'),
              onConnect: reject('connect'),
              onDemo: reject('demo'),
              create: reject('create'),
            },
            h('div', { id: 'ordinary-composer' }, 'Synthetic composer'),
          ),
        ),
      )
    }
    const remount = async () => {
      await act(async () => root.unmount())
      root = createRoot(container)
      await render()
    }
    const heading = (text) => assert.equal(container.querySelector('.og-card h2')?.textContent, text)
    const button = (text) =>
      [...container.querySelectorAll('.og-card button,.og-closed button')].find(
        (v) => v.textContent.trim() === text,
      )
    const click = async (text) => {
      const node = button(text)
      assert.ok(node, text)
      assert.ok(!node.hasAttribute('disabled'), text)
      await act(async () => node.dispatchEvent(new window.Event('click', { bubbles: true })))
    }
    const exists = (text) => assert.ok(button(text), text)
    try {
      await render()
      heading('你好，我是你的法律工作助理')
      assert.ok(button('上一步引导').hasAttribute('disabled'))
      assert.ok(container.querySelector('#ordinary-composer'))
      await click('开始了解')
      heading('你决定我能做什么')
      await click('上一步引导')
      heading('你好，我是你的法律工作助理')
      await click('开始了解')
      await click('继续引导')
      heading('选择适合你的执行方式')
      await click('已安装的本机助理')
      assert.equal(button('已安装的本机助理').getAttribute('aria-pressed'), 'true')
      await click('外接模型服务')
      assert.match(container.querySelector('.og-note').textContent, /自行选择服务和模型/)
      compact = true
      await render()
      assert.equal(container.querySelector('.og-card'), null)
      assert.ok(container.querySelector('#ordinary-composer'))
      compact = false
      await render()
      heading('选择适合你的执行方式')
      ready = false
      await render()
      assert.equal(container.querySelector('.og-card'), null)
      ready = true
      await render()
      heading('选择适合你的执行方式')
      await click('稍后体验')
      exists('继续 Agent 引导')
      await remount()
      exists('继续 Agent 引导')
      await click('继续 Agent 引导')
      heading('选择适合你的执行方式')
      await click('继续引导')
      heading('先预览，再确认')
      assert.match(container.querySelector('.og-example').textContent, /不会发送/)
      assert.doesNotMatch(container.querySelector('.og-card').textContent, /练习结果/)
      await click('确认模拟交办')
      heading('成果交给你复核')
      assert.match(container.querySelector('.og-example').textContent, /待复核/)
      assert.match(container.querySelector('.og-card').textContent, /没有写入案卷、创建任务或运行模型/)
      await click('上一步引导')
      heading('先预览，再确认')
      await click('确认模拟交办')
      await click('完成练习并返回工作台')
      exists('重看 Agent 引导')
      await remount()
      exists('重看 Agent 引导')
      demo = true
      await render()
      heading('你好，我是你的法律工作助理')
      await click('稍后体验')
      exists('继续 Agent 引导')
      demo = false
      await render()
      exists('重看 Agent 引导')
      assert.deepEqual(JSON.parse(persisted.get('suitagent.agent-guide.v1.personal')), {
        step: 4,
        status: 'complete',
      })
      assert.deepEqual(JSON.parse(persisted.get('suitagent.agent-guide.v1.demo')), {
        step: 0,
        status: 'skipped',
      })
      await click('重看 Agent 引导')
      heading('你好，我是你的法律工作助理')
      setLanguage('en-US')
      await render()
      heading('Hello, I’m your legal work assistant')
      await click('Get started')
      heading('You decide what I can do')
      setLanguage('ja-JP')
      await render()
      heading('できることはあなたが決めます')
      await click('ガイドを続ける')
      heading('自分に合った実行方法を選ぶ')
      await click('ガイドを続ける')
      heading('確認する前にプレビュー')
      await click('模擬依頼を確認')
      assert.match(
        container.querySelector('.og-card').textContent,
        /実際のモデルが生成した結果ではありません/,
      )
      await click('練習を終えて作業台に戻る')
      exists('Agent ガイドをもう一度見る')
      assert.deepEqual(calls, [])
    } finally {
      setLanguage('zh-CN')
      await act(async () => root.unmount())
    }
  })
}
