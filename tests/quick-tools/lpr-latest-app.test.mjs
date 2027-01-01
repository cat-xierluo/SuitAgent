import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const url = process.env.LPR_APP_URL,
  entry = process.env.QUICK_TOOLS_PLAYWRIGHT_ENTRY
const cases = [
  [
    'zh-CN',
    '更多',
    '法律工具箱',
    'LPR 历史查询',
    '快捷工具',
    '管理固定',
    '已核对的最近一次公布值',
    '1 年期',
    '5 年期以上',
    '查询日期',
    '查询 LPR 历史参考',
    /不确认今日适用利率，也不扩大历史查询范围/,
    /超出已核对的数据范围/,
  ],
  [
    'en-US',
    'More',
    'Legal toolbox',
    'LPR history',
    'Quick tools',
    'Manage pins',
    'Latest verified publication',
    '1-year',
    '5-year and above',
    'Lookup date',
    'Look up LPR history',
    /does not establish today's applicable rate or extend historical lookup coverage/,
    /outside the verified coverage/,
  ],
  [
    'ja-JP',
    'その他',
    '法律ツールボックス',
    'LPR 履歴照会',
    'クイックツール',
    '固定を管理',
    '確認済みの直近公表値',
    '1年物',
    '5年以上',
    '照会日',
    'LPR 履歴を参照',
    /本日の適用金利を確定するものではなく、履歴照会の対象期間も拡張しません/,
    /確認済みのデータ範囲外/,
  ],
]
if (!url || !entry) {
  test(
    'LPR latest publication requires an isolated production App URL and Playwright',
    { skip: true },
    () => {},
  )
} else {
  const { chromium } = await import(pathToFileURL(entry).href)
  for (const [
    lang,
    more,
    toolbox,
    lpr,
    tools,
    manage,
    heading,
    one,
    five,
    date,
    lookup,
    disclaimer,
    outside,
  ] of cases) {
    test(`Production App latest verified publication in both entries, ${lang}`, async (t) => {
      const browser = await chromium.launch({
        executablePath: process.env.QUICK_TOOLS_CHROMIUM || undefined,
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      })
      t.after(() => browser.close())
      const page = await browser.newPage({ viewport: { width: 1120, height: 850 } }),
        errors = [],
        unexpected = []
      page.on('pageerror', (e) => errors.push(String(e)))
      await page.route('**/*', async (route) => {
        const request = route.request()
        if (
          !request.url().startsWith(new URL(url).origin + '/') ||
          ['fetch', 'xhr'].includes(request.resourceType())
        ) {
          unexpected.push(request.url())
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
      const button = (scope, name) => scope.getByRole('button', { name, exact: true })
      const region = (scope) => scope.getByRole('region', { name: heading, exact: true })
      async function check(scope) {
        const card = region(scope)
        await card.waitFor()
        assert.equal(await card.getByRole('heading', { name: heading, exact: true }).count(), 1)
        assert.deepEqual(await card.locator('dd').allTextContents(), ['3.00%', '3.50%'])
        assert.deepEqual(await card.locator('dt').allTextContents(), [one, five])
        assert.match(await card.textContent(), /2026-12-21/)
        assert.match(await card.textContent(), disclaimer)
        assert.equal(await scope.locator('.lt-result').count(), 0)
        const input = scope.getByLabel(date, { exact: true })
        assert.equal(await input.inputValue(), '')
        await input.fill('2027-01-02')
        await button(scope, lookup).click()
        assert.match(await scope.getByRole('alert').textContent(), outside)
        assert.equal(await scope.locator('.lt-result').count(), 0)
        assert.deepEqual(await card.locator('dd').allTextContents(), ['3.00%', '3.50%'])
        await input.fill('2026-12-31')
        await button(scope, lookup).click()
        assert.equal(await scope.locator('.lt-result strong').textContent(), '3.00%')
      }
      await button(page, tools).waitFor()
      const pinStorage = () =>
        page.evaluate(() =>
          Object.fromEntries(
            Object.entries(localStorage).filter(([key]) => key.startsWith('suitagent.legal-tools.pins.v1.')),
          ),
        )
      const before = await pinStorage()
      const toolboxButton = button(page, toolbox)
      if (!(await toolboxButton.count()) || !(await toolboxButton.isVisible()))
        await button(page, more).click()
      await toolboxButton.click()
      const full = page.locator('.lt-workbench')
      await button(full, lpr).click()
      await check(full)
      await page.setViewportSize({ width: 390, height: 620 })
      await button(page, tools).click()
      const panel = page.locator('.qt-panel')
      await panel.waitFor()
      assert.equal(await panel.locator('.qt-section').first().locator('[data-tool-id="lpr"]').count(), 0)
      await button(panel, manage).click()
      await button(panel, lpr).click()
      await check(panel)
      const rect = await region(panel).boundingBox()
      assert.ok(rect.x >= 0 && rect.x + rect.width <= 390)
      assert.equal(await region(panel).evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
      assert.deepEqual(await pinStorage(), before)
      assert.deepEqual(await page.evaluate(() => window.fixtureUnexpected), [])
      assert.deepEqual(errors, [])
      assert.deepEqual(unexpected, [])
    })
  }
}
