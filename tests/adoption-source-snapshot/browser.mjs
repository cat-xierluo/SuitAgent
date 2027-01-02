import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const baseline = process.argv.includes('--baseline')
const boundaryBaseline = process.argv.includes('--evidence-boundary-baseline')
const address = process.env.ADOPTION_SOURCE_TEST_URL
const playwright = process.env.ADOPTION_SOURCE_PLAYWRIGHT_ENTRY
if (!address || !playwright)
  throw new Error('Set ADOPTION_SOURCE_TEST_URL and ADOPTION_SOURCE_PLAYWRIGHT_ENTRY')
const url = new URL(address).href
if (new URL(url).protocol !== 'http:' || new URL(url).hostname !== '127.0.0.1')
  throw new Error('Use only the isolated loopback production preview')
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({
  executablePath: process.env.ADOPTION_SOURCE_CHROMIUM || undefined,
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
  const branch = {
    id: 'branch-a',
    name: '虚构程序',
    stage: '审理',
    blocker: '',
    next: '核对',
    owner: '本人',
    reviewAt: '',
    due: '',
    done: false,
  }
  const matter = {
    id: 'fixture-case',
    name: '虚构案',
    client: '虚构',
    kind: '诉讼',
    status: 'active',
    accepted: true,
    engagement: { contract: '', payment: '', firm: '' },
    path: '/fictional/case',
    revision: 1,
    writable: true,
    updatedAt: '2027-01-02T00:00:00',
    branches: [branch],
    records: [],
    events: [],
  }
  const task = {
    taskId: 'fixture-task',
    id: matter.id,
    branchId: branch.id,
    roleId: 'research',
    roleName: 'fixture-research',
    prompt: 'SYNTHETIC-TASK',
    status: 'review',
    revision: 1,
    matterRevision: 1,
    createdAt: '2027-01-02T00:00:00',
    updatedAt: '2027-01-02T00:00:00',
    output: 'SYNTHETIC-OUTPUT',
    sources: [
      {
        path: '00 收件/fictional-source.pdf',
        page: 7,
        version: 'sha256:' + 'a'.repeat(64),
        quote: 'Fictional first line\n<b>literal excerpt</b>',
      },
      { path: '00 收件/fictional-missing.txt' },
    ],
    engine: 'local',
    feedback: '',
    requestId: 'fictional-request',
  }
  const emptyTask = { ...task, taskId: 'fixture-empty', prompt: 'SYNTHETIC-NO-SOURCES', sources: [] }
  const pathTask = {
    ...task,
    taskId: 'fixture-path',
    prompt: 'SYNTHETIC-PATH-ONLY',
    sources: [task.sources[1]],
  }
  const correctionTask = {
    ...task,
    taskId: 'fixture-correction',
    prompt: 'SYNTHETIC-CORRECTION',
    correction: {
      path: '00 收件/fictional-draft.docx',
      version: 'sha256:' + 'b'.repeat(64),
      quote: 'Synthetic draft <b>literal selection</b>',
    },
    sources: [task.sources[0]],
  }
  const tasks = [task, emptyTask, pathTask, correctionTask]
  const expectedReview = {
    demo: false,
    op: 'agent.review',
    params: { id: task.id, taskId: task.taskId, revision: task.revision, action: 'accept' },
  }
  let accepted = false
  const reviewCalls = () => calls.filter((x) => x.cmd === 'dispatch' && x.args.op === 'agent.review')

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
            matters: [matter],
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
        case 'agent.list':
          return {
            roles,
            tasks: tasks.map((t) =>
              accepted && t.taskId === task.taskId
                ? { ...t, status: 'accepted', revision: t.revision + 1 }
                : t,
            ),
          }
        case 'agent.review':
          // Only this explicit fictional confirmation is supported. The bridge
          // performs no case write, and rejects any other review or parameters.
          assert.equal(accepted, false)
          assert.deepEqual(args, expectedReview)
          accepted = true
          return { ...task, status: 'accepted', revision: task.revision + 1 }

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
  const copy = {
    'zh-CN': [
      '助理任务',
      '确认采用',
      '确认写入原案工作记录？',
      '确认写入',
      '返回',
      '物理第 7 页',
      '未提供物理页码',
      '记录的来源版本',
      '未提供来源版本',
      '未提供来源摘录',
      '并非当前原文',
      '任务记录未提供来源快照',
    ],
    'en-US': [
      'Assistant tasks',
      'Confirm adoption',
      'Write to the case work record?',
      'Confirm write',
      'Back',
      'Physical page 7',
      'Physical page not provided',
      'Recorded source version',
      'Source version not provided',
      'Source excerpt not provided',
      'not the current originals',
      'No source snapshot recorded with the task',
    ],
    'ja-JP': [
      '依頼タスク',
      '採用を確認',
      '案件の作業記録に書き込みますか？',
      '書き込みを確認',
      '戻る',
      '物理ページ 7',
      '物理ページ番号は提供されていません',
      '記録された出典の版',
      '出典の版は提供されていません',
      '出典の抜粋は提供されていません',
      '現在の原文ではありません',
      'タスクには出典のスナップショットが記録されていません',
    ],
  }
  const boundary = {
    'zh-CN': {
      hint: '此处仅显示任务已记录的来源，不能据此确定交办时的完整选材；缺少摘录也不能判断材料是否被读取。',
      close: '关闭',
      correctionButton: '认可本段建议',
      correctionTitle: '将本段建议登记到原案？',
      correctionConfirm: '确认登记建议',
      correctionCaveat: '只登记建议和依据，工作稿保持原样。',
      forbidden: /未读|读取失败|已读完|完整读取/,
    },
    'en-US': {
      hint: 'Only sources recorded with the task are shown here. This list does not establish the complete set of materials selected when the task was assigned, and a missing excerpt does not establish whether a material was read.',
      close: 'Close',
      correctionButton: 'Approve this suggestion',
      correctionTitle: 'Record this suggestion in the case?',
      correctionConfirm: 'Confirm suggestion record',
      correctionCaveat: 'Only the suggestion and sources are recorded. The draft stays unchanged.',
      forbidden: /not read|read failed|fully read|reading failed/i,
    },
    'ja-JP': {
      hint: 'ここにはタスクに記録された出典のみが表示されます。この一覧から依頼時に選択された資料の全体を確認することはできず、抜粋がないことだけでは資料が読まれたかどうかも判断できません。',
      close: '閉じる',
      correctionButton: 'この提案を承認',
      correctionTitle: 'この提案を案件に記録しますか？',
      correctionConfirm: '提案の記録を確認',
      correctionCaveat: '提案と根拠のみを記録し、作業原稿は変更しません。',
      forbidden: /未読|読み取り失敗|読み終え|すべて読み取り/,
    },
  }
  await p.goto(url)
  for (const [
    language,
    [
      nav,
      adopt,
      title,
      confirm,
      back,
      page,
      missingPage,
      version,
      missingVersion,
      missingQuote,
      caveat,
      none,
    ],
  ] of Object.entries(copy)) {
    const wording = boundary[language]
    accepted = false
    const previousReviews = reviewCalls().length
    await p.evaluate((lang) => localStorage.setItem('suitagent.language.v1', lang), language)
    await p.reload()
    await p.locator('.sa-side').getByRole('button', { name: nav, exact: true }).click()
    const btn = p.getByRole('button', { name: adopt, exact: true })
    const sheet = p.getByRole('dialog', { name: title, exact: true })
    async function open(fixture) {
      await p.locator('.ag-task').filter({ hasText: fixture.prompt }).click()
      await btn.click()
      await sheet.waitFor()
    }
    const verifyBoundary = async () => {
      assert.equal(await sheet.getByText(wording.hint, { exact: true }).isVisible(), true)
      assert.doesNotMatch(
        await sheet.textContent(),
        wording.forbidden,
        language + ' unsupported reading status',
      )
    }
    await open(task)
    const text = await sheet.textContent()
    if (baseline) {
      assert.ok(text.includes('00 收件/fictional-source.pdf'))
      assert.ok(!text.includes(task.sources[0].version))
      assert.ok(!text.includes(task.sources[0].quote))
      console.log('baseline RED: confirmation contains path/page, lacks recorded version/quote')
      break
    }
    if (boundaryBaseline) {
      assert.ok(text.includes(caveat))
      assert.ok(!text.includes(wording.hint))
      console.log(
        language + ' baseline RED: recorded source/version caveat present, evidence boundary missing',
      )
      await sheet.getByRole('button', { name: back, exact: true }).click()
      continue
    }
    await verifyBoundary()
    for (const expected of [
      task.sources[0].path,
      task.sources[1].path,
      task.sources[0].version,
      page,
      missingPage,
      version,
      missingVersion,
      missingQuote,
      caveat,
    ]) {
      assert.ok(text.includes(expected), language + ' missing ' + expected)
    }
    const passages = sheet.locator('.dm-context .dm-passage')
    assert.deepEqual(
      await passages.locator('small').allTextContents(),
      task.sources.map((s) => s.path),
    )
    assert.deepEqual(await passages.locator('blockquote').allTextContents(), [
      task.sources[0].quote,
      missingQuote,
    ])
    const quote = passages.locator('blockquote').first()
    assert.equal(await quote.locator('b').count(), 0)
    assert.equal(await quote.getAttribute('tabindex'), '0')
    assert.equal(await passages.count(), 2)
    const button = sheet.getByRole('button', { name: confirm, exact: true })
    assert.ok(await button.isEnabled())
    await p.setViewportSize({ width: 1000, height: 675 })
    await button.scrollIntoViewIfNeeded()
    const geometry = await button.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
    })
    assert.ok(geometry, language + ' confirm remains reachable')
    await sheet.getByRole('button', { name: back, exact: true }).click()
    await sheet.waitFor({ state: 'detached' })
    assert.equal(reviewCalls().length, previousReviews)
    await open(pathTask)
    await verifyBoundary()
    assert.deepEqual(await passages.locator('small').allTextContents(), [pathTask.sources[0].path])
    assert.deepEqual(await passages.locator('blockquote').allTextContents(), [missingQuote])
    for (const expected of [missingPage, missingVersion, caveat])
      assert.ok((await sheet.textContent()).includes(expected))
    assert.ok(await button.isEnabled())
    // Header Close cancels the confirmation, not the task itself.
    await sheet.getByRole('button', { name: wording.close, exact: true }).click()
    await sheet.waitFor({ state: 'detached' })
    assert.equal(reviewCalls().length, previousReviews)

    await open(emptyTask)
    await verifyBoundary()
    assert.ok((await sheet.textContent()).includes(none))
    assert.equal(await passages.count(), 0)
    assert.ok(await button.isEnabled())
    await p.keyboard.press('Escape')
    await sheet.waitFor({ state: 'detached' })
    assert.equal(reviewCalls().length, previousReviews)
    await p.setViewportSize({ width: 1280, height: 900 })

    // Correction retains its original passage view, warning and confirmation.
    await p.locator('.ag-task').filter({ hasText: correctionTask.prompt }).click()
    await p.getByRole('button', { name: wording.correctionButton, exact: true }).click()
    const correctionSheet = p.getByRole('dialog', { name: wording.correctionTitle, exact: true })
    await correctionSheet.waitFor()
    assert.equal(await correctionSheet.getByText(wording.hint, { exact: true }).count(), 0)
    assert.equal(await correctionSheet.locator('.dm-context').count(), 0)
    assert.ok((await correctionSheet.textContent()).includes(wording.correctionCaveat))
    assert.deepEqual(await correctionSheet.locator('.dm-passages blockquote').allTextContents(), [
      correctionTask.correction.quote,
      correctionTask.sources[0].quote,
    ])
    assert.ok(
      await correctionSheet.getByRole('button', { name: wording.correctionConfirm, exact: true }).isEnabled(),
    )
    await p.keyboard.press('Escape')
    await correctionSheet.waitFor({ state: 'detached' })
    assert.equal(reviewCalls().length, previousReviews)

    await open(task)
    await verifyBoundary()
    await button.click()
    await sheet.waitFor({ state: 'detached' })
    assert.deepEqual(reviewCalls().slice(previousReviews), [{ cmd: 'dispatch', args: expectedReview }])
    assert.equal(accepted, true)
    console.log(
      language +
        ' mixed/path-only/empty sources, evidence boundary, raw fields, zero Back/Close/Escape callbacks, unchanged correction, one exact substitute accept PASS',
    )
  }
  assert.deepEqual(unexpected, [])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  assert.deepEqual(
    calls.filter(
      (x) =>
        x.cmd === 'dispatch' &&
        [
          'agent.accept',
          'agent.run',
          'agent.assign',
          'file.import',
          'connection.generate',
          'connection.preview',
        ].includes(x.args.op),
    ),
    [],
  )
  assert.equal(reviewCalls().length, baseline || boundaryBaseline ? 0 : Object.keys(copy).length)
  console.log(
    'No real adoption, case/source read/write or provider operation; only expected fictional accept confirmations',
  )
} finally {
  await browser.close()
}
