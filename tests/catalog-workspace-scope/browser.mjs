import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const address = process.env.CATALOG_SCOPE_TEST_URL
const playwright = process.env.CATALOG_SCOPE_PLAYWRIGHT_ENTRY
if (!address || !playwright) throw Error('Set CATALOG_SCOPE_TEST_URL and CATALOG_SCOPE_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw Error('loopback preview only')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.CATALOG_SCOPE_CHROMIUM || undefined,
  headless: true,
  args: ['--no-sandbox'],
})
const baseline = process.argv.includes('--baseline')
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 900 } })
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
  const saved = {
    id: 'fixture-saved',
    revision: 2,
    kind: 'api',
    name: 'Fictional complete catalog',
    preset: 'custom',
    baseUrl: 'https://fictional.invalid/v1',
    protocol: 'anthropic',
    keyMode: 'session',
    hasKey: true,
    keyState: 'session',
    model: 'current-model',
    models: ['current-model', 'active-model'],
    status: 'listed',
    modelLifecycle: { 'current-model': 'active', 'active-model': 'active', 'retired-model': 'retired' },
    modelsReadAt: '2026-12-21T01:02:03.004Z',
    verifiedAt: null,
    servedModel: null,
  }
  const receipt = {
    ...saved,
    revision: 3,
    models: ['current-model', 'old-workspace-model'],
    modelLifecycle: { 'current-model': 'active', 'old-workspace-model': 'active' },
    modelsReadAt: '2027-01-02T01:00:00.000Z',
    verifiedAt: null,
    servedModel: null,
  }
  const other = {
    ...saved,
    id: 'fixture-new',
    name: 'Fictional new workspace service',
    model: 'new-workspace-model',
    models: ['new-workspace-model'],
    modelLifecycle: { 'new-workspace-model': 'active' },
  }
  const otherReceipt = {
    ...other,
    revision: 3,
    models: ['new-workspace-model', 'new-extra-model'],
    modelLifecycle: { 'new-workspace-model': 'active', 'new-extra-model': 'active' },
    modelsReadAt: '2027-01-02T01:10:00.000Z',
  }
  let mode = '',
    testedWorkspace = '',
    reached,
    release
  async function held() {
    reached()
    await new Promise((resolve) => {
      release = resolve
    })
  }
  const presets = []
  let event = 0,
    personalWorkspace = 'personal'
  await p.exposeFunction('__bridge', async (cmd, args) => {
    // Never log or retain key values even in this fictional harness.
    if (args?.params && Object.hasOwn(args.params, 'key')) throw Error('unexpected secret-bearing operation')
    calls.push({ cmd, op: args?.op, params: args?.params })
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
        case 'connection.list': {
          const snapshot =
            personalWorkspace === 'new'
              ? [testedWorkspace === 'new' ? otherReceipt : other]
              : [testedWorkspace === 'personal' ? receipt : saved]
          if (
            ['readback', 'roundtrip'].includes(mode) &&
            testedWorkspace === 'personal' &&
            personalWorkspace !== 'new'
          )
            await held()
          return { profiles: snapshot, presets, secureSupported: true }
        }
        case 'connection.models': {
          const startedWorkspace = personalWorkspace
          testedWorkspace = startedWorkspace
          if (mode === 'request') await held()
          return startedWorkspace === 'new' ? otherReceipt : receipt
        }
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
  const copies = {
    'zh-CN': [
      '设置',
      '模型与 Agent',
      '读取模型',
      '确认读取',
      '模型目录刷新未确认',
      '模型目录已读取',
      '重新读取配置',
      '正在读取模型目录',
    ],
    'en-US': [
      'Settings',
      'Models & agents',
      'Fetch models',
      'Confirm fetch',
      'Catalog refresh not confirmed',
      'Catalog loaded',
      'Reload local settings',
      'Reading model catalog',
    ],
    'ja-JP': [
      '設定',
      'モデルと Agent',
      'モデルを取得',
      '取得を確認',
      'モデル一覧の更新を確認できません',
      '一覧を取得しました',
      '設定を再取得',
      'モデル一覧を読み取り中',
    ],
  }
  // Localized labels come from the shipped app. Compare exact operation counts, not English-only text.
  await p.goto(url)
  async function switchWorkspace(name) {
    personalWorkspace = name
    await p.evaluate(() => window.dispatchEvent(new Event('focus')))
    await p
      .locator('.st-panel')
      .getByText('/fictional/' + name, { exact: true })
      .waitFor({ state: 'attached' })
  }
  for (const [
    lang,
    [nav, tab, fetchLabel, confirmLabel, uncertain, successLabel, reloadLabel, reading],
  ] of Object.entries(copies)) {
    await p.evaluate((l) => localStorage.setItem('suitagent.language.v1', l), lang)
    for (const stage of ['before-confirm', 'request', 'readback', 'roundtrip', 'fresh-click']) {
      personalWorkspace = 'personal'
      testedWorkspace = ''
      mode = stage
      await p.reload()
      await p.locator('.sa-side').getByRole('button', { name: nav, exact: true }).click()
      await p.getByRole('tab', { name: tab, exact: true }).click()
      const settings = p.locator('.cn-root:visible')
      const row = settings.locator('.cn-row').filter({ hasText: saved.name })
      const fetch = row.getByRole('button', { name: fetchLabel, exact: true })
      await fetch.waitFor()
      const before = calls.length
      const question = p.getByRole('dialog', { name: confirmLabel, exact: true })
      if (stage !== 'fresh-click') {
        await fetch.click()
        await question.waitFor()
        if (stage !== 'before-confirm') {
          const hold = new Promise((resolve) => {
            reached = resolve
          })
          await question.getByRole('button', { name: confirmLabel, exact: true }).click()
          await hold
          assert.ok((await row.textContent()).includes(reading))
        }
      }
      await switchWorkspace('new')
      if (stage === 'roundtrip') await switchWorkspace('personal')
      if (stage === 'before-confirm') {
        await question.waitFor({ state: 'hidden' })
      } else if (stage !== 'fresh-click') {
        assert.ok(!(await row.textContent()).includes(reading))
        release()
      }
      await p.waitForFunction(
        (label) =>
          Array.from(document.querySelectorAll('.cn-row button')).some(
            (b) => b.textContent.trim() === label && !b.disabled,
          ),
        fetchLabel,
      )
      const ops = calls
        .slice(before)
        .filter((c) => c.op === 'connection.models' || c.op === 'connection.list')
      assert.equal(
        ops.filter((x) => x.op === 'connection.models').length,
        ['before-confirm', 'fresh-click'].includes(stage) ? 0 : 1,
      )
      assert.equal(
        ops.filter((x) => x.op === 'connection.list').length,
        ['readback', 'roundtrip'].includes(stage) ? 1 : 0,
      )
      assert.equal(await settings.locator('.cn-success').count(), 0)
      assert.equal(await settings.locator('.cn-alert').count(), 0)
      assert.equal(await row.locator('datalist option[value="old-workspace-model"]').count(), 0)
      // The old list remains visible under the existing general settings contract.
      // Catalog activation needs an explicit local read in this exact workspace generation.
      const freshBefore = calls.length
      await fetch.click()
      assert.equal(await question.count(), 0)
      const alert = settings.locator('.cn-alert')
      await alert.waitFor()
      assert.ok((await alert.textContent()).includes(uncertain))
      assert.equal(
        calls.slice(freshBefore).filter((x) => ['connection.models', 'connection.list'].includes(x.op))
          .length,
        0,
      )
      // A→B→A also requires a fresh read; demonstrate successful read in workspace B instead.
      if (stage === 'roundtrip') await switchWorkspace('new')
      mode = ''
      const reloadBefore = calls.length
      await settings.getByRole('button', { name: reloadLabel, exact: true }).click()
      const newRow = settings.locator('.cn-row').filter({ hasText: other.name })
      await newRow.waitFor()
      assert.equal(await row.count(), 0)
      assert.equal(calls.slice(reloadBefore).filter((x) => x.op === 'connection.models').length, 0)
      const normalBefore = calls.length
      await newRow.getByRole('button', { name: fetchLabel, exact: true }).click()
      await question.getByRole('button', { name: confirmLabel, exact: true }).click()
      const success = settings.locator('.cn-success')
      await p.waitForFunction(
        (text) => document.querySelector('.cn-success')?.textContent.includes(text),
        successLabel,
      )
      assert.equal(await newRow.locator('datalist option[value="new-extra-model"]').count(), 1)
      assert.equal(calls.slice(normalBefore).filter((x) => x.op === 'connection.models').length, 1)
      console.log(
        lang +
          ' ' +
          stage +
          ': stale catalog halted; no stale receipt/status; explicit local reload + new catalog PASS',
      )
    }
  }
  assert.deepEqual(unexpected, [])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  assert.deepEqual(
    calls.filter((x) =>
      [
        'connection.save',
        'connection.select',
        'connection.route',
        'connection.test',
        'connection.generate',
        'connection.preview',
      ].includes(x.op),
    ),
    [],
  )
  console.log(
    'No real provider, credential, case or external network; synthetic local catalog operation/readbacks only',
  )
} finally {
  await browser.close()
}
