// Offline Reader regression. Pass an existing LinkeDOM package path.
// READER_TRANSCRIPT_NODE_MODULES selects the matching locked dependencies; READER_TRANSCRIPT_CODE_REF selects a red control.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')

const repo = resolve(__dirname, '..')
const dependencies = process.env.READER_TRANSCRIPT_NODE_MODULES || resolve(repo, 'node_modules')
assert.ok(process.argv[2], 'Pass an already available LinkeDOM package directory')
const { parseHTML } = require(resolve(process.argv[2]))
const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>')
global.window = window
global.document = window.document
global.HTMLElement = window.HTMLElement
global.MutationObserver = window.MutationObserver
global.ResizeObserver = class {
  observe() {}
  disconnect() {}
}
global.IS_REACT_ACT_ENVIRONMENT = true
global.fetch = () => assert.fail('Network is outside this test')
window.innerWidth = 1440
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
window.HTMLElement.prototype.scrollTo = function () {}
const scrolls = []
window.HTMLElement.prototype.scrollIntoView = function () {
  scrolls.push(this.getAttribute('data-transcript-line'))
}
let selection
window.getSelection = () => selection

const react = require(resolve(dependencies, 'react'))
const jsx = require(resolve(dependencies, 'react/jsx-runtime'))
const reactDom = require(resolve(dependencies, 'react-dom'))
const ts = require(resolve(dependencies, 'typescript'))
const { createRoot } = require(resolve(dependencies, 'react-dom/client'))
const catalog = JSON.parse(read('desktop/src/i18n/catalog/library.json'))
let language = 'zh'
const i18n = {
  t: (key, values) => {
    const text = language === 'zh' ? key : catalog[key]?.[language === 'en' ? 0 : 1] || key
    return text.replace(/\{(\w+)\}/g, (_, name) => values?.[name] ?? '')
  },
}
const icons = new Proxy({}, { get: (_, name) => (name === '__esModule' ? true : () => null) })

function read(path) {
  return process.env.READER_TRANSCRIPT_CODE_REF
    ? execFileSync('git', ['show', process.env.READER_TRANSCRIPT_CODE_REF + ':' + path], {
        cwd: repo,
        encoding: 'utf8',
      })
    : readFileSync(resolve(repo, path), 'utf8')
}

const modules = new Map()
let useMaterialList = false
function load(path) {
  if (modules.has(path)) return modules.get(path).exports
  const js = ts.transpileModule(read(path), {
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
    if (name === 'react-dom') return reactDom
    if (name.endsWith('.css')) return {}
    if (name.endsWith('/i18n')) return i18n
    if (name.endsWith('/icons')) return icons
    if (name === '../../shared') return { Modal: () => assert.fail('No modal should open') }
    if (name === './dialog') return load('desktop/src/features/reader/dialog.tsx')
    if (name === './source.ts') return load('desktop/src/features/reader/source.ts')
    if (name === './TranscriptPreview') return load('desktop/src/features/reader/TranscriptPreview.tsx')
    if (name === 'pdfjs-dist/legacy/build/pdf.mjs') return { GlobalWorkerOptions: {} }
    if (name.endsWith('?url')) return '/no-pdf-worker-needed'
    if (name === './library')
      return {
        __esModule: true,
        default: (props) => {
          if (useMaterialList)
            return react.createElement(load('desktop/src/features/reader/library.tsx').default, props)
          return react.createElement(
            react.Fragment,
            null,
            react.createElement(
              'button',
              {
                onClick: () => void props.open({ path: '案内/双人稿.txt' }),
              },
              'Fixture reopen',
            ),
            react.createElement(
              'button',
              { onClick: () => void props.open({ path: '案内/另一稿.txt' }) },
              'Fixture another path',
            ),
            props.children,
          )
        },
      }
    throw Error('unexpected dependency ' + name)
  }
  new Function('require', 'module', 'exports', js)(dependency, module, module.exports)
  return module.exports
}

const Reader = load('desktop/src/features/reader/index.tsx').default
const { act, createElement: h, useState } = react
const noop = () => {}
const filePath = '案内/双人稿.txt'
const alternatePath = '案内/另一稿.txt'
const a = { id: 'case-a', writable: true, records: [], branches: [] }
const b = { id: 'case-b', writable: true, records: [], branches: [] }
const versionA = 'sha256:' + 'a'.repeat(64)
const versionB = 'sha256:' + 'b'.repeat(64)
const versionNew = 'sha256:' + 'c'.repeat(64)
const transcript =
  [
    '[00:03] 甲：确认',
    '续行不添时间',
    '[02:15] 乙：具体原句',
    '【00：02：15】甲：同一时间',
    '01:05 乙：旧序',
    '[01:99] 甲：无效',
    ...Array.from({ length: 1200 }, (_, index) => '保留第 ' + index + ' 行'),
  ].join('\r\n') + '\r\n'

const sources = {
  [a.id]: { path: filePath, version: versionA, text: transcript, kind: 'text', name: '双人稿.txt' },
  [b.id]: {
    path: filePath,
    version: versionB,
    text: '摘要：有人说到 02:15，但没有原稿时间行。',
    kind: 'text',
    name: '双人稿.txt',
  },
}
const calls = []
const drafts = []
const initial = { path: filePath }
let returnedPath
const props = {
  execute: async (operation, params) => {
    calls.push({ operation, params })
    assert.equal(operation, 'file.read')
    assert.ok(params.path === filePath || params.path === alternatePath)
    return { ...sources[params.id], path: returnedPath ?? params.path }
  },
  notify() {},
  onReview() {},
  onAgent: (ref) => drafts.push(ref),
}
function Case({ matter, reading }) {
  return h('div', { className: 'sa-read', hidden: !reading }, h(Reader, { ...props, matter, initial }))
}
function Host() {
  const [matter, setMatter] = useState(a)
  const [visitedB, visitB] = useState(false)
  const [reading, setReading] = useState(true)
  return h(
    react.Fragment,
    null,
    h(
      'button',
      {
        onClick: () => {
          visitB(true)
          setMatter(b)
        },
      },
      'Fixture case B',
    ),
    h('button', { onClick: () => setMatter(a) }, 'Fixture case A'),
    h('button', { onClick: () => setReading((value) => !value) }, 'Fixture toggle reader'),
    h('div', { className: 'sa-view', hidden: matter.id !== a.id }, h(Case, { matter: a, reading })),
    visitedB &&
      h('div', { className: 'sa-view', hidden: matter.id !== b.id }, h(Case, { matter: b, reading })),
  )
}
const root = createRoot(document.getElementById('root'))
const active = () => document.querySelector('.sa-view:not([hidden]) .sa-read:not([hidden])')
const button = (label) =>
  [...document.querySelectorAll('button')].find(
    (el) => el.textContent.trim() === label && !el.closest('[hidden]'),
  )
async function click(label) {
  const element = button(label)
  assert.ok(element, 'missing visible button: ' + label)
  await act(async () => element.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true })))
}
async function locate(value) {
  const input = active().querySelector('input[aria-label="稿内时间"]')
  assert.ok(input)
  input.value = value
  await act(async () =>
    input.closest('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })),
  )
}

;(async () => {
  try {
    await act(async () => root.render(h(Host)))
    assert.equal(active().querySelector('.sr-text').textContent, transcript)
    assert.equal(calls.length, 1)
    await click('时间稿查看')
    assert.equal(button('时间稿查看').getAttribute('aria-pressed'), 'true')
    assert.match(active().textContent, /未关联音频，时长未核/)
    assert.match(active().textContent, /磁盘当前版本未核对/)
    assert.equal(active().querySelector('audio, video'), null)
    assert.match(active().querySelector('summary').textContent, /诊断 · 3 项/)
    const details = active().querySelector('details')
    details.open = true
    await act(async () => details.dispatchEvent(new window.Event('toggle')))
    for (const issue of ['第 4 行：时间重复', '第 5 行：时间倒序', '第 6 行：时间无效'])
      assert.match(details.textContent, new RegExp(issue))
    await locate('02:15')
    assert.equal(active().querySelector('mark'), null)
    await click('文本第 3 行')
    assert.equal(active().querySelector('mark').textContent, '[02:15] 乙：具体原句')
    assert.equal(scrolls.at(-1), '3')
    const article = active().querySelector('mark').parentElement
    assert.equal(article.textContent, transcript)
    const mark = article.querySelector('mark')
    selection = { isCollapsed: false, anchorNode: mark, focusNode: mark, toString: () => '乙：具体原句' }
    await act(async () => mark.dispatchEvent(new window.Event('mouseup', { bubbles: true })))
    assert.match(active().querySelector('.sr-excerpt').textContent, /乙：具体原句/)
    await click('交给助理')
    assert.deepEqual(drafts, [{ path: filePath, version: versionA, page: undefined, quote: '乙：具体原句' }])
    await click('时间稿查看')
    assert.equal(active().querySelector('input[aria-label="稿内时间"]'), null)
    assert.equal(active().querySelector('.sr-text').textContent, transcript)
    const beforeReopen = scrolls.length
    await click('时间稿查看')
    assert.ok(!active().querySelector('mark'), 'closing the transcript clears the selected line')
    assert.deepEqual(scrolls.slice(beforeReopen), [])
    assert.ok(active().textContent.includes(transcript))
    assert.equal(calls.length, 1)
    await locate('02:15')
    assert.equal(active().querySelector('mark'), null)
    await click('文本第 4 行')
    assert.equal(active().querySelector('mark')?.textContent, '【00：02：15】甲：同一时间')
    assert.equal(scrolls.at(-1), '4')
    await locate('00:03')
    assert.equal(scrolls.at(-1), '1')
    await locate('01:99')
    assert.equal(active().querySelector('mark'), null)
    assert.match(active().textContent, /请输入 MM:SS 或 HH:MM:SS/)
    await locate('02:14')
    assert.match(active().textContent, /未找到这个时间对应的文本行/)
    assert.equal(calls.length, 1)
    console.log(
      'Long CRLF transcript, exact and duplicate navigation, raw speaker text, selection and diagnostics verified',
    )

    sources[a.id] = { ...sources[a.id], version: versionNew, text: '[03:10] 甲：新版本' }
    assert.equal(calls.length, 1)
    assert.match(active().textContent, new RegExp(versionA))
    await click('Fixture reopen')
    assert.equal(button('时间稿查看').getAttribute('aria-pressed'), 'false')
    assert.equal(calls.length, 2)
    assert.equal(active().querySelector('.sr-text').textContent, '[03:10] 甲：新版本')
    await click('时间稿查看')
    assert.match(active().textContent, new RegExp(versionNew))
    await click('Fixture another path')
    assert.equal(button('时间稿查看').getAttribute('aria-pressed'), 'false')
    assert.match(active().querySelector('.sr-title').textContent, /另一稿\.txt/)
    await click('时间稿查看')
    await click('Fixture toggle reader')
    await click('Fixture toggle reader')
    assert.equal(button('时间稿查看').getAttribute('aria-pressed'), 'false')
    await click('时间稿查看')
    await click('Fixture case B')
    assert.equal(button('时间稿查看').getAttribute('aria-pressed'), 'false')
    await click('时间稿查看')
    assert.match(active().textContent, /未找到明确的行首时间标记/)
    assert.equal(active().querySelector('input[aria-label="稿内时间"]'), null)
    assert.equal(active().querySelector('mark'), null)
    await click('Fixture case A')
    assert.equal(button('时间稿查看').getAttribute('aria-pressed'), 'false')
    assert.equal(calls.length, 4)
    language = 'en'
    await act(async () => root.render(h(Host)))
    await click('Transcript view')
    assert.match(active().textContent, /No audio is linked/)
    language = 'ja'
    await act(async () => root.render(h(Host)))
    assert.ok(button('時刻付き原稿の表示'))
    assert.match(active().textContent, /音声は関連付けられていません/)
    assert.equal(calls.length, 4)
    console.log(
      'Loaded snapshot stays labeled; path, version, retained case and reader hide reset; summary is not a timeline; three languages',
    )

    language = 'zh'
    await act(async () => root.render(h(Host)))
    await click('Fixture reopen')
    await click('时间稿查看')
    await locate('03:10')
    assert.equal(active().querySelector('mark').textContent, '[03:10] 甲：新版本')
    await click('Fixture reopen')
    await click('时间稿查看')
    assert.ok(!active().querySelector('mark'), 're-reading the same version clears the selected line')
    assert.match(active().textContent, /\[03:10\] 甲：新版本/)
    await locate('03:10')
    assert.equal(active().querySelector('mark')?.textContent, '[03:10] 甲：新版本')
    await click('Fixture toggle reader')
    await click('Fixture toggle reader')
    assert.equal(button('时间稿查看').getAttribute('aria-pressed'), 'false')
    await click('时间稿查看')
    assert.equal(active().querySelector('mark'), null)
    await locate('03:10')
    await click('Fixture case B')
    await click('Fixture case A')
    assert.equal(button('时间稿查看').getAttribute('aria-pressed'), 'false')
    await click('时间稿查看')
    assert.equal(active().querySelector('mark'), null)
    await locate('03:10')
    sources[a.id] = { ...sources[a.id], version: versionA, text: transcript }
    await click('Fixture reopen')
    await click('时间稿查看')
    assert.equal(active().querySelector('mark'), null)
    returnedPath = alternatePath
    await click('Fixture reopen')
    assert.equal(button('时间稿查看'), undefined)
    console.log(
      'Same-version reopening permits a fresh location; close, hide, case change and mismatched reads discard it',
    )

    useMaterialList = true
    returnedPath = undefined
    const beforeSelect = calls.length
    const entry = {
      path: filePath,
      name: '双人稿.txt',
      isDir: false,
      extension: 'txt',
      modified: 0,
      version: versionA,
      favorite: false,
      tags: [],
      groups: [],
      note: '',
      state: 'ok',
      linkedVersion: null,
      revision: 0,
    }
    const execute = (operation, params) =>
      operation === 'library.scan'
        ? Promise.resolve({ items: [entry], views: [], skipped: 0, truncated: false })
        : props.execute(operation, params)
    const refreshLabels = {}
    const ReaderEntry = () => {
      const [labelsPending, setLabelsPending] = useState(false)
      return h(
        'div',
        { className: 'sa-view' },
        h(
          'div',
          { className: 'sa-read' },
          h(Reader, {
            ...props,
            matter: a,
            execute,
            drafts: new Map(),
            onLabels: noop,
            refreshLabels,
            labelsPending,
            setLabelsPending,
          }),
        ),
      )
    }
    await act(async () => root.render(h(ReaderEntry)))
    const material = [...active().querySelectorAll('.sr-file-open')].find((item) => item.title === filePath)
    assert.ok(material, 'missing synthetic transcript in material list')
    await act(async () =>
      material.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true })),
    )
    assert.deepEqual(calls.slice(beforeSelect), [
      { operation: 'file.read', params: { id: a.id, path: filePath } },
    ])
    await click('时间稿查看')
    await locate('00:03')
    assert.equal(active().querySelector('mark')?.textContent, '[00:03] 甲：确认')
    assert.equal(calls.length, beforeSelect + 1)
    console.log('Normal material-list selection reads one synthetic file and locates its original text')
  } finally {
    await act(async () => root.unmount())
  }
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
