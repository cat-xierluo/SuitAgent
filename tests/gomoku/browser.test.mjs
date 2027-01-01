import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const url = process.env.GOMOKU_FIXTURE_URL,
  entry = process.env.GOMOKU_PLAYWRIGHT_ENTRY
const appUrl = process.env.GOMOKU_APP_URL
if (!url || !entry) {
  test('Gomoku browser needs its isolated fixture', { skip: true }, () => {})
} else {
  const { chromium } = await import(pathToFileURL(entry).href)
  async function open(t, address) {
    const browser = await chromium.launch({
      executablePath: process.env.GOMOKU_CHROMIUM || undefined,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1120, height: 850 } }),
      unexpected = [],
      errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.route('**/*', async (route) => {
      const request = route.request()
      if (
        !request.url().startsWith(new URL(address).origin + '/') ||
        ['fetch', 'xhr'].includes(request.resourceType())
      ) {
        unexpected.push(request.url())
        await route.abort()
      } else await route.continue()
    })
    return { page, unexpected, errors }
  }
  const cell = (page, n) => page.locator(`.gm-cell[data-cell="${n}"]`)
  const count = (page) => page.locator('.gm-cell[data-stone]').count()
  const btn = (page, name) => page.getByRole('button', { name, exact: true })
  const logo = (page) => btn(page, 'SuitAgent · 休息一下')
  const launch = (page) => page.getByRole('button', { name: /五子棋/ })
  const turn = (page) => page.locator('.gm-summary').textContent()

  test('真实浏览器：点阵五子棋双人落子、键盘、暂停、悔棋、获胜、原工作草稿及三语窄窗', async (t) => {
    const { page, unexpected, errors } = await open(t, url)
    await page.goto(url)
    const editor = page.getByRole('textbox', { name: 'fixture editor' })
    await editor.fill('unfinished synthetic draft')
    const storage = await page.evaluate(() => ({ ...localStorage }))
    await logo(page).click()
    assert.equal(
      await page.getByRole('button', { name: /空当接龙/ }).evaluate((n) => n === document.activeElement),
      true,
    )
    await launch(page).click()
    const board = page.getByRole('group', { name: '十五路棋盘' })
    await board.waitFor()
    assert.equal(await board.locator('.gm-cell').count(), 225)
    assert.equal(await board.locator('.gm-cell[tabindex="0"]').count(), 1)
    assert.equal(await cell(page, 112).evaluate((n) => n === document.activeElement), true)
    assert.match(await turn(page), /轮到黑棋/)
    await cell(page, 112).press('Enter')
    assert.equal(await cell(page, 112).getAttribute('data-stone'), 'black')
    assert.match(await turn(page), /轮到白棋/)
    await cell(page, 112).press('ArrowRight')
    assert.equal(await cell(page, 113).evaluate((n) => n === document.activeElement), true)
    await cell(page, 113).press('Space')
    assert.equal(await cell(page, 113).getAttribute('data-stone'), 'white')
    assert.equal(await count(page), 2)
    await cell(page, 112).click({ force: true })
    assert.equal(await count(page), 2)
    await cell(page, 112).press('Home')
    assert.equal(await cell(page, 105).evaluate((n) => n === document.activeElement), true)
    await cell(page, 105).press('End')
    assert.equal(await cell(page, 119).evaluate((n) => n === document.activeElement), true)
    await btn(page, '退一步').click()
    assert.equal(await count(page), 1)
    assert.match(await turn(page), /轮到白棋/)
    await btn(page, '暂停').click()
    assert.equal(await btn(page, '退一步').isDisabled(), true)
    await cell(page, 111).click({ force: true })
    assert.equal(await count(page), 1)
    assert.match(await turn(page), /已暂停/)
    await btn(page, '继续').click()
    await page.keyboard.press('Escape')
    assert.equal(await logo(page).evaluate((n) => n === document.activeElement), true)
    assert.equal(await editor.inputValue(), 'unfinished synthetic draft')
    await logo(page).click()
    await launch(page).click()
    assert.equal(await count(page), 1)
    await btn(page, '重来').click()
    assert.equal(await count(page), 0)
    assert.match(await turn(page), /轮到黑棋/)
    for (let i = 0; i < 5; i++) {
      await cell(page, i).click()
      if (i < 4) await cell(page, 210 + 2 * i).click()
    }
    assert.match(await turn(page), /黑棋获胜/)
    assert.equal(await page.locator('.gm-cell[data-win]').count(), 5)
    assert.equal(await page.locator('.gm-cell[data-last]').count(), 1)
    assert.equal(await count(page), 9)
    await cell(page, 5).click({ force: true })
    assert.equal(await count(page), 9)
    await btn(page, '退一步').click()
    assert.equal(await count(page), 8)
    assert.equal(await page.locator('.gm-cell[data-win]').count(), 0)
    assert.match(await turn(page), /轮到黑棋/)
    await btn(page, '返回游戏选择').click()
    await page.getByRole('button', { name: /小猫摘星/ }).click()
    await page.locator('.sb-night').waitFor()
    await page.keyboard.press('Escape')
    await logo(page).click()
    await launch(page).click()
    assert.equal(await count(page), 8)
    await btn(page, '回工作台').click()
    assert.equal(await editor.inputValue(), 'unfinished synthetic draft')
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), storage)
    for (const [lang, skin, brand, title] of [
      ['en-US', 'matrix', 'SuitAgent · Take a break', 'Gomoku'],
      ['ja-JP', 'amber', 'SuitAgent · ひと休み', '五目並べ'],
    ]) {
      await page.setViewportSize({ width: 480, height: 660 })
      await page.goto(url + '?lang=' + lang + '&skin=' + skin)
      await btn(page, brand).click()
      await page.getByRole('button', { name: new RegExp(title) }).click()
      const dialog = page.getByRole('dialog', { name: title, exact: true })
      const rect = await dialog.boundingBox()
      assert.ok(rect.x >= 0 && rect.x + rect.width <= 480 && rect.y >= 0 && rect.y + rect.height <= 660)
      assert.equal(await page.locator('.gm-board').evaluate((n) => n.scrollWidth <= n.clientWidth), true)
      await cell(page, 112).press('Enter')
      assert.equal(await page.locator('.gm-cell .gm-stone').count(), 1)
      if (process.env.GOMOKU_SCREENSHOTS)
        await page.screenshot({ path: join(process.env.GOMOKU_SCREENSHOTS, `gomoku-${lang}.png`) })
    }
    // Very tight windows keep a useful intersection size and scroll the board locally.
    await page.setViewportSize({ width: 360, height: 540 })
    assert.equal(await page.locator('.gm-scroll').evaluate((n) => n.scrollWidth > n.clientWidth), true)
    assert.ok(await cell(page, 112).evaluate((n) => n.getBoundingClientRect().width >= 24))
    const narrowDialog = page.getByRole('dialog', { name: '五目並べ', exact: true })
    const narrowRect = await narrowDialog.boundingBox()
    assert.ok(narrowRect.x >= 0 && narrowRect.x + narrowRect.width <= 360)
    await btn(page, 'ワークスペースに戻る').click()
    assert.equal(await narrowDialog.count(), 0)
    assert.deepEqual(unexpected, [])
    assert.deepEqual(errors, [])
  })
  if (!appUrl) {
    test('Gomoku actual App synthetic host needs its local URL', { skip: true }, () => {})
  } else {
    test('实际 App 入口：原编辑草稿与快捷工具独立、模态阻挡外部操作、不发业务调用', async (t) => {
      const { page, unexpected, errors } = await open(t, appUrl)
      await page.addInitScript(() => {
        localStorage.setItem('suitagent.language.v1', 'zh-CN')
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
            throw Error('Unsupported synthetic fixture call')
          },
        }
      })
      await page.goto(appUrl)
      await logo(page).waitFor()
      const input = page.locator('.ah-compose textarea')
      await input.fill('actual app synthetic unfinished draft')
      await btn(page, '快捷工具').click()
      const panel = page.locator('.qt-panel')
      await btn(panel, '法院费用估算').click()
      const amount = panel.locator('.lt-card form input')
      await amount.fill('12345')
      await logo(page).click()
      await launch(page).click()
      assert.equal(await page.getByRole('dialog', { name: '五子棋' }).isVisible(), true)
      const hit = await panel.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      })
      assert.equal(hit, false)
      await cell(page, 112).press('Enter')
      assert.equal(await count(page), 1)
      await page.keyboard.press('Escape')
      assert.equal(await input.inputValue(), 'actual app synthetic unfinished draft')
      assert.equal(await amount.inputValue(), '12345')
      assert.equal(await logo(page).evaluate((n) => n === document.activeElement), true)
      await logo(page).click()
      await launch(page).click()
      assert.equal(await count(page), 1)
      await btn(page, '回工作台').click()
      assert.deepEqual(await page.evaluate(() => window.fixtureUnexpected), [])
      const calls = await page.evaluate(() => window.fixtureCalls)
      assert.ok(
        calls.every((op) =>
          [
            'launch_mode',
            'editor_dirty',
            'app.snapshot',
            'settings.session.get',
            'settings.session.update',
            'settings.portfolio.get',
            'agent.roles',
            'connection.list',
            'connection.routes',
            'connection.discover',
            'channel.list',
            'connector.get',
            'extensions.list',
            'cli_location',
          ].includes(op),
        ),
      )
      assert.deepEqual(unexpected, [])
      assert.deepEqual(errors, [])
    })
  }
}
