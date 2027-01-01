import assert from 'node:assert/strict'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
const url = process.env.FREECELL_FIXTURE_URL
const modulePath = process.env.FREECELL_PLAYWRIGHT_ENTRY
if (!url || !modulePath) {
  test('FreeCell needs isolated browser fixture', { skip: true }, () => {})
} else {
  const { chromium } = await import(pathToFileURL(modulePath).href)
  test('actual logo, chooser, move, undo, pause, return and three-language theme layout', async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.FREECELL_CHROMIUM || undefined,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } })
    const outbound = [],
      errors = []
    page.on('pageerror', (err) => errors.push(String(err)))
    await page.route('**/*', async (route) => {
      const req = route.request()
      if (!req.url().startsWith(new URL(url).origin + '/') || ['fetch', 'xhr'].includes(req.resourceType())) {
        outbound.push(req.url())
        await route.abort()
      } else await route.continue()
    })
    await page.goto(url)
    const editor = page.getByRole('textbox', { name: 'fixture editor' })
    await editor.fill('keep unfinished text')
    const logo = page.getByRole('button', { name: 'SuitAgent · 休息一下', exact: true })
    await logo.click()
    const launch = page.getByRole('button', { name: /空当接龙/ })
    assert.equal(await launch.evaluate((x) => x === document.activeElement), true)
    await launch.press('Enter')
    const first = page.getByRole('button', { name: /^牌列 1 ·/ })
    const slot = page.getByRole('button', { name: '空格 1', exact: true })
    const undo = page.getByRole('button', { name: '退一步', exact: true })
    await first.waitFor()
    assert.equal(await page.locator('.fc-tableau .filled').count(), 52)
    const before = await first.getAttribute('aria-label')
    await first.click()
    assert.equal(await first.getAttribute('aria-pressed'), 'true')
    await slot.click()
    assert.equal(await page.locator('.fc-tableau .filled').count(), 51)
    assert.equal(await page.locator('.fc-slots .filled').count(), 1)
    await undo.click()
    assert.equal(await first.getAttribute('aria-label'), before)
    await first.click()
    await slot.click()
    await page.getByRole('button', { name: '暂停', exact: true }).click()
    assert.equal(await first.isDisabled(), true)
    assert.equal(await undo.isDisabled(), true)
    await page.getByRole('button', { name: '继续', exact: true }).click()
    await page.getByRole('button', { name: '回工作台', exact: true }).click()
    assert.equal(await editor.inputValue(), 'keep unfinished text')
    await logo.click()
    await launch.click()
    assert.equal(await page.locator('.fc-tableau .filled').count(), 51)
    await page.getByRole('button', { name: '重来', exact: true }).click()
    assert.equal(await first.getAttribute('aria-label'), before)
    await page.getByRole('button', { name: '新牌局', exact: true }).click()
    assert.equal(await page.locator('.fc-tableau .filled').count(), 52)
    await page.getByRole('button', { name: '返回游戏选择', exact: true }).click()
    await page.getByRole('button', { name: /小猫摘星/ }).click()
    await page.locator('.sb-night').waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await editor.inputValue(), 'keep unfinished text')
    assert.equal(await logo.evaluate((x) => x === document.activeElement), true)
    for (const [lang, skin, label, title] of [
      ['en-US', 'matrix', 'SuitAgent · Take a break', 'FreeCell'],
      ['ja-JP', 'amber', 'SuitAgent · ひと休み', 'フリーセル'],
    ]) {
      await page.setViewportSize({ width: 480, height: 660 })
      await page.goto(url + '?lang=' + lang + '&skin=' + skin)
      await page.getByRole('button', { name: label, exact: true }).click()
      await page.getByRole('button', { name: new RegExp(title) }).click()
      const dialog = page.getByRole('dialog', { name: title, exact: true })
      const rect = await dialog.boundingBox()
      assert.ok(rect.x >= 0 && rect.x + rect.width <= 480 && rect.y >= 0 && rect.y + rect.height <= 660)
      assert.equal(await page.locator('.fc-tableau .filled').count(), 52)
      assert.ok((await page.locator('.fc-suit').count()) >= 52)
      assert.equal(await page.locator('.fc-board').evaluate((x) => x.scrollWidth <= x.clientWidth), true)
    }
    assert.deepEqual(outbound, [])
    assert.deepEqual(errors, [])
  })
}
