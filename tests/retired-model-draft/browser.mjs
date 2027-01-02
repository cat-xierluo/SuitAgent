import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const address = process.env.RETIRED_MODEL_TEST_URL
const playwright = process.env.RETIRED_MODEL_PLAYWRIGHT_ENTRY
if (!address || !playwright) throw Error('Set RETIRED_MODEL_TEST_URL and RETIRED_MODEL_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw Error('loopback preview only')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.RETIRED_MODEL_CHROMIUM || undefined,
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
  const historic = {
    ...saved,
    id: 'fixture-historic',
    name: 'Fictional saved retired default',
    model: 'retired-model',
    models: ['active-model'],
    modelLifecycle: {
      'active-model': 'active',
      'retired-model': 'retired',
      'other-retired-model': 'retired',
    },
  }
  const invalid = {
    ...saved,
    id: 'fixture-invalid',
    name: 'Fictional inconsistent catalog',
    models: ['current-model', 'retired-model'],
    modelLifecycle: { 'current-model': 'active', 'retired-model': 'retired' },
  }
  const other = {
    ...saved,
    id: 'fixture-other',
    name: 'Fictional other service',
    models: ['current-model', 'retired-model'],
    modelLifecycle: { 'current-model': 'active', 'retired-model': 'active' },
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
        case 'connection.list':
          return { profiles: [saved, historic, invalid, other], presets, secureSupported: true }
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
    'zh-CN': [
      '设置',
      '模型与 Agent',
      '模型',
      '保存模型',
      '撤销更改',
      '上次完整目录将此型号标记为已退役',
      '原保存型号已退役',
      '读取模型',
    ],
    'en-US': [
      'Settings',
      'Models & agents',
      'Model',
      'Save model',
      'Discard changes',
      'The last complete catalog declared this model retired',
      'saved model was retired',
      'Read models',
    ],
    'ja-JP': [
      '設定',
      'モデルと Agent',
      'モデル',
      'モデルを保存',
      '変更を取り消す',
      '前回の完全なカタログでこのモデルは退役と表示',
      '保存済みモデルは退役しました',
      'モデルを取得',
    ],
  }
  await p.goto(url)
  for (const [language, [nav, tab, model, save, discard, warning, oldWarning, read]] of Object.entries(
    copy,
  )) {
    await p.evaluate((lang) => localStorage.setItem('suitagent.language.v1', lang), language)
    await p.reload()
    await p.locator('.sa-side').getByRole('button', { name: nav, exact: true }).click()
    await p.getByRole('tab', { name: tab, exact: true }).click()
    const settings = p.locator('.cn-root:visible')
    const row = (profile) => settings.locator('.cn-row').filter({ hasText: profile.name })
    const field = (profile) => row(profile).getByLabel(model, { exact: true })
    const button = (profile) => row(profile).getByRole('button', { name: save, exact: true })
    const warningView = (profile) => row(profile).locator('[data-retired-model-draft]')
    await field(saved).waitFor()
    assert.equal(await field(saved).inputValue(), saved.model)
    assert.ok(await button(saved).isDisabled())
    await field(saved).fill(' retired-model ')
    assert.equal(await field(saved).inputValue(), ' retired-model ')
    if (baseline) {
      assert.equal(await warningView(saved).count(), 0)
      assert.ok(await button(saved).isEnabled())
      console.log('baseline RED: changed known-retired manual model has no guard and enables Save Model')
      break
    }
    assert.ok(await button(saved).isDisabled())
    assert.ok((await warningView(saved).textContent()).includes(warning))
    assert.equal(await warningView(saved).getAttribute('role'), 'status')
    assert.equal(
      await field(saved).getAttribute('aria-describedby'),
      await warningView(saved).getAttribute('id'),
    )
    assert.equal(await warningView(other).count(), 0)
    // An actual other catalog declares the same ID active; it remains selectable.
    await field(other).fill('retired-model')
    assert.ok(await button(other).isEnabled())
    assert.equal(await warningView(other).count(), 0)
    await field(invalid).fill('retired-model')
    assert.ok(await button(invalid).isEnabled())
    assert.equal(await warningView(invalid).count(), 0)
    // Unknown manual models must remain available rather than inferred retired.
    await field(saved).fill('unlisted-manual-id')
    assert.ok(await button(saved).isEnabled())
    assert.equal(await warningView(saved).count(), 0)
    assert.equal(await field(saved).getAttribute('aria-describedby'), null)
    assert.equal(await field(saved).inputValue(), 'unlisted-manual-id')
    await field(saved).fill('current-model')
    assert.ok(await button(saved).isDisabled())
    assert.equal(await warningView(saved).count(), 0)
    assert.equal(await field(historic).inputValue(), 'retired-model')
    assert.ok((await row(historic).textContent()).includes(oldWarning))
    assert.equal(await warningView(historic).count(), 0)
    await field(historic).fill(' retired-model ')
    assert.ok(await button(historic).isDisabled())
    assert.equal(await warningView(historic).count(), 0)
    await field(historic).fill(' other-retired-model ')
    assert.ok(await button(historic).isDisabled())
    assert.ok((await warningView(historic).textContent()).includes(warning))
    await field(historic).fill('active-model')
    assert.ok(await button(historic).isEnabled())
    assert.equal(await warningView(historic).count(), 0)
    await field(saved).fill('retired-model')
    assert.ok(await button(saved).isDisabled())
    await settings.getByRole('button', { name: discard, exact: true }).click()
    for (const p of [saved, historic, invalid, other]) {
      assert.equal(await field(p).inputValue(), p.model)
      assert.equal(await warningView(p).count(), 0)
    }
    console.log(
      language +
        ' known retired draft / whitespace / valid prior catalog only / cross-profile / historical saved model / unknown manual / discard PASS',
    )
  }
  assert.deepEqual(unexpected, [])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  assert.deepEqual(
    calls.filter((x) =>
      [
        'connection.save',
        'connection.select',
        'connection.test',
        'connection.models',
        'connection.remove',
        'connection.route',
        'connection.generate',
        'connection.version',
        'connection.update.inspect',
      ].includes(x.op),
    ),
    [],
  )
  console.log('No model save, provider request, runtime call, key, or unexpected IPC/network')
} finally {
  await browser.close()
}
