import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
const url = process.env.QUICK_TOOLS_FIXTURE_URL,
  modulePath = process.env.QUICK_TOOLS_PLAYWRIGHT_ENTRY
if (!url || !modulePath) {
  test('Quick tools browser requires its isolated fixture', { skip: true }, () => {})
} else {
  const { chromium } = await import(pathToFileURL(modulePath).href)
  test('真实浏览器：右侧固定、排序、隐藏、模式隔离、双入口独立，无案卷或网络操作', async (t) => {
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.QUICK_TOOLS_CHROMIUM || undefined,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    })
    t.after(() => browser.close())
    const p = await browser.newPage({ viewport: { width: 1120, height: 850 } }),
      outside = [],
      business = []
    await p.route('**/*', async (r) => {
      const q = r.request()
      if (!q.url().startsWith(new URL(url).origin + '/')) {
        outside.push(q.url())
        await r.abort()
        return
      }
      if (['fetch', 'xhr'].includes(q.resourceType())) business.push(q.url())
      await r.continue()
    })
    await p.goto(url)
    const launch = () => p.getByRole('button', { name: '快捷工具', exact: true })
    const panel = p.locator('.qt-panel'),
      full = p.locator('.lt-workbench'),
      pins = () => panel.locator('.qt-section').first().locator('.qt-tool').allTextContents()
    const button = (name) => panel.getByRole('button', { name, exact: true })
    await launch().click()
    await panel.waitFor()
    assert.equal(await launch().getAttribute('aria-expanded'), 'true')
    assert.deepEqual(await pins(), [
      '期间日期估算',
      '法院费用估算',
      '普通单利估算',
      '迟延履行加倍部分债务利息估算',
    ])
    assert.equal(await button('收起快捷工具').evaluate((n) => document.activeElement === n), true)
    await button('法院费用估算').click()
    await panel.locator('.lt-card form input').fill('10000')
    await button('计算费用').click()
    assert.equal(await panel.locator('.lt-total strong').textContent(), '50.00')
    await full.locator('.lt-card form input').fill('20000')
    await full.getByRole('button', { name: '计算费用', exact: true }).click()
    assert.equal(await full.locator('.lt-total strong').textContent(), '300.00')
    assert.equal(await button('上移工具 法院费用估算').count(), 0)
    await button('管理固定').click()
    await button('上移工具 法院费用估算').click()
    assert.deepEqual((await pins()).slice(0, 2), ['法院费用估算', '期间日期估算'])
    await panel.locator('[data-tool-id=delay]').dragTo(panel.locator('[data-tool-id=interest]'))
    assert.deepEqual((await pins()).slice(-2), ['迟延履行加倍部分债务利息估算', '普通单利估算'])
    await panel.locator('[data-tool-id=interest]').dragTo(panel.locator('[data-tool-id=delay]'))
    assert.deepEqual((await pins()).slice(-2), ['普通单利估算', '迟延履行加倍部分债务利息估算'])
    await button('取消固定 期间日期估算').click()
    assert.ok(!(await pins()).includes('期间日期估算'))
    assert.equal(await button('固定工具 期间日期估算').count(), 1)
    await button('期间日期估算').click()
    assert.equal(await panel.locator('.lt-total').count(), 0)
    await button('固定工具 期间日期估算').click()
    assert.equal((await pins()).at(-1), '期间日期估算')
    await button('收起快捷工具').focus()
    await p.keyboard.press('Escape')
    assert.equal(await panel.count(), 0)
    assert.equal(await launch().evaluate((n) => document.activeElement === n), true)
    assert.equal(await full.locator('.lt-total strong').textContent(), '300.00')
    assert.equal(await p.getByRole('textbox', { name: 'Fixture composer' }).inputValue(), 'Synthetic text')
    await launch().click()
    assert.equal(await panel.locator('.lt-card form input').inputValue(), '')
    const key = 'suitagent.legal-tools.pins.v1.personal'
    assert.deepEqual(JSON.parse(await p.evaluate((key) => localStorage.getItem(key), key)), [
      'fee',
      'interest',
      'delay',
      'period',
    ])
    await button('收起快捷工具').click()
    await p.reload()
    await launch().click()
    assert.deepEqual(await pins(), [
      '法院费用估算',
      '普通单利估算',
      '迟延履行加倍部分债务利息估算',
      '期间日期估算',
    ])
    await p.getByRole('button', { name: 'Switch mode' }).click()
    assert.equal(await panel.count(), 0)
    await launch().click()
    assert.equal((await pins())[0], '期间日期估算')
    await button('管理固定').click()
    await button('取消固定 法院费用估算').click()
    assert.ok(!(await pins()).includes('法院费用估算'))
    await button('管理固定').click()
    assert.equal(await button('法院费用估算').count(), 0)
    assert.equal(await button('固定工具 法院费用估算').count(), 0)
    await p.getByRole('button', { name: 'Switch mode' }).click()
    await launch().click()
    assert.equal((await pins())[0], '法院费用估算')
    assert.deepEqual(JSON.parse(await p.evaluate((key) => localStorage.getItem(key), key)), [
      'fee',
      'interest',
      'delay',
      'period',
    ])
    await p.getByRole('button', { name: 'English', exact: true }).click()
    await p.getByRole('heading', { name: 'Quick tools', exact: true }).waitFor()
    await p.getByRole('button', { name: 'Japanese', exact: true }).click()
    await p.getByRole('heading', { name: 'クイックツール', exact: true }).waitFor()
    await p.setViewportSize({ width: 480, height: 720 })
    const box = await panel.boundingBox()
    assert.ok(box && box.x >= 0 && box.x + box.width <= 480)
    assert.equal(await panel.locator('.qt-scroll').evaluate((n) => n.scrollWidth <= n.clientWidth), true)
    if (process.env.QUICK_TOOLS_SCREENSHOTS)
      await p.screenshot({ path: join(process.env.QUICK_TOOLS_SCREENSHOTS, 'quick-tools-narrow.png') })
    assert.deepEqual(business, [])
    assert.deepEqual(outside, [])
  })
  test('真实浏览器：打开快捷工具后日历模态仍在最上层，操作与焦点不被遮挡', async (t) => {
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.QUICK_TOOLS_CHROMIUM || undefined,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    })
    t.after(() => browser.close())
    const p = await browser.newPage({ viewport: { width: 1000, height: 800 } }),
      unexpected = []
    await p.route('**/*', async (r) => {
      const q = r.request()
      if (!q.url().startsWith(new URL(url).origin + '/') || ['fetch', 'xhr'].includes(q.resourceType())) {
        unexpected.push(q.url())
        await r.abort()
        return
      }
      await r.continue()
    })
    const calendarUrl = new URL(url)
    calendarUrl.searchParams.set('calendar', '1')
    await p.goto(calendarUrl.href)
    await p.getByRole('button', { name: '快捷工具', exact: true }).click()
    const panel = p.locator('.qt-panel'),
      dialog = p.locator('.sa-cal-dialog'),
      overlay = p.locator('.sa-cal-overlay')
    await panel.waitFor()
    // A visible day cell on the left can open the existing calendar editor
    // while the right-side non-modal tool shelf is still open.
    await p.locator('.sa-cal-day-head button').first().click()
    await dialog.waitFor()
    const title = dialog.getByRole('textbox', { name: '日程名称', exact: true }),
      close = dialog.getByRole('button', { name: '关闭', exact: true }),
      save = dialog.getByRole('button', { name: '保存日程', exact: true }),
      drawerClose = panel.getByRole('button', { name: '收起快捷工具', exact: true })
    assert.equal(await dialog.getAttribute('aria-modal'), 'true')
    await title.waitFor()
    assert.equal(await title.evaluate((n) => document.activeElement === n), true)
    assert.ok(
      Number(await overlay.evaluate((n) => getComputedStyle(n).zIndex)) >
        Number(await panel.evaluate((n) => getComputedStyle(n).zIndex)),
    )
    // Actual hit-testing rather than only comparing CSS values. At the
    // application minimum window width, the two surfaces physically intersect.
    const actualHit = (locator) =>
      locator.evaluate((n) => {
        const r = n.getBoundingClientRect(),
          hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        return { own: n.contains(hit), overlay: !!hit?.closest('.sa-cal-overlay') }
      })
    assert.deepEqual(await actualHit(close), { own: true, overlay: true })
    assert.deepEqual(await actualHit(save), { own: true, overlay: true })
    assert.deepEqual(await actualHit(drawerClose), { own: false, overlay: true })
    await p.keyboard.press('Shift+Tab')
    assert.equal(await close.evaluate((n) => document.activeElement === n), true)
    await p.keyboard.press('Shift+Tab')
    assert.equal(await save.evaluate((n) => document.activeElement === n), true)
    await p.keyboard.press('Tab')
    assert.equal(await close.evaluate((n) => document.activeElement === n), true)
    // Never submit a calendar write. Close the existing editor with a real
    // pointer action, then confirm that the tool shelf can resume and close.
    await close.click()
    assert.equal(await dialog.count(), 0)
    assert.equal(await panel.isVisible(), true)
    await drawerClose.click()
    assert.equal(await panel.count(), 0)
    assert.equal(
      await p
        .getByRole('button', { name: '快捷工具', exact: true })
        .evaluate((n) => document.activeElement === n),
      true,
    )
    assert.equal(await p.evaluate(() => document.documentElement.dataset.fixtureBusinessCall), undefined)
    assert.deepEqual(unexpected, [])
  })
}
