import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const address = process.env.POINTER_INPUT_TEST_URL
const playwright = process.env.POINTER_INPUT_PLAYWRIGHT_ENTRY
if (!address || !playwright) throw Error('Set POINTER_INPUT_TEST_URL and POINTER_INPUT_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw Error('loopback preview only')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.POINTER_INPUT_CHROMIUM || undefined,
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
  let event = 0,
    personalWorkspace = 'personal'
  await p.exposeFunction('__bridge', async (cmd, args) => {
    // Reject key-bearing operations even in the fictional harness.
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
    if (!localStorage.getItem('suitagent.appearance.v1'))
      localStorage.setItem(
        'suitagent.appearance.v1',
        JSON.stringify({ look: 'matrix', timing: 'brief', pointer: 'follow' }),
      )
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
  const composer = p.locator('.ah-compose:visible')
  const text = composer.getByLabel('向 SuitAgent 交办', { exact: true })
  const effects = p.locator('canvas.dm-echo')
  const clickEffect = p.locator('canvas.dm-echo[data-kind="click"]')
  const moveEffect = p.locator('canvas.dm-echo[data-kind="move"]')
  const clear = async () => {
    await p.waitForFunction(() => document.querySelectorAll('canvas.dm-echo').length === 0, { timeout: 3000 })
  }
  const center = async (target) => {
    const rect = await target.boundingBox()
    assert.ok(rect && rect.width && rect.height)
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  }
  const moveInside = async (target) => {
    const point = await center(target)
    await p.mouse.move(point.x - 5, point.y)
    await p.mouse.move(point.x + 5, point.y)
  }
  await text.waitFor()
  await clear()
  await moveInside(text)
  if (baseline) {
    await moveEffect.waitFor()
    await text.click()
    await clickEffect.waitFor()
    console.log(
      'baseline RED: regular textarea produces actual move and click decoration while entering a draft',
    )
  } else {
    await p.waitForTimeout(70)
    assert.equal(await effects.count(), 0)
    await text.click()
    await p.waitForTimeout(70)
    assert.equal(await effects.count(), 0)
    await p.keyboard.type('Fictional pointer input')
    assert.equal(await text.inputValue(), 'Fictional pointer input')
    const choose = composer.getByRole('button', { name: '选择案件', exact: true })
    await moveInside(choose)
    await moveEffect.waitFor()
    const surface = await moveEffect.evaluate((el) => ({
      pointer: getComputedStyle(el).pointerEvents,
      hidden: el.getAttribute('aria-hidden'),
    }))
    assert.deepEqual(surface, { pointer: 'none', hidden: 'true' })
    await choose.click()
    await clickEffect.waitFor()
    await composer.getByRole('button', { name: '新案建档', exact: true }).click()
    const input = composer.getByLabel('新案名称', { exact: true })
    const select = composer.getByLabel('新案类型', { exact: true })
    await input.waitFor()
    await moveInside(input)
    assert.equal(await effects.count(), 0, 'entering input clears already-present feedback')
    await input.click()
    await p.waitForTimeout(60)
    assert.equal(await effects.count(), 0)
    await p.keyboard.type('Fictional case name')
    assert.equal(await input.inputValue(), 'Fictional case name')
    await moveInside(select)
    await p.waitForTimeout(60)
    assert.equal(await effects.count(), 0)
    // Pointerdown on the actual native select DOM control without opening a native popup.
    await select.dispatchEvent('pointerdown', {
      pointerType: 'mouse',
      isPrimary: true,
      buttons: 1,
      button: 0,
    })
    assert.equal(await effects.count(), 0)
    await select.selectOption('非诉')
    assert.equal(await select.inputValue(), '非诉')
    await p.locator('button[title="取消建档"]').click()
    assert.equal(await text.inputValue(), 'Fictional pointer input')
    await clear()
    for (const pointer of ['click', 'vivid', 'off']) {
      await p.evaluate(
        (pointer) =>
          localStorage.setItem(
            'suitagent.appearance.v1',
            JSON.stringify({ look: 'matrix', timing: 'brief', pointer }),
          ),
        pointer,
      )
      await p.reload()
      await text.waitFor()
      assert.equal(await p.locator('html').getAttribute('data-pointer'), pointer)
      await moveInside(text)
      await text.click()
      await p.waitForTimeout(50)
      assert.equal(await effects.count(), 0, pointer + ' editable only')
      await moveInside(choose)
      if (pointer === 'vivid') await moveEffect.waitFor()
      else {
        await p.waitForTimeout(60)
        assert.equal(await effects.count(), 0)
      }
      await choose.click()
      if (pointer === 'off') {
        await p.waitForTimeout(60)
        assert.equal(await effects.count(), 0)
      } else await clickEffect.waitFor()
      assert.equal(await p.locator('html').getAttribute('data-skin'), 'matrix')
      assert.equal(
        await p.evaluate(() => JSON.parse(localStorage.getItem('suitagent.appearance.v1')).pointer),
        pointer,
      )
    }
    await p.evaluate(() =>
      localStorage.setItem(
        'suitagent.appearance.v1',
        JSON.stringify({ look: 'matrix', timing: 'brief', pointer: 'vivid' }),
      ),
    )
    await p.reload()
    await text.waitFor()
    await moveInside(choose)
    await moveEffect.waitFor()
    await p.emulateMedia({ reducedMotion: 'reduce' })
    await p.waitForFunction(
      () =>
        document.documentElement.dataset.pointer === 'off' &&
        document.querySelectorAll('canvas.dm-echo').length === 0,
    )
    await moveInside(choose)
    await choose.click()
    await text.click()
    await p.waitForTimeout(60)
    assert.equal(await effects.count(), 0)
    assert.equal(await p.locator('html').getAttribute('data-motion'), 'still')
    assert.equal(
      await p.evaluate(() => JSON.parse(localStorage.getItem('suitagent.appearance.v1')).pointer),
      'vivid',
    )
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await p.waitForFunction(() => document.documentElement.dataset.pointer === 'vivid')
    // Complement the real App form controls with temporary synthetic DOM editing surfaces.
    await p.evaluate(() => {
      const fixture = document.createElement('div')
      fixture.id = 'pointer-editable-fixture'
      Object.assign(fixture.style, {
        position: 'fixed',
        top: '80px',
        left: '80px',
        zIndex: '2147483500',
        background: 'white',
      })
      for (const value of ['', 'true', 'plaintext-only', 'false']) {
        const field = document.createElement('div')
        field.contentEditable = value || 'true'
        if (value === '') field.setAttribute('contenteditable', '')
        field.setAttribute('data-editable-value', value)
        field.textContent = 'Fictional editable fixture'
        Object.assign(field.style, { width: '180px', height: '40px' })
        fixture.append(field)
      }
      document.body.append(fixture)
    })
    for (const value of ['', 'true', 'plaintext-only']) {
      const field = p.locator('#pointer-editable-fixture [data-editable-value=' + JSON.stringify(value) + ']')
      await moveInside(field)
      await field.click()
      await p.waitForTimeout(50)
      assert.equal(await effects.count(), 0, 'contenteditable ' + value)
    }
    const nonEditable = p.locator('#pointer-editable-fixture [data-editable-value="false"]')
    await moveInside(nonEditable)
    await moveEffect.waitFor()
    await nonEditable.click()
    await clickEffect.waitFor()
    await p.locator('#pointer-editable-fixture').evaluate((node) => node.remove())
    console.log(
      'Protected actual textarea/input/select, normal pixel move/click, all saved modes, reduced motion and draft typing PASS',
    )
  }
  assert.deepEqual(unexpected, [])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  assert.deepEqual(
    calls.filter((x) =>
      [
        'matter.create',
        'file.import',
        'agent.assign',
        'agent.run',
        'connection.preview',
        'connection.generate',
      ].includes(x.op),
    ),
    [],
  )
  console.log('No case/agent/provider operation or network requests')
} finally {
  await browser.close()
}
