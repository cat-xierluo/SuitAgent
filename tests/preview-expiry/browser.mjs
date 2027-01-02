import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const baseline = process.argv.includes('--baseline')
const address = process.env.PREVIEW_EXPIRY_TEST_URL
const playwright = process.env.PREVIEW_EXPIRY_PLAYWRIGHT_ENTRY
if (!address || !playwright)
  throw new Error('Set PREVIEW_EXPIRY_TEST_URL and PREVIEW_EXPIRY_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw new Error('Use only the isolated loopback production preview')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.PREVIEW_EXPIRY_CHROMIUM || undefined,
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
  const now = Date.parse('2027-01-02T05:00:00Z')
  await p.clock.install({ time: new Date(now) })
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
    protocol: 'chat',
    keyMode: 'none',
    hasKey: false,
    keyState: 'none',
    model: 'fixture-model',
    models: ['fixture-model'],
    status: 'saved',
  }
  let expiry = now / 1000 + 600,
    sequence = 0,
    generateHold = false,
    release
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
        case 'connection.routes':
          return { revision: 1, routes: [] }
        case 'connection.preview':
          return {
            approvalId: 'fictional-ticket-' + ++sequence,
            sourceStamp: 'fictional-stamp',
            name: profile.name,
            kind: 'api',
            protocol: 'chat',
            destination: profile.baseUrl,
            model: profile.model,
            system: 'fictional',
            prompt: 'fictional',
            body: {},
            stdin: null,
            sources: [],
            uncertain: false,
            expiresAt: expiry,
          }
        case 'connection.dismiss':
          return null
        case 'connection.generate':
          if (generateHold) {
            generateHold = false
            return await new Promise((_, reject) => {
              release = () => reject(Error('fictional issued result unavailable'))
            })
          }
          throw Error('fictional expired backend refusal')
      }
    unexpected.push({ cmd, args })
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
  await p.locator('.sa-side').getByRole('button', { name: '助理任务', exact: true }).click()
  await p.locator('.ag-task').filter({ hasText: 'SYNTHETIC-TASK' }).click()
  const run = p.locator('.cn-run:visible'),
    button = (s, n) => s.getByRole('button', { name: n, exact: true }),
    sheet = p.getByRole('dialog', { name: '确认发送内容' })
  const select = run.getByLabel('接入方式', { exact: true })
  await select.selectOption(profile.id)
  const gen = () => calls.filter((x) => x.cmd === 'dispatch' && x.args.op === 'connection.generate')
  const previews = () => calls.filter((x) => x.cmd === 'dispatch' && x.args.op === 'connection.preview')
  const dismisses = () => calls.filter((x) => x.cmd === 'dispatch' && x.args.op === 'connection.dismiss')
  const wait = async (fn) => {
    for (let i = 0; i < 100; i++) {
      if (await fn()) return
      await p.waitForTimeout(40)
    }
    throw Error('condition timeout')
  }
  const open = async () => {
    await button(run, '预览发送').click()
    await sheet.waitFor()
  }
  const browserNow = () => p.evaluate(() => Date.now())
  await open()
  assert.equal(await button(sheet, '确认发送').isDisabled(), false)
  await p.clock.fastForward(601000)
  if (baseline) {
    assert.equal(await button(sheet, '确认发送').isDisabled(), false)
    await button(sheet, '确认发送').click()
    await wait(() => gen().length === 1)
    await run.getByRole('alert').waitFor()
    assert.match(await run.getByRole('alert').textContent(), /请先核对任务与服务记录/)
    console.log(
      'RED current main: expired synthetic approval remained clickable and invoked one local mock generate, then generic unknown-result warning',
    )
  } else {
    assert.equal(await button(sheet, '确认发送').isDisabled(), true)
    assert.match(await sheet.getByRole('status').textContent(), /本次预览已过期/)
    assert.equal(gen().length, 0)
    await button(sheet, '取消').click()
    await sheet.waitFor({ state: 'hidden' })
    assert.equal(dismisses().length, 1)
    assert.equal(previews().length, 1)
    // Malformed deadline: no preview confirmation, explicit warning, no generation.
    expiry = null
    await button(run, '预览发送').click()
    await run.getByRole('alert').waitFor()
    assert.match(await run.getByRole('alert').textContent(), /期限无法核对/)
    assert.equal(await sheet.count(), 0)
    assert.equal(gen().length, 0)
    assert.equal(dismisses().length, 2)
    // Clock jumps forward without waiting for timer. Click must revalidate locally.
    expiry = Math.floor((await browserNow()) / 1000) + 600
    await open()
    await p.clock.setSystemTime(new Date((expiry + 1) * 1000))
    await button(sheet, '确认发送').click()
    await wait(async () => await button(sheet, '确认发送').isDisabled())
    assert.equal(gen().length, 0)
    // Correct wall time before the original monotonic window expires.
    // This very ticket must never return to the confirmable state.
    await p.clock.setSystemTime(new Date((expiry - 300) * 1000))
    await p.evaluate(() => window.dispatchEvent(new Event('focus')))
    await p.waitForTimeout(100)
    assert.equal(await button(sheet, '确认发送').isDisabled(), true)
    assert.match(await sheet.getByRole('status').textContent(), /本次预览已过期/)
    assert.equal(gen().length, 0)
    await button(sheet, '取消').click()
    // Wall clock backwards cannot extend monotonic window.
    expiry = Math.floor((await browserNow()) / 1000) + 600
    await open()
    await p.clock.setSystemTime(new Date((expiry - 1200) * 1000))
    await p.clock.fastForward(601000)
    assert.equal(await button(sheet, '确认发送').isDisabled(), true)
    assert.equal(gen().length, 0)
    await button(sheet, '取消').click()
    // Fresh preview is required and may be deliberately dispatched exactly once.
    expiry = Math.floor((await browserNow()) / 1000) + 600
    await open()
    generateHold = true
    await button(sheet, '确认发送').click()
    await wait(() => gen().length === 1 && !!release)
    const issued = gen()[0].args.params
    assert.equal(issued.approvalId, 'fictional-ticket-' + sequence)
    assert.equal(issued.confirm, true)
    await p.clock.fastForward(601000)
    assert.match(await sheet.getByRole('status').textContent(), /已提交/)
    release()
    await run.getByRole('alert').waitFor()
    assert.match(await run.getByRole('alert').textContent(), /请先核对任务与服务记录/)
    assert.equal(gen().length, 1)
    assert.deepEqual(unexpected, [])
    assert.deepEqual(network, [])
    assert.deepEqual(errors, [])
    console.log(
      JSON.stringify({
        result:
          'PASS explicit expiration, invalid deadline, forward/backward clock, fresh preview and already-issued unknown handling',
        previews: previews().length,
        dismisses: dismisses().length,
        syntheticGenerate: gen().length,
        unexpected,
        network,
        errors,
      }),
    )
  }
} catch (e) {
  console.error(e)
  process.exitCode = 1
} finally {
  await browser.close()
}
