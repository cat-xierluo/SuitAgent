// Node.js 24, offline React regression using the project's locked dependencies.
// node tests/reader-reselect-dom.cjs "$LINKEDOM_PACKAGE_DIR"
// READER_RESELECT_CODE_REF may name a Git ref to run the same assertions against.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const { randomUUID } = require('node:crypto')

const repo = resolve(__dirname, '..')
const dependencies = resolve(repo, 'node_modules')
assert.ok(process.argv[2], 'Pass an already available LinkeDOM package directory')
const { parseHTML } = require(resolve(process.argv[2]))
const react = require(resolve(dependencies, 'react'))
const jsx = require(resolve(dependencies, 'react/jsx-runtime'))
const ts = require(resolve(dependencies, 'typescript'))

const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>')
global.window = window
global.document = window.document
global.HTMLElement = window.HTMLElement
global.MutationObserver = window.MutationObserver
global.IS_REACT_ACT_ENVIRONMENT = true
global.fetch = () => assert.fail('Network is outside this test')
global.ResizeObserver = class {
  observe() {}
  disconnect() {}
}
window.HTMLElement.prototype.scrollTo = function () {}
window.HTMLElement.prototype.scrollIntoView = function () {}
window.HTMLCanvasElement.prototype.getContext = function () {
  return {}
}
let selection
window.getSelection = () => selection

// LinkeDOM lacks the browser's FormData(form) constructor.
global.FormData = class {
  constructor(form) {
    this.values = [...form.querySelectorAll('input[name], textarea[name], select[name]')]
      .filter((control) => !control.disabled)
      .map((control) => [control.getAttribute('name'), control.value ?? ''])
  }
  get(name) {
    return this.values.find(([key]) => key === name)?.[1] || ''
  }
  [Symbol.iterator]() {
    return this.values[Symbol.iterator]()
  }
}

const { createRoot } = require(resolve(dependencies, 'react-dom/client'))
const sourcePath = '证据/回单.pdf'
const verbatim = 'Folio 6 - R961 received in full'
const oldQuote = 'Previous excerpt only'
const oldDigest = 'sha256:' + '0'.repeat(64)
const newDigest = 'sha256:' + '1'.repeat(64)
const otherDigest = 'sha256:' + '2'.repeat(64)
const text = {
  8: 'Folio 5 - other payment entry',
  9: 'Current page - ' + verbatim,
}
const noop = () => {}
const physicalLayer = (page, mode) =>
  mode === 'scan' ? '' : mode === 'lagged-text' && page === 8 ? verbatim : text[page] || 'Cover'
const pdfjs = {
  GlobalWorkerOptions: {},
  getDocument({ data }) {
    const mode = Buffer.from(data).toString()
    return {
      destroy: async () => {},
      promise: Promise.resolve({
        numPages: 9,
        getPage: async (page) => ({
          getViewport: ({ scale }) => ({ width: 300 * scale, height: 220 * scale }),
          render: () => ({ cancel: noop, promise: Promise.resolve() }),
          getTextContent: async () => ({ items: [{ str: physicalLayer(page, mode) }] }),
        }),
      }),
    }
  },
  TextLayer: class {
    constructor({ textContentSource, container }) {
      this.source = textContentSource
      this.container = container
    }
    cancel() {}
    async render() {
      this.container.textContent = this.source.items.map((item) => item.str).join('\n')
    }
  },
}
const i18n = {
  locale: () => 'zh-CN',
  t: (value, params) => value.replace(/\{(\w+)\}/g, (_, key) => params?.[key] ?? ''),
}
const icons = new Proxy({}, { get: (_, name) => (name === '__esModule' ? true : () => null) })
const model = {
  dayKey: () => '2026-12-30',
  dateTime: String,
  stamp: String,
  makeId: randomUUID,
  errorText: (error) => (error instanceof Error ? error.message : String(error)),
}
const modules = new Map()
function load(path) {
  if (modules.has(path)) return modules.get(path).exports
  const source = process.env.READER_RESELECT_CODE_REF
    ? execFileSync('git', ['show', process.env.READER_RESELECT_CODE_REF + ':' + path], {
        cwd: repo,
        encoding: 'utf8',
      })
    : readFileSync(resolve(repo, path), 'utf8')
  const compiled = ts.transpileModule(source, {
    fileName: path,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText
  const module = { exports: {} }
  modules.set(path, module)
  const dependency = (name) => {
    if (name === 'react') return react
    if (name === 'react/jsx-runtime') return jsx
    if (name.endsWith('.css')) return {}
    if (name === './model') return model
    if (name.endsWith('/i18n')) return i18n
    if (name.endsWith('/icons')) return icons
    if (name === './shared') return { Pill: () => null }
    if (name === './library')
      return {
        __esModule: true,
        default: ({ children, open }) =>
          react.createElement(
            react.Fragment,
            null,
            react.createElement(
              'button',
              {
                onClick: () =>
                  void open({ path: sourcePath, version: oldDigest, page: 8, highlight: oldQuote }),
              },
              'Fixture old search result',
            ),
            children,
          ),
      }
    if (name === './source.ts') return load('desktop/src/features/reader/source.ts')
    if (name === 'pdfjs-dist/legacy/build/pdf.mjs') return pdfjs
    if (name.endsWith('?url')) return '/offline-worker-stub'
    throw Error('Unexpected offline dependency ' + name)
  }
  new Function('require', 'module', 'exports', compiled)(dependency, module, module.exports)
  return module.exports
}
const Reader = load('desktop/src/features/reader/index.tsx').default
const { ReviewDock } = load('desktop/src/Review.tsx')
const { act, createElement: h, useState } = react
const byButton = (name) =>
  [...document.querySelectorAll('button')].find(
    (button) =>
      !button.closest('[hidden]') &&
      (button.textContent.trim() === name || button.getAttribute('aria-label') === name),
  )
async function click(name) {
  const button = byButton(name)
  assert.ok(button, 'missing button ' + name)
  assert.equal(button.disabled, false, 'disabled ' + name)
  await act(async () => button.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true })))
}
function selectVisibleText(value = verbatim) {
  const layer = document.querySelector('.sr-text-layer')
  assert.ok(layer.textContent.includes(value))
  selection = { isCollapsed: false, anchorNode: layer, focusNode: layer, toString: () => value }
  return act(async () =>
    document.querySelector('.sr-preview').dispatchEvent(new window.Event('mouseup', { bubbles: true })),
  )
}
async function navigate(page) {
  for (let index = 1; index < page; index++) await click('下一页')
  assert.match(document.querySelector('.sr-controls').textContent, new RegExp('第 ' + page + ' / 9 页'))
}
function fillReview(form) {
  for (const [name, value] of Object.entries({
    subject: '本次复核',
    note: '人工意见',
    owner: '新经办',
    reviewAt: '2026-12-30',
  }))
    form.querySelector('[name=' + name + ']').value = value
}
async function submit() {
  const form = document.querySelector('.sa-review-dock form')
  fillReview(form)
  assert.equal(byButton('提交复核').disabled, false)
  await act(async () => form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
}
const history = {
  id: 'old-review',
  branchId: 'procedure',
  review: { action: '提交', subject: '历史送审', owner: '旧经办' },
  reference: { path: sourcePath, version: oldDigest, page: 8, quote: oldQuote },
  note: '旧版意见保留',
}
const matter = (id) => ({
  id,
  revision: 1,
  writable: true,
  status: 'active',
  records: id === 'case-a' ? [history] : [],
  branches: [{ id: 'procedure', name: '一审' }],
})
function deferred() {
  let resolve
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function trial(variant, check) {
  const calls = [],
    positions = [],
    finished = []
  let activeDigest = newDigest
  let excerptOverride
  let hold
  let readHold
  let scanHold
  let pending
  async function execute(op, params) {
    calls.push({ op, params })
    if (op === 'file.read') {
      const version = params.id === 'case-a' ? activeDigest : otherDigest
      if (params.id === 'case-a' && readHold) {
        const waiting = readHold
        readHold = undefined
        waiting.start.resolve()
        await waiting.release.promise
      }
      return {
        name: '回单.pdf',
        path: params.path,
        version,
        kind: 'pdf',
        extension: 'pdf',
        base64: Buffer.from(variant).toString('base64'),
        text: null,
      }
    }
    if (op === 'file.excerpt') {
      const result = excerptOverride || {
        kind: 'pdf',
        path: params.path,
        version: params.version,
        page: params.page,
        text: text[params.page],
      }
      if (hold) {
        const waiting = hold
        hold = undefined
        waiting.start.resolve()
        await waiting.release.promise
      }
      return result
    }
    if (op === 'review.draft.list') return []
    if (op === 'review.draft.put' || op === 'work.record') return { revision: 1 }
    if (op === 'library.scan') {
      if (scanHold) {
        const waiting = scanHold
        scanHold = undefined
        waiting.start.resolve()
        await waiting.release.promise
      }
      return {
        skipped: 0,
        truncated: false,
        items: [{ path: '证据/旧件留底.pdf', version: oldDigest, state: 'ok', isDir: false }],
      }
    }
    throw Error('Unexpected RPC ' + op)
  }
  const features = { execute, notify: noop, refresh: async () => {} }
  const caseA = matter('case-a'),
    caseB = matter('case-b')
  function Case({ m }) {
    const [opened, setOpened] = useState()
    const a = m.id === caseA.id
    return h(
      react.Fragment,
      null,
      h(Reader, {
        ...features,
        matter: m,
        initial: a ? history.reference : { path: sourcePath },
        collapsed: true,
        onReview: noop,
        onPosition: (position) => {
          positions.push({ caseId: m.id, position })
          setOpened(position)
        },
      }),
      a &&
        h(ReviewDock, {
          ...features,
          m,
          opened,
          referral: history.reference,
          record: history,
          branchId: history.branchId,
          onDraftDirty: noop,
          close: noop,
          finish: (message) => finished.push(message),
        }),
    )
  }
  function Host() {
    const [m, setMatter] = useState(caseA)
    const [visitedB, setVisitedB] = useState(false)
    return h(
      react.Fragment,
      null,
      h(
        'button',
        {
          onClick: () => {
            setVisitedB(true)
            setMatter(caseB)
          },
        },
        'Fixture switch case',
      ),
      h('button', { onClick: () => setMatter(caseA) }, 'Fixture return case'),
      h('div', { className: 'sa-view', hidden: m !== caseA }, h(Case, { m: caseA })),
      visitedB && h('div', { className: 'sa-view', hidden: m !== caseB }, h(Case, { m: caseB })),
    )
  }
  selection = undefined
  const root = createRoot(document.getElementById('root'))
  try {
    await act(async () => root.render(h(Host)))
    assert.match(document.querySelector('.sr-error').textContent, /版本已变化/)
    assert.equal(byButton('重新关联当前版本').disabled, true)
    await check({
      calls,
      positions,
      finished,
      setDigest: (digest) => {
        activeDigest = digest
      },
      rewriteReceipt: (value) => {
        excerptOverride = value
      },
      deferExcerpt: () => {
        pending = hold = { start: deferred(), release: deferred() }
        return pending
      },
      deferScan: () => {
        pending = scanHold = { start: deferred(), release: deferred() }
        return pending
      },
      deferRead: () => {
        pending = readHold = { start: deferred(), release: deferred() }
        return pending
      },
    })
  } finally {
    pending?.release.resolve()
    await act(async () => root.unmount())
  }
}
const ops = (calls, op) => calls.filter((entry) => entry.op === op).map((entry) => entry.params)
const readArgs = { id: 'case-a', path: sourcePath, version: newDigest, page: 9 }

;(async () => {
  await trial('text', async ({ calls, finished }) => {
    await click('打开当前版本')
    await navigate(9)
    await selectVisibleText()
    assert.equal(ops(calls, 'file.excerpt').length, 0)
    assert.equal(ops(calls, 'work.record').length, 0)
    await click('重新关联当前版本')
    assert.match(document.querySelector('.sa-review-dock').textContent, /新版逐字摘录/)
    assert.match(document.querySelector('.sa-dock-source').textContent, /Previous excerpt only.*旧版意见保留/)
    assert.equal(document.querySelector('.sa-review-dock [name=subject]').value || '', '')
    assert.equal(document.querySelector('.sa-review-dock [name=owner]').value || '', '')
    assert.equal(ops(calls, 'work.record').length, 0)
    assert.deepEqual(ops(calls, 'file.excerpt'), [readArgs])
    await submit()
    assert.deepEqual(ops(calls, 'file.excerpt'), [readArgs, readArgs])
    const [work] = ops(calls, 'work.record')
    assert.deepEqual(work.reference, { path: sourcePath, version: newDigest, page: 9, quote: verbatim })
    assert.equal(work.review.action, '提交')
    assert.equal(work.review.parentId, history.id)
    assert.deepEqual(finished, ['已记为待复核'])
  })
  console.log('Verified quote: explicit physical page 9, two matching excerpt checks, history isolated')

  for (const nextQuote of ['Current page', undefined]) {
    await trial('text', async ({ calls }) => {
      const oldRecord = JSON.stringify(history)
      await click('打开当前版本')
      await navigate(9)
      await selectVisibleText()
      await click('重新关联当前版本')
      const form = document.querySelector('.sa-review-dock form')
      fillReview(form)
      assert.equal(byButton('提交复核').disabled, false)
      // Keep the actual React handler from before the Reader selection changed.
      const propsKey = Object.keys(form).find((key) => key.startsWith('__reactProps$'))
      assert.ok(propsKey, 'React 19 DOM props for the review form')
      const staleSubmit = form[propsKey].onSubmit
      assert.equal(typeof staleSubmit, 'function')
      if (nextQuote) await selectVisibleText(nextQuote)
      else await click('清除新版选区')
      const disabled = byButton('提交复核').disabled
      const callCount = calls.length
      await act(async () => staleSubmit({ currentTarget: form, preventDefault: noop }))
      await act(async () =>
        form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })),
      )
      assert.deepEqual(
        {
          disabled,
          calls: calls.slice(callCount).map(({ op, params }) => [op, params.reference?.quote]),
        },
        { disabled: true, calls: [] },
        'change to ' + (nextQuote ?? 'no quote') + ' must invalidate visible and stale submission',
      )
      assert.equal(document.querySelector('.sa-review-dock .sa-note blockquote').textContent, verbatim)
      await click('重新关联当前版本')
      if (nextQuote)
        assert.equal(document.querySelector('.sa-review-dock .sa-note blockquote').textContent, nextQuote)
      else assert.match(document.querySelector('.sa-review-dock .sa-note').textContent, /未绑定逐字摘录/)
      await submit()
      const writes = ops(calls, 'work.record')
      assert.equal(writes.length, 1)
      assert.deepEqual(writes[0].reference, {
        path: sourcePath,
        version: newDigest,
        page: 9,
        ...(nextQuote ? { quote: nextQuote } : {}),
      })
      assert.equal(writes[0].review.parentId, history.id)
      assert.equal(JSON.stringify(history), oldRecord)
    })
    console.log(
      'Same-page change to ' + (nextQuote ?? 'no quote') + ' requires explicit rebind before writing',
    )
  }

  await trial('lagged-text', async ({ calls }) => {
    await click('打开当前版本')
    await navigate(8)
    await selectVisibleText()
    await click('重新关联当前版本')
    assert.match(document.querySelector('.sa-review-dock .sa-error').textContent, /物理页核对逐字摘录/)
    assert.equal(ops(calls, 'work.record').length, 0)
    assert.deepEqual(ops(calls, 'file.excerpt'), [{ ...readArgs, page: 8 }])
    await click('下一页')
    await click('重新关联当前版本')
    await submit()
    assert.equal(ops(calls, 'work.record')[0].reference.quote, undefined)
  })
  console.log(
    'Wrong page rejected; turning to page 9 clears the old selection instead of copying the old quote',
  )

  await trial('text', async ({ calls, rewriteReceipt, setDigest }) => {
    await click('打开当前版本')
    await navigate(9)
    await selectVisibleText()
    for (const changed of [{ page: 8 }, { version: otherDigest }, { path: '另一份.pdf' }, { text: '' }]) {
      rewriteReceipt({ kind: 'pdf', ...readArgs, text: verbatim, ...changed })
      await click('重新关联当前版本')
      assert.match(document.querySelector('.sa-review-dock .sa-error').textContent, /物理页核对逐字摘录/)
    }
    rewriteReceipt(undefined)
    const excerptCount = ops(calls, 'file.excerpt').length
    setDigest(otherDigest)
    await click('重新关联当前版本')
    assert.match(document.querySelector('.sa-review-dock .sa-error').textContent, /复核原件已变化/)
    assert.equal(ops(calls, 'file.excerpt').length, excerptCount)
    setDigest(newDigest)
    await click('重新关联当前版本')
    rewriteReceipt({ kind: 'pdf', ...readArgs, text: 'Different text when revalidating' })
    await submit()
    assert.equal(ops(calls, 'work.record').length, 0)
    assert.match(document.querySelector('.sa-review-dock .sa-error').textContent, /物理页核对逐字摘录/)
  })
  console.log('Wrong page, version, path and prior preview becoming invalid at submit all reject')

  await trial('scan', async ({ calls }) => {
    await click('打开当前版本')
    await navigate(9)
    assert.match(document.querySelector('.sr-main').textContent, /没有可选文字层/)
    await click('重新关联当前版本')
    assert.match(document.querySelector('.sa-review-dock').textContent, /未绑定逐字摘录/)
    await submit()
    assert.deepEqual(ops(calls, 'file.excerpt'), [])
    assert.equal(ops(calls, 'work.record')[0].reference.quote, undefined)
    assert.equal(ops(calls, 'work.record')[0].reference.page, 9)
  })
  console.log('No text layer: kept as manual review with no structured quote')

  await trial('text', async ({ calls, positions, deferExcerpt, deferScan }) => {
    await click('Fixture old search result')
    assert.match(document.querySelector('.sr-error').textContent, /撤销/)
    assert.equal(positions.at(-1)?.position, undefined)
    await click('打开当前版本')
    assert.match(document.querySelector('.sr-controls').textContent, /第 1 \/ 9 页/)
    await navigate(9)
    await selectVisibleText()
    const excerpt = deferExcerpt()
    await click('重新关联当前版本')
    await excerpt.start.promise
    await click('Fixture switch case')
    await click('Fixture return case')
    await act(async () => excerpt.release.resolve())
    assert.doesNotMatch(document.querySelector('.sa-review-dock').textContent, /新版逐字摘录/)
    await click('Fixture old search result')
    const scan = deferScan()
    await click('在本案查找同版材料')
    await scan.start.promise
    await click('Fixture switch case')
    await act(async () => scan.release.resolve())
    assert.equal(byButton('确认打开同版原页'), undefined)
    assert.equal(positions.filter((row) => row.position).at(-1)?.caseId, 'case-b')
    await click('Fixture return case')
    assert.equal(byButton('确认打开同版原页'), undefined)
    assert.equal(ops(calls, 'work.record').length, 0)
  })
  console.log('Old search loses its physical target; delayed excerpt and old-case rescan cannot bind')

  await trial('text', async ({ calls, deferExcerpt }) => {
    await click('打开当前版本')
    await navigate(9)
    await selectVisibleText()
    await click('重新关联当前版本')
    const verification = deferExcerpt()
    await submit()
    await verification.start.promise
    await click('Fixture switch case')
    await click('Fixture return case')
    await act(async () => verification.release.resolve())
    assert.deepEqual(ops(calls, 'file.excerpt'), [readArgs, readArgs])
    assert.equal(ops(calls, 'work.record').length, 0)
  })
  console.log('A submission awaiting excerpt verification cannot write after a case round trip')

  await trial('text', async ({ calls, deferRead, setDigest }) => {
    setDigest(otherDigest)
    await click('打开当前版本')
    assert.match(document.querySelector('.sr-error').textContent, /旧定位已撤销/)
    assert.equal(byButton('重新关联当前版本').disabled, true)
    assert.equal(document.querySelector('.sr-controls'), null)

    const read = deferRead()
    await click('打开当前版本')
    await read.start.promise
    await click('Fixture switch case')
    await click('Fixture return case')
    await act(async () => read.release.resolve())
    assert.equal(document.querySelector('.sa-view:not([hidden]) .sr-controls'), null)
    assert.equal(byButton('重新关联当前版本').disabled, true)
    assert.equal(ops(calls, 'work.record').length, 0)
  })
  console.log('Replacing an offered version or switching cases while opening it cannot bind a new page')
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
