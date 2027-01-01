import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const url = process.env.QUICK_TOOLS_FIXTURE_URL,
  modulePath = process.env.QUICK_TOOLS_PLAYWRIGHT_ENTRY
if (!url || !modulePath) {
  test('Lost income browser requires its isolated fixture', { skip: true }, () => {})
} else {
  const { chromium } = await import(pathToFileURL(modulePath).href)
  test('真实浏览器：三种误工费依据、明确确认、双入口独立、固定偏好及三语', async (t) => {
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
      button = (scope, name) => scope.getByRole('button', { name, exact: true }),
      label = (scope, name) => scope.getByLabel(name, { exact: true }),
      submit = (scope) => button(scope, '计算误工费参考'),
      confirm = (scope) => scope.locator('.lt-card input[type=checkbox]'),
      result = (scope) => scope.locator('.lt-total strong'),
      mode = (scope) => label(scope, '误工费收入依据')
    await button(full, '民事人身损害误工费估算').click()
    assert.equal(await submit(full).isDisabled(), true)
    assert.match(await full.textContent(), /2022年5月1日起发生侵权行为/)
    assert.match(await full.textContent(), /不用于工伤待遇、国家赔偿/)
    assert.deepEqual(await full.locator('.lt-source code').allTextContents(), [
      'https://www.court.gov.cn/zixun/xiangqing/233181.html',
      'https://www.court.gov.cn/fabu/xiangqing/357071.html',
    ])
    await label(full, '同一误工期间本应取得收入（人民币元）').fill('1500.03')
    await label(full, '同一误工期间实际取得收入（人民币元）').fill('200.01')
    await confirm(full).check()
    await submit(full).click()
    assert.equal(await result(full).textContent(), '1300.02')
    await label(full, '同一误工期间实际取得收入（人民币元）').fill('2000')
    assert.equal(await result(full).count(), 0)
    assert.equal(await confirm(full).isChecked(), false)
    await confirm(full).check()
    await submit(full).click()
    assert.match(await full.getByRole('alert').textContent(), /实际收入高于/)
    await mode(full).selectOption('three-years')
    assert.equal(await full.getByRole('alert').count(), 0)
    assert.match(await full.textContent(), /且可以举证最近完整三年/)
    const years = ['第一年', '第二年', '第三年'].map((name) =>
      label(full, '最近三年：' + name + '收入（人民币元）'),
    )
    await years[0].fill('10000')
    await years[1].fill('20000')
    await years[2].fill('30000')
    await label(full, '本人核实的误工日数').fill('10')
    assert.equal(await label(full, '本人核实的年天数换算口径').inputValue(), '')
    await confirm(full).check()
    await submit(full).click()
    assert.match(await full.getByRole('alert').textContent(), /核实的1至366/)
    await label(full, '本人核实的年天数换算口径').fill('250')
    assert.equal(await confirm(full).isChecked(), false)
    await confirm(full).check()
    await submit(full).click()
    assert.equal(await result(full).textContent(), '800.00')
    assert.match(await full.locator('.lt-result').textContent(), /60000.00 元 ÷ 3 ÷ 250 × 10 日/)
    await mode(full).selectOption('industry')
    assert.equal(await result(full).count(), 0)
    assert.equal(await confirm(full).isChecked(), false)
    assert.equal(await label(full, '本人核实的误工日数').inputValue(), '')
    assert.match(await full.textContent(), /无法举证最近三年平均收入/)
    assert.match(await full.textContent(), /一审法庭辩论终结时的上一统计年度/)
    await label(full, '本人核实的该行业上一统计年度职工平均年工资（人民币元）').fill('73000')
    await label(full, '本人核实的误工日数').fill('10')
    await label(full, '本人核实的年天数换算口径').fill('365')
    await confirm(full).check()
    await submit(full).click()
    assert.equal(await result(full).textContent(), '2000.00')
    await button(p, '快捷工具').click()
    assert.equal(await panel.locator('.qt-section').first().locator('.qt-tool').count(), 4)
    assert.equal(await button(panel, '民事人身损害误工费估算').count(), 0)
    await button(panel, '管理固定').click()
    await button(panel, '固定工具 民事人身损害误工费估算').click()
    await button(panel, '民事人身损害误工费估算').click()
    assert.equal(await mode(panel).inputValue(), 'fixed')
    assert.equal(await label(panel, '同一误工期间本应取得收入（人民币元）').inputValue(), '')
    await label(panel, '同一误工期间本应取得收入（人民币元）').fill('0.01')
    await label(panel, '同一误工期间实际取得收入（人民币元）').fill('0')
    await confirm(panel).check()
    await submit(panel).click()
    assert.equal(await result(panel).textContent(), '0.01')
    assert.equal(await result(full).textContent(), '2000.00')
    await button(panel, '收起快捷工具').click()
    await button(p, '快捷工具').click()
    await button(panel, '民事人身损害误工费估算').click()
    assert.equal(await result(panel).count(), 0)
    assert.equal(await confirm(panel).isChecked(), false)
    await button(p, 'Switch mode').click()
    await button(p, '快捷工具').click()
    assert.equal(await button(panel, '民事人身损害误工费估算').count(), 0)
    await button(p, 'Switch mode').click()
    await button(p, '快捷工具').click()
    await button(panel, '民事人身损害误工费估算').click()
    await button(p, 'English').click()
    await panel.getByRole('heading', { name: 'Civil injury lost-income estimate' }).waitFor()
    await label(panel, 'Lost-income basis').selectOption('three-years')
    assert.match(await panel.textContent(), /No 365-day or other default is assumed/)
    await button(p, 'Japanese').click()
    await panel.getByRole('heading', { name: '民事人身損害の休業損害概算' }).waitFor()
    await label(panel, '休業損害の収入基準').selectOption('industry')
    assert.match(await panel.textContent(), /第一審口頭弁論終結時の前統計年度/)
    await p.setViewportSize({ width: 480, height: 720 })
    assert.equal(await panel.locator('.qt-scroll').evaluate((n) => n.scrollWidth <= n.clientWidth), true)
    if (process.env.QUICK_TOOLS_SCREENSHOTS)
      await p.screenshot({ path: join(process.env.QUICK_TOOLS_SCREENSHOTS, 'lost-income-narrow.png') })
    assert.equal(await p.getByRole('textbox', { name: 'Fixture composer' }).inputValue(), 'Synthetic text')
    assert.deepEqual(await p.evaluate(() => Object.fromEntries(Object.entries(localStorage))), {
      'suitagent.language.v1': 'ja-JP',
      'suitagent.legal-tools.pins.v1.personal': JSON.stringify([
        'period',
        'fee',
        'interest',
        'delay',
        'lost-income',
      ]),
    })
    assert.deepEqual(unexpected, [])
  })
}
