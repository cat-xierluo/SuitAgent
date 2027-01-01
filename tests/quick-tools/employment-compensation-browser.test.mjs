import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const url = process.env.QUICK_TOOLS_FIXTURE_URL,
  modulePath = process.env.QUICK_TOOLS_PLAYWRIGHT_ENTRY
if (!url || !modulePath) {
  test('Employment compensation browser requires its isolated fixture', { skip: true }, () => {})
} else {
  const { chromium } = await import(pathToFileURL(modulePath).href)
  test('真实浏览器：经济补偿与赔偿金双入口、切换清理、固定偏好、三语及独立计算', async (t) => {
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
      } else await r.continue()
    })
    await p.goto(url)
    const full = p.locator('.lt-workbench'),
      panel = p.locator('.qt-panel'),
      tool = '经济补偿与违法解除赔偿金估算',
      button = (scope, name) => scope.getByRole('button', { name, exact: true }),
      label = (scope, name) => scope.getByLabel(name, { exact: true }),
      submit = (scope) => button(scope, '计算补偿或赔偿参考'),
      confirm = (scope) => scope.locator('.lt-card input[type=checkbox]'),
      result = (scope) => scope.locator('.lt-total strong'),
      mode = (scope) => label(scope, '本人已核实的计算口径'),
      period = (scope) => label(scope, '不足一年的剩余工作期间'),
      years = (scope) => label(scope, '在本单位完整工作年数'),
      average = (scope) => label(scope, '解除或终止前本人应得平均月工资（人民币元）'),
      minimum = (scope) => label(scope, '本人核实的当地最低月工资（人民币元）'),
      local = (scope) => label(scope, '本人核实的用人单位所在市上年度公布职工月平均工资（人民币元）')
    async function fill(scope, kind, n, remainder, wage) {
      await mode(scope).selectOption(kind)
      await years(scope).fill(n)
      await period(scope).selectOption(remainder)
      await average(scope).fill(wage)
      await minimum(scope).fill('2500')
      await local(scope).fill('9000')
      await confirm(scope).check()
      await submit(scope).click()
    }
    await button(full, tool).click()
    assert.equal(await submit(full).isDisabled(), true)
    assert.equal(await mode(full).inputValue(), '')
    assert.equal(await period(full).inputValue(), '')
    assert.equal(await minimum(full).inputValue(), '')
    assert.equal(await local(full).inputValue(), '')
    assert.match(await full.textContent(), /开始于2008年1月1日及以后/)
    assert.match(await full.textContent(), /解除或终止发生于2008年9月18日及以后/)
    assert.match(await full.textContent(), /履行地与用人单位注册地一致/)
    assert.match(await full.locator('.lt-check').textContent(), /2008年9月18日及以后解除或终止/)
    assert.match(await full.locator('.lt-check').textContent(), /履行地与注册地一致/)
    assert.match(await full.textContent(), /2N与N择一，不叠加/)
    assert.deepEqual(await full.locator('.lt-source code').allTextContents(), [
      'https://www.samr.gov.cn/zw/zfxxgk/fdzdgknr/bgt/art/2023/art_0abfdd261c03417b949df19d869add8d.html',
      'https://rsj.sh.gov.cn/tgwyxzfgwj_17255/20200617/t0035_1388240.html',
    ])
    await fill(full, 'economic', '13', 'none', '27000')
    assert.equal(await result(full).textContent(), '351000.00')
    await average(full).fill('27000.01')
    assert.equal(await result(full).count(), 0)
    assert.equal(await confirm(full).isChecked(), false)
    assert.equal(await submit(full).isDisabled(), true)
    await confirm(full).check()
    await submit(full).click()
    assert.equal(await result(full).textContent(), '324000.00')
    assert.match(await full.locator('.lt-result').textContent(), /折算年限已限制为12年/)
    await mode(full).selectOption('unlawful')
    assert.equal(await average(full).inputValue(), '')
    assert.equal(await period(full).inputValue(), '')
    assert.equal(await result(full).count(), 0)
    assert.equal(await confirm(full).isChecked(), false)
    assert.match(await full.textContent(), /不要求或不能继续履行/)
    assert.match(await full.locator('.lt-check').textContent(), /2008年9月18日及以后解除或终止/)
    await confirm(full).check()
    await submit(full).click()
    assert.match(await full.getByRole('alert').textContent(), /完整工作年数/)
    await fill(full, 'unlawful', '0', 'under-six', '10000.03')
    assert.equal(await result(full).textContent(), '10000.03')
    assert.equal(await full.getByRole('alert').count(), 0)

    await button(p, '快捷工具').click()
    assert.equal(await panel.locator('.qt-section').first().locator('.qt-tool').count(), 4)
    assert.equal(await button(panel, tool).count(), 0)
    await button(panel, '管理固定').click()
    await button(panel, '固定工具 ' + tool).click()
    await button(panel, tool).click()
    assert.equal(await mode(panel).inputValue(), '')
    assert.equal(await average(panel).inputValue(), '')
    await fill(panel, 'economic', '0', 'six-or-more', '0')
    assert.equal(await result(panel).textContent(), '2500.00')
    assert.equal(await result(full).textContent(), '10000.03')
    await period(panel).selectOption('none')
    assert.equal(await result(panel).count(), 0)
    assert.equal(await confirm(panel).isChecked(), false)
    await confirm(panel).check()
    await submit(panel).click()
    assert.match(await panel.getByRole('alert').textContent(), /工作期间为零/)
    await button(panel, '法院费用估算').click()
    await button(panel, tool).click()
    assert.equal(await result(panel).count(), 0)
    assert.equal(await mode(panel).inputValue(), '')
    assert.equal(await average(panel).inputValue(), '')
    await button(panel, '收起快捷工具').click()
    await button(p, '快捷工具').click()
    await button(panel, tool).click()
    assert.equal(await confirm(panel).isChecked(), false)
    await button(p, 'Switch mode').click()
    await button(p, '快捷工具').click()
    assert.equal(await button(panel, tool).count(), 0)
    await button(p, 'Switch mode').click()
    await button(p, '快捷工具').click()
    await button(panel, tool).click()
    await button(p, 'English').click()
    await panel
      .getByRole('heading', { name: 'Employment compensation and unlawful termination estimate' })
      .waitFor()
    await label(panel, 'Verified calculation basis').selectOption('economic')
    assert.match(await panel.textContent(), /equality does not trigger the cap/)
    assert.match(await panel.textContent(), /September 18, 2008/)
    assert.match(await panel.locator('.lt-check').textContent(), /September 18, 2008/)
    assert.match(
      await panel.locator('.lt-check').textContent(),
      /performance and employer registration locations match/,
    )
    await button(p, 'Japanese').click()
    await panel.getByRole('heading', { name: '経済補償金・違法な解除の賠償金の概算' }).waitFor()
    await label(panel, '本人が確認した計算基準').selectOption('unlawful')
    assert.match(await panel.textContent(), /Nと2Nは択一/)
    assert.match(await panel.textContent(), /2008年9月18日以降/)
    assert.match(await panel.locator('.lt-check').textContent(), /履行地と登録地が一致/)
    assert.match(await panel.locator('.lt-check').textContent(), /2008年9月18日以降/)
    assert.equal(await confirm(panel).isChecked(), false)
    await p.setViewportSize({ width: 480, height: 720 })
    assert.equal(await panel.locator('.qt-scroll').evaluate((n) => n.scrollWidth <= n.clientWidth), true)
    assert.equal(await p.getByRole('textbox', { name: 'Fixture composer' }).inputValue(), 'Synthetic text')
    assert.deepEqual(await p.evaluate(() => Object.fromEntries(Object.entries(localStorage))), {
      'suitagent.language.v1': 'ja-JP',
      'suitagent.legal-tools.pins.v1.personal': JSON.stringify([
        'period',
        'fee',
        'interest',
        'delay',
        'employment-compensation',
      ]),
    })
    assert.deepEqual(unexpected, [])
  })
}
