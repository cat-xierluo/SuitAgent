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
    if (cmd === 'plugin:event|listen') return ++event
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
        case 'file.intake':
          assert.equal(args.params.sources.length, 1)
          assert.ok(
            ['/fictional/contract-A.pdf', '/fictional/hearing notice-B.pdf'].includes(args.params.sources[0]),
          )
          return {
            items: args.params.sources.map((source) => ({
              source,
              name: source.split('/').at(-1),
              size: 123,
              version: source.endsWith('A.pdf') ? 'fictional-A' : 'fictional-B',
            })),
            rejected: [],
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
  const pet = p.getByRole('button', { name: '桌面助理 Pet', exact: true })
  const panel = p.locator('#sa-pet-panel')
  const home = p.locator('.ah-compose:visible')
  const hints = () => home.locator('.ah-pet-hints')
  const picks = () => calls.filter((x) => x.cmd === 'plugin:dialog|open').length
  const intakes = () => calls.filter((x) => x.op === 'file.intake').length
  const composer = home.getByLabel('向 SuitAgent 交办', { exact: true })
  await pet.click()
  await panel.waitFor()
  assert.ok(!(await panel.textContent()).includes('Fictional appointment A'))
  await panel.getByRole('button', { name: '查看近期条目', exact: true }).click()
  await panel.getByText('Fictional appointment A', { exact: true }).waitFor()
  await composer.fill('Fictional draft must stay')
  holdPicker = true
  await panel.getByRole('button', { name: /接收材料/ }).click()
  for (let n = 0; n < 100 && !releasePicker; n++) await new Promise((r) => setTimeout(r, 20))
  assert.equal(typeof releasePicker, 'function')
  await panel.getByRole('button', { name: /接收材料/ }).click()
  assert.equal(picks(), 1)
  holdPicker = false
  releasePicker(['/fictional/contract-A.pdf'])
  await hints().waitFor()
  assert.ok((await hints().textContent()).includes('核对合同条款'))
  assert.ok((await hints().textContent()).includes('contract-A.pdf'))
  assert.equal(intakes(), 1)
  assert.equal(await composer.inputValue(), 'Fictional draft must stay')
  await pet.click()
  await panel.waitFor({ state: 'hidden' })
  assert.equal(await hints().count(), 0)
  assert.equal(await composer.inputValue(), 'Fictional draft must stay')
  await pet.click()
  await hints().waitFor()
  personalWorkspace = 'replacement'
  await p.evaluate(() => window.dispatchEvent(new Event('focus')))
  await panel.waitFor({ state: 'hidden' })
  await pet.click()
  await panel.waitFor()
  await panel.getByRole('button', { name: '查看近期条目', exact: true }).click()
  await panel.getByText('Fictional appointment B', { exact: true }).waitFor()
  const staleHint = await hints().count()
  if (baseline) {
    assert.equal(staleHint, 1)
    assert.ok((await hints().textContent()).includes('contract-A.pdf'))
    console.log('RED re-opened Pet in replacement workspace displays retained old workspace filename hint')
  } else {
    assert.equal(staleHint, 0)
    // Re-selecting the retained same file does not relabel its old preview.
    nextPicker = ['/fictional/contract-A.pdf']
    await panel.getByRole('button', { name: /接收材料/ }).click()
    await p.waitForFunction(() => document.querySelector('.ah-warning')?.textContent.includes('已添加'))
    assert.equal(await hints().count(), 0)
    nextPicker = ['/fictional/hearing notice-B.pdf']
    await panel.getByRole('button', { name: /接收材料/ }).click()
    await hints().waitFor()
    assert.ok((await hints().textContent()).includes('提取庭期候选'))
    assert.ok((await hints().textContent()).includes('hearing notice-B.pdf'))
    assert.ok(!(await hints().textContent()).includes('contract-A.pdf'))
    // A→B→A is a new generation, not an old hint cache.
    personalWorkspace = 'personal'
    await p.evaluate(() => window.dispatchEvent(new Event('focus')))
    await panel.waitFor({ state: 'hidden' })
    await pet.click()
    await panel.getByRole('button', { name: '查看近期条目', exact: true }).click()
    await panel.getByText('Fictional appointment A', { exact: true }).waitFor()
    assert.equal(await hints().count(), 0)
    assert.equal(picks(), 3)
    assert.equal(intakes(), 3)
  }
  assert.equal(await composer.inputValue(), 'Fictional draft must stay')
  if (baseline) {
    assert.equal(picks(), 1)
    assert.equal(intakes(), 1)
  }
  assert.deepEqual(unexpected, [])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  console.log(
    'PASS actual in-window Pet plan, duplicate picker, Home intake, prompt retained, no business mutations',
  )
} finally {
  await browser.close()
}
