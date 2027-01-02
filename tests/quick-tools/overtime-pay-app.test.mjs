import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
const url = process.env.OVERTIME_APP_URL,
  entry = process.env.QUICK_TOOLS_PLAYWRIGHT_ENTRY
const catalog = JSON.parse(
  readFileSync(new URL('../../desktop/src/i18n/catalog/overtimePay.json', import.meta.url), 'utf8'),
)
const cases = [
  ['zh-CN', '更多', '法律工具箱', '快捷工具', '管理固定', '固定工具 '],
  ['en-US', 'More', 'Legal toolbox', 'Quick tools', 'Manage pins', 'Pin '],
  ['ja-JP', 'その他', '法律ツールボックス', 'クイックツール', '固定を管理', ' を固定'],
]
if (!url || !entry) {
  test('Overtime pay reference needs isolated production App', { skip: true }, () => {})
} else {
  const { chromium } = await import(pathToFileURL(entry).href)
  for (const [lang, more, toolbox, tools, manage, pin] of cases)
    test(`actual App standard-hours overtime reference ${lang}`, async (t) => {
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
      const tr = (key) => (lang === 'zh-CN' ? key : catalog[key]?.[lang === 'en-US' ? 0 : 1])
      const label = (scope, key) => scope.getByLabel(tr(key), { exact: true }),
        button = (scope, name) => scope.getByRole('button', { name, exact: true })
      const title = tr('标准工时加班工资估算'),
        submit = (scope) => button(scope, tr('计算加班工资参考')),
        checks = (scope) => scope.getByRole('checkbox'),
        total = (scope) => scope.locator('.lt-total strong')
      const pins = () =>
        p.evaluate(() =>
          Object.fromEntries(
            Object.entries(localStorage).filter(([key]) => key.startsWith('suitagent.legal-tools.pins.v1.')),
          ),
        )
      await button(p, tools).waitFor()
      const initial = await pins()
      const tool = button(p, toolbox)
      if (!(await tool.count()) || !(await tool.isVisible())) await button(p, more).click()
      await tool.click()
      const full = p.locator('.lt-workbench')
      await button(full, title).click()
      await full.getByRole('heading', { name: title, exact: true }).waitFor()
      for (const text of ['20.67', '21.75', '174'])
        assert.ok((await full.locator('.lt-card').textContent()).includes(text))
      assert.equal(await submit(full).isDisabled(), true)
      assert.deepEqual(
        await full
          .locator('form input:not([type=checkbox])')
          .evaluateAll((nodes) => nodes.map((n) => n.value)),
        ['', '', '', ''],
      )
      const set = async (scope, key, value) => label(scope, key).fill(value)
      async function configure(scope, base, weekday, rest, holiday) {
        await set(scope, '本人核实的加班计薪月工资基数（人民币元）', base)
        await set(scope, '工作日延长工作时间（150%）', weekday)
        await set(scope, '休息日工作且不能安排补休（200%）', rest)
        await set(scope, '法定休假日工作（300%）', holiday)
        assert.equal(await submit(scope).isDisabled(), true)
        assert.equal(await checks(scope).nth(0).isChecked(), false)
        assert.equal(await checks(scope).nth(1).isChecked(), false)
      }
      await configure(full, '17400', '2.5', '2:30', '3')
      await checks(full).nth(1).check()
      await submit(full).click()
      assert.equal(await total(full).count(), 0)
      assert.ok(
        (await full.getByRole('alert').textContent()).includes(
          tr('休息日时数非零时，请先核实并确认不能安排补休的部分。'),
        ),
      )
      await checks(full).nth(0).check()
      assert.equal(await submit(full).isDisabled(), true)
      await checks(full).nth(1).check()
      await submit(full).click()
      assert.equal(await total(full).textContent(), '1775.00')
      assert.deepEqual(await full.locator('.lt-result tbody td:last-child').allTextContents(), [
        '375.00',
        '500.00',
        '900.00',
      ])
      assert.ok(
        (await full.textContent()).includes(
          tr(
            '法定休假日加班不能以补休替代依法支付的加班工资。300%是额外加班工资参考，不包含依法支付的法定带薪休假日正常工资。',
          ),
        ),
      )
      await set(full, '工作日延长工作时间（150%）', '1:60')
      assert.equal(await total(full).count(), 0)
      assert.equal(await submit(full).isDisabled(), true)
      await checks(full).nth(1).check()
      await submit(full).click()
      assert.ok(
        (await full.getByRole('alert').textContent()).includes(
          tr(
            '请输入三类经核实的非负时长，格式为数字小时（整数最多7位、小数最多4位）或小时:分钟（小时整数最多7位、分钟00至59）；没有的类别填0。',
          ),
        ),
      )
      await configure(full, '0.87', '1', '0.5', '0.5')
      await checks(full).nth(0).check()
      await checks(full).nth(1).check()
      await submit(full).click()
      assert.deepEqual(await full.locator('.lt-result tbody td:last-child').allTextContents(), [
        '0.01',
        '0.01',
        '0.01',
      ])
      assert.equal(await total(full).textContent(), '0.02')
      await p.setViewportSize({ width: 390, height: 660 })
      await button(p, tools).click()
      const panel = p.locator('.qt-panel')
      await panel.waitFor()
      assert.equal(
        await panel.locator('.qt-section').first().locator('[data-tool-id="overtime-pay"]').count(),
        0,
      )
      await button(panel, manage).click()
      await button(panel, title).click()
      assert.deepEqual(
        await panel
          .locator('form input:not([type=checkbox])')
          .evaluateAll((nodes) => nodes.map((n) => n.value)),
        ['', '', '', ''],
      )
      await configure(panel, '17400', '0:01', '0', '1')
      await checks(panel).nth(1).check()
      await submit(panel).click()
      assert.equal(await total(panel).textContent(), '302.50')
      assert.equal(await total(full).textContent(), '0.02')
      assert.deepEqual(await pins(), initial)
      await button(panel, lang === 'ja-JP' ? title + pin : pin + title).click()
      const stored = await pins()
      assert.deepEqual(JSON.parse(stored['suitagent.legal-tools.pins.v1.demo']), [
        'period',
        'fee',
        'interest',
        'delay',
        'overtime-pay',
      ])
      assert.ok(!JSON.stringify(stored).includes('17400'))
      assert.equal(await panel.locator('.lt-card').evaluate((n) => n.scrollWidth <= n.clientWidth + 1), true)
      assert.deepEqual(await p.evaluate(() => window.fixtureUnexpected), [])
      assert.deepEqual(outside, [])
      assert.deepEqual(errors, [])
    })
}
