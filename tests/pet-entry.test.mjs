import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { setLanguage } from '../desktop/src/i18n/index.ts'

// Resolve the exact desktop modules under Node without adding a DOM/runtime dependency.
const src = new URL('../desktop/src/', import.meta.url).href
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(src)) {
      const relative = new URL(specifier, context.parentURL)
      if (relative.href === src + 'i18n') return nextResolve(src + 'i18n/index.ts', context)
      if (relative.href === src + 'icons') return nextResolve(src + 'icons.tsx', context)
      if (relative.href === src + 'model') return nextResolve(src + 'model.ts', context)
      if (context.parentURL === src + 'features/pet/index.tsx' && ['./plan', './intake'].includes(specifier))
        return nextResolve(relative.href + '.ts', context)
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith(src) && url.endsWith('.tsx')) {
      const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext },
      }).outputText
      return { format: 'module', source, shortCircuit: true }
    }
    if (url.startsWith(src) && url.endsWith('.css'))
      return { format: 'module', source: '', shortCircuit: true }
    return nextLoad(url, context)
  },
})
const { PetPanel, PetToggle, PetIntakeHints, PetRecentRows } =
  await import('../desktop/src/features/pet/index.tsx')
const { projectPetPlan } = await import('../desktop/src/features/pet/plan.ts')
hook.deregister()

const now = new Date(2026, 11, 29, 12)
const snapshot = {
  workspace: 'fixture',
  demo: true,
  matters: [],
  attention: [],
  agentInbox: [],
  events: [
    {
      id: 'fictional-id',
      title: 'Fictional confidential appointment',
      start: '2026-12-29T13:00',
      end: '2026-12-29T14:00',
      matterId: '',
      branchId: '',
    },
  ],
}
const panel = (props = {}) =>
  renderToStaticMarkup(
    createElement(PetPanel, {
      open: true,
      snapshot,
      workspace: snapshot.workspace,
      demo: true,
      fetchedAt: now.getTime(),
      refreshFailed: false,
      now,
      visit: () => assert.fail('render must never navigate'),
      receive: () => assert.fail('render must never open a picker'),
      ...props,
    }),
  )

test('closed Pet panel exposes no counts or case data; toggle has a matching accessible control', () => {
  const html = panel({ open: false })
  assert.match(html, /id="sa-pet-panel" hidden/)
  assert.doesNotMatch(html, /button|Fictional|日程|待关注/)
  const toggle = renderToStaticMarkup(createElement(PetToggle, { open: false, toggle: () => assert.fail() }))
  assert.match(toggle, /aria-expanded="false"/)
  assert.match(toggle, /aria-controls="sa-pet-panel"/)
})

test('fresh Pet only renders count summaries and existing-workspace destinations', () => {
  const html = panel()
  assert.match(html, /日程 1 · 期限 0 · 回看 0/)
  assert.match(html, /待执行 0 · 待复核 0 · 已退回 0/)
  assert.doesNotMatch(html, /Fictional confidential appointment|fictional-id/)
  assert.match(html, /选择本机材料/)
})

test('stale, failed, different-workspace, and partial data never display misleading zero counts', () => {
  for (const props of [
    { fetchedAt: now.getTime() - 30001 },
    { refreshFailed: true },
    { workspace: 'another' },
  ]) {
    const html = panel(props)
    assert.doesNotMatch(html, /日程 1|日程 0|待执行 0|0 项待关注/)
    assert.match(html, /数据暂不可用/)
  }
  const partial = panel({
    snapshot: { ...snapshot, calendarError: 'fictional internal error', agentProblem: true },
  })
  assert.match(partial, /部分数据待核对/)
  assert.doesNotMatch(partial, /日程 1|日程 0|待执行 0|fictional internal error/)
})

test('previewed sources produce tentative hints only, without disclosing paths or mutating the draft', () => {
  const sources = Object.freeze([
    Object.freeze({ name: '合同草稿.docx', source: '/fictional/private/path' }),
    Object.freeze({ name: '未命名.pdf', source: '/fictional/private/other' }),
  ])
  const html = renderToStaticMarkup(createElement(PetIntakeHints, { sources }))
  assert.match(html, /仅按已预览的文件名提出建议/)
  assert.match(html, /核对合同条款/)
  assert.match(html, /识别材料性质/)
  assert.doesNotMatch(html, /button|private\/path/)
  assert.match(html, /合同草稿\.docx/)
})

test('English and Japanese Pet entry strings, counts and material hints render from the catalog', () => {
  try {
    for (const [language, phrase, hint, pickLabel] of [
      ['en-US', 'Next seven days (including today)', 'Review contract terms', 'Choose local materials'],
      ['ja-JP', '今後7日間（本日を含む）', '契約条項を確認', '端末の資料を選択'],
    ]) {
      setLanguage(language)
      assert.ok(panel().includes(phrase), language)
      assert.ok(panel().includes(pickLabel), language)
      assert.ok(
        renderToStaticMarkup(createElement(PetIntakeHints, { sources: [{ name: '合同.pdf' }] })).includes(
          hint,
        ),
        language,
      )
    }
  } finally {
    setLanguage('zh-CN')
  }
})

test('explicit detail projection shows at most five real upcoming rows and hides stale or partial names', () => {
  const several = {
    ...snapshot,
    events: Array.from({ length: 7 }, (_, i) => ({
      ...snapshot.events[0],
      id: 'fixture-' + i,
      title: 'Fictional event ' + i,
    })),
  }
  const projection = (opts) =>
    projectPetPlan({
      snapshot: several,
      workspace: several.workspace,
      demo: true,
      now,
      fetchedAt: now.getTime(),
      maxAgeMs: 30000,
      expanded: true,
      ...opts,
    })
  const markup = (plan) => renderToStaticMarkup(createElement(PetRecentRows, { plan }))
  const fresh = markup(projection({}))
  assert.equal((fresh.match(/<li>/g) || []).length, 5)
  assert.match(fresh, /另有 2 项，请打开日历。/)
  assert.doesNotMatch(fresh, /Fictional event 5|Fictional event 6|fixture-/)
  assert.doesNotMatch(markup(projection({ refreshFailed: true })), /Fictional event/)
  assert.doesNotMatch(
    markup(projection({ snapshot: { ...several, calendarError: 'fixture error' } })),
    /Fictional event/,
  )
})

test('mixed material hints name only bounded, previewed basenames and say when more exist', () => {
  const html = renderToStaticMarkup(
    createElement(PetIntakeHints, {
      sources: [
        { name: '合同1.pdf' },
        { name: '合同2.docx' },
        { name: '合同3.pdf' },
        { name: '合同4.docx' },
        { name: '开庭通知.pdf' },
        { name: '../fictional-private/合同.pdf' },
      ],
    }),
  )
  for (const value of ['合同1.pdf', '合同2.docx', '合同3.pdf', '开庭通知.pdf', '另有 1 份材料'])
    assert.ok(html.includes(value))
  assert.doesNotMatch(html, /合同4\.docx|fictional-private/)
})

// Run the actual Workspace resume handler with deferred synthetic reads. This
// exercises its order-dependent publication boundary without a native WebView.
function resumeHarness() {
  const source = ts.createSourceFile(
    'App.tsx',
    readFileSync(new URL('../desktop/src/App.tsx', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  let handler
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'resumeWork') handler = node
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.ok(handler)
  const js = ts.transpileModule(handler.getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  const deferred = Promise.withResolvers()
  const writes = []
  const updateId = { current: 4 }
  const last = { current: 'previous' }
  const deps = {
    restoringNow: { current: false },
    invalidatePetIntake: () => {},
    setRestoring: () => {},
    navigationSerial: { current: 0 },
    updateId,
    execute: (op) => {
      assert.equal(op, 'app.snapshot')
      return deferred.promise
    },
    resume: { restore: () => ({ tabs: [{ id: 'fixture-case' }], active: 'fixture-case' }) },
    setData: (value) => writes.push(['data', value]),
    setSnapshotRead: (value) =>
      writes.push(['read', typeof value === 'function' ? value({ fetchedAt: 5, failed: false }) : value]),
    setFatal: (value) => writes.push(['fatal', value]),
    last,
    setTabs: (value) => writes.push(['tabs', value]),
    go: (value) => writes.push(['go', value]),
    notify: () => {},
    t: (value) => value,
  }
  const run = new Function(...Object.keys(deps), js + '\nreturn resumeWork')(...Object.values(deps))
  return { run, deferred, updateId, writes, last }
}

test('resuming work cannot publish data or freshness after a newer snapshot read starts', async () => {
  const h = resumeHarness()
  const pending = h.run()
  // An already running older poll is retired; a subsequent poll wins.
  ++h.updateId.current
  h.deferred.resolve(snapshot)
  await pending
  assert.deepEqual(
    h.writes.map(([kind]) => kind),
    ['tabs', 'go'],
  )
  assert.equal(h.last.current, 'previous')
})

test('a winning resume read publishes its snapshot, clears prior failure and retires older reads', async () => {
  const h = resumeHarness()
  const pending = h.run()
  assert.equal(h.updateId.current, 5)
  h.deferred.resolve(snapshot)
  await pending
  assert.deepEqual(
    h.writes.map(([kind]) => kind),
    ['data', 'read', 'fatal', 'tabs', 'go'],
  )
  assert.deepEqual(h.writes[0][1], snapshot)
  assert.equal(h.writes[1][1].failed, false)
  assert.equal(h.writes[2][1], '')
  assert.equal(h.last.current, JSON.stringify(snapshot))
})

test('failed resume only marks the current snapshot read as failed', async () => {
  for (const superseded of [false, true]) {
    const h = resumeHarness()
    const pending = h.run()
    if (superseded) ++h.updateId.current
    h.deferred.reject(new Error('fictional read failure'))
    await pending
    assert.deepEqual(h.writes, superseded ? [] : [['read', { fetchedAt: 5, failed: true }]])
    assert.equal(h.last.current, 'previous')
  }
})
