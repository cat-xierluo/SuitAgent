import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const address = process.env.API_TRIAL_TEST_URL
const playwright = process.env.API_TRIAL_PLAYWRIGHT_ENTRY
if (!address || !playwright) throw Error('Set API_TRIAL_TEST_URL and API_TRIAL_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw Error('loopback preview only')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.API_TRIAL_CHROMIUM || undefined,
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
  }
  // All profiles, timestamps, model names and IPC responses below are synthetic.
  let mode = 'stale',
    current = saved,
    tested = false,
    confirmed = false
  const receipt = () => ({
    ...saved,
    revision: saved.revision + 1,
    status: 'verified',
    verifiedAt: new Date().toISOString(),
    servedModel: 'fictional-served',
  })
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
          if (confirmed && !tested && mode === 'preflight')
            return { profiles: [{ ...saved, revision: saved.revision + 1 }], presets, secureSupported: true }
          if (tested && mode === 'read-fail') throw Error('fictional readback failure')
          if (tested && mode === 'readback-wrong')
            return { profiles: [{ ...current, servedModel: 'different' }], presets, secureSupported: true }
          if (tested && mode === 'readback-duplicate')
            return { profiles: [current, current], presets, secureSupported: true }
          return { profiles: [current], presets, secureSupported: true }
        }
        case 'connection.test': {
          assert.equal(args.params.id, saved.id)
          assert.equal(args.params.revision, saved.revision)
          assert.equal(args.params.confirm, true)
          tested = true
          const fresh = receipt()
          if (mode === 'stale') return saved
          if (mode === 'wrong-id') return { ...fresh, id: 'wrong-profile' }
          if (mode === 'missing-served') return { ...fresh, servedModel: undefined }
          if (mode === 'wrong-catalog') return { ...fresh, modelsReadAt: '2026-12-22T01:02:03.004Z' }
          if (mode === 'old-time') return { ...fresh, verifiedAt: '2000-01-01T00:00:00Z' }
          if (mode === 'readback-stale') return fresh
          current = mode === 'success-no-served' ? { ...fresh, servedModel: null } : fresh
          return current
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
  const copy = {
    'zh-CN': ['设置', '模型与 Agent', '试答', '确认试答', '试答结果未确认', '试答成功'],
    'en-US': [
      'Settings',
      'Models & agents',
      'Test',
      'Confirm test',
      'The test result is unconfirmed',
      'Test succeeded',
    ],
    'ja-JP': ['設定', 'モデルと Agent', '試行', '試行を確認', '試行結果を確認できません', '試行に成功'],
  }
  await p.goto(url)
  for (const [language, [nav, tab, test, confirm, uncertain, success]] of Object.entries(copy)) {
    await p.evaluate((lang) => localStorage.setItem('suitagent.language.v1', lang), language)
    for (const trial of baseline
      ? ['stale', 'read-fail']
      : [
          'stale',
          'wrong-id',
          'missing-served',
          'wrong-catalog',
          'old-time',
          'readback-stale',
          'readback-wrong',
          'readback-duplicate',
          'read-fail',
          'preflight',
          'success',
          'success-no-served',
        ]) {
      current = saved
      tested = false
      confirmed = false
      mode = trial
      await p.reload()
      await p.locator('.sa-side').getByRole('button', { name: nav, exact: true }).click()
      await p.getByRole('tab', { name: tab, exact: true }).click()
      const settings = p.locator('.cn-root:visible')
      const row = settings.locator('.cn-row').filter({ hasText: saved.name })
      await row.getByRole('button', { name: test, exact: true }).click()
      const question = p.getByRole('dialog', { name: confirm, exact: true })
      await question.waitFor()
      const before = calls.length
      confirmed = true
      await question.getByRole('button', { name: confirm, exact: true }).click()
      const notice = settings.locator('.cn-success')
      if (baseline || trial.startsWith('success')) {
        await notice.waitFor()
        assert.ok((await notice.textContent()).includes(success))
      } else {
        const alert = settings.locator('.cn-alert')
        await alert.waitFor()
        assert.ok((await alert.textContent()).includes(uncertain), language + ' ' + trial)
        assert.equal(await notice.count(), 0)
        assert.ok(!(await row.textContent()).includes('fictional-served'))
      }
      const ops = calls
        .slice(before)
        .map((c) => c.op)
        .filter(Boolean)
      assert.equal(
        ops.filter((op) => op === 'connection.test').length,
        !baseline && trial === 'preflight' ? 0 : 1,
      )
      console.log(
        language +
          ' ' +
          trial +
          ' ' +
          (baseline ? 'baseline RED: false success' : 'receipt/readback exactness PASS'),
      )
    }
    if (baseline) break
  }
  assert.deepEqual(unexpected, [])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  assert.deepEqual(
    calls.filter((c) =>
      [
        'connection.save',
        'connection.select',
        'connection.models',
        'connection.remove',
        'connection.route',
        'connection.generate',
        'connection.version',
        'connection.update.inspect',
      ].includes(c.op),
    ),
    [],
  )
  console.log('No real model/provider/key/network or business mutation; test IPC entirely synthetic')
} finally {
  await browser.close()
}
