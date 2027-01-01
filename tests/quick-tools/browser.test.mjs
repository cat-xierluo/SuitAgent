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
  test('真实浏览器：LPR 历史查询双入口共用工具，日期边界、分段、三语和固定偏好正确', async (t) => {
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.QUICK_TOOLS_CHROMIUM || undefined,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    })
    t.after(() => browser.close())
    const p = await browser.newPage({ viewport: { width: 1120, height: 850 } }),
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
    await p.goto(url)
    const full = p.locator('.lt-workbench'),
      panel = p.locator('.qt-panel'),
      launch = () => p.getByRole('button', { name: '快捷工具', exact: true }),
      button = (scope, name) => scope.getByRole('button', { name, exact: true }),
      label = (scope, name) => scope.getByLabel(name, { exact: true }),
      result = (scope) => scope.locator('.lt-result'),
      error = (scope) => scope.getByRole('alert'),
      count = (scope) => result(scope).locator('.lt-total strong'),
      query = (scope) => button(scope, '查询 LPR 历史参考').click()
    await button(full, 'LPR 历史查询').click()
    await full.getByRole('heading', { name: 'LPR 历史查询', exact: true }).waitFor()
    assert.ok((await full.textContent()).includes('2019-08-20 至 2026-12-31（均含）；核对日：2027-01-02'))
    assert.ok((await full.textContent()).includes('不确定实际应付利率，也不计算利息'))
    assert.deepEqual(await full.locator('.lt-source code').allTextContents(), [
      'https://www.chinamoney.com.cn/r/cms/chinese/chinamoney/html/currency/lpr-shibor-history-download.html',
      'https://www.chinamoney.com.cn/chinese/bklpr/',
      'https://www.chinamoney.com.cn/chinese/bklprmkn2/20190820/1365569.html',
      'https://www.chinamoney.com.cn/chinese/rdgz/20261221/3469364.html',
    ])
    assert.equal(await full.locator('.lt-source a').count(), 0)
    await query(full)
    assert.match(await error(full).textContent(), /有效的公历日期/)
    await label(full, '查询日期').fill('2024-02-19')
    assert.equal(await error(full).count(), 0)
    await label(full, 'LPR 期限').selectOption('5Y+')
    await query(full)
    assert.equal(await count(full).textContent(), '4.20%')
    await label(full, '查询日期').fill('2024-02-20')
    assert.equal(await result(full).count(), 0)
    await query(full)
    assert.equal(await count(full).textContent(), '3.95%')
    assert.match(await result(full).textContent(), /实际公布日期：2024-02-20/)
    assert.match(await result(full).textContent(), /查询日与公布日相同，实际公布时点须另核/)
    await label(full, 'LPR 期限').selectOption('1Y')
    assert.equal(await result(full).count(), 0)
    await query(full)
    assert.equal(await count(full).textContent(), '3.45%')
    await label(full, 'LPR 查询方式').selectOption('period')
    assert.equal(await result(full).count(), 0)
    await label(full, '起始日（含）').fill('2026-11-19')
    await label(full, '截止日（不含）').fill('2026-12-23')
    await label(full, 'LPR 期限').selectOption('5Y+')
    await query(full)
    assert.equal(await count(full).textContent(), '3')
    const rows = (scope) =>
      scope
        .locator('tbody tr')
        .evaluateAll((items) => items.map((row) => Array.from(row.cells, (cell) => cell.textContent)))
    assert.deepEqual(await rows(full), [
      ['2026-11-19', '2026-11-20', '2026-10-20', '3.50%'],
      ['2026-11-20', '2026-12-21', '2026-11-20', '3.50%'],
      ['2026-12-21', '2026-12-23', '2026-12-21', '3.50%'],
    ])
    await label(full, '截止日（不含）').fill('2027-01-02')
    assert.equal(await result(full).count(), 0)
    await query(full)
    assert.match(await error(full).textContent(), /超出已核对的数据范围/)
    assert.equal(await full.locator('tbody tr').count(), 0)
    await label(full, '截止日（不含）').fill('2026-11-19')
    assert.equal(await error(full).count(), 0)
    await query(full)
    assert.match(await error(full).textContent(), /必须晚于/)
    await label(full, '起始日（含）').fill('2026-12-31')
    await label(full, '截止日（不含）').fill('2027-01-01')
    await query(full)
    assert.deepEqual(await rows(full), [['2026-12-31', '2027-01-01', '2026-12-21', '3.50%']])
    // Old pins remain unchanged until the new tool is deliberately pinned.
    await launch().click()
    assert.equal(await panel.locator('.qt-section').first().locator('.qt-tool').count(), 4)
    assert.equal(await button(panel, 'LPR 历史查询').count(), 0)
    await button(panel, '管理固定').click()
    await button(panel, 'LPR 历史查询').click()
    assert.equal(await label(panel, '查询日期').inputValue(), '')
    assert.equal(await result(panel).count(), 0)
    await button(panel, '固定工具 LPR 历史查询').click()
    await label(panel, '查询日期').fill('2027-01-01')
    await query(panel)
    assert.match(await error(panel).textContent(), /超出已核对的数据范围/)
    assert.equal(await result(panel).count(), 0)
    await label(panel, '查询日期').fill('2019-08-19')
    await query(panel)
    assert.match(await error(panel).textContent(), /超出已核对的数据范围/)
    await label(panel, '查询日期').fill('2019-08-20')
    await query(panel)
    assert.equal(await count(panel).textContent(), '4.25%')
    // Right-shelf and full-page results remain separate.
    assert.deepEqual(await rows(full), [['2026-12-31', '2027-01-01', '2026-12-21', '3.50%']])
    const pinKey = 'suitagent.legal-tools.pins.v1.personal',
      oldPins = ['period', 'fee', 'interest', 'delay']
    assert.deepEqual(JSON.parse(await p.evaluate((key) => localStorage.getItem(key), pinKey)), [
      ...oldPins,
      'lpr',
    ])
    await button(panel, '收起快捷工具').click()
    await launch().click()
    await button(panel, 'LPR 历史查询').click()
    assert.equal(await label(panel, '查询日期').inputValue(), '')
    assert.equal(await result(panel).count(), 0)
    await p.getByRole('button', { name: 'Switch mode' }).click()
    await launch().click()
    assert.equal(await panel.locator('.qt-section').first().locator('.qt-tool').count(), 4)
    assert.equal(await button(panel, 'LPR 历史查询').count(), 0)
    await p.getByRole('button', { name: 'Switch mode' }).click()
    await launch().click()
    await button(panel, 'LPR 历史查询').click()
    await p.getByRole('button', { name: 'English', exact: true }).click()
    await panel.getByRole('heading', { name: 'LPR history', exact: true }).waitFor()
    await full.getByRole('heading', { name: 'LPR history', exact: true }).waitFor()
    assert.match(await panel.textContent(), /Offline coverage: 2019-08-20 to 2026-12-31/)
    await label(panel, 'LPR lookup mode').selectOption('period')
    await label(panel, 'Start (inclusive)').fill('2024-02-19')
    await label(panel, 'End (exclusive)').fill('2024-02-21')
    await label(panel, 'LPR tenor').selectOption('5Y+')
    await button(panel, 'Look up LPR history').click()
    assert.deepEqual(await rows(panel), [
      ['2024-02-19', '2024-02-20', '2024-01-22', '4.20%'],
      ['2024-02-20', '2024-02-21', '2024-02-20', '3.95%'],
    ])
    await p.getByRole('button', { name: 'Japanese', exact: true }).click()
    await panel.getByRole('heading', { name: 'LPR 履歴照会', exact: true }).waitFor()
    await full.getByRole('heading', { name: 'LPR 履歴照会', exact: true }).waitFor()
    assert.match(await panel.textContent(), /両日を含む/)
    assert.match(await panel.textContent(), /利息も計算しません/)
    assert.equal(await panel.getByRole('table', { name: 'LPR 履歴参照区間表', exact: true }).count(), 1)
    await p.setViewportSize({ width: 480, height: 720 })
    const box = await panel.boundingBox()
    assert.ok(box && box.x >= 0 && box.x + box.width <= 480)
    assert.equal(await panel.locator('.qt-scroll').evaluate((n) => n.scrollWidth <= n.clientWidth), true)
    assert.equal(await panel.locator('.lt-table-wrap').evaluate((n) => getComputedStyle(n).overflowX), 'auto')
    if (process.env.QUICK_TOOLS_SCREENSHOTS)
      await p.screenshot({ path: join(process.env.QUICK_TOOLS_SCREENSHOTS, 'lpr-narrow.png') })
    await button(panel, 'クイックツールを閉じる').click()
    await p.reload()
    await launch().click()
    await button(panel, 'LPR 历史查询').click()
    assert.equal(await label(panel, '查询日期').inputValue(), '')
    assert.equal(await result(panel).count(), 0)
    assert.equal(await p.getByRole('textbox', { name: 'Fixture composer' }).inputValue(), 'Synthetic text')
    assert.deepEqual(JSON.parse(await p.evaluate((key) => localStorage.getItem(key), pinKey)), [
      ...oldPins,
      'lpr',
    ])
    assert.deepEqual(await p.evaluate(() => Object.fromEntries(Object.entries(localStorage))), {
      'suitagent.language.v1': 'zh-CN',
      [pinKey]: JSON.stringify([...oldPins, 'lpr']),
    })
    assert.deepEqual(unexpected, [])
  })

  test('真实浏览器：国家赔偿双入口、决定日边界、重新确认、三语和固定偏好正确', async (t) => {
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.QUICK_TOOLS_CHROMIUM || undefined,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    })
    t.after(() => browser.close())
    const p = await browser.newPage({ viewport: { width: 1120, height: 850 } }),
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
    await p.goto(url)
    const full = p.locator('.lt-workbench'),
      panel = p.locator('.qt-panel'),
      launch = () => p.getByRole('button', { name: '快捷工具', exact: true }),
      button = (scope, name) => scope.getByRole('button', { name, exact: true }),
      date = (scope) => scope.getByLabel('检察院作出赔偿决定的日期', { exact: true }),
      days = (scope) => scope.getByLabel('人工核实的可赔偿日数', { exact: true }),
      confirm = (scope) => scope.getByRole('checkbox'),
      result = (scope) => scope.locator('.lt-total strong'),
      error = (scope) => scope.getByRole('alert'),
      calculate = (scope) => button(scope, '估算人身自由赔偿金').click()
    const name = '国家赔偿人身自由估算'
    await button(full, name).click()
    await full.getByRole('heading', { name, exact: true }).waitFor()
    assert.match(await full.textContent(), /2025-05-19 至 2026-12-31（均含）/)
    assert.match(await full.textContent(), /不适用于法院或其他机关的标准/)
    assert.match(await full.textContent(), /不包含生命健康、精神损害、财产损害、误工费等项目/)
    assert.equal(await full.locator('.lt-source a').count(), 0)
    assert.equal(await full.locator('.lt-source code').count(), 4)
    await date(full).fill('2026-05-17')
    await days(full).fill('3')
    await calculate(full)
    assert.match(await error(full).textContent(), /请先确认/)
    assert.equal(await result(full).count(), 0)
    await confirm(full).check()
    await calculate(full)
    assert.equal(await result(full).textContent(), '1426.56')
    assert.match(await full.locator('.lt-result').textContent(), /475.52 元\/日/)
    assert.match(await full.locator('.lt-result').textContent(), /2025-05-19/)
    await date(full).fill('2026-05-18')
    assert.equal(await result(full).count(), 0)
    assert.equal(await confirm(full).isChecked(), false)
    await confirm(full).check()
    await calculate(full)
    assert.equal(await result(full).textContent(), '1487.82')
    assert.match(await full.locator('.lt-result').textContent(), /495.94 元\/日/)
    assert.match(await full.locator('.lt-result code').textContent(), /t20260519_727675/)
    await days(full).fill('1.5')
    assert.equal(await result(full).count(), 0)
    assert.equal(await confirm(full).isChecked(), false)
    await confirm(full).check()
    await calculate(full)
    assert.match(await error(full).textContent(), /整数可赔偿日数/)
    await days(full).fill('3')
    await confirm(full).check()
    await calculate(full)
    assert.equal(await result(full).textContent(), '1487.82')

    await launch().click()
    assert.equal(await panel.locator('.qt-section').first().locator('.qt-tool').count(), 4)
    assert.equal(await button(panel, name).count(), 0)
    await button(panel, '管理固定').click()
    await button(panel, name).click()
    assert.equal(await date(panel).inputValue(), '')
    assert.equal(await days(panel).inputValue(), '')
    assert.equal(await confirm(panel).isChecked(), false)
    await button(panel, '固定工具 ' + name).click()
    await date(panel).fill('2025-05-18')
    await days(panel).fill('2')
    await confirm(panel).check()
    await calculate(panel)
    assert.match(await error(panel).textContent(), /超出已核对/)
    assert.equal(await result(panel).count(), 0)
    await date(panel).fill('2027-01-01')
    await confirm(panel).check()
    await calculate(panel)
    assert.match(await error(panel).textContent(), /超出已核对/)
    await date(panel).fill('2026-12-31')
    await confirm(panel).check()
    await calculate(panel)
    assert.equal(await result(panel).textContent(), '991.88')
    assert.equal(await result(full).textContent(), '1487.82')
    await confirm(panel).uncheck()
    assert.equal(await result(panel).count(), 0)
    await confirm(panel).check()
    await calculate(panel)
    assert.equal(await result(panel).textContent(), '991.88')
    await p.getByRole('button', { name: 'English', exact: true }).click()
    await panel
      .getByRole('heading', { name: 'State compensation for personal liberty', exact: true })
      .waitFor()
    assert.match(await panel.textContent(), /not the date liberty was restricted/)
    assert.equal(await result(panel).textContent(), '991.88')
    await p.getByRole('button', { name: 'Japanese', exact: true }).click()
    await panel.getByRole('heading', { name: '国家賠償・身体の自由の概算', exact: true }).waitFor()
    assert.match(await panel.textContent(), /身体の自由を制限された日ではなく/)
    await p.setViewportSize({ width: 480, height: 720 })
    const box = await panel.boundingBox()
    assert.ok(box && box.x >= 0 && box.x + box.width <= 480)
    assert.equal(await panel.locator('.qt-scroll').evaluate((n) => n.scrollWidth <= n.clientWidth), true)
    if (process.env.QUICK_TOOLS_SCREENSHOTS)
      await p.screenshot({ path: join(process.env.QUICK_TOOLS_SCREENSHOTS, 'state-compensation-narrow.png') })
    await button(panel, 'クイックツールを閉じる').click()
    await p.reload()
    await launch().click()
    await button(panel, name).click()
    assert.equal(await date(panel).inputValue(), '')
    assert.equal(await days(panel).inputValue(), '')
    assert.equal(await confirm(panel).isChecked(), false)
    assert.equal(await result(panel).count(), 0)
    const pinKey = 'suitagent.legal-tools.pins.v1.personal',
      pins = ['period', 'fee', 'interest', 'delay', 'liberty-compensation']
    assert.deepEqual(JSON.parse(await p.evaluate((key) => localStorage.getItem(key), pinKey)), pins)
    await p.getByRole('button', { name: 'Switch mode' }).click()
    await launch().click()
    assert.equal(await button(panel, name).count(), 0)
    assert.equal(await p.getByRole('textbox', { name: 'Fixture composer' }).inputValue(), 'Synthetic text')
    assert.deepEqual(await p.evaluate(() => Object.fromEntries(Object.entries(localStorage))), {
      'suitagent.language.v1': 'zh-CN',
      [pinKey]: JSON.stringify(pins),
    })
    assert.deepEqual(unexpected, [])
  })
}
