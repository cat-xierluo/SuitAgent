import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const address = process.env.PROVIDER_SWITCH_TEST_URL
const playwright = process.env.PROVIDER_SWITCH_PLAYWRIGHT_ENTRY
if (!address || !playwright) throw Error('Set PROVIDER_SWITCH_TEST_URL and PROVIDER_SWITCH_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw Error('loopback preview only')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.PROVIDER_SWITCH_CHROMIUM || undefined,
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
  const fakeSecret = 'SYNTHETIC-ONLY-NOT-A-CREDENTIAL'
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
  const dialog = p.locator('dialog.cn-dialog'),
    confirm = p.getByRole('dialog', { name: '确认切换服务商', exact: true }),
    discard = p.getByRole('dialog', { name: '放弃修改', exact: true })
  const button = (s, n) => s.getByRole('button', { name: n, exact: true })
  const field = (n) => dialog.getByLabel(n, { exact: true })
  const provider = () => dialog.locator('.cn-form label').filter({ hasText: '服务商' }).locator('select')
  const key = () => dialog.locator('input[type=password]')
  const model = () => dialog.getByPlaceholder('也可保存后读取或手动填写', { exact: true })
  const name = () => dialog.getByPlaceholder('方便识别的名称', { exact: true })
  const addr = () => dialog.getByPlaceholder('https://api.example.com/v1', { exact: true })
  const proto = () => dialog.locator('.cn-form label').filter({ hasText: '接口协议' }).locator('select')
  const keyMode = () => dialog.locator('.cn-form label').filter({ hasText: '密钥存储' }).locator('select')
  const noBusiness = () =>
    assert.deepEqual(
      calls.filter(
        (x) =>
          x.cmd === 'dispatch' &&
          [
            'connection.save',
            'connection.select',
            'connection.test',
            'connection.models',
            'connection.remove',
            'connection.route',
            'connection.generate',
          ].includes(x.op),
      ),
      [],
    )
  async function fillDirty() {
    await name().fill('Unsubmitted name')
    await addr().fill('https://edited.invalid/v1')
    await proto().selectOption('responses')
    await keyMode().selectOption('system')
    await key().fill(fakeSecret)
    await model().fill('Unsubmitted model')
  }
  async function retained() {
    assert.equal(await provider().inputValue(), 'alpha')
    assert.equal(await name().inputValue(), 'Unsubmitted name')
    assert.equal(await addr().inputValue(), 'https://edited.invalid/v1')
    assert.equal(await proto().inputValue(), 'responses')
    assert.equal(await keyMode().inputValue(), 'system')
    assert.ok((await key().inputValue()) === fakeSecret, 'fictional password retained')
    assert.equal(await model().inputValue(), 'Unsubmitted model')
  }
  await button(settings, '添加模型服务').click()
  await dialog.waitFor()
  await provider().selectOption('alpha')
  assert.equal(await name().inputValue(), 'Fictional Alpha')
  assert.equal(await confirm.count(), 0)
  await fillDirty()
  if (!baseline) {
    await provider().selectOption('alpha')
    assert.equal(await confirm.count(), 0)
    await retained()
  }
  await provider().selectOption('beta')
  if (baseline) {
    assert.equal(await confirm.count(), 0)
    assert.equal(await name().inputValue(), 'Fictional Beta')
    assert.ok((await key().inputValue()) === '', 'fictional unsaved key overwritten')
    assert.equal(await model().inputValue(), '')
    noBusiness()
    console.log(
      'RED current main: changing preset immediately overwrites unsaved name, address, protocol, key and model (no confirmation)',
    )
  } else {
    await confirm.waitFor()
    await retained()
    assert.match(await confirm.textContent(), /名称、地址、协议、密钥和模型/)
    const setLocale = async (locale) =>
      p.evaluate((value) => {
        const key = 'suitagent.language.v1'
        localStorage.setItem(key, value)
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: value, storageArea: localStorage }))
      }, locale)
    await setLocale('en-US')
    await p.getByRole('dialog', { name: 'Confirm provider change', exact: true }).waitFor()
    assert.match(
      await p.getByRole('dialog', { name: 'Confirm provider change', exact: true }).textContent(),
      /unsaved name, address, protocol, key and model/,
    )
    await setLocale('ja-JP')
    await p.getByRole('dialog', { name: '提供元の切り替えを確認', exact: true }).waitFor()
    assert.match(
      await p.getByRole('dialog', { name: '提供元の切り替えを確認', exact: true }).textContent(),
      /未保存の名前、アドレス、プロトコル、キー、モデル/,
    )
    await setLocale('zh-CN')
    await confirm.waitFor()
    await retained()
    // Capture stale confirm/cancel callbacks from a synthetic old modal.
    await p.evaluate(() => {
      const d = [...document.querySelectorAll('dialog.cn-notice')].at(-1)
      window.__oldCallbacks = [...d.querySelectorAll('footer button')].map(
        (e) => e[Object.keys(e).find((k) => k.startsWith('__reactProps$'))].onClick,
      )
    })
    await button(confirm, '取消').click()
    await confirm.waitFor({ state: 'hidden' })
    await retained()
    await provider().selectOption('beta')
    await confirm.waitFor()
    await p.evaluate(() => {
      for (const f of window.__oldCallbacks) f()
    })
    assert.equal(await confirm.count(), 1)
    await retained()
    await p.keyboard.press('Escape')
    await confirm.waitFor({ state: 'hidden' })
    await retained()
    await provider().selectOption('beta')
    await confirm.waitFor()
    await button(confirm, '确认切换服务商').click()
    assert.equal(await provider().inputValue(), 'beta')
    assert.equal(await name().inputValue(), 'Fictional Beta')
    assert.equal(await addr().inputValue(), 'https://beta.invalid/v1')
    assert.equal(await proto().inputValue(), 'anthropic')
    assert.equal(await keyMode().inputValue(), 'session')
    assert.ok((await key().inputValue()) === '', 'fictional key cleared only after confirm')
    assert.equal(await model().inputValue(), '')
    noBusiness()
    await button(dialog, '取消').click()
    await discard.waitFor()
    await button(discard, '放弃修改').click()
    await dialog.waitFor({ state: 'hidden' })
    // Existing saved configuration is only edited in a local form copy; no implicit write.
    await settings
      .locator('.cn-row')
      .filter({ hasText: saved.name })
      .getByRole('button', { name: '编辑', exact: true })
      .click()
    assert.equal(await provider().inputValue(), 'alpha')
    assert.equal(await model().inputValue(), 'saved-model')
    await fillDirty()
    await provider().selectOption('beta')
    await confirm.waitFor()
    await button(confirm, '取消').click()
    await retained()
    await provider().selectOption('beta')
    await confirm.waitFor()
    // Cancel and discard old form, then open another form: old callback must not apply.
    await p.evaluate(() => {
      const d = [...document.querySelectorAll('dialog.cn-notice')].at(-1)
      window.__oldApply =
        d.querySelector('footer .cn-action')[
          Object.keys(d.querySelector('footer .cn-action')).find((k) => k.startsWith('__reactProps$'))
        ].onClick
    })
    // Change only the synthetic snapshot workspace identity while the modal is open.
    personalWorkspace = 'personal-replacement'
    await p.evaluate(() => window.dispatchEvent(new Event('focus')))
    await p.waitForFunction(() =>
      [...document.querySelectorAll('.st-path p')].some(
        (e) => e.textContent === '/fictional/personal-replacement',
      ),
    )
    await confirm.waitFor({ state: 'hidden' })
    await retained()
    await p.evaluate(() => window.__oldApply())
    await retained()
    await button(dialog, '取消').click()
    await discard.waitFor()
    await button(discard, '放弃修改').click()
    await button(settings, '添加模型服务').click()
    await dialog.waitFor()
    await p.evaluate(() => window.__oldApply())
    assert.equal(await provider().inputValue(), 'custom')
    assert.equal(await name().inputValue(), '')
    noBusiness()
    await button(dialog, '取消').click()
    await dialog.waitFor({ state: 'hidden' })
    // Deliberate mode change after discarding the old form. The disconnected
    // confirmation handler must not modify any form in the new workspace.
    await p.getByRole('tab', { name: '工作区与提醒', exact: true }).click()
    await p.getByRole('button', { name: '切换到演示工作区', exact: true }).click()
    await p.locator('.sa-side').getByRole('button', { name: '设置', exact: true }).click()
    await p.getByRole('tab', { name: '模型与 Agent', exact: true }).click()
    await button(settings, '添加模型服务').click()
    await dialog.waitFor()
    await p.evaluate(() => window.__oldApply())
    assert.equal(await provider().inputValue(), 'custom')
    assert.equal(await name().inputValue(), '')
    noBusiness()
    await button(dialog, '取消').click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await settings.locator('.cn-row').filter({ hasText: saved.name }).count(), 1)
    assert.match(
      await settings.locator('.cn-row').filter({ hasText: saved.name }).textContent(),
      /saved-model/,
    )
    assert.deepEqual(unexpected, [])
    assert.deepEqual(network, [])
    assert.deepEqual(errors, [])
    assert.ok(
      calls.every((x) => !JSON.stringify(x).includes(fakeSecret)),
      'no key-bearing request',
    )
    console.log(
      JSON.stringify({
        result:
          'PASS dirty provider change confirmation; cancel/Escape/all fields preserved; stale old callbacks inert; persisted profile unchanged; no provider/business calls',
        businessWrites: 0,
        sameModeIdentityGuard: true,
        modeTransitionGuard: true,
        languages: 3,
        unexpected,
        network,
        errors,
      }),
    )
  }
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
} finally {
  await browser.close()
}
