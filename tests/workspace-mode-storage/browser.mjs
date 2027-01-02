import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const address = process.env.WORKSPACE_MODE_TEST_URL
const playwright = process.env.WORKSPACE_MODE_PLAYWRIGHT_ENTRY
if (!address || !playwright)
  throw new Error('Set WORKSPACE_MODE_TEST_URL and WORKSPACE_MODE_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw new Error('Use only the isolated loopback production preview')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.WORKSPACE_MODE_CHROMIUM || undefined,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const modeKey = 'sa.mode'
const portfolioKey = 'suitagent.portfolio.view.v1'
const scenarios = [
  { name: 'normal persistence', saved: 'demo', initial: true, next: false, reload: false },
  { name: 'mode read throws', saved: 'demo', read: true, initial: false, next: true, reload: false },
  {
    name: 'forced demo precedes storage read',
    saved: 'personal',
    forced: true,
    read: true,
    initial: true,
    next: false,
    reload: true,
  },
  {
    name: 'mode write throws, cleanup still runs',
    saved: 'personal',
    write: true,
    initial: false,
    next: true,
    reload: false,
  },
  {
    name: 'session removal throws, mode still persists',
    saved: 'personal',
    remove: true,
    initial: false,
    next: true,
    reload: true,
  },
  {
    name: 'both storage object getters throw',
    saved: 'demo',
    property: true,
    initial: false,
    next: true,
    reload: false,
  },
  { name: 'native launch failure remains distinct', saved: 'demo', nativeFailure: true },
]
const available = ['home', 'today', 'cases', 'projects', 'files', 'calendar', 'agents', 'legal-tools']

try {
  for (const scenario of scenarios) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    try {
      const p = await context.newPage()
      const calls = [],
        network = [],
        errors = [],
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
      let event = 0
      await p.exposeFunction('__bridge', async (cmd, args) => {
        calls.push({ cmd, args })
        if (cmd === 'launch_mode') {
          if (scenario.nativeFailure) throw Error('synthetic launch service unavailable')
          return !!scenario.forced
        }
        if (cmd === 'plugin:event|listen') return ++event
        if (cmd === 'plugin:event|unlisten' || cmd === 'editor_dirty') return null
        if (cmd === 'dispatch')
          switch (args.op) {
            case 'app.snapshot':
              return {
                demo: args.demo,
                workspace: args.demo ? '/fictional/demo' : '/fictional/personal',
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
              return { profiles: [], presets: [], secureSupported: false }
            case 'reminders.sync':
              return { enabled: false, problem: false, message: '', scheduled: 0, pending: 0, events: {} }
            case 'agent.roles':
            case 'agent.list':
              return { roles: [], tasks: [] }
          }
        unexpected.push({ cmd, args })
        throw Error('unexpected ' + cmd + ': ' + args?.op)
      })
      await p.addInitScript(
        ({ scenario, modeKey, portfolioKey }) => {
          const local = window.localStorage,
            session = window.sessionStorage
          const original = {
            get: Storage.prototype.getItem,
            set: Storage.prototype.setItem,
            remove: Storage.prototype.removeItem,
          }
          // Seed once per isolated profile so reload tests read actual persisted values.
          if (!original.get.call(session, 'fixture.initialized')) {
            original.set.call(session, 'fixture.initialized', 'yes')
            original.set.call(local, modeKey, scenario.saved)
            original.set.call(local, 'suitagent.language.v1', 'zh-CN')
            original.set.call(local, 'fixture.local', 'untouched')
            original.set.call(session, 'fixture.session', 'untouched')
            original.set.call(session, portfolioKey, 'fixture-old-portfolio')
            for (const mode of ['personal', 'demo'])
              original.set.call(
                local,
                'suitagent.agent-guide.v1.' + mode,
                JSON.stringify({ step: 0, status: 'skipped' }),
              )
          }
          const operations = []
          const blocked = () => new DOMException('Synthetic preference store unavailable', 'SecurityError')
          Storage.prototype.getItem = function (key) {
            if (this === local && key === modeKey) {
              operations.push(['read'])
              if (scenario.read) throw blocked()
            }
            return Reflect.apply(original.get, this, arguments)
          }
          Storage.prototype.setItem = function (key, value) {
            if (this === local && key === modeKey) {
              operations.push(['write', value])
              if (scenario.write) throw blocked()
            }
            return Reflect.apply(original.set, this, arguments)
          }
          Storage.prototype.removeItem = function (key) {
            if (this === session && key === portfolioKey) {
              operations.push(['remove'])
              if (scenario.remove) throw blocked()
            }
            return Reflect.apply(original.remove, this, arguments)
          }
          if (scenario.property) {
            for (const key of ['localStorage', 'sessionStorage'])
              Object.defineProperty(window, key, {
                configurable: true,
                get() {
                  throw blocked()
                },
              })
          }
          window.__modeStorageFixture = () => ({
            mode: original.get.call(local, modeKey),
            portfolio: original.get.call(session, portfolioKey),
            localSentinel: original.get.call(local, 'fixture.local'),
            sessionSentinel: original.get.call(session, 'fixture.session'),
            operations: operations.slice(),
          })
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
        },
        { scenario, modeKey, portfolioKey },
      )
      await p.goto(url)
      const storage = () => p.evaluate(() => window.__modeStorageFixture())
      const snapshots = () => calls.filter((x) => x.cmd === 'dispatch' && x.args.op === 'app.snapshot')
      const profile = p.locator('.sa-profile')
      async function assertMode(demo) {
        const label = demo ? '演示工作区' : '个人工作区'
        await profile.getByText(label, { exact: true }).waitFor()
        assert.equal(await profile.isVisible(), true)
        assert.equal(snapshots().at(-1)?.args.demo, demo)
        assert.equal(await p.getByText('请从 SuitAgent 桌面端打开工作区', { exact: true }).count(), 0)
        assert.equal(await p.getByText('无法显示此页面', { exact: true }).count(), 0)
      }
      async function switchMode(next) {
        await profile.click()
        const area = p.getByRole('region', { name: '当前工作区' })
        const button = area.getByRole('button', { name: next ? '切换到演示工作区' : '切换到个人工作区' })
        await button.click()
        await assertMode(next)
      }
      if (scenario.nativeFailure) {
        await p.getByText('请从 SuitAgent 桌面端打开工作区', { exact: true }).waitFor()
        assert.equal(snapshots().length, 0)
        assert.deepEqual((await storage()).operations, [])
      } else {
        await assertMode(scenario.initial)
        const before = await storage()
        assert.equal(before.mode, scenario.saved)
        assert.equal(before.portfolio, 'fixture-old-portfolio')
        assert.deepEqual(before.operations, scenario.forced || scenario.property ? [] : [['read']])
        await switchMode(scenario.next)
        const after = await storage()
        assert.equal(
          after.mode,
          scenario.write || scenario.property ? scenario.saved : scenario.next ? 'demo' : 'personal',
        )
        assert.equal(after.portfolio, scenario.remove || scenario.property ? 'fixture-old-portfolio' : null)
        assert.equal(after.localSentinel, 'untouched')
        assert.equal(after.sessionSentinel, 'untouched')
        assert.deepEqual(
          after.operations,
          scenario.property
            ? []
            : [...before.operations, ['write', scenario.next ? 'demo' : 'personal'], ['remove']],
        )
        await p.reload()
        await assertMode(scenario.reload)
        // Normal mode restores both directions; failure cases still allow
        // repeated transitions in the current window without a saved claim.
        await switchMode(!scenario.reload)
        if (scenario.name === 'normal persistence') {
          assert.equal((await storage()).mode, 'demo')
          await p.reload()
          await assertMode(true)
        }
      }
      assert.deepEqual(unexpected, [])
      assert.deepEqual(network, [])
      assert.deepEqual(errors, [])
      console.log(scenario.name + ': PASS')
    } finally {
      await context.close()
    }
  }
} finally {
  await browser.close()
}
