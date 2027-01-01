import assert from 'node:assert/strict'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

// Run against the isolated Vite fixture. Optional test-only browser dependency;
// do not add it to production or the standard unit-test dependency graph.
const url = process.env.ONBOARDING_FIXTURE_URL
const modulePath = process.env.ONBOARDING_PLAYWRIGHT_ENTRY
if (!url || !modulePath) {
  test('Agent onboarding needs an isolated browser fixture', { skip: true }, () => {})
} else {
  const { chromium } = await import(pathToFileURL(modulePath).href)
  test('真实 Desktop 引导首次、确认、重开、分模式和三语，完全无业务调用', async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.ONBOARDING_CHROMIUM || undefined,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1120, height: 850 }, reducedMotion: 'reduce' })
    const external = [],
      business = []
    await page.route('**/*', async (route) => {
      const request = route.request()
      if (!request.url().startsWith(new URL(url).origin + '/')) {
        external.push(request.url())
        await route.abort()
        return
      }
      if (['fetch', 'xhr'].includes(request.resourceType())) business.push(request.url())
      await route.continue()
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const heading = (name) => page.getByRole('heading', { name, exact: true })
    const click = (name) => button(name).click()
    const visible = async (locator) => {
      await locator.waitFor({ state: 'visible' })
      assert.equal(await locator.count(), 1)
    }
    const screenshot = async (name) => {
      const dir = process.env.ONBOARDING_SCREENSHOTS
      if (dir) await page.locator('.og-card').screenshot({ path: join(dir, name + '.png') })
    }
    await page.goto(url)
    await visible(heading('你好，我是你的法律工作助理'))
    assert.equal(await button('上一步引导').isDisabled(), true)
    await visible(page.getByTestId('fixture-composer'))
    await screenshot('welcome')
    await click('开始了解')
    await visible(heading('你决定我能做什么'))
    assert.equal(await heading('你决定我能做什么').evaluate((node) => node === document.activeElement), true)
    await click('上一步引导')
    await visible(heading('你好，我是你的法律工作助理'))
    await click('开始了解')
    await click('继续引导')
    await visible(heading('选择适合你的执行方式'))
    await click('已安装的本机助理')
    assert.equal(await button('已安装的本机助理').getAttribute('aria-pressed'), 'true')
    await click('外接模型服务')
    await visible(page.getByText('自行选择服务和模型，在真正发送前核对目标与内容。'))
    await click('Toggle compact')
    assert.equal(await page.locator('.og-card').count(), 0)
    await visible(page.getByTestId('fixture-composer'))
    await click('Toggle compact')
    await visible(heading('选择适合你的执行方式'))
    await click('Toggle ready')
    assert.equal(await page.locator('.og-card').count(), 0)
    await click('Toggle ready')
    await visible(heading('选择适合你的执行方式'))
    await click('稍后体验')
    await visible(button('继续 Agent 引导'))
    assert.equal(await page.locator('.og-card').count(), 0)
    await page.reload()
    await visible(button('继续 Agent 引导'))
    await click('继续 Agent 引导')
    await visible(heading('选择适合你的执行方式'))
    await click('继续引导')
    await visible(heading('先预览，再确认'))
    assert.equal(await page.getByText('不会发送', { exact: true }).count(), 1)
    assert.equal(await page.getByText('练习结果', { exact: true }).count(), 0)
    await screenshot('preview')
    await click('确认模拟交办')
    await visible(heading('成果交给你复核'))
    await visible(page.getByText('这一步没有写入案卷、创建任务或运行模型。'))
    await screenshot('review')
    await click('上一步引导')
    await visible(heading('先预览，再确认'))
    await click('确认模拟交办')
    await click('完成练习并返回工作台')
    await visible(button('重看 Agent 引导'))
    await page.reload()
    await visible(button('重看 Agent 引导'))

    // The separate demo mode has its own independent guide progress.
    await click('Switch mode')
    await visible(heading('你好，我是你的法律工作助理'))
    await click('稍后体验')
    await visible(button('继续 Agent 引导'))
    await click('Switch mode')
    await visible(button('重看 Agent 引导'))
    const state = await page.evaluate(() => [
      localStorage.getItem('suitagent.agent-guide.v1.personal'),
      localStorage.getItem('suitagent.agent-guide.v1.demo'),
    ])
    assert.deepEqual(state.map(JSON.parse), [
      { step: 4, status: 'complete' },
      { step: 0, status: 'skipped' },
    ])
    await click('重看 Agent 引导')
    await visible(heading('你好，我是你的法律工作助理'))
    await click('Language')
    await visible(heading('Hello, I’m your legal work assistant'))
    await click('Get started')
    await visible(heading('You decide what I can do'))
    await click('Language')
    await visible(heading('できることはあなたが決めます'))
    await click('ガイドを続ける')
    await visible(heading('自分に合った実行方法を選ぶ'))
    await page.setViewportSize({ width: 480, height: 720 })
    await screenshot('narrow-ja')
    const frame = await page.locator('.og-card').boundingBox()
    assert.ok(frame && frame.x >= 0 && frame.x + frame.width <= 480)
    assert.equal(
      await page.locator('.og-card').evaluate((node) => node.scrollWidth <= node.clientWidth),
      true,
    )
    assert.deepEqual(await page.evaluate(() => window.guideFixtureCalls), [])
    assert.deepEqual(business, [])
    assert.deepEqual(external, [])
  })
}
