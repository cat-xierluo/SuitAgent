import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const requireDependency = createRequire(import.meta.url)
const dep = (name) =>
  requireDependency(
    process.env.SEARCH_COVERAGE_MODULES ? resolve(process.env.SEARCH_COVERAGE_MODULES, name) : name,
  )
if (!process.env.SEARCH_COVERAGE_LINKEDOM || !process.env.SEARCH_COVERAGE_BUNDLE)
  throw Error(
    'Set SEARCH_COVERAGE_LINKEDOM to an existing ESM entry and SEARCH_COVERAGE_BUNDLE to the offline component bundle.',
  )
const { parseHTML } = await import(pathToFileURL(resolve(process.env.SEARCH_COVERAGE_LINKEDOM)).href)
const { document, window } = parseHTML(
  '<html><body><div class="sa-view"><div class="sa-read"><div id="root"></div></div></div></body></html>',
)
for (const n of [
  'window',
  'document',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'HTMLIFrameElement',
  'navigator',
])
  Object.defineProperty(globalThis, n, { value: n === 'window' ? window : window[n], configurable: true })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
window.innerWidth = 1000
window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
window.HTMLElement.prototype.focus = function () {}
window.HTMLElement.prototype.scrollIntoView = function () {}
window.location = { protocol: 'file:' }
globalThis.MutationObserver = window.MutationObserver
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0)
globalThis.cancelAnimationFrame = clearTimeout
const { createElement: h, act } = dep('react')
const { createRoot } = dep('react-dom/client')
const { Library, setLanguage } = await import(process.env.SEARCH_COVERAGE_BUNDLE)
const fire = (el, type) => el.dispatchEvent(new window.Event(type, { bubbles: true, cancelable: true }))
const item = (path, version) => ({
  path,
  name: path.split('/').at(-1),
  isDir: false,
  extension: 'pdf',
  size: 1,
  modified: 1,
  version,
  favorite: false,
  tags: [],
  groups: [],
  note: '',
  state: 'ok',
  linkedVersion: null,
  revision: 1,
})
let data = { A: [item('00 收件/同名.pdf', 'old')], B: [item('00 收件/同名.pdf', 'other')] }
const coverage = JSON.parse(readFileSync(new URL('./coverage-responses.json', import.meta.url), 'utf8'))
let calls = [],
  opened = [],
  mode = 'empty',
  hold,
  releaseSearch,
  rejectSearch,
  holdScan,
  releaseScan,
  rejectScan
const execute = async (op, p) => {
  calls.push([op, structuredClone(p)])
  if (op === 'library.scan') {
    const result = { items: structuredClone(data[p.id]), views: [], skipped: 0, truncated: false }
    if (holdScan) {
      holdScan = false
      return new Promise((resolve, reject) => {
        releaseScan = () => resolve(result)
        rejectScan = () => reject(Error('CURRENT_SCAN_FAILURE'))
      })
    }
    return result
  }
  if (op === 'file.search') {
    const result =
      coverage[mode] ??
      (mode === 'hit'
        ? {
            hits: [
              { path: '00 收件/同名.pdf', page: 2, quote: 'plain text', version: 'old', matchType: 'text' },
            ],
            total: 1,
            skipped: 0,
            truncated: false,
          }
        : { hits: [], total: 0, skipped: mode === 'skipped' ? 2 : 0, truncated: false })
    if (hold) {
      hold = false
      return new Promise((resolve, reject) => {
        releaseSearch = () => resolve(result)
        rejectSearch = () => reject(Error('OLD_SEARCH_FAILURE'))
      })
    }
    return result
  }
  throw Error('Unexpected ' + op)
}
const root = createRoot(document.getElementById('root'))
const refresh = { current: undefined }
const props = (id) => ({
  matter: { id, name: id, writable: true, records: [] },
  execute,
  notify: () => {},
  open: async (ref) => opened.push([id, ref]),
  drafts: new Map(),
  onLabels: () => {},
  refreshLabels: refresh,
  labelsPending: false,
  setLabelsPending: () => {},
  children: null,
})
const render = async (id) => act(async () => root.render(h(Library, props(id))))
async function search(query) {
  const input = document.querySelector('.sr-filter input')
  input.value = query
  const key = Object.keys(input).find((x) => x.startsWith('__reactProps$'))
  assert.ok(key)
  await act(async () => input[key].onChange({ target: input }))
  await act(async () => fire(input.closest('form'), 'submit'))
}
const text = () => document.querySelector('.sr-library-scroll').textContent
const notice = {
  'zh-CN': '只搜索可提取的文字，图片内文字可能未检索。',
  'en-US': 'Only extractable text is searched; text in images may not be searched.',
  'ja-JP': '検索対象は抽出可能な文字のみです。画像内の文字は検索されない場合があります。',
}
const skipped = {
  'zh-CN': '部分文件可能未检索。跳过 2 项。',
  'en-US': 'Some files may not have been searched. 2 skipped.',
  'ja-JP': '一部のファイルは検索されていない可能性があります。2件をスキップしました。',
}
await render('A')
await search('not-in-picture')
if (process.env.SEARCH_COVERAGE_BASELINE === '1') {
  assert.doesNotMatch(text(), /只搜索可提取的文字/)
  console.log('BASELINE: mixed-image empty result has no scope notice')
  await act(async () => root.unmount())
  process.exit(0)
}
const coverageLabels = {
  'zh-CN': {
    limit: '检索达到上限，结果可能不完整。',
    partial: '已检索范围内没有找到匹配内容。',
    empty: '没有找到匹配内容。',
    oneSkip: '部分文件可能未检索。跳过 1 项。',
    zeroSkip: '跳过 0 项',
  },
  'en-US': {
    limit: 'Search reached its limit. Results may be incomplete.',
    partial: 'No matches found in the searched material.',
    empty: 'No matches found.',
    oneSkip: 'Some files may not have been searched. 1 skipped.',
    zeroSkip: '0 skipped',
  },
  'ja-JP': {
    limit: '検索の上限に達したため、結果が不完全な場合があります。',
    partial: '検索できた範囲に一致する内容がありません。',
    empty: '一致する内容がありません。',
    oneSkip: '一部のファイルは検索されていない可能性があります。1件をスキップしました。',
    zeroSkip: '0件をスキップ',
  },
}
const emptyMessage = () => document.querySelector('.sr-library-scroll .sr-empty')?.textContent
for (const language of Object.keys(notice)) {
  await act(async () => {
    setLanguage(language)
    root.render(h(Library, props('A')))
  })
  mode = 'empty'
  await search('not-in-picture')
  assert.ok(text().includes(notice[language]), language + ' empty')
  assert.ok(!text().includes(skipped[language]), language + ' zero skipped')
  mode = 'hit'
  await search('plain')
  assert.ok(text().includes(notice[language]), language + ' hit')
  assert.equal(document.querySelectorAll('.sr-hit').length, 1)
  await act(async () => document.querySelector('.sr-hit').click())
  assert.equal(opened.at(-1)[1].version, 'old')
  mode = 'skipped'
  await search('skipped')
  assert.ok(text().includes(notice[language]))
  assert.ok(text().includes(skipped[language]), language + ' skipped')

  const copy = coverageLabels[language]

  mode = 'completeEmpty'
  await search('no-match')
  assert.equal(emptyMessage(), copy.empty, language + ' complete empty')
  assert.ok(!text().includes(copy.limit), language + ' no cap for complete search')

  mode = 'truncatedEmpty'
  await search('capped-without-match')
  assert.ok(text().includes(copy.limit), language + ' capped search explains its limit')
  assert.equal(emptyMessage(), copy.partial, language + ' capped empty is limited in scope')
  assert.ok(!text().includes(copy.zeroSkip), language + ' no zero-skipped notice')

  mode = 'truncatedHit'
  await search('capped-with-match')
  assert.ok(text().includes(copy.limit), language + ' capped hit shows the limit')
  assert.equal(emptyMessage(), undefined, language + ' capped hit is visible')
  const result = document.querySelector('.sr-hit')
  assert.ok(result, language + ' capped hit remains openable')
  assert.ok(!text().includes(copy.zeroSkip), language + ' capped hit has no skipped count')
  await act(async () => result.click())
  const found = coverage.truncatedHit.hits[0]
  assert.deepEqual(opened.at(-1), [
    'A',
    { path: found.path, page: undefined, version: found.version, highlight: found.quote },
  ])

  mode = 'truncatedSkipped'
  await search('capped-and-skipped')
  assert.equal(emptyMessage(), copy.partial, language + ' capped and skipped empty')
  assert.ok(text().includes(copy.limit), language + ' capped and skipped still explains the limit')
  assert.ok(text().includes(copy.oneSkip), language + ' capped and skipped retains the known count')

  mode = 'skipped'
  await search('skipped-only')
  assert.equal(emptyMessage(), copy.partial, language + ' skipped-only empty')
  assert.ok(!text().includes(copy.limit), language + ' skipped-only is not truncated')
}
await act(async () => {
  setLanguage('zh-CN')
  root.render(h(Library, props('A')))
})
mode = 'truncatedHit'
hold = true
await search('late')
await render('B')
await act(async () => releaseSearch())
assert.equal(document.querySelector('.sr-hit'), null)
assert.ok(!text().includes(notice['zh-CN']))
assert.ok(!text().includes(coverageLabels['zh-CN'].limit))
assert.equal(calls.filter(([op]) => op === 'file.search').at(-1)[1].id, 'A')
mode = 'hit'
await search('plain')
assert.equal(calls.filter(([op]) => op === 'file.search').at(-1)[1].id, 'B')
data.B[0].version = 'new'
await act(async () => document.querySelector('.sr-hit').click())
assert.equal(opened.at(-1)[1].version, 'old')
await render('A')
const inbox = [...document.querySelectorAll('nav button')].find((button) =>
  button.textContent.includes('收件'),
)
assert.ok(inbox)
await act(async () => inbox.click())
data.A.push(item('00 收件/新件.pdf', 'fresh'))
await act(async () => refresh.current())
assert.match(document.querySelector('.sr-library-scroll').textContent, /新件.pdf/)
mode = 'hit'
await search('complete')
assert.ok(document.querySelector('.sr-hit'))
await act(async () => refresh.current())
assert.equal(document.querySelector('.sr-hit'), null, 'completed results invalidated by a new scan')

hold = true
await search('old-failure')
const oldReject = rejectSearch
const input = document.querySelector('.sr-filter input')
const reactKey = Object.keys(input).find((x) => x.startsWith('__reactProps$'))
await act(async () => input[reactKey].onChange({ target: { value: '' } }))
mode = 'hit'
await search('new-success')
assert.ok(document.querySelector('.sr-hit'))
await act(async () => oldReject())
assert.ok(document.querySelector('.sr-hit'))
assert.doesNotMatch(document.body.textContent, /OLD_SEARCH_FAILURE/)

hold = true
await search('old-success')
const oldResolve = releaseSearch
await act(async () => input[reactKey].onChange({ target: { value: '' } }))
hold = true
await search('new-pending')
const newResolve = releaseSearch
await act(async () => oldResolve())
assert.equal(document.querySelector('button[title="重新扫描目录"]').disabled, true)
assert.equal(document.querySelector('.sr-hit'), null)
await act(async () => newResolve())
assert.ok(document.querySelector('.sr-hit'))
assert.equal(document.querySelector('button[title="重新扫描目录"]').disabled, false)

hold = true
await search('old-before-scan')
const oldBeforeScan = releaseSearch
holdScan = true
await act(async () => {
  void refresh.current()
})
await act(async () => oldBeforeScan())
assert.equal(document.querySelector('button[title="重新扫描目录"]').disabled, true)
assert.equal(document.querySelector('.sr-hit'), null)
await act(async () => releaseScan())
assert.equal(document.querySelector('button[title="重新扫描目录"]').disabled, false)
await search('after-scan')
assert.ok(document.querySelector('.sr-hit'))

hold = true
await search('before-failed-scan')
const oldBeforeFailedScan = releaseSearch
holdScan = true
await act(async () => {
  void refresh.current()
})
await act(async () => rejectScan())
await act(async () => oldBeforeFailedScan())
assert.equal(document.querySelector('.sr-hit'), null)
assert.match(document.body.textContent, /CURRENT_SCAN_FAILURE/)
assert.equal(document.querySelector('button[title="重新扫描目录"]').disabled, false)

hold = true
await search('current-failure')
await act(async () => rejectSearch())
assert.match(document.body.textContent, /OLD_SEARCH_FAILURE/)
assert.equal(document.querySelector('button[title="重新扫描目录"]').disabled, false)
await search('recover-after-failure')
assert.ok(document.querySelector('.sr-hit'))
hold = true
await search('before-leaving')
const beforeLeaving = releaseSearch
const view = document.querySelector('.sa-view')
await act(async () => {
  view.hidden = true
})
data.A = []
await act(async () => {
  view.hidden = false
})
await act(async () => beforeLeaving())
assert.equal(document.querySelector('.sr-hit'), null, 'search before leaving must not reappear after return')
assert.doesNotMatch(document.body.textContent, /OLD_SEARCH_FAILURE/)
console.log('PASS scope notice, cross-case, rescan, stale success/failure and clear/research ownership')
await act(async () => root.unmount())
