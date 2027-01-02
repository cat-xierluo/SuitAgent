import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const url = new URL(process.env.CASE_CONTACTS_TEST_URL || 'http://127.0.0.1:14529/').href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw Error('Use a local isolated production preview')
const { chromium } = await import(pathToFileURL(process.env.CASE_CONTACTS_PLAYWRIGHT_ENTRY).href)
const browser = await chromium.launch({
  executablePath: process.env.CASE_CONTACTS_CHROMIUM,
  headless: true,
  args: ['--no-sandbox'],
})
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 920 } })
  const errors = [],
    unexpected = [],
    ordinary = [],
    calls = [],
    network = []
  page.on('pageerror', () => errors.push('page error'))
  await page.route('**/*', (route) => {
    const req = route.request()
    if (!req.url().startsWith(url) || ['xhr', 'fetch'].includes(req.resourceType())) {
      network.push('unexpected request')
      return route.abort()
    }
    return route.continue()
  })
  const branch = (id, name, done = false) => ({
    id,
    name,
    done,
    stage: '审理',
    blocker: '',
    next: '',
    owner: '本人',
    reviewAt: '',
    due: '',
  })
  const matter = (id, name, branches) => ({
    id,
    name,
    branches,
    client: '虚构',
    kind: '诉讼',
    status: 'active',
    accepted: true,
    engagement: { contract: '', payment: '', firm: '' },
    path: '/fictional/' + id,
    revision: 1,
    writable: true,
    updatedAt: '2027-01-02T00:00:00',
    records: [],
    events: [],
  })
  const a = matter('case-a', '虚构案件甲', [
    branch('first', '首次执行'),
    branch('restored-a', '恢复执行（一）'),
    branch('restored-b', '恢复执行（二）'),
    branch('done', '已结束程序', true),
  ])
  const b = { ...matter('case-b', '虚构案件乙', [branch('first', '首次执行')]), status: 'archived' }
  const fields = (courtCaseNo = '', judgeName = '') => ({
    courtCaseNo,
    court: '',
    judgeName,
    judgePhone: '',
    clerkName: '',
    clerkPhone: '',
  })
  const marker = 'SYNTHETIC-PRIVATE-CONTACT'
  const profiles = new Map([
    ['restored-a', fields('旧格式（XXXX）虚执XXXX号-A', marker + '-A')],
    ['restored-b', fields('旧格式（XXXX）虚执XXXX号-B', marker + '-B')],
  ])
  let revision = 1,
    event = 0,
    saved,
    rejectReceipt = true,
    pendingGet,
    delayGet = false
  const scope = 'a'.repeat(64),
    matterToken = 'b'.repeat(64)
  const profile = (args) => ({
    id: args.id,
    branchId: args.branchId,
    revision,
    matterToken,
    editable: args.id !== b.id && args.branchId !== 'done',
    fields: profiles.get(args.branchId) || fields(),
  })
  await page.exposeFunction('__bridge', async (cmd, args) => {
    if (cmd === 'launch_mode') return false
    if (cmd === 'plugin:event|listen') return ++event
    if (cmd === 'plugin:event|unlisten' || cmd === 'editor_dirty') return null
    if (cmd === 'case_contacts') {
      assert.equal(args.demo, false)
      assert.equal(args.scope, scope)
      assert.equal(args.workspace, '/fictional/personal')
      const p = args.params
      calls.push({ action: args.action, id: p.id, branchId: p.branchId, requestId: p.requestId })
      assert.equal(p.matterPath, '/fictional/' + p.id)
      if (args.action === 'search')
        return [...profiles.entries()]
          .filter(([, f]) => f.courtCaseNo.includes(p.number))
          .map(([branchId, f]) => ({ id: p.id, branchId, name: '虚构程序', courtCaseNo: f.courtCaseNo }))
      if (args.action === 'get') {
        if (delayGet) {
          delayGet = false
          return new Promise((resolve) => {
            pendingGet = () => resolve(profile(p))
          })
        }
        return profile(p)
      }
      if (args.action === 'save') {
        if (saved) {
          assert.equal(p.requestId, saved.requestId)
          assert.deepEqual(p.fields, saved.fields)
          return profile(p)
        }
        assert.equal(p.revision, revision)
        assert.equal(p.matterToken, matterToken)
        saved = p
        profiles.set(p.branchId, p.fields)
        revision++
        if (rejectReceipt) {
          rejectReceipt = false
          throw Error('fictional lost receipt')
        }
        return profile(p)
      }
    }
    if (cmd === 'dispatch') {
      ordinary.push(JSON.stringify(args))
      switch (args.op) {
        case 'app.snapshot':
          return {
            demo: args.demo,
            workspace: '/fictional/personal',
            caseContactScope: scope,
            matters: [a, b],
            events: [],
            version: '0.8.1',
            attention: [],
            agentInbox: [],
            sidebar: {
              revision: 1,
              available: ['home', 'today', 'cases', 'projects', 'files', 'calendar', 'agents', 'legal-tools'],
              hidden: [],
              showRecent: true,
            },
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
          return { roles: [] }
        case 'agent.list':
          return { roles: [], tasks: [] }
        case 'connection.discover':
          return { items: [] }
        case 'connection.routes':
          return { revision: 1, routes: [] }
      }
    }
    unexpected.push(cmd + ': ' + (args?.op || ''))
    throw Error('unexpected fixture operation')
  })
  await page.addInitScript(() => {
    localStorage.setItem('suitagent.language.v1', 'zh-CN')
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
  await page.goto(url)
  const recent = page.locator('.sa-recent')
  const card = page.getByTestId('case-private-contacts')
  await recent.getByRole('button', { name: a.name }).click()
  await card.waitFor()
  const select = card.getByTestId('contact-branch')
  const load = card.getByRole('button', { name: '读取私人程序信息', exact: true })
  await select.selectOption('restored-a')
  assert.equal(calls.length, 0)
  await card.getByTestId('contact-search').fill('旧格式')
  await card.getByRole('button', { name: '查询私人案号' }).click()
  await card.getByRole('button', { name: /恢复执行（二）.*旧格式/ }).click()
  assert.equal(await select.inputValue(), 'restored-b')
  assert.deepEqual(
    calls.map((c) => c.action),
    ['search'],
  )
  await load.click()
  await card.getByTestId('contact-judgeName').waitFor()
  assert.equal(await card.getByTestId('contact-judgeName').inputValue(), marker + '-B')
  assert.equal(await card.getByRole('button', { name: /恢复执行（二）.*旧格式/ }).count(), 0)
  await card.getByRole('button', { name: '查询私人案号' }).click()
  await card.getByRole('button', { name: /恢复执行（二）.*旧格式/ }).waitFor()
  await card.getByTestId('contact-courtCaseNo').fill('新格式虚执XXXX号-B')
  assert.equal(await select.isDisabled(), true)
  await card.getByRole('button', { name: '保存私人程序信息', exact: true }).click()
  await card.getByRole('button', { name: '按原请求重试', exact: true }).waitFor()
  assert.equal(await card.getByRole('button', { name: /恢复执行（二）.*旧格式/ }).count(), 0)
  await card.getByRole('button', { name: '按原请求重试', exact: true }).click()
  await card.getByText('私人程序信息已保存。', { exact: true }).waitFor()
  assert.equal(calls.filter((c) => c.action === 'save').length, 2)
  assert.equal(profiles.get('restored-a').courtCaseNo, '旧格式（XXXX）虚执XXXX号-A')
  await card.getByRole('button', { name: '查询私人案号' }).click()
  await card.getByRole('button', { name: /恢复执行（一）.*旧格式/ }).waitFor()
  assert.equal(await card.getByRole('button', { name: /恢复执行（二）.*旧格式/ }).count(), 0)
  await card.getByTestId('contact-search').fill('新格式')
  await card.getByRole('button', { name: '查询私人案号' }).click()
  await card.getByRole('button', { name: /恢复执行（二）.*新格式/ }).waitFor()
  await select.selectOption('done')
  await load.click()
  await card.getByText('案卷或程序已结束，私人程序信息只读。').waitFor()
  assert.equal(await card.getByTestId('contact-judgeName').isDisabled(), true)
  await recent.getByRole('button', { name: b.name }).click()
  await select.selectOption('first')
  await load.click()
  await card.getByText('案卷或程序已结束，私人程序信息只读。').waitFor()
  assert.equal(await card.getByTestId('contact-judgeName').isDisabled(), true)
  await recent.getByRole('button', { name: a.name }).click()
  await select.selectOption('restored-a')
  delayGet = true
  await load.click()
  for (let i = 0; !pendingGet && i < 500; i++) await new Promise((r) => setTimeout(r, 10))
  assert.ok(pendingGet, 'delayed read was actually issued')
  await recent.getByRole('button', { name: b.name }).click()
  await recent.getByRole('button', { name: a.name }).click()
  await card.waitFor()
  pendingGet()
  await page.waitForTimeout(100)
  assert.equal(await card.getByTestId('contact-judgeName').count(), 0)
  assert.equal(await select.inputValue(), '')
  assert.equal(
    ordinary.some((x) => x.includes(marker) || x.includes('courtCaseNo') || x.includes('matterToken')),
    false,
  )
  assert.equal(
    await page.evaluate(
      (value) => JSON.stringify({ ...localStorage, ...sessionStorage }).includes(value),
      marker,
    ),
    false,
  )
  assert.equal(errors.length + network.length + unexpected.length, 0)
  console.log(
    'PASS explicit read/search/select, independent edit, lost-receipt retry, archive/read-only, stale ABA and no generic dispatch/storage or network leak',
  )
} finally {
  await browser.close()
}
