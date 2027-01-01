import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const baseline = process.argv.includes('--baseline')
const address = process.env.ADOPTION_SOURCE_TEST_URL
const playwright = process.env.ADOPTION_SOURCE_PLAYWRIGHT_ENTRY
if (!address || !playwright)
  throw new Error('Set ADOPTION_SOURCE_TEST_URL and ADOPTION_SOURCE_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw new Error('Use only the isolated loopback production preview')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.ADOPTION_SOURCE_CHROMIUM || undefined,
  headless: true,
  args: ['--no-sandbox'],
})
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const calls = [],
    errors = [],
    network = [],
    unexpected = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.route('**/*', (r) => {
    const q = r.request()
    if (!q.url().startsWith(url) || ['xhr', 'fetch'].includes(q.resourceType())) {
      network.push(q.url())
      return r.abort()
    }
    return r.continue()
  })
  const roles = ['manager', 'research', 'writer'].map((roleId) => ({
    roleId,
    name: 'fixture-' + roleId,
    instruction: 'fictional',
    revision: 2,
  }))
  const branch = {
    id: 'branch-a',
    name: '虚构程序',
    stage: '审理',
    blocker: '',
    next: '核对',
    owner: '本人',
    reviewAt: '',
    due: '',
    done: false,
  }
  const matter = {
    id: 'fixture-case',
    name: '虚构案',
    client: '虚构',
    kind: '诉讼',
    status: 'active',
    accepted: true,
    engagement: { contract: '', payment: '', firm: '' },
    path: '/fictional/case',
    revision: 1,
    writable: true,
    updatedAt: '2027-01-02T00:00:00',
    branches: [branch],
    records: [],
    events: [],
  }
  const task = {
    taskId: 'fixture-task',
    id: matter.id,
    branchId: branch.id,
    roleId: 'research',
    roleName: 'fixture-research',
    prompt: 'SYNTHETIC-TASK',
    status: 'review',
    revision: 1,
    matterRevision: 1,
    createdAt: '2027-01-02T00:00:00',
    updatedAt: '2027-01-02T00:00:00',
    output: 'SYNTHETIC-OUTPUT',
    sources: [
      {
        path: '00 收件/fictional-source.pdf',
        page: 7,
        version: 'sha256:' + 'a'.repeat(64),
        quote: 'Fictional first line\n<b>literal excerpt</b>',
      },
      { path: '00 收件/fictional-missing.txt' },
    ],
    engine: 'local',
    feedback: '',
    requestId: 'fictional-request',
  }
  const emptyTask = { ...task, taskId: 'fixture-empty', prompt: 'SYNTHETIC-NO-SOURCES', sources: [] }
  const available = ['home', 'today', 'cases', 'projects', 'files', 'calendar', 'agents', 'legal-tools']
  let event = 0
  await p.exposeFunction('__bridge', async (cmd, args) => {
    calls.push({ cmd, args })
    if (cmd === 'launch_mode') return false
    if (cmd === 'plugin:event|listen') return ++event
    if (cmd === 'plugin:event|unlisten' || cmd === 'editor_dirty') return null
    if (cmd === 'dispatch')
      switch (args.op) {
        case 'app.snapshot':
          return {
            demo: args.demo,
            workspace: '/fictional/personal',
            matters: [matter],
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
        case 'connection.list':
          return { profiles: [], presets: [], secureSupported: false }
        case 'reminders.sync':
          return { enabled: false, problem: false, message: '', scheduled: 0, pending: 0, events: {} }
        case 'agent.roles':
          return { roles }
        case 'agent.list':
          return { roles, tasks: [task, emptyTask] }
        case 'connection.routes':
          return { revision: 1, routes: [] }
      }
    unexpected.push({ cmd, args })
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
  const copy = {
    'zh-CN': [
      '助理任务',
      '确认采用',
      '确认写入原案工作记录？',
      '确认写入',
      '返回',
      '物理第 7 页',
      '未提供物理页码',
      '记录的来源版本',
      '未提供来源版本',
      '未提供来源摘录',
      '并非当前原文',
      '任务记录未提供来源快照',
    ],
    'en-US': [
      'Assistant tasks',
      'Confirm adoption',
      'Write to the case work record?',
      'Confirm write',
      'Back',
      'Physical page 7',
      'Physical page not provided',
      'Recorded source version',
      'Source version not provided',
      'Source excerpt not provided',
      'not the current originals',
      'No source snapshot recorded with the task',
    ],
    'ja-JP': [
      '依頼タスク',
      '採用を確認',
      '案件の作業記録に書き込みますか？',
      '書き込みを確認',
      '戻る',
      '物理ページ 7',
      '物理ページ番号は提供されていません',
      '記録された出典の版',
      '出典の版は提供されていません',
      '出典の抜粋は提供されていません',
      '現在の原文ではありません',
      'タスクには出典のスナップショットが記録されていません',
    ],
  }
  await p.goto(url)
  for (const [
    language,
    [
      nav,
      adopt,
      title,
      confirm,
      back,
      page,
      missingPage,
      version,
      missingVersion,
      missingQuote,
      caveat,
      none,
    ],
  ] of Object.entries(copy)) {
    await p.evaluate((lang) => localStorage.setItem('suitagent.language.v1', lang), language)
    await p.reload()
    await p.locator('.sa-side').getByRole('button', { name: nav, exact: true }).click()
    await p.locator('.ag-task').filter({ hasText: 'SYNTHETIC-TASK' }).click()
    const btn = p.getByRole('button', { name: adopt, exact: true })
    await btn.click()
    const sheet = p.getByRole('dialog', { name: title, exact: true })
    await sheet.waitFor()
    const text = await sheet.textContent()
    if (baseline) {
      assert.ok(text.includes('00 收件/fictional-source.pdf'))
      assert.ok(!text.includes(task.sources[0].version))
      assert.ok(!text.includes(task.sources[0].quote))
      console.log('baseline RED: confirmation contains path/page, lacks recorded version/quote')
      break
    }
    for (const expected of [
      task.sources[0].path,
      task.sources[0].version,
      page,
      missingPage,
      version,
      missingVersion,
      missingQuote,
      caveat,
    ])
      assert.ok(text.includes(expected), language + ' missing ' + expected)
    const quote = sheet.locator('.dm-context blockquote').first()
    assert.equal(await quote.textContent(), task.sources[0].quote)
    assert.equal(await quote.locator('b').count(), 0)
    assert.equal(await quote.getAttribute('tabindex'), '0')
    assert.equal(await sheet.locator('.dm-context blockquote').count(), 2)
    const button = sheet.getByRole('button', { name: confirm, exact: true })
    assert.ok(await button.isEnabled())
    await p.setViewportSize({ width: 1000, height: 675 })
    await button.scrollIntoViewIfNeeded()
    const geometry = await button.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
    })
    assert.ok(geometry, language + ' confirm remains reachable')
    await sheet.getByRole('button', { name: back, exact: true }).click()
    assert.equal(await sheet.count(), 0)
    await p.locator('.ag-task').filter({ hasText: 'SYNTHETIC-NO-SOURCES' }).click()
    await btn.click()
    await sheet.waitFor()
    assert.ok((await sheet.textContent()).includes(none))
    assert.equal(await sheet.locator('.dm-context blockquote').count(), 0)
    // Missing snapshots are not a new authority or eligibility rule.
    assert.ok(await sheet.getByRole('button', { name: confirm, exact: true }).isEnabled())
    await p.keyboard.press('Escape')
    assert.equal(await sheet.count(), 0)
    await p.setViewportSize({ width: 1280, height: 900 })
    console.log(
      language +
        ' stored source fields, absent data, raw quote, zero sources, reachable and cancel/Escape PASS',
    )
  }
  assert.deepEqual(unexpected, [])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  assert.deepEqual(
    calls.filter(
      (x) =>
        x.cmd === 'dispatch' &&
        [
          'agent.accept',
          'agent.run',
          'agent.assign',
          'file.import',
          'connection.generate',
          'connection.preview',
        ].includes(x.args.op),
    ),
    [],
  )
  console.log('No adoption, case/source read/write or provider operation')
} finally {
  await browser.close()
}
