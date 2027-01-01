import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const address = process.env.CASE_FILING_TEST_URL
const playwright = process.env.CASE_FILING_PLAYWRIGHT_ENTRY
if (!address || !playwright) throw Error('Set CASE_FILING_TEST_URL and CASE_FILING_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw Error('loopback preview only')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.CASE_FILING_CHROMIUM || undefined,
  headless: true,
  args: ['--no-sandbox'],
})
const baseline = process.argv.includes('--baseline')
try {
  const p = await browser.newPage({ viewport: { width: 1000, height: 675 } })
  const calls = [],
    unexpected = [],
    network = [],
    errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.route('**/*', (r) => {
    let q = r.request()
    if (!q.url().startsWith(url) || ['xhr', 'fetch'].includes(q.resourceType())) {
      network.push(q.url())
      return r.abort()
    }
    return r.continue()
  })
  const available = ['home', 'today', 'cases', 'projects', 'files', 'calendar', 'agents', 'legal-tools']
  const roles = ['manager', 'research', 'writer'].map((roleId) => ({
    roleId,
    name: 'fixture-' + roleId,
    instruction: 'fictional',
    revision: 2,
  }))
  const presets = [
    { id: 'alpha', name: 'Fictional Alpha', baseUrl: 'https://alpha.invalid/v1', protocol: 'chat', hint: '' },
    {
      id: 'beta',
      name: 'Fictional Beta',
      baseUrl: 'https://beta.invalid/v1',
      protocol: 'anthropic',
      hint: '',
    },
  ]
  const saved = {
    id: 'fixture-saved',
    revision: 1,
    kind: 'api',
    name: 'Saved fictional profile',
    preset: 'alpha',
    baseUrl: 'https://alpha.invalid/v1',
    protocol: 'chat',
    keyMode: 'session',
    hasKey: true,
    keyState: 'session',
    model: 'saved-model',
    models: ['saved-model'],
    status: 'saved',
  }
  let event = 0,
    personalWorkspace = 'personal'
  await p.exposeFunction('__bridge', async (cmd, args) => {
    // Reject key-bearing operations even in the fictional harness.
    if (args?.params && Object.hasOwn(args.params, 'key')) throw Error('unexpected secret-bearing operation')
    calls.push({ cmd, op: args?.op, params: args?.params })
    if (cmd === 'plugin:dialog|open')
      return ['/fictional/readable.pdf', '/fictional/only-intake.png', '/fictional/rejected.txt']
    if (cmd === 'launch_mode') return false
    if (cmd === 'plugin:event|listen') return ++event
    if (cmd === 'plugin:event|unlisten' || cmd === 'editor_dirty') return null
    if (cmd === 'dispatch')
      switch (args.op) {
        case 'app.snapshot':
          return {
            demo: args.demo,
            workspace: args.demo ? '/fictional/demo' : '/fictional/' + personalWorkspace,
            matters: [],
            events: [],
            version: '0.8.1',
            attention: [],
            agentInbox: [],
            sidebar: { revision: 1, available, hidden: [], showRecent: false },
          }
        case 'settings.session.get':
          return { revision: 1, tabs: [], active: null }
        case 'settings.session.update':
          return { ...args.params, revision: args.params.revision + 1 }
        case 'settings.portfolio.get':
          return { revision: 0, views: [], defaultId: null }
        case 'file.intake':
          return {
            items: [
              { source: '/fictional/readable.pdf', name: 'readable.pdf', size: 123, version: 'fictional-1' },
              {
                source: '/fictional/only-intake.png',
                name: 'only-intake.png',
                size: 456,
                version: 'fictional-2',
              },
            ],
            rejected: [{ name: 'rejected.txt', reason: 'fictional rejection' }],
          }
        case 'connection.list':
          return { profiles: [saved], presets, secureSupported: true }
        case 'connection.discover':
          return { items: [] }
        case 'connection.inspect': {
          const u = new URL(args.params.baseUrl)
          return {
            baseUrl: args.params.baseUrl,
            protocol: args.params.protocol === 'auto' ? 'chat' : args.params.protocol,
            host: u.hostname,
            local: false,
          }
        }
        case 'connection.routes':
          return { revision: 1, routes: [] }
        case 'reminders.sync':
          return { enabled: false, problem: false, message: '', scheduled: 0, pending: 0, events: {} }
        case 'agent.roles':
          return { roles }
      }
    unexpected.push({ cmd, op: args?.op })
    throw Error('unexpected ' + cmd + ': ' + args?.op)
  })
  await p.addInitScript(() => {
    if (!localStorage.getItem('suitagent.language.v1')) localStorage.setItem('suitagent.language.v1', 'zh-CN')
    localStorage.setItem('suitagent.agent-guide.v1.personal', JSON.stringify({ step: 0, status: 'skipped' }))
    let n = 0
    window.__TAURI_INTERNALS__ = {
      invoke: (cmd, args = {}) => window.__bridge(cmd, args),
      transformCallback: () => ++n,
      unregisterCallback: () => {},
      convertFileSrc: () => {
        throw Error('unexpected asset access')
      },
    }
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
  })
  await p.goto(url)
  const messages = {
    'zh-CN': [
      '选择案件',
      '新案建档',
      '建档并交办',
      '办理方式',
      '向 SuitAgent 交办',
      '取消建档',
      '添加材料',
      '发送交办',
      '选择岗位',
      'PDF 读取页码',
    ],
    'en-US': [
      'Select case',
      'Create case',
      'Create and assign',
      'Method',
      'Assign work to SuitAgent',
      'Cancel case creation',
      'Add materials',
      'Send assignment',
      'Select role',
      'PDF page to read',
    ],
    'ja-JP': [
      '案件を選択',
      '新規案件を作成',
      '案件を作成して依頼',
      '処理方法',
      'SuitAgentに依頼',
      '案件作成をキャンセル',
      '資料を追加',
      '依頼を送信',
      '役割を選択',
      '読み取るPDFのページ',
    ],
  }
  const copy = {
    'zh-CN': [
      '未选择材料',
      '尝试运行内置工具',
      '登记成功的任务进入队列，不自动执行',
      '任务页',
      '逐项预览',
      '已添加 2 份材料',
      '收件不等于整理结果',
      '全部未收件则不交办',
      '管理岗仍会尝试登记',
      '材料尚未入卷',
    ],
    'en-US': [
      'No files selected',
      'built-in tools',
      'queued, not run automatically',
      'task page',
      'separate preview',
      '2 files added',
      'Receipt is not an organized result',
      'If none are received, no task is assigned',
      'manager role still tries',
      'Materials have not been filed',
    ],
    'ja-JP': [
      '資料は未選択',
      '内蔵ツール',
      'キューに入り、自動実行されません',
      'タスク画面',
      '各項目のプレビュー',
      '2 件の資料を追加済み',
      '受付は整理結果ではありません',
      '受付が全件失敗した場合は依頼しません',
      '管理役は資料本文を添えないタスクの登録を試みます',
      '資料はまだ案件に保存されていません',
    ],
  }
  for (const language of Object.keys(messages)) {
    await p.evaluate((language) => localStorage.setItem('suitagent.language.v1', language), language)
    await p.reload()
    const [choose, create, assign, method, composer, cancel, attach, send, role, pdf] = messages[language]
    const [none, run, queue, model, external, files, receipt, noneReceived, manager, notFiled] =
      copy[language]
    const home = p.locator('.ah-compose:visible')
    await home.getByRole('button', { name: choose, exact: true }).click()
    await home.getByRole('button', { name: create, exact: true }).click()
    const action = home.locator('.ah-send')
    if (baseline) {
      assert.notEqual(await action.textContent(), assign)
      assert.equal(await action.getAttribute('aria-describedby'), null)
      console.log('baseline RED: missing creation guidance and visible/accessibility action mismatch')
      break
    }
    assert.equal((await action.textContent()).trim(), assign)
    assert.equal(await action.getAttribute('aria-label'), assign)
    const description = await action.getAttribute('aria-describedby')
    assert.ok(description)
    const hint = home.locator('[id=' + JSON.stringify(description) + ']')
    for (const [mode, expected] of [
      ['run', run],
      ['queue', queue],
      ['model', model],
      ['external:fixture-saved', external],
    ]) {
      await home.getByLabel(method, { exact: true }).selectOption(mode)
      const text = await hint.textContent()
      assert.ok(text.includes(none), language + ' no-file guidance')
      assert.ok(text.includes(expected), language + ' ' + mode + ': ' + text)
    }
    await home.getByLabel(composer, { exact: true }).fill('Fictional draft remains untouched')
    await home.getByRole('button', { name: attach, exact: true }).click()
    await home.getByText('readable.pdf', { exact: true }).waitFor()
    assert.ok((await hint.textContent()).includes(files))
    assert.ok((await hint.textContent()).includes(receipt))
    assert.ok((await hint.textContent()).includes(noneReceived))
    assert.ok((await home.textContent()).includes('fictional rejection'))
    await home.getByLabel(pdf, { exact: true }).fill('2')
    await home.getByLabel(role, { exact: true }).selectOption('manager')
    assert.ok((await hint.textContent()).includes(manager))
    await home.getByLabel(role, { exact: true }).selectOption('research')
    assert.ok(!(await hint.textContent()).includes(manager))
    const footnotes = await home.locator('.ah-footnote').allTextContents()
    assert.equal(footnotes.filter((text) => text.includes('00 收件')).length, 1, language + ' receipt copy')
    assert.ok((await hint.textContent()).includes('00 收件'))
    await action.scrollIntoViewIfNeeded()
    const reachable = await action.evaluate((e) => {
      const r = e.getBoundingClientRect()
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
    })
    assert.ok(reachable, language + ' action reachable at minimum window')
    await action.focus()
    assert.ok(await action.evaluate((e) => document.activeElement === e))
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('DOM.enable')
    await cdp.send('Accessibility.enable')
    const { root } = await cdp.send('DOM.getDocument')
    const { nodeId } = await cdp.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: '.ah-compose .ah-send',
    })
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false })
    const button = nodes.find((node) => node.role?.value === 'button')
    assert.equal(button.name.value, assign)
    assert.ok(button.description?.value.includes('00 收件'))
    assert.ok(button.description?.value.includes(noneReceived))
    await cdp.detach()

    await home.locator('button[title=' + JSON.stringify(cancel) + ']').click()
    assert.equal(await hint.count(), 0)
    assert.equal(await action.getAttribute('aria-describedby'), null)
    assert.equal(await action.getAttribute('aria-label'), send)
    assert.equal(
      await home.getByLabel(composer, { exact: true }).inputValue(),
      'Fictional draft remains untouched',
    )
    assert.equal(await home.getByText('readable.pdf', { exact: true }).count(), 1)
    assert.equal(await home.getByLabel(pdf, { exact: true }).inputValue(), '2')
    assert.ok((await home.locator('.ah-footnote').allTextContents()).some((text) => text.includes(notFiled)))
    console.log(
      language +
        ' creation / four modes / partial rejection / actual accessible description / cancel retained draft PASS',
    )
  }
  assert.deepEqual(
    calls.filter((x) =>
      [
        'matter.create',
        'file.import',
        'agent.assign',
        'agent.run',
        'connection.preview',
        'connection.generate',
      ].includes(x.op),
    ),
    [],
  )
  assert.deepEqual(unexpected, [])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  console.log('No business write, model preview, external send or unexpected request')
} finally {
  await browser.close()
}
