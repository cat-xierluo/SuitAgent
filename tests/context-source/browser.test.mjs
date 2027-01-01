import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const url = process.env.CONTEXT_SOURCE_FIXTURE_URL
const modulePath = process.env.CONTEXT_SOURCE_PLAYWRIGHT_ENTRY
if (!url || !modulePath) {
  test('Local context browser requires its isolated fixture', { skip: true }, () => {})
} else {
  const { chromium } = await import(pathToFileURL(modulePath).href)
  test('真实浏览器：左侧独立入口、本机文本、明确复制、错误与工作区隔离，未自动填入交办草稿', async (t) => {
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CONTEXT_SOURCE_CHROMIUM || undefined,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1120, height: 800 }, reducedMotion: 'reduce' })
    const outside = [],
      business = []
    await page.route('**/*', async (route) => {
      const request = route.request()
      if (!request.url().startsWith(new URL(url).origin + '/')) {
        outside.push(request.url())
        await route.abort()
        return
      }
      if (['fetch', 'xhr'].includes(request.resourceType())) business.push(request.url())
      await route.continue()
    })
    await page.addInitScript(() => {
      window.fixtureCopies = []
      window.fixtureIPC = []
      window.fixtureDelays = []
      window.fixtureFailCopy = false
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value) => {
            if (window.fixtureFailCopy) throw Error('Synthetic clipboard denial')
            window.fixtureCopies.push(value)
          },
        },
      })
      Object.defineProperty(window, '__TAURI_INTERNALS__', {
        configurable: true,
        value: {
          invoke: (...args) => {
            window.fixtureIPC.push(args)
            throw Error('Unexpected IPC')
          },
        },
      })
      const read = File.prototype.arrayBuffer
      File.prototype.arrayBuffer = function () {
        const actual = read.call(this)
        return this.name === 'slow.txt'
          ? new Promise((resolve) => {
              window.fixtureDelays.push(() => resolve(actual))
            })
          : actual
      }
    })
    await page.goto(url)
    const nav = page.getByRole('navigation', { name: '业务导航' })
    const launch = nav.getByRole('button', { name: '本机上下文材料', exact: true })
    const composer = page.getByRole('textbox', { name: 'Fixture composer' })
    const area = page.getByRole('region', { name: '本机上下文材料' })
    const input = area.getByLabel('选择导出的文本', { exact: true })
    const preview = area.getByRole('textbox', { name: '只读文本预览（请选中文段）' })
    const button = (name) => area.getByRole('button', { name, exact: true })
    const copies = () => page.evaluate(() => window.fixtureCopies)
    const choose = (name, content, mimeType = 'text/plain') =>
      input.setInputFiles({
        name,
        mimeType,
        buffer: typeof content === 'string' ? Buffer.from(content) : content,
      })
    await composer.fill('尚未交办的虚构原稿')
    await launch.click()
    assert.equal(await launch.getAttribute('aria-current'), 'page')
    assert.equal(await nav.locator('[data-page=context-source] .sn-pin').count(), 0)
    assert.equal(await nav.locator('[data-page=legal-tools]').count(), 0)
    await area.waitFor()
    const content = '会议记录\r\n<em>原文</em>\n虚构案情 <img src="https://example.invalid/never"/>'
    await choose('synthetic.md', content, 'text/markdown')
    await preview.waitFor()
    assert.equal(
      await preview.inputValue(),
      '会议记录\n<em>原文</em>\n虚构案情 <img src="https://example.invalid/never"/>',
    )
    assert.equal(await area.locator('em, img').count(), 0)
    assert.equal(await preview.getAttribute('readonly'), '')
    assert.deepEqual(await copies(), [])
    assert.equal(await button('复制选中的文本').isEnabled(), false)
    await preview.evaluate((el) => {
      el.focus()
      el.setSelectionRange(5, 16)
    })
    assert.equal(
      await preview.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)),
      '<em>原文</em>',
    )
    await button('复制选中的文本').click()
    assert.deepEqual(await copies(), ['<em>原文</em>'])
    await area.getByRole('status').filter({ hasText: '已复制所选原文' }).waitFor()
    await button('选择全文').click()
    assert.deepEqual(await copies(), ['<em>原文</em>'])
    await page.evaluate(() => {
      window.fixtureFailCopy = true
    })
    await button('复制选中的文本').click()
    await area.getByRole('alert').filter({ hasText: '无法访问剪贴板' }).waitFor()
    assert.deepEqual(await copies(), ['<em>原文</em>'])
    await page.evaluate(() => {
      window.fixtureFailCopy = false
    })
    await choose('long.txt', 'x'.repeat(2001))
    await preview.waitFor()
    await button('选择全文').click()
    assert.equal(await button('复制选中的文本').isEnabled(), false)
    await area.getByRole('alert').filter({ hasText: '超过 2000' }).waitFor()
    await choose('invalid.txt', Buffer.from([0xc0, 0xaf]))
    await area.getByRole('alert').filter({ hasText: '不是有效的 UTF-8' }).waitFor()
    assert.equal(await preview.count(), 0)
    await choose('opaque.pdf', 'fake', 'application/pdf')
    await area.getByRole('alert').filter({ hasText: '仅支持 UTF-8' }).waitFor()
    await choose('oversize.txt', 'a'.repeat(512 * 1024 + 1))
    await area.getByRole('alert').filter({ hasText: '512 KiB' }).waitFor()
    await choose('slow.txt', 'stale result')
    await area.getByRole('status').filter({ hasText: '正在读取' }).waitFor()
    await choose('fresh.txt', 'fresh content')
    await preview.waitFor()
    await page.evaluate(() => window.fixtureDelays.shift()())
    assert.equal(await preview.inputValue(), 'fresh content')
    await choose('slow.txt', 'discard me')
    await area.getByRole('status').filter({ hasText: '正在读取' }).waitFor()
    await button('清除本页预览').click()
    await page.evaluate(() => window.fixtureDelays.shift()())
    assert.equal(await preview.count(), 0)
    await choose('note.txt', 'temporary text')
    await preview.waitFor()
    await nav.getByRole('button', { name: 'Agent 首页', exact: true }).click()
    assert.equal(await area.count(), 0)
    assert.equal(await composer.inputValue(), '尚未交办的虚构原稿')
    await launch.click()
    assert.equal(await preview.count(), 0)
    await choose('slow.txt', 'workspace-stale')
    await area.getByRole('status').filter({ hasText: '正在读取' }).waitFor()
    await page.getByRole('button', { name: 'Switch workspace' }).click()
    await page.evaluate(() => window.fixtureDelays.shift()())
    assert.equal(await area.count(), 0)
    await launch.click()
    assert.equal(await preview.count(), 0)
    await choose('slow.txt', 'same-mode-identity-stale')
    await area.getByRole('status').filter({ hasText: '正在读取' }).waitFor()
    await page.getByRole('button', { name: 'Change workspace identity' }).click()
    await page.evaluate(() => window.fixtureDelays.shift()())
    assert.equal(await preview.count(), 0)
    await choose('short.txt', '局部内容')
    await preview.waitFor()
    await page.setViewportSize({ width: 760, height: 440 })
    assert.equal(await area.evaluate((el) => el.scrollHeight > el.clientHeight), true)
    assert.equal(await area.evaluate((el) => el.scrollWidth <= el.clientWidth), true)
    await button('复制选中的文本').scrollIntoViewIfNeeded()
    await page.screenshot({ path: process.env.CONTEXT_SOURCE_SCREENSHOT || '/tmp/suit-context-preview.png' })
    await page.getByRole('button', { name: 'English' }).click()
    await page.getByRole('region', { name: 'Local context documents' }).waitFor()
    await page.getByRole('button', { name: 'Japanese' }).click()
    await page.getByRole('region', { name: 'ローカル文脈資料' }).waitFor()
    assert.deepEqual(await copies(), ['<em>原文</em>'])
    assert.deepEqual(await page.evaluate(() => window.fixtureIPC), [])
    assert.deepEqual(outside, [])
    assert.deepEqual(business, [])
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), ['suitagent.language.v1'])
    assert.deepEqual(await page.evaluate(() => Object.keys(sessionStorage)), [])
  })
}
