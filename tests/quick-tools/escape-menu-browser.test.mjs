import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const url = process.env.QUICK_TOOLS_FIXTURE_URL
const modulePath = process.env.QUICK_TOOLS_PLAYWRIGHT_ENTRY
const pinBase = 'suitagent.legal-tools.pins.v1.'
const pins = {
  [pinBase + 'personal']: JSON.stringify(['period', 'fee']),
  [pinBase + 'demo']: JSON.stringify(['period', 'interest', 'delay']),
}

if (!url || !modulePath) {
  test('Quick tools Escape/menu browser requires its isolated fixture', { skip: true }, () => {})
} else {
  const { chromium } = await import(pathToFileURL(modulePath).href)
  for (const mode of ['personal', 'demo']) {
    test(`真实浏览器：${mode} 模式快捷工具与选择菜单的 Escape 顺序及实际回焦`, async (t) => {
      const browser = await chromium.launch({
        headless: true,
        executablePath: process.env.QUICK_TOOLS_CHROMIUM || undefined,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      })
      t.after(() => browser.close())
      const context = await browser.newContext({ viewport: { width: 1120, height: 850 } })
      const p = await context.newPage(),
        unexpected = []
      const fixtureUrl = new URL(url)
      assert.ok(
        fixtureUrl.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(fixtureUrl.hostname),
      )
      const origin = fixtureUrl.origin
      // The test is entirely local; no account, original workspace or network business request.
      await p.route('**/*', async (r) => {
        const request = r.request()
        if (!request.url().startsWith(origin + '/') || ['fetch', 'xhr'].includes(request.resourceType())) {
          unexpected.push(request.url())
          await r.abort()
          return
        }
        await r.continue()
      })
      await p.addInitScript(
        ({ origin, pins }) => {
          if (location.origin !== origin) return
          for (const [key, value] of Object.entries(pins)) localStorage.setItem(key, value)
        },
        { origin, pins },
      )
      const fixture = new URL(url)
      fixture.searchParams.set('escape-menu', mode)
      p.setDefaultTimeout(12_000)
      await p.goto(fixture.href)
      const launch = p.getByRole('button', { name: '快捷工具', exact: true })
      const panel = p.locator('.qt-panel')
      const close = panel.getByRole('button', { name: '收起快捷工具', exact: true })
      const select = panel
        .locator('.qt-calculator label')
        .filter({ hasText: '期间计算口径' })
        .locator('select')
      const menu = p.getByRole('listbox', { name: '期间计算口径', exact: true })
      await launch.waitFor()
      // Observe only after fixture initialization, including writes that would
      // restore the same values. Keep the real storage methods and DOM intact.
      const before = await p.evaluate(() => {
        const snapshot = () => ({
          local: Object.fromEntries(Object.entries(localStorage)),
          session: Object.fromEntries(Object.entries(sessionStorage)),
        })
        const counts = { input: 0, change: 0, writes: [] }
        document.addEventListener('input', () => counts.input++, true)
        document.addEventListener('change', () => counts.change++, true)
        for (const method of ['setItem', 'removeItem', 'clear']) {
          const original = Storage.prototype[method]
          Storage.prototype[method] = function (...args) {
            counts.writes.push({ method, area: this === localStorage ? 'local' : 'session' })
            return Reflect.apply(original, this, args)
          }
        }
        window.__quickToolsEscapeObservation = { counts, snapshot }
        return snapshot()
      })
      assert.deepEqual(before.local, { ...pins, 'suitagent.language.v1': 'zh-CN' })
      assert.deepEqual(before.session, {})

      const focused = async (locator) =>
        assert.equal(await locator.evaluate((node) => document.activeElement === node), true)
      const pinOrder = JSON.parse(pins[pinBase + mode])
      async function openDrawer() {
        await p.keyboard.press('Enter')
        await panel.waitFor({ state: 'visible' })
        await focused(close)
        assert.equal(await launch.getAttribute('aria-expanded'), 'true')
        assert.deepEqual(
          await panel.locator('.qt-row').evaluateAll((rows) => rows.map((r) => r.dataset.toolId)),
          pinOrder,
        )
      }
      async function tabToRule() {
        // Starting at the close button, Tab traverses the actual pinned tools
        // then reaches the first control of the selected period calculator.
        for (const id of pinOrder) {
          await p.keyboard.press('Tab')
          await focused(panel.locator(`[data-tool-id="${id}"] .qt-tool`))
        }
        await p.keyboard.press('Tab')
        await focused(select)
        assert.equal(
          await select.evaluate((node) => node.labels[0].firstChild.textContent.trim()),
          '期间计算口径',
        )
        assert.equal(await select.inputValue(), 'civil')
      }
      await p.keyboard.press('Tab')
      await focused(launch)
      await openDrawer()
      await tabToRule()
      await p.keyboard.press('F4')
      await menu.waitFor({ state: 'visible' })
      assert.equal(await menu.evaluate((node) => node.matches(':popover-open')), true)
      await focused(menu)
      const civilOption = menu.getByRole('option', { name: /民法普通期间/ })
      const procedureOption = menu.getByRole('option', { name: /民事诉讼期间/ })
      assert.equal(await civilOption.getAttribute('aria-selected'), 'true')
      assert.equal(await civilOption.getAttribute('data-current'), 'true')
      const civilId = await civilOption.getAttribute('id')
      assert.equal(await menu.getAttribute('aria-activedescendant'), civilId)
      await p.keyboard.press('End')
      assert.equal(await procedureOption.getAttribute('data-current'), 'true')
      assert.equal(await menu.getAttribute('aria-activedescendant'), await procedureOption.getAttribute('id'))
      assert.equal(await procedureOption.getAttribute('aria-selected'), 'false')
      assert.equal(await civilOption.getAttribute('aria-selected'), 'true')
      assert.equal(await select.inputValue(), 'civil')
      await focused(menu)
      // The first Escape dismisses only the popover, without selecting End.
      await p.keyboard.press('Escape')
      await menu.waitFor({ state: 'detached' })
      assert.equal(await panel.isVisible(), true)
      assert.equal(await launch.getAttribute('aria-expanded'), 'true')
      await focused(select)
      assert.equal(await select.inputValue(), 'civil')
      // The next Escape reaches the drawer and restores the actual launcher.
      await p.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      assert.equal(await launch.getAttribute('aria-expanded'), 'false')
      await focused(launch)

      // No menu: the same select receives a single Escape and closes the drawer.
      await openDrawer()
      await tabToRule()
      assert.equal(await menu.count(), 0)
      await p.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      assert.equal(await launch.getAttribute('aria-expanded'), 'false')
      await focused(launch)
      assert.equal(await menu.count(), 0)

      const observed = await p.evaluate(() => {
        const { counts, snapshot } = window.__quickToolsEscapeObservation
        return { counts, after: snapshot() }
      })
      assert.deepEqual(observed.counts, { input: 0, change: 0, writes: [] })
      assert.deepEqual(observed.after, before)
      assert.deepEqual(unexpected, [])
      t.diagnostic(
        'menu Escape → select; drawer Escape → launcher; single Escape → launcher; civil unchanged; input=0 change=0 post-init writes=0; both pin slots unchanged; external/business requests=0',
      )
    })
  }
}
