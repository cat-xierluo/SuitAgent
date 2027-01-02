import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
const url = process.env.CIVIL_APP_URL,
  entry = process.env.QUICK_TOOLS_PLAYWRIGHT_ENTRY
const catalog = JSON.parse(
  readFileSync(new URL('../../desktop/src/i18n/catalog/civilCompensation.json', import.meta.url), 'utf8'),
)
const cases = [
  ['zh-CN', '更多', '法律工具箱', '快捷工具', '管理固定', '固定工具 '],
  ['en-US', 'More', 'Legal toolbox', 'Quick tools', 'Manage pins', 'Pin '],
  ['ja-JP', 'その他', '法律ツールボックス', 'クイックツール', '固定を管理', ' を固定'],
]
if (!url || !entry) {
  test('Civil personal-injury base reference needs isolated production App', { skip: true }, () => {})
} else {
  const { chromium } = await import(pathToFileURL(entry).href)
  for (const [lang, more, toolbox, tools, manage, pin] of cases)
    test(`actual App civil compensation base reference ${lang}`, async (t) => {
      const browser = await chromium.launch({
        headless: true,
        executablePath: process.env.QUICK_TOOLS_CHROMIUM || undefined,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      })
      t.after(() => browser.close())
      const p = await browser.newPage({ viewport: { width: 1120, height: 850 } }),
        outside = [],
        errors = []
      p.setDefaultTimeout(8000)
      p.on('pageerror', (e) => errors.push(String(e)))
      await p.route('**/*', async (r) => {
        const q = r.request()
        if (!q.url().startsWith(new URL(url).origin + '/') || ['fetch', 'xhr'].includes(q.resourceType())) {
          outside.push(q.url())
          await r.abort()
        } else await r.continue()
      })
      await p.addInitScript((language) => {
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
      await p.goto(url)
      const tr = (key) => (lang === 'zh-CN' ? key : catalog[key]?.[lang === 'en-US' ? 0 : 1]),
        label = (scope, key) => scope.getByLabel(tr(key), { exact: true }),
        button = (scope, name) => scope.getByRole('button', { name, exact: true }),
        title = tr('民事人身损害伤残与死亡赔偿基础估算'),
        submit = (scope) => button(scope, tr('计算赔偿金基础参考')),
        checked = (scope) => scope.getByRole('checkbox'),
        total = (scope) => scope.locator('.lt-total strong')
      const before = () =>
        p.evaluate(() =>
          Object.fromEntries(
            Object.entries(localStorage).filter(([k]) => k.startsWith('suitagent.legal-tools.pins.v1.')),
          ),
        )
      await button(p, tools).waitFor()
      const initial = await before()
      const tool = button(p, toolbox)
      if (!(await tool.count()) || !(await tool.isVisible())) await button(p, more).click()
      await tool.click()
      const full = p.locator('.lt-workbench')
      await button(full, title).click()
      await full.getByRole('heading', { name: title, exact: true }).waitFor()
      assert.equal(await submit(full).isDisabled(), true)
      assert.equal(await checked(full).isDisabled(), true)
      const set = async (scope, key, value) => label(scope, key).fill(value)
      async function configure(scope, mode, basis, age) {
        await label(scope, '赔偿金类别').selectOption(mode)
        await set(scope, mode === 'death' ? '本人核实的死亡时周岁' : '本人核实的定残时周岁', age)
        await set(scope, '一审法庭辩论终结年份', '2026')
        await set(scope, '本人核实的上一统计年度', '2025')
        await label(scope, '已核实的统计标准适用依据').selectOption(basis)
        await set(scope, '受诉法院所在地统计地区', 'Synthetic A')
        await set(scope, '受诉法院所在地城镇居民人均可支配年收入（人民币元）', '50000.01')
        await set(scope, '受诉法院所在地公开统计资料名称', 'Fictional public <b>report</b>')
        if (basis === 'verified-higher') {
          await set(scope, '经本人核实的更高标准统计地区', 'Synthetic B')
          await set(scope, '更高地区城镇居民人均可支配年收入（人民币元）', '80000.05')
          await set(scope, '更高地区公开统计资料名称', 'Fictional higher public report')
        }
        if (mode === 'disability') await set(scope, '本人核实的残疾赔偿系数（百分比）', '30')
        assert.equal(await submit(scope).isDisabled(), true)
        await checked(scope).check()
        await submit(scope).click()
      }
      await configure(full, 'death', 'court', '60')
      assert.equal(await total(full).textContent(), '1000000.20')
      assert.equal(await full.locator('.lt-result b').count(), 0)
      assert.match(await full.locator('.lt-result').textContent(), /Fictional public <b>report<\/b>/)
      await set(full, '本人核实的死亡时周岁', '61')
      assert.equal(await submit(full).isDisabled(), true)
      assert.equal(await total(full).count(), 0)
      await checked(full).check()
      await submit(full).click()
      assert.equal(await total(full).textContent(), '950000.19')
      await set(full, '本人核实的上一统计年度', '2024')
      await checked(full).check()
      await submit(full).click()
      assert.equal(await full.getByRole('alert').count(), 1)
      assert.equal(await total(full).count(), 0)
      await configure(full, 'disability', 'verified-higher', '75')
      assert.equal(await total(full).textContent(), '120000.08')
      assert.match(await full.locator('.lt-result').textContent(), /Synthetic B/)
      assert.match(await full.locator('.lt-result').textContent(), /Synthetic A/)
      assert.ok(
        (await full.locator('.lt-result').textContent()).includes(
          tr('基础金额不是法定完整赔偿金：被扶养人生活费等依法计入或另行核对的项目尚未计算。'),
        ),
      )
      await p.setViewportSize({ width: 390, height: 660 })
      await button(p, tools).click()
      const panel = p.locator('.qt-panel')
      await panel.waitFor()
      assert.equal(
        await panel.locator('.qt-section').first().locator('[data-tool-id="civil-compensation"]').count(),
        0,
      )
      await button(panel, manage).click()
      await button(panel, title).click()
      assert.equal(await label(panel, '赔偿金类别').inputValue(), '')
      assert.equal(await total(panel).count(), 0)
      await configure(panel, 'death', 'court', '74')
      assert.equal(await total(panel).textContent(), '300000.06')
      assert.equal(await total(full).textContent(), '120000.08')
      assert.deepEqual(await before(), initial)
      await button(panel, lang === 'ja-JP' ? title + pin : pin + title).click()
      const stored = await before()
      assert.deepEqual(JSON.parse(stored['suitagent.legal-tools.pins.v1.demo']), [
        'period',
        'fee',
        'interest',
        'delay',
        'civil-compensation',
      ])
      assert.ok(!JSON.stringify(stored).includes('Synthetic'))
      assert.equal(await panel.locator('.lt-card').evaluate((n) => n.scrollWidth <= n.clientWidth + 1), true)
      assert.deepEqual(await p.evaluate(() => window.fixtureUnexpected), [])
      assert.deepEqual(outside, [])
      assert.deepEqual(errors, [])
    })
}
