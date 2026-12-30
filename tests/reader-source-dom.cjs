// Run with Node.js 24 and an existing offline LinkeDOM package directory.
// node tests/reader-source-dom.cjs "$DOM_PACKAGE"
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')

const repo = resolve(__dirname, '..')
const deps = resolve(repo, 'node_modules')
assert.ok(process.argv[2], 'Pass an existing LinkeDOM package directory')
const { parseHTML } = require(resolve(process.argv[2]))
const { window } = parseHTML(
  '<html><body><div class="sa-view"><div class="sa-read" id="root"></div></div></body></html>',
)
global.window = window
global.document = window.document
global.HTMLElement = window.HTMLElement
global.MutationObserver = window.MutationObserver
global.IS_REACT_ACT_ENVIRONMENT = true
global.ResizeObserver = class {
  observe() {}
  disconnect() {}
}
window.innerWidth = 1440
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
window.HTMLElement.prototype.scrollTo = function () {}
window.HTMLElement.prototype.scrollIntoView = function () {}
window.HTMLCanvasElement.prototype.getContext = () => ({})
global.fetch = () => assert.fail('Network is outside this test')

const react = require(resolve(deps, 'react'))
const jsx = require(resolve(deps, 'react/jsx-runtime'))
const reactDom = require(resolve(deps, 'react-dom'))
const { createRoot } = require(resolve(deps, 'react-dom/client'))
const ts = require(resolve(deps, 'typescript'))
const icons = new Proxy({}, { get: (_, key) => (key === '__esModule' ? true : () => null) })
const pdf = {
  GlobalWorkerOptions: {},
  getDocument({ data }) {
    return {
      destroy: async () => {},
      promise: Promise.resolve({
        numPages: data[0],
        getPage: async () => ({
          getViewport: ({ scale }) => ({ width: 612 * scale, height: 792 * scale }),
          render: () => ({ promise: Promise.resolve(), cancel() {} }),
          getTextContent: async () => ({ items: [{ str: 'Synthetic page' }] }),
        }),
      }),
    }
  },
  TextLayer: class {
    async render() {}
    cancel() {}
  },
}
const dir = resolve(repo, 'desktop/src/features/reader')
const modules = new Map()
function load(name) {
  if (modules.has(name)) return modules.get(name).exports
  const fileName = resolve(dir, name)
  const js = ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText
  const module = { exports: {} }
  modules.set(name, module)
  const dependency = (key) => {
    if (key === 'react') return react
    if (key === 'react/jsx-runtime') return jsx
    if (key === 'react-dom') return reactDom
    if (key === '../../icons') return icons
    if (key === '../../i18n')
      return { t: (source, values = {}) => source.replace(/\{(\w+)\}/g, (_, field) => values[field] ?? '') }
    if (key === '../../shared') return { Modal: () => assert.fail('No modal should open') }
    if (key === './reader.css') return {}
    if (key === './library') return load('library.tsx')
    if (key === './dialog') return load('dialog.tsx')
    if (key === './source.ts') return load('source.ts')
    if (key === './TranscriptPreview') return load('TranscriptPreview.tsx')
    if (key === 'pdfjs-dist/legacy/build/pdf.mjs') return pdf
    if (key === 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url') return '/offline-test-worker'
    assert.fail('Unexpected test dependency ' + key)
  }
  new Function('require', 'module', 'exports', js)(dependency, module, module.exports)
  return module.exports
}

const { act, createElement: h, useState } = react
const Reader = load('index.tsx').default
const original = 'fixture.pdf'
const oldVersion = 'sha256:' + 'a'.repeat(64)
const newVersion = 'sha256:' + 'b'.repeat(64)
const record = (id, version, page) => ({ id, note: id, reference: { path: original, version, page } })
const a = {
  id: 'fixture-a',
  name: 'Fictional A',
  writable: true,
  records: [
    record('Old page 8', oldVersion, 8),
    record('Old page 7', oldVersion, 7),
    record('Version absent', undefined, 6),
  ],
}
const b = {
  id: 'fixture-b',
  name: 'Fictional B',
  writable: true,
  records: [record('Other case page 8', oldVersion, 8)],
}
const before = JSON.stringify(a.records)
const files = new Map([
  [a.id, new Map([[original, { version: oldVersion, pages: 8 }]])],
  [b.id, new Map([[original, { version: oldVersion, pages: 8 }]])],
])
const next = new Map()
const defer = (op) => {
  assert.ok(!next.has(op))
  let release
  const pending = new Promise((resolve) => {
    release = resolve
  })
  next.set(op, pending)
  return () => act(async () => release())
}
const calls = []
let truncated = false
let failRead = false
async function execute(op, { id, path }) {
  const own = files.get(id)
  assert.ok(own)
  calls.push({ op, id, path })
  let result
  if (op === 'library.scan') {
    result = {
      items: [...own].map(([path, { version }]) => ({
        path,
        name: path,
        isDir: false,
        extension: 'pdf',
        modified: 0,
        version,
        favorite: false,
        tags: [],
        groups: [],
        note: '',
        state: 'ok',
        linkedVersion: null,
        revision: 0,
      })),
      views: [],
      skipped: 0,
      truncated,
    }
  } else {
    assert.equal(op, 'file.read')
    if (failRead) throw new Error('Synthetic read failure')
    const { version, pages } = own.get(path)
    result = {
      path,
      name: path,
      extension: 'pdf',
      version,
      kind: 'pdf',
      base64: Buffer.from([pages]).toString('base64'),
    }
  }
  const pending = next.get(op)
  if (pending) {
    next.delete(op)
    await pending
  }
  return result
}

const root = createRoot(document.querySelector('#root'))
const drafts = new Map()
const refreshLabels = {}
const noop = () => {}
let current = a
function Host() {
  const [labelsPending, setLabelsPending] = useState(false)
  return h(Reader, {
    matter: current,
    execute,
    notify: noop,
    onReview: noop,
    drafts,
    onLabels: noop,
    refreshLabels,
    labelsPending,
    setLabelsPending,
  })
}
const render = () => act(async () => root.render(h(Host)))
const button = (label) =>
  [...document.querySelectorAll('button')].find(
    (element) => element.textContent.trim() === label || element.getAttribute('aria-label') === label,
  )
const start = (label) =>
  [...document.querySelectorAll('.sr-start-row')].find((element) => element.textContent.includes(label))
const citation = (label) =>
  [...document.querySelectorAll('.sr-citations button')].find((element) => element.title === label)
const badge = (label = 'Old page 8') => citation(label)?.querySelector('small')?.textContent
const notice = () => document.querySelector('.sr-main [role="alert"]')?.textContent || ''
const controls = () => document.querySelector('.sr-controls')?.textContent || ''
async function click(element) {
  assert.ok(element, 'Missing UI control')
  await act(async () => element.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true })))
}
async function lookup(detail) {
  const start = calls.length
  await click(button('在本案查找同版材料'))
  assert.deepEqual(calls.slice(start), [{ op: 'library.scan', id: a.id, path: undefined }])
  if (detail) {
    assert.match(notice(), detail)
    assert.equal(button('确认打开同版原页'), undefined)
  } else {
    assert.ok(button('确认打开同版原页'))
  }
}

async function citationCases() {
  try {
    const completeScan = defer('library.scan')
    const completeRead = defer('file.read')
    await render()
    await click(start('Old page 8'))
    assert.match(badge(), /^引文版本待核/)
    assert.match(badge('Version absent'), /^引文缺少版本摘要/)
    await completeScan()
    assert.match(badge(), /^上次扫描时同版/)
    await completeRead()
    assert.match(badge(), /^最近读取时同版/)
    assert.match(controls(), /第 8 \/ 8 页/)

    const delayedRescan = defer('library.scan')
    await click(button('重新扫描目录'))
    files.get(a.id).set(original, { version: newVersion, pages: 9 })
    const beforeChanged = calls.length
    await click(citation('Old page 8'))
    assert.match(notice(), /原件版本已变化，旧定位已撤销/)
    assert.equal(document.querySelector('.sr-pdf-page'), null)
    for (const label of ['Old page 8', 'Old page 7']) assert.match(badge(label), /^版本有差异，请重核/)
    assert.deepEqual(calls.slice(beforeChanged), [{ op: 'file.read', id: a.id, path: original }])
    await delayedRescan()
    assert.match(badge(), /^版本有差异，请重核/)
    const beforeOpen = calls.length
    await click(button('打开当前版本'))
    assert.match(controls(), /第 1 \/ 9 页/)
    for (let page = 2; page <= 9; page++) await click(button('下一页'))
    assert.match(controls(), /第 9 \/ 9 页/)
    assert.deepEqual(calls.slice(beforeOpen), [{ op: 'file.read', id: a.id, path: original }])
    await click(button('重新扫描目录'))
    assert.match(badge(), /^版本有差异，请重核/)

    failRead = true
    await click(citation('Old page 8'))
    assert.match(badge(), /^引文版本待核/)
    failRead = false
    await click(citation('Version absent'))
    assert.match(notice(), /此引用未保存原件版本/)
    assert.equal(button('在本案查找同版材料'), undefined)

    await click(citation('Old page 8'))
    truncated = true
    await lookup(/查找不完整/)
    truncated = false
    await lookup(/未发现同案同版材料/)
    files.get(a.id).set('old-a.pdf', { version: oldVersion, pages: 8 })
    await lookup()
    files.get(a.id).set('old-b.pdf', { version: oldVersion, pages: 8 })
    const beforeConfirm = calls.length
    await click(button('确认打开同版原页'))
    assert.match(notice(), /多份同案同版材料/)
    assert.deepEqual(calls.slice(beforeConfirm), [{ op: 'library.scan', id: a.id, path: undefined }])
    await lookup(/多份同案同版材料/)
    files.get(a.id).delete('old-b.pdf')
    await lookup()
    const beforeUnique = calls.length
    await click(button('确认打开同版原页'))
    assert.match(controls(), /第 8 \/ 8 页/)
    assert.deepEqual(calls.slice(beforeUnique), [
      { op: 'library.scan', id: a.id, path: undefined },
      { op: 'file.read', id: a.id, path: 'old-a.pdf' },
    ])
    console.log(
      'Unknown, scan, read, mismatch, read failure and missing digest; zero/partial/multiple/unique scan controls',
    )

    const delayedA = defer('file.read')
    const originalItem = [...document.querySelectorAll('.sr-file-open')].find(
      (element) => element.title === original,
    )
    await click(originalItem)
    current = b
    await render()
    await click(start('Other case page 8'))
    assert.match(badge('Other case page 8'), /^最近读取时同版/)
    await delayedA()
    assert.match(badge('Other case page 8'), /^最近读取时同版/)
    assert.equal(badge(), undefined)
    assert.match(controls(), /第 8 \/ 8 页/)

    current = a
    await render()
    await click(start('Old page 8'))
    const delayedLookup = defer('library.scan')
    await click(button('在本案查找同版材料'))
    current = b
    await render()
    await click(start('Other case page 8'))
    await delayedLookup()
    assert.equal(button('确认打开同版原页'), undefined)
    assert.match(badge('Other case page 8'), /^最近读取时同版/)
    assert.equal(JSON.stringify(a.records), before)
    console.log(
      'Same-name cases and delayed reads, scans and lookup results cannot override the current citation',
    )
  } finally {
    await act(async () => root.unmount())
  }
}

async function mountedCases() {
  const { createHash } = require('node:crypto')
  const { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } = require('node:fs')
  const { tmpdir } = require('node:os')
  const { join } = require('node:path')
  const caseDir = mkdtempSync(join(tmpdir(), 'reader-source-case-'))
  const originally = Buffer.from([2, 11])
  const replacement = Buffer.from([3, 22])
  const hash = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
  const oldPath = 'old.pdf'
  const movedPath = 'renamed.pdf'
  const copyPath = 'copy.pdf'
  const old = { path: oldPath, version: hash(originally), page: 2, quote: 'Historical excerpt' }
  const withoutPage = { path: oldPath, version: old.version, quote: old.quote }
  const matters = [
    { id: 'a', name: 'Synthetic A', writable: true, records: [] },
    { id: 'b', name: 'Synthetic B', writable: true, records: [] },
  ]
  const snapshots = JSON.stringify(matters)
  const readOps = []
  const positions = []
  const mounted = createRoot(document.querySelector('#root'))
  let active = 'a'
  let initial = old
  let strict = false
  let pending
  let scanError = false
  let generation = 0
  function hold(op, path) {
    assert.equal(pending, undefined)
    let release
    const wait = new Promise((resolve) => {
      release = resolve
    })
    pending = { op, path, wait }
    return () => act(async () => release())
  }
  function describeFile(path, version) {
    return { path, version, name: path, extension: 'pdf', isDir: false, state: 'ok', groups: [], tags: [] }
  }
  async function executeMounted(op, { id, path }) {
    readOps.push({ op, id, path })
    assert.ok(id === 'a' || id === 'b')
    let result
    if (op === 'library.scan') {
      if (id === 'a' && scanError) throw new Error('Synthetic scan failed')
      const items =
        id === 'a'
          ? readdirSync(caseDir)
              .sort()
              .map((path) => describeFile(path, hash(readFileSync(join(caseDir, path)))))
          : [describeFile(oldPath, old.version)]
      result = { items, views: [], skipped: 0, truncated: false }
    } else {
      assert.equal(op, 'file.read')
      assert.ok(id === 'a' || path === oldPath)
      const bytes = id === 'a' ? readFileSync(join(caseDir, path)) : originally
      result = { path, name: path, version: hash(bytes), kind: 'pdf', base64: bytes.toString('base64') }
    }
    if (id === 'a' && op === pending?.op && path === pending.path) {
      const { wait } = pending
      pending = undefined
      await wait
    }
    return result
  }
  function Panel({ matter }) {
    const [labelsPending, setLabelsPending] = useState(false)
    return h(Reader, {
      key: matter.id === 'a' ? generation : 0,
      matter,
      initial: matter.id === 'a' ? initial : { path: oldPath },
      strictVersion: matter.id === 'a' && strict,
      execute: executeMounted,
      notify: noop,
      onReview: noop,
      drafts,
      onLabels: noop,
      refreshLabels,
      labelsPending,
      setLabelsPending,
      onPosition: (position) => {
        if (position) positions.push({ id: matter.id, ...position })
      },
    })
  }
  const paint = () =>
    act(async () =>
      mounted.render(
        matters.map((matter) =>
          h(
            'div',
            { id: matter.id, key: matter.id, className: 'sa-view', hidden: matter.id !== active },
            h(Panel, { matter }),
          ),
        ),
      ),
    )
  async function go(id) {
    active = id
    await paint()
  }
  async function openReference(ref = old, versionRequired = false) {
    initial = ref
    strict = versionRequired
    generation++
    await paint()
  }
  const area = () => document.getElementById(active)
  const mainButton = (label) =>
    [...area().querySelectorAll('.sr-main button')].find((element) => element.textContent.trim() === label)
  const find = () => mainButton('在本案查找同版材料')
  const confirm = () => mainButton('确认打开同版原页')
  const alert = () => area().querySelector('.sr-main [role="alert"]')?.textContent || ''
  const page = () => area().querySelector('.sr-controls')?.textContent || ''
  const hashOfMaterials = () =>
    readdirSync(caseDir)
      .sort()
      .map((path) => [path, hash(readFileSync(join(caseDir, path)))])
  try {
    writeFileSync(join(caseDir, oldPath), originally)
    renameSync(join(caseDir, oldPath), join(caseDir, movedPath))
    await paint()
    assert.match(alert(), /打开文件失败/)

    scanError = true
    await click(find())
    assert.match(alert(), /扫描案卷失败/)
    assert.equal(confirm(), undefined)
    scanError = false
    await click(find())
    assert.ok(confirm())
    assert.match(alert(), /打开文件失败/)
    assert.doesNotMatch(alert(), /扫描案卷失败/)
    assert.equal(area().querySelector('canvas'), null)

    // The rescan locates the same path, but the actual read returns different bytes.
    const resumeScan = hold('library.scan')
    await click(confirm())
    writeFileSync(join(caseDir, movedPath), replacement)
    const revisedBytes = hashOfMaterials()
    await resumeScan()
    assert.match(alert(), /同版材料已变化/)
    assert.equal(area().querySelector('canvas'), null)
    assert.equal(confirm(), undefined)
    assert.deepEqual(hashOfMaterials(), revisedBytes)
    // The only matching bytes now belong to the other case.
    await click(find())
    assert.match(alert(), /未发现同案同版/)
    assert.equal(confirm(), undefined)

    writeFileSync(join(caseDir, movedPath), originally)
    const lateScan = hold('library.scan')
    await click(find())
    // A newly added duplicate defeats the later lookup, even if the earlier one returns last.
    writeFileSync(join(caseDir, copyPath), originally)
    await openReference()
    await click(find())
    await lateScan()
    assert.match(alert(), /多份同案同版/)
    assert.equal(confirm(), undefined)
    rmSync(join(caseDir, copyPath))

    // Case views remain mounted on switch, just like the desktop case tabs.
    const awayScan = hold('library.scan')
    await click(find())
    await go('b')
    const otherPage = page()
    await awayScan()
    assert.match(otherPage, /第 1 \/ 2 页/)
    assert.equal(page(), otherPage)
    await go('a')
    assert.equal(confirm(), undefined)
    assert.equal(page(), '')

    await click(find())
    const awayRead = hold('file.read', movedPath)
    await click(confirm())
    await go('b')
    const cutoff = positions.length
    await awayRead()
    assert.ok(positions.slice(cutoff).every((position) => position.id !== 'a'))
    assert.equal(page(), otherPage)
    await go('a')
    assert.equal(page(), '')

    const stableBytes = hashOfMaterials()
    await click(find())
    assert.ok(confirm())
    assert.equal(area().querySelector('canvas'), null)
    await click(confirm())
    assert.match(page(), /第 2 \/ 2 页/)
    assert.match(area().textContent, /Historical excerpt/)
    assert.deepEqual(positions.filter((position) => position.id === 'a').at(-1), {
      id: 'a',
      path: movedPath,
      page: 2,
      version: old.version,
    })
    assert.deepEqual(hashOfMaterials(), stableBytes)

    await openReference(withoutPage)
    await click(find())
    assert.equal(confirm(), undefined)
    assert.ok(mainButton('打开'))
    assert.equal(area().querySelector('canvas'), null)
    const beforeNeutral = readOps.length
    await click(mainButton('打开'))
    assert.deepEqual(readOps.slice(beforeNeutral), [
      { op: 'library.scan', id: 'a', path: undefined },
      { op: 'file.read', id: 'a', path: movedPath },
    ])
    assert.match(page(), /第 1 \/ 2 页/)
    assert.doesNotMatch(area().textContent, /Historical excerpt/)
    assert.equal(withoutPage.page, undefined)
    assert.deepEqual(hashOfMaterials(), stableBytes)

    // A normal material click still opens the latest bytes with the existing warning.
    await openReference({ path: movedPath, version: hash(replacement) })
    assert.match(page(), /第 1 \/ 2 页/)
    assert.match(area().querySelector('[role="status"]').textContent, /原件版本已变化/)
    assert.equal(find(), undefined)
    await openReference({ path: movedPath, version: hash(replacement), page: 2 }, true)
    assert.match(alert(), /原件版本已变化，请从材料列表重新选择并核对/)
    assert.equal(area().querySelector('canvas'), null)
    assert.equal(JSON.stringify(matters), snapshots)
    assert.deepEqual(hashOfMaterials(), stableBytes)
    console.log(
      'Renames, rescans, changes during read, mounted case switches, missing page and zero original writes',
    )
  } finally {
    await act(async () => mounted.unmount())
    rmSync(caseDir, { recursive: true, force: true })
  }
}

;(async () => {
  await citationCases()
  await mountedCases()
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
