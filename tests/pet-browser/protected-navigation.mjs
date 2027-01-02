import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const address = process.env.PET_TEST_URL
const playwright = process.env.PET_TEST_PLAYWRIGHT_ENTRY
if (!address || !playwright) throw Error('Set PET_TEST_URL and PET_TEST_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw Error('loopback preview only')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.PET_TEST_CHROMIUM || undefined,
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
  const listenerByEvent = new Map()
  let holdIntake = false,
    releaseIntake
  let holdPicker = false,
    releasePicker,
    nextPicker = null
  const day = new Date().toLocaleDateString('sv-SE')
  let event = 0,
    personalWorkspace = 'personal'
  await p.exposeFunction('__bridge', async (cmd, args) => {
    // Reject key-bearing operations even in the fictional harness.
    if (args?.params && Object.hasOwn(args.params, 'key')) throw Error('unexpected secret-bearing operation')
    calls.push({ cmd, op: args?.op, params: args?.params })
    if (cmd === 'plugin:dialog|open') {
      if (holdPicker) return new Promise((r) => (releasePicker = r))
      const selected = nextPicker
      nextPicker = null
      return selected
    }
    if (cmd === 'launch_mode') return false
    if (cmd === 'plugin:event|listen') {
      listenerByEvent.set(args.event, args.handler)
      return ++event
    }
    if (cmd === 'plugin:event|unlisten' || cmd === 'editor_dirty') return null
    if (cmd === 'dispatch')
      switch (args.op) {
        case 'app.snapshot':
          return {
            demo: args.demo,
            workspace: args.demo ? '/fictional/demo' : '/fictional/' + personalWorkspace,
            matters: [],
            events: [
              {
                id: 'fictional-event',
                title: 'Fictional appointment ' + (personalWorkspace === 'personal' ? 'A' : 'B'),
                start: day + 'T13:00',
                end: day + 'T14:00',
                matterId: '',
                branchId: '',
              },
            ],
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
        case 'file.intake': {
          assert.equal(args.params.sources.length, 1)
          assert.ok(
            ['/fictional/contract-pending-one.pdf', '/fictional/contract-pending-two.pdf'].includes(
              args.params.sources[0],
            ),
          )
          if (holdIntake) await new Promise((r) => (releaseIntake = r))
          return {
            items: args.params.sources.map((source) => ({
              source,
              name: source.split('/').at(-1),
              size: 123,
              version: source,
            })),
            rejected: [],
          }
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
    window.__fixtureCallbacks = new Map()
    window.__TAURI_INTERNALS__ = {
      invoke: (cmd, args = {}) => window.__bridge(cmd, args),
      transformCallback: (callback) => {
        const id = ++n
        window.__fixtureCallbacks.set(id, callback)
        return id
      },
      unregisterCallback: () => {},
      convertFileSrc: () => {
        throw Error('unexpected asset access')
      },
    }
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
  })
  await p.goto(url)
  const pet = p.getByRole('button', { name: '桌面助理 Pet', exact: true })
  const panel = p.locator('#sa-pet-panel')
  const home = p.locator('.ah-compose:visible')
  const composer = home.getByLabel('向 SuitAgent 交办', { exact: true })
  const homeButton = p.locator('.sa-side').getByRole('button', { name: 'Agent 首页', exact: true })
  const settings = p.locator('.sa-side').getByRole('button', { name: '设置', exact: true })
  const modelTab = p.getByRole('tab', { name: '模型与 Agent', exact: true })
  await settings.click()
  await modelTab.click()
  const model = p.locator('#model-fixture-saved')
  await model.fill('Fictional unsaved model draft')
  await p.getByRole('button', { name: '保存模型', exact: true }).waitFor()
  await homeButton.click()
  await composer.fill('Fictional composer draft retained')
  await pet.click()
  await panel.waitFor()
  assert.equal(typeof listenerByEvent.get('keep-draft'), 'number')
  async function returnToDirtySettings() {
    const handler = listenerByEvent.get('keep-draft')
    await p.evaluate(
      (handler) => window.__fixtureCallbacks.get(handler)({ event: 'keep-draft', id: 1, payload: null }),
      handler,
    )
    await model.waitFor()
    assert.equal(await model.inputValue(), 'Fictional unsaved model draft')
  }
  for (const [name, returnBeforeRelease] of [
    ['contract-pending-one.pdf', false],
    ['contract-pending-two.pdf', true],
  ]) {
    nextPicker = ['/fictional/' + name]
    holdIntake = true
    releaseIntake = undefined
    await panel.getByRole('button', { name: /接收材料/ }).click()
    for (let n = 0; n < 100 && !releaseIntake; n++) await new Promise((r) => setTimeout(r, 20))
    assert.equal(typeof releaseIntake, 'function')
    await returnToDirtySettings()
    if (returnBeforeRelease) await homeButton.click()
    holdIntake = false
    releaseIntake()
    await p.waitForFunction(() => {
      const b = document.querySelector('.ah-compose .ah-attach')
      return b && !b.disabled
    })
    if (!returnBeforeRelease) await homeButton.click()
    const source = home.getByText(name, { exact: true })
    if (baseline) await source.first().waitFor()
    else assert.equal(await source.count(), 0, 'late Pet preview must not append after protected navigation')
    assert.equal(await composer.inputValue(), 'Fictional composer draft retained')
  }
  assert.equal(calls.filter((x) => x.op === 'file.intake').length, 2)
  assert.equal(calls.filter((x) => x.cmd === 'plugin:dialog|open').length, 2)
  assert.deepEqual(unexpected, [])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  console.log(
    baseline
      ? 'RED protected direct navigation leaves both late Pet receipts current'
      : 'PASS protected navigation revokes Pet receipts, including leave-return, while preserving unsaved drafts',
  )
} finally {
  await browser.close()
}
