import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const baseline = process.argv.includes('--baseline')
const address = process.env.RETIRED_PICKER_TEST_URL
const playwright = process.env.RETIRED_PICKER_PLAYWRIGHT_ENTRY
if (!address || !playwright)
  throw new Error('Set RETIRED_PICKER_TEST_URL and RETIRED_PICKER_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw new Error('Use only the isolated loopback production preview')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.RETIRED_PICKER_CHROMIUM || undefined,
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
    status: 'queued',
    revision: 1,
    matterRevision: 1,
    createdAt: '2027-01-02T00:00:00',
    updatedAt: '2027-01-02T00:00:00',
    output: '',
    sources: [],
    engine: '',
    feedback: '',
    requestId: 'fictional-request',
  }
  const profile = {
    id: 'fixture-profile',
    revision: 1,
    kind: 'api',
    name: 'Fictional configured service',
    preset: 'custom',
    baseUrl: 'https://fictional.invalid',
    protocol: 'anthropic',
    keyMode: 'none',
    hasKey: false,
    keyState: 'none',
    model: 'historical-retired',
    models: ['current-active', 'old-deprecated', 'uncertain-unknown'],
    modelLifecycle: {
      'historical-retired': 'retired',
      'current-active': 'active',
      'old-deprecated': 'deprecated',
      'uncertain-unknown': 'unknown',
    },
    status: 'saved',
  }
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
          return { profiles: [profile], presets: [], secureSupported: false }
        case 'reminders.sync':
          return { enabled: false, problem: false, message: '', scheduled: 0, pending: 0, events: {} }
        case 'agent.roles':
          return { roles }
        case 'agent.list':
          return { roles, tasks: [task] }
        case 'connection.discover':
          return { items: [] }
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
  const copies = {
    'zh-CN': ['助理任务', '接入方式', '设置', '模型与 Agent', '岗位默认模型', '搜索型号', '取消', '已退役'],
    'en-US': [
      'Assistant tasks',
      'Connection',
      'Settings',
      'Models & agents',
      'Default models by role',
      'Search models',
      'Cancel',
      ' · Retired',
    ],
    'ja-JP': [
      '依頼タスク',
      '接続先',
      '設定',
      'モデルと Agent',
      '役割ごとの既定モデル',
      'モデルを検索',
      'キャンセル',
      ' · 退役',
    ],
  }
  await p.goto(url)
  for (const [lang, [tasks, connection, settings, tab, routes, search, cancel, marker]] of Object.entries(
    copies,
  )) {
    await p.evaluate((l) => localStorage.setItem('suitagent.language.v1', l), lang)
    for (const complete of [true, false]) {
      profile.modelLifecycle = complete
        ? {
            'historical-retired': 'retired',
            'current-active': 'active',
            'old-deprecated': 'deprecated',
            'uncertain-unknown': 'unknown',
          }
        : { 'historical-retired': 'retired' }
      await p.reload()
      await p.locator('.sa-side').getByRole('button', { name: tasks, exact: true }).click()
      await p.locator('.ag-task').filter({ hasText: 'SYNTHETIC-TASK' }).click()
      const run = p.locator('.cn-run:visible')
      await run.getByLabel(connection, { exact: true }).selectOption(profile.id)
      const picker = run.locator('.cn-model-picker')
      const model = picker.locator('select')
      assert.equal(await model.inputValue(), 'historical-retired')
      const label = await model.locator('option[value="historical-retired"]').textContent()
      if (baseline && complete) {
        assert.ok(!label.includes(marker), label)
        console.log(lang + ' baseline actual Agent default appears ordinary: ' + label)
      } else assert.equal(label.includes(marker), complete, label)
      assert.equal(await model.locator('option[value="historical-retired"]').isDisabled(), false)
      for (const available of ['current-active', 'old-deprecated', 'uncertain-unknown']) {
        const option = model.locator('option[value="' + available + '"]')
        assert.equal((await option.textContent()).includes(marker), false)
        assert.equal(await option.isDisabled(), false)
        await model.selectOption(available)
        assert.equal(await model.inputValue(), available)
      }
      await model.selectOption('historical-retired')
      const field = picker.getByPlaceholder(search, { exact: true })
      await field.fill('current-active')
      const filtered = await model.locator('option[value="historical-retired"]').textContent()
      assert.equal(filtered.includes(marker), !baseline && complete, filtered)
      assert.equal(await model.inputValue(), 'historical-retired')
      await field.fill('')
      await p.locator('.sa-side').getByRole('button', { name: settings, exact: true }).click()
      await p.getByRole('tab', { name: tab, exact: true }).click()
      const panel = p.getByRole('region', { name: routes, exact: true })
      await panel.locator('.cn-route').first().getByRole('button', { name: settings, exact: true }).click()
      await panel.locator('.cn-route-editor > label > select').selectOption(profile.id)
      const rolePicker = panel.locator('.cn-model-picker')
      const roleModel = rolePicker.locator('select')
      assert.equal(await roleModel.inputValue(), 'historical-retired')
      const roleLabel = await roleModel.locator('option[value="historical-retired"]').textContent()
      assert.equal(roleLabel.includes(marker), !baseline && complete, roleLabel)
      assert.equal(await roleModel.locator('option[value="historical-retired"]').isDisabled(), false)
      await roleModel.selectOption('old-deprecated')
      await roleModel.selectOption('historical-retired')
      await rolePicker.getByPlaceholder(search, { exact: true }).fill('current-active')
      const roleFiltered = await roleModel.locator('option[value="historical-retired"]').textContent()
      assert.equal(roleFiltered.includes(marker), !baseline && complete, roleFiltered)
      await panel.getByRole('button', { name: cancel, exact: true }).click()
      console.log(
        lang +
          ' ' +
          (complete ? 'complete' : 'incomplete') +
          ' catalog, Agent and role routing label/filter/selection PASS',
      )
    }
  }
  assert.deepEqual(unexpected, [])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  assert.deepEqual(
    calls.filter((x) =>
      [
        'connection.preview',
        'connection.generate',
        'connection.route',
        'connection.select',
        'connection.save',
        'connection.models',
        'connection.test',
      ].includes(x.args?.op),
    ),
    [],
  )
  console.log('No dispatch, business mutations or provider/network traffic')
} finally {
  await browser.close()
}
