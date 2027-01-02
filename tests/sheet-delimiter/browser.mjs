import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const baseline = process.argv.includes('--baseline')
const address = process.env.SHEET_DELIMITER_TEST_URL
const playwright = process.env.SHEET_DELIMITER_PLAYWRIGHT_ENTRY
if (!address || !playwright)
  throw new Error('Set SHEET_DELIMITER_TEST_URL and SHEET_DELIMITER_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw new Error('Use only the isolated loopback production preview')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.SHEET_DELIMITER_CHROMIUM || undefined,
  headless: true,
  args: ['--no-sandbox'],
})
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const calls = [],
    errors = [],
    network = [],
    unexpected = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.route('**/*', (r) => {
    const q = r.request()
    if (!q.url().startsWith(url) || ['xhr', 'fetch'].includes(q.resourceType())) {
      network.push(q.url())
      return r.abort()
    }
    return r.continue()
  })
  const roles = ['manager', 'research', 'writer'].map((roleId) => ({
    roleId,
    name: 'fixture-' + roleId,
    instruction: 'fictional',
    revision: 2,
  }))
  const project = {
    id: 'fixture-project',
    revision: 1,
    name: 'Fictional project',
    client: '',
    kind: '',
    category: '',
    fields: [{ id: 'notes', name: '备注,说明,分段', type: 'text' }],
    rows: [
      {
        id: 'fixture-row',
        code: '0017',
        name: 'Fictional old',
        matterId: '',
        values: { notes: 'Fictional old note' },
        closed: false,
      },
    ],
    updatedAt: '2027-01-02T00:00:00',
  }
  const available = ['home', 'today', 'cases', 'projects', 'files', 'calendar', 'agents', 'legal-tools']
  let event = 0
  await p.exposeFunction('__bridge', async (cmd, args) => {
    calls.push({ cmd, args })
    if (cmd === 'launch_mode') return false
    if (cmd === 'plugin:event|listen') return ++event
    if (cmd === 'plugin:event|unlisten' || cmd === 'editor_dirty') return null
    if (cmd === 'dispatch')
      switch (args.op) {
        case 'app.snapshot':
          return {
            demo: args.demo,
            workspace: '/fictional/personal',
            matters: [],
            events: [],
            version: '0.8.1',
            attention: [],
            agentInbox: [],
            sidebar: { revision: 1, available, hidden: [], showRecent: false },
          }
        case 'settings.session.get':
          return { revision: 1, tabs: [], active: null }
        case 'settings.session.update':
          return { ...args.params, revision: args.params.revision + 1 }
        case 'settings.portfolio.get':
          return { revision: 0, views: [], defaultId: null }
        case 'connection.list':
          return { profiles: [], presets: [], secureSupported: false }
        case 'reminders.sync':
          return { enabled: false, problem: false, message: '', scheduled: 0, pending: 0, events: {} }
        case 'agent.roles':
          return { roles }
        case 'project.list':
          return [
            {
              id: project.id,
              revision: project.revision,
              name: project.name,
              client: '',
              kind: '',
              category: '',
              updatedAt: project.updatedAt,
              rowCount: 1,
              missingCount: 1,
              closedCount: 0,
            },
          ]
        case 'project.get':
          return project
        case 'project.preview':
          return { sheets: ['Synthetic worksheet'] }
        case 'agent.list':
          return { roles, tasks: [] }
        case 'connection.routes':
          return { revision: 1, routes: [] }
      }
    unexpected.push({ cmd, args })
    throw Error('unexpected ' + cmd + ': ' + args?.op)
  })
  await p.addInitScript(() => {
    if (!localStorage.getItem('suitagent.language.v1')) localStorage.setItem('suitagent.language.v1', 'zh-CN')
    localStorage.setItem('suitagent.agent-guide.v1.personal', JSON.stringify({ step: 0, status: 'skipped' }))
    let n = 0
    window.__TAURI_INTERNALS__ = {
      invoke: (cmd, args = {}) => window.__bridge(cmd, args),
      transformCallback: () => ++n,
      unregisterCallback: () => {},
      convertFileSrc: () => {
        throw Error('unexpected asset access')
      },
    }
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
  })
  const texts = {
    'zh-CN': [
      '专项管理台',
      '导入清册',
      '批量操作',
      '粘贴表格',
      '粘贴新清册',
      '解析并预演',
      '读取清册',
      '表格分隔符',
      '无法确定表格分隔符',
      '编号列',
      '选择 0017',
      '确认导入',
      '移除工作簿',
      '改为粘贴',
    ],
    'en-US': [
      'Projects',
      'Import list',
      'Batch actions',
      'Paste table',
      'Paste new register',
      'Parse and preview',
      'Load register',
      'Table delimiter',
      'Cannot determine the table delimiter',
      'ID column',
      'Select 0017',
      'Confirm import',
      'Remove workbook',
      'Paste instead',
    ],
    'ja-JP': [
      'プロジェクト',
      '一覧をインポート',
      '一括操作',
      '表を貼り付け',
      '新しい一覧を貼り付け',
      '解析してプレビュー',
      '一覧を読み込む',
      '表の区切り文字',
      '表の区切り文字を特定できません',
      '番号列',
      '0017 を選択',
      'インポートを確認',
      'ブックを削除',
      '貼り付けに変更',
    ],
  }
  const mixed =
    '编号\t标题\t备注,说明,分段\n0017\tFictional Updated\tread,verify,record\n0018\tFictional new\tread,review,save'
  const csv = '编号,标题,备注\t说明\t分段\n0017,Fictional Updated,read\tverify\trecord'
  const file = (name, content) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })
  await p.goto(url)
  for (const [
    language,
    [nav, imp, batch, paste, pasteNew, parse, load, delimiter, ambiguous, idColumn],
  ] of Object.entries(texts)) {
    await p.evaluate((lang) => localStorage.setItem('suitagent.language.v1', lang), language)
    await p.reload()
    await p.locator('.sa-side').getByRole('button', { name: nav, exact: true }).click()
    await p.locator('.pr-card').filter({ hasText: project.name }).click()
    for (const kind of ['import', 'batch']) {
      const isImport = kind === 'import'
      const action = isImport ? imp : batch
      await p.getByRole('button', { name: action, exact: true }).click()
      const sheet = p.getByRole('dialog', { name: action, exact: true })
      await sheet.waitFor()
      const field = sheet.getByLabel(isImport ? paste : pasteNew, { exact: true })
      const parseButton = sheet.getByRole('button', { name: isImport ? parse : load, exact: true })
      const table = sheet.locator('.sa-sheet-table tbody')
      await field.fill(mixed)
      await parseButton.click()
      if (baseline) {
        await table.waitFor()
        const raw = await table.textContent()
        assert.ok(raw.includes('0017\tFictional Updated\tread'), language + ' wrong identifier auto-selected')
        console.log(
          kind + ' baseline RED: silent comma cut of ambiguous mixed table creates wrong identifier',
        )
      } else {
        const choice = sheet.getByLabel(delimiter, { exact: true })
        assert.equal(await choice.inputValue(), 'auto')
        assert.ok((await sheet.getByRole('alert').textContent()).includes(ambiguous))
        assert.equal(await table.count(), 0)
        await choice.selectOption('\t')
        assert.equal(await sheet.getByRole('alert').count(), 0)
        await parseButton.click()
        await table.waitFor()
        const expectedTabHeader = sheet.locator('.sa-sheet-identifiers select').first()
        assert.ok((await expectedTabHeader.locator('option').allTextContents())[0].includes('编号'))
        assert.ok(!(await expectedTabHeader.locator('option').allTextContents())[0].includes('\t'))
        if (isImport) {
          assert.deepEqual(await table.locator('tr').first().locator('td').allTextContents(), [
            '2',
            '0017',
            'Fictional Updated',
            'read,verify,record',
          ])
          await sheet.locator('.sa-sheet-check input[type=checkbox]').check()
          assert.ok(await sheet.locator('.sa-sheet-check input[type=checkbox]').isChecked())
        } else {
          assert.ok((await table.textContent()).includes('0017 · Fictional old'))
          assert.ok(!(await table.textContent()).includes('0017\tFictional'))
          await table.locator('input[type=checkbox]').first().check()
          assert.ok(await table.locator('input[type=checkbox]').first().isChecked())
        }
        // Changing text preserves deliberate delimiter choice and clears stale mappings/results.
        await field.fill(mixed.replace('verify', 'check'))
        assert.equal(await choice.inputValue(), '\t')
        assert.equal(await table.count(), 0)
        await parseButton.click()
        await table.waitFor()
        if (isImport)
          assert.equal(await sheet.locator('.sa-sheet-check input[type=checkbox]').isChecked(), false)
        else assert.equal(await table.locator('input[type=checkbox]').first().isChecked(), false)
        await choice.selectOption(',')
        assert.equal(await table.count(), 0)
        assert.equal(await field.inputValue(), mixed.replace('verify', 'check'))
        await parseButton.click()
        await table.waitFor()
        assert.ok((await table.textContent()).includes('0017\tFictional Updated\tread'))
        // Extension supplies an explicit default without silently changing the actual text.
        await sheet.locator('input[type=file]').setInputFiles(file('synthetic.TSV', mixed))
        await p.waitForFunction(
          (e) => e.value === 'file' && e.options[e.selectedIndex].textContent.includes('TSV'),
          await choice.elementHandle(),
        )
        await parseButton.click()
        await table.waitFor()
        assert.ok(!(await table.textContent()).includes('0017\tFictional Updated'))
        await sheet.locator('input[type=file]').setInputFiles(file('synthetic.CSV', csv))
        await p.waitForFunction(
          (e) => e.value === 'file' && e.options[e.selectedIndex].textContent.includes('CSV'),
          await choice.elementHandle(),
        )
        await parseButton.click()
        await table.waitFor()
        assert.ok(!(await table.textContent()).includes('0017\tFictional Updated'))
        if (isImport)
          assert.deepEqual(await table.locator('tr').first().locator('td').allTextContents(), [
            '2',
            '0017',
            'Fictional Updated',
            'read\tverify\trecord',
          ])
        const mismatch = {
          'zh-CN': '文件扩展名解析为单列',
          'en-US': 'The file-extension format yields one column',
          'ja-JP': '拡張子の形式では1列になりますが',
        }[language]
        for (const [filename, format, content, same, correct, literal] of [
          [
            'misnamed.csv',
            'CSV',
            '编号\t标题\n0017\tFictional Updated',
            ',',
            '\t',
            '0017\tFictional Updated',
          ],
          ['misnamed.tsv', 'TSV', '编号,标题\n0017,Fictional Updated', '\t', ',', '0017,Fictional Updated'],
        ]) {
          await sheet.locator('input[type=file]').setInputFiles(file(filename, content))
          await p.waitForFunction(
            ({ el, format }) =>
              el.value === 'file' && el.options[el.selectedIndex].textContent.includes(format),
            { el: await choice.elementHandle(), format },
          )
          await parseButton.click()
          assert.ok((await sheet.getByRole('alert').textContent()).includes(mismatch))
          assert.equal(await table.count(), 0)
          assert.equal(await field.inputValue(), content)
          // Deliberately choosing the extension's own format is now a distinct action.
          await choice.selectOption(same)
          assert.equal(await choice.inputValue(), same)
          await parseButton.click()
          if (isImport) {
            assert.equal(await table.count(), 0) // Existing import requires ID + title.
            assert.ok(!(await sheet.getByRole('alert').textContent()).includes(mismatch))
          } else {
            await table.waitFor()
            assert.ok((await table.textContent()).includes(literal))
          }
          await choice.selectOption(correct)
          assert.equal(await table.count(), 0)
          await parseButton.click()
          await table.waitFor()
          if (isImport)
            assert.deepEqual(await table.locator('tr').first().locator('td').allTextContents(), [
              '2',
              '0017',
              'Fictional Updated',
            ])
          else assert.ok((await table.textContent()).includes('0017 · Fictional old'))
          await choice.selectOption('file')
          await parseButton.click()
          assert.ok((await sheet.getByRole('alert').textContent()).includes(mismatch))
          assert.equal(await table.count(), 0)
        }
        await sheet.locator('input[type=file]').setInputFiles(file('genuine-code-only.csv', '编号\n0017'))
        await p.waitForFunction(
          (e) => e.value === 'file' && e.options[e.selectedIndex].textContent.includes('CSV'),
          await choice.elementHandle(),
        )
        await parseButton.click()
        if (isImport) {
          assert.equal(await table.count(), 0)
          assert.ok(!(await sheet.getByRole('alert').textContent()).includes(mismatch))
        } else {
          await table.waitFor()
          assert.ok((await table.textContent()).includes('0017 · Fictional old'))
        }
        // Synthetic delayed file read: the existing lock/version guard must remain effective.
        await p.evaluate(() => {
          const original = File.prototype.arrayBuffer
          window.__sheetReadCompleted = false
          File.prototype.arrayBuffer = function () {
            if (this.name !== 'delayed.csv') return original.call(this)
            return new Promise((resolve, reject) => {
              window.__releaseSheetRead = () => {
                File.prototype.arrayBuffer = original
                original.call(this).then((value) => {
                  window.__sheetReadCompleted = true
                  resolve(value)
                }, reject)
              }
            })
          }
        })
        await sheet
          .locator('input[type=file]')
          .setInputFiles(file('delayed.csv', '编号,标题\n0017,Delayed old'))
        await p.waitForFunction(() => typeof window.__releaseSheetRead === 'function')
        assert.equal(await choice.isDisabled(), true)
        if (isImport) {
          await field.fill('编号\t标题\n0017\tNewer paste')
          await choice.selectOption('\t')
          await p.evaluate(() => window.__releaseSheetRead())
          await p.waitForFunction(() => window.__sheetReadCompleted === true)
          assert.equal(await choice.inputValue(), '\t')
          assert.equal(await field.inputValue(), '编号\t标题\n0017\tNewer paste')
        } else {
          assert.equal(await field.isDisabled(), true)
          await p.evaluate(() => window.__releaseSheetRead())
          await p.waitForFunction((e) => e.value === 'file' && !e.disabled, await choice.elementHandle())
          assert.equal(await field.inputValue(), '编号,标题\n0017,Delayed old')
        }
        await sheet.locator('input[type=file]').setInputFiles(file('synthetic.txt', mixed))
        await p.waitForFunction((e) => e.value === 'auto', await choice.elementHandle())
        await parseButton.click()
        assert.ok((await sheet.getByRole('alert').textContent()).includes(ambiguous))
        assert.equal(await table.count(), 0)
        await sheet
          .locator('input[type=file]')
          .setInputFiles(file('synthetic.xlsx', 'Fictional mocked workbook'))
        await sheet.getByText('Synthetic worksheet', { exact: true }).waitFor({ state: 'attached' })
        assert.equal(await choice.count(), 0)
        const removeWorkbook = {
          'zh-CN': ['移除工作簿', '改为粘贴'],
          'en-US': ['Remove workbook', 'Paste instead'],
          'ja-JP': ['ブックを削除', '貼り付けに変更'],
        }[language][isImport ? 0 : 1]
        await sheet.getByRole('button', { name: removeWorkbook, exact: true }).click()
        assert.equal(await choice.inputValue(), 'auto')
        assert.equal(await field.inputValue(), '')
        console.log(
          language +
            ' ' +
            kind +
            ' ambiguity / explicit format / file-default mismatch and deliberate override / code-only / delayed read / stale mapping / workbook separation PASS',
        )
      }
      await p.keyboard.press('Escape')
      assert.equal(await sheet.count(), 0)
    }
    if (baseline) break
  }
  assert.deepEqual(unexpected, [])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  assert.deepEqual(
    calls.filter(
      (x) =>
        x.cmd === 'dispatch' &&
        [
          'project.intake',
          'project.update',
          'project.batch.preview',
          'project.batch.apply',
          'project.save',
          'project.create',
        ].includes(x.args.op),
    ),
    [],
  )
  console.log('No business write, batch preview ticket, actual workbook or provider operation')
} finally {
  await browser.close()
}
