import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const address = process.env.API_SCOPE_TEST_URL
const playwright = process.env.API_SCOPE_PLAYWRIGHT_ENTRY
if (!address || !playwright) throw Error('Set API_SCOPE_TEST_URL and API_SCOPE_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw Error('loopback preview only')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.API_SCOPE_CHROMIUM || undefined,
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
  let saved = {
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
            profiles: scenario === 'stale' ? [{ ...saved, revision: saved.revision + 1 }] : [saved],
            presets,
            secureSupported: true,
          }
        case 'connection.discover':
          return { items: [] }
        case 'connection.inspect': {
          const u = new URL(args.params.baseUrl)
          if (scenario === 'inspect-failure') throw Error('Synthetic inspection unavailable')
          if (scenario === 'hold')
            await new Promise((resolve) => {
              releaseInspect = resolve
            })
          return {
            baseUrl: u.origin + u.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, ''),
            protocol: args.params.protocol === 'auto' ? 'chat' : args.params.protocol,
            host: u.hostname,
            local: false,
          }
        }
        case 'connection.save': {
          assert.equal(args.params.id, saved.id)
          assert.equal(args.params.revision, saved.revision)
          assert.equal(args.params.preset, saved.preset)
          assert.equal(args.params.keyMode, saved.keyMode)
          assert.equal(new URL(args.params.baseUrl).origin, new URL(saved.baseUrl).origin)
          assert.equal(Object.hasOwn(args.params, 'key'), false)
          saved = { ...saved, name: args.params.name, revision: saved.revision + 1 }
          return structuredClone(saved)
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
  const proto = () => dialog.locator('.cn-form label').filter({ hasText: '接口协议' }).locator('select')
  const mode = () => dialog.locator('.cn-form label').filter({ hasText: '密钥存储' }).locator('select')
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
  async function refused(address, protocol, keyMode, nextScenario = 'normal') {
    await edit()
    await addr().fill(address)
    await proto().selectOption(protocol)
    if (keyMode) await mode().selectOption(keyMode)
    scenario = nextScenario
    const count = saves().length
    await button(dialog, '保存').click()
    await dialog.getByRole('alert').waitFor()
    assert.equal(saves().length, count)
    assert.equal(await dialog.isVisible(), true)
    scenario = 'normal'
    await discard()
  }
  await edit()
  await addr().fill(saved.baseUrl + '/chat/completions/')
  await proto().selectOption('auto')
  const before = calls.length
  await button(dialog, '保存').click()
  if (baseline) {
    await dialog.getByRole('alert').waitFor()
    assert.match(await dialog.getByRole('alert').textContent(), /请重新填写密钥/)
    assert.equal(saves().length, 0)
    console.log('RED baseline: equivalent local configuration falsely requires key re-entry')
  } else {
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(saves().length, 1)
    const issued = calls
      .slice(before)
      .filter((x) => ['connection.inspect', 'connection.list', 'connection.save'].includes(x.op))
    const saveAt = issued.findIndex((x) => x.op === 'connection.save')
    assert.ok(
      saveAt >= 2 &&
        issued.slice(0, saveAt).some((x) => x.op === 'connection.inspect') &&
        issued.slice(0, saveAt).some((x) => x.op === 'connection.list'),
    )
    await refused('https://beta.invalid/v1', 'chat')
    await refused(saved.baseUrl, 'responses')
    await refused(saved.baseUrl, 'chat', 'system')
    await refused(saved.baseUrl + '/chat/completions', 'auto', undefined, 'stale')
    await refused(saved.baseUrl + '/chat/completions', 'auto', undefined, 'inspect-failure')
    await edit()
    await addr().fill(saved.baseUrl + '/chat/completions')
    await proto().selectOption('auto')
    await dialog.locator('.cn-inspect').waitFor()
    scenario = 'hold'
    await button(dialog, '保存').click()
    for (let n = 0; n < 100 && !releaseInspect; n++) await new Promise((r) => setTimeout(r, 20))
    assert.equal(typeof releaseInspect, 'function')
    personalWorkspace = 'personal-replacement'
    await p.evaluate(() => window.dispatchEvent(new Event('focus')))
    await p.waitForFunction(() =>
      [...document.querySelectorAll('.st-path p')].some(
        (e) => e.textContent === '/fictional/personal-replacement',
      ),
    )
    scenario = 'normal'
    releaseInspect()
    await button(dialog, '保存').waitFor()
    assert.equal(saves().length, 1)
    assert.equal(await addr().inputValue(), saved.baseUrl + '/chat/completions')
    await discard()
    console.log(
      'PASS equivalent fresh local scope, distinct configuration and stale/read failure remain unissued',
    )
  }
  assert.deepEqual(unexpected, [])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  assert.ok(
    !calls.some((x) =>
      ['connection.test', 'connection.models', 'connection.generate', 'connection.preview'].includes(x.op),
    ),
  )
} finally {
  await browser.close()
}
