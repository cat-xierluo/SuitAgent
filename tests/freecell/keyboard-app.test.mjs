import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const url = process.env.FREECELL_APP_URL,
  entry = process.env.FREECELL_PLAYWRIGHT_ENTRY
const cases = [
  ['zh-CN', 'SuitAgent · 休息一下', '空当接龙', '退一步', '暂停', '继续', '重来', '回工作台'],
  [
    'en-US',
    'SuitAgent · Take a break',
    'FreeCell',
    'Go back',
    'Pause',
    'Continue',
    'Restart',
    'Back to workspace',
  ],
  [
    'ja-JP',
    'SuitAgent · ひと休み',
    'フリーセル',
    '一歩戻る',
    '一時停止',
    '続ける',
    'やり直す',
    'ワークスペースに戻る',
  ],
]
if (!url || !entry) {
  test('FreeCell keyboard needs isolated production App', { skip: true }, () => {})
} else {
  const { chromium } = await import(pathToFileURL(entry).href)
  for (const [lang, brand, title, undo, pause, resume, restart, workspace] of cases)
    test(`actual production FreeCell keyboard ${lang}`, async (t) => {
      const browser = await chromium.launch({
        headless: true,
        executablePath: process.env.FREECELL_CHROMIUM || undefined,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      })
      t.after(() => browser.close())
      const page = await browser.newPage({ viewport: { width: 1120, height: 850 } }),
        outside = [],
        errors = []
      page.on('pageerror', (e) => errors.push(String(e)))
      await page.route('**/*', async (route) => {
        const r = route.request()
        if (!r.url().startsWith(new URL(url).origin + '/') || ['fetch', 'xhr'].includes(r.resourceType())) {
          outside.push(r.url())
          await route.abort()
        } else await route.continue()
      })
      await page.addInitScript((language) => {
        localStorage.setItem('suitagent.language.v1', language)
        const replies = {
          launch_mode: true,
          editor_dirty: null,
          cli_location: { platform: 'other' },
          'app.snapshot': {
            demo: true,
            matters: [],
            events: [],
            version: '0.0.0',
            workspace: 'demo',
            channelPending: 0,
            sidebar: { revision: 0, hidden: [], available: [], showRecent: true },
          },
          'settings.session.get': { tabs: [], revision: 0, active: null },
          'settings.portfolio.get': { views: [], revision: 0, defaultId: null },
          'agent.roles': { roles: [{ roleId: 'writer', name: 'Demo', instruction: '', revision: 1 }] },
          'connection.list': { profiles: [], presets: [], secureSupported: false },
          'connection.routes': { revision: 0, routes: [] },
          'connection.discover': { items: [] },
          'channel.list': { messages: [], bindings: [] },
          'connector.get': { profiles: [], revision: 0, profile: '' },
          'extensions.list': { items: [], origin: 'bundled', serial: 1, commit: 'demo', source: 'demo' },
        }
        window.fixtureUnexpected = []
        window.fixtureCalls = []
        window.__TAURI_INTERNALS__ = {
          invoke: async (cmd, args) => {
            const op = cmd === 'dispatch' ? args.op : cmd
            window.fixtureCalls.push(op)
            if (op === 'settings.session.update' && args.params.tabs.length === 0) return { revision: 1 }
            if (Object.hasOwn(replies, op)) return structuredClone(replies[op])
            window.fixtureUnexpected.push(op)
            throw Error('Unexpected synthetic host operation')
          },
        }
      }, lang)
      await page.goto(url)
      const btn = (name) => page.getByRole('button', { name, exact: true }),
        logo = btn(brand)
      await logo.waitFor()
      const editor = page.locator('.ah-compose textarea')
      await editor.fill('synthetic unfinished draft')
      const beforeStorage = await page.evaluate(() => ({ ...localStorage }))
      await logo.click()
      await page.getByRole('button', { name: new RegExp(title) }).click()
      const dialog = page.getByRole('dialog', { name: title, exact: true })
      await dialog.waitFor()
      const board = dialog.locator('.fc-board')
      const tableau = (i) => board.locator('.fc-column').nth(i).locator('button'),
        top = (i) => board.locator('.fc-slots button').nth(i),
        focus = (loc) => loc.evaluate((el) => el === document.activeElement)
      assert.equal(await board.locator('button').count(), 16)
      assert.equal(await focus(tableau(0)), true)
      // Prove keyboard focus moves spatially rather than scrolling or changing the deal.
      await tableau(0).focus()
      const initial = await tableau(0).getAttribute('aria-label')
      await page.keyboard.press('ArrowUp')
      assert.equal(await focus(top(0)), true)
      await page.keyboard.press('End')
      assert.equal(await focus(top(7)), true)
      await page.keyboard.press('ArrowRight')
      assert.equal(await focus(top(7)), true)
      await page.keyboard.press('ArrowDown')
      assert.equal(await focus(tableau(7)), true)
      await page.keyboard.press('Home')
      assert.equal(await focus(tableau(0)), true)
      await page.keyboard.press('Control+Home')
      assert.equal(await focus(top(0)), true)
      await page.keyboard.press('Control+End')
      assert.equal(await focus(tableau(7)), true)
      await page.keyboard.press('Home')
      assert.equal(await focus(tableau(0)), true)
      assert.equal(await board.locator('button[tabindex="0"]').count(), 1)
      assert.equal(await board.locator('button[tabindex="-1"]').count(), 15)
      assert.equal(await board.locator('.fc-tableau .filled').count(), 52)
      await page.keyboard.press('Enter')
      assert.equal(await tableau(0).getAttribute('aria-pressed'), 'true')
      await page.keyboard.press('ArrowUp')
      assert.equal(await tableau(0).getAttribute('aria-pressed'), 'true')
      assert.equal(await focus(top(0)), true)
      const outline = await top(0).evaluate((n) => getComputedStyle(n).outlineStyle),
        selectedOutline = await tableau(0).evaluate((n) => getComputedStyle(n).outlineStyle)
      assert.equal(outline, 'dashed')
      assert.equal(selectedOutline, 'solid')
      await page.keyboard.press('Space')
      assert.equal(await board.locator('.fc-tableau .filled').count(), 51)
      assert.equal(await top(0).getAttribute('aria-pressed'), 'false')
      assert.equal(await focus(top(0)), true)
      await btn(undo).click()
      assert.equal(await tableau(0).getAttribute('aria-label'), initial)
      assert.equal(await board.locator('.fc-tableau .filled').count(), 52)
      await btn(pause).click()
      assert.equal(await board.locator('button:disabled').count(), 16)
      await btn(resume).click()
      assert.equal(await board.locator('button[tabindex="0"]').count(), 1)
      // Narrow modal keeps pixel cards and arrows reachable, without affecting caller draft.
      await page.setViewportSize({ width: 360, height: 540 })
      await tableau(0).focus()
      await page.keyboard.press('End')
      assert.equal(await focus(tableau(7)), true)
      await page.keyboard.press('ArrowUp')
      assert.equal(await focus(top(7)), true)
      const rect = await dialog.boundingBox()
      assert.ok(rect.x >= 0 && rect.x + rect.width <= 360)
      await btn(restart).click()
      assert.equal(await tableau(0).getAttribute('aria-label'), initial)
      assert.equal(await board.locator('button[tabindex="0"]').count(), 1)
      await page.keyboard.press('Escape')
      assert.equal(await editor.inputValue(), 'synthetic unfinished draft')
      assert.equal(await focus(logo), true)
      await logo.click()
      await page.getByRole('button', { name: new RegExp(title) }).click()
      await btn(workspace).click()
      assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), beforeStorage)
      assert.deepEqual(await page.evaluate(() => window.fixtureUnexpected), [])
      assert.deepEqual(errors, [])
      assert.deepEqual(outside, [])
    })
}
