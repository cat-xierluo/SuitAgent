import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const address = process.env.ADVISORY_SCOPE_TEST_URL
const playwright = process.env.ADVISORY_SCOPE_PLAYWRIGHT_ENTRY
if (!address || !playwright) throw Error('Set ADVISORY_SCOPE_TEST_URL and ADVISORY_SCOPE_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw Error('loopback preview only')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.ADVISORY_SCOPE_CHROMIUM || undefined,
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
  let scenario = 'normal'
  let releaseInspect
  let inspectionSerial = 0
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
          return {
            profiles: [saved],
            presets,
            secureSupported: true,
          }
        case 'connection.discover':
          return { items: [] }
        case 'connection.inspect': {
          const u = new URL(args.params.baseUrl)
          const held = scenario === 'hold'
          const serial = ++inspectionSerial
          if (held && u.origin === 'https://api.openai.com')
            await new Promise((resolve) => {
              releaseInspect = resolve
            })
          return {
            baseUrl: u.origin + u.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, ''),
            protocol: args.params.protocol === 'auto' ? 'chat' : args.params.protocol,
            host: u.hostname,
            local: false,
            ...(u.origin === 'https://api.openai.com'
              ? {
                  providerGuidance: {
                    provider: 'openai',
                    catalogMode: 'sameEndpoint',
                    billingScopeHint: 'standardApiEndpoint',
                    allowedRuntimeGuidance: 'standardApi',
                    sourceUrl: 'https://developers.openai.com/api/reference/resources/models/methods/list',
                    checkedAt: '2027-01-01',
                    entitlementStatus: 'unknown',
                    authenticationStatus: 'notChecked',
                    billingStatus: 'unknown',
                    note: held ? 'Synthetic delayed old advisory' : 'Synthetic fresh advisory ' + serial,
                  },
                }
              : {}),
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
  await p.goto(url)
  await p.locator('.sa-side').getByRole('button', { name: '设置', exact: true }).click()
  await p.getByRole('tab', { name: '模型与 Agent', exact: true }).click()

  const settings = p.locator('.cn-root:visible')
  const dialog = p.locator('dialog.cn-dialog')
  const button = (s, n) => s.getByRole('button', { name: n, exact: true })
  const addr = () => dialog.getByPlaceholder('https://api.example.com/v1', { exact: true })
  const saves = () => calls.filter((x) => x.op === 'connection.save')
  async function edit() {
    await button(settings, '编辑').click()
    await dialog.waitFor()
    assert.equal(await dialog.locator('input[type=password]').inputValue(), '')
  }
  async function discard() {
    await button(dialog, '取消').click()
    const d = p.getByRole('dialog', { name: '放弃修改', exact: true })
    await d.waitFor()
    await button(d, '放弃修改').click()
    await dialog.waitFor({ state: 'hidden' })
  }
  const guidance = () => dialog.locator('[data-provider-guidance]')
  const visible = () => guidance().isVisible()
  const note = () => guidance().textContent()
  async function workspace(next) {
    personalWorkspace = next
    await p.evaluate(() => window.dispatchEvent(new Event('focus')))
    await p.waitForFunction(
      (expected) => [...document.querySelectorAll('.st-path p')].some((e) => e.textContent === expected),
      '/fictional/' + next,
    )
  }
  await edit()
  await addr().fill('https://api.openai.com/v1')
  await guidance().waitFor()
  const old = await note()
  await workspace('personal-replacement')
  assert.equal(await visible(), baseline, 'already displayed advisory must not survive new workspace')
  if (baseline) assert.equal(await note(), old)
  await workspace('personal')
  await guidance().waitFor()
  if (baseline) assert.equal(await note(), old)
  else assert.notEqual(await note(), old, 'return to original workspace needs fresh receipt')
  await discard()
  scenario = 'hold'
  releaseInspect = undefined
  await edit()
  await addr().fill('https://api.openai.com/v1')
  for (let n = 0; n < 100 && !releaseInspect; n++) await new Promise((r) => setTimeout(r, 20))
  assert.equal(typeof releaseInspect, 'function')
  const oldRelease = releaseInspect
  await workspace('personal-replacement')
  assert.equal(await visible(), false)
  scenario = 'normal'
  await workspace('personal')
  if (!baseline) {
    await guidance().waitFor()
    assert.ok(!(await note()).includes('Synthetic delayed old advisory'))
  }
  oldRelease()
  await guidance().waitFor()
  await p.waitForTimeout(150)
  assert.equal(
    (await note()).includes('Synthetic delayed old advisory'),
    baseline,
    'late A receipt after A→B→A',
  )
  await discard()
  assert.equal(saves().length, 0)
  assert.deepEqual(unexpected, [])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  assert.ok(
    !calls.some((x) =>
      [
        'connection.test',
        'connection.models',
        'connection.generate',
        'connection.preview',
        'connection.save',
      ].includes(x.op),
    ),
  )
  console.log(
    baseline
      ? 'RED baseline stale advisory after workspace switch and roundtrip'
      : 'PASS advisory pane workspace freshness, no writes or traffic',
  )
} finally {
  await browser.close()
}
