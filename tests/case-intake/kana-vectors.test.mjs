import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { webcrypto } from 'node:crypto'

const { CASE_INTAKE_CLI: bin, CASE_INTAKE_LINKEDOM: dom, CASE_INTAKE_BUNDLE: bundle } = process.env
if (!bin || !dom || !bundle)
  throw Error('CASE_INTAKE_CLI, CASE_INTAKE_LINKEDOM and CASE_INTAKE_BUNDLE required')
const vectors = JSON.parse(readFileSync(new URL('./kana-vectors.json', import.meta.url), 'utf8'))
const rootDir = mkdtempSync(join(tmpdir(), 'case-intake-kana-vectors-'))
const home = join(rootDir, 'home'),
  db = join(rootDir, 'db'),
  workspace = join(db, 'personal')
mkdirSync(home)
function invoke(op, p, denied = false) {
  const r = spawnSync(bin, [op, '-'], {
    input: JSON.stringify(p),
    encoding: 'utf8',
    maxBuffer: 2 ** 26,
    env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: rootDir, SUITAGENT_HOME: db },
  })
  assert.ifError(r.error)
  if (denied) {
    assert.notEqual(r.status, 0)
    return JSON.parse(r.stderr)
  }
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout).result
}
const { parseHTML } = await import(pathToFileURL(dom).href)
const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
for (const k of [
  'window',
  'document',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'HTMLIFrameElement',
  'navigator',
])
  Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true })
window.location = { protocol: 'file:' }
const storage = new Map()
Object.defineProperty(window, 'localStorage', {
  value: {
    get length() {
      return storage.size
    },
    key: (i) => [...storage.keys()][i] ?? null,
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  },
  configurable: true,
})
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createElement: h, act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { Catalog, WorkspaceScope } = await import(pathToFileURL(bundle).href)
const reactRoot = createRoot(document.querySelector('#root'))
const locks = new Map()
let picked,
  imports = 0,
  creates = 0
globalThis.caseIntakePicker = async () => picked
globalThis.caseIntakeInvoke = async (cmd, args) => {
  assert.equal(cmd, 'connection_scoped')
  assert.equal(args.workspace, workspace)
  assert.equal(args.demo, false)
  if (args.op === 'scope.probe') return { workspace, demo: false, result: { protocol: 1 } }
  if (args.op === 'connection.discover') return { workspace, demo: false, result: { runtime: [] } }
  if (args.op === 'file.import') imports++
  const r = spawnSync(bin, [args.op, '-'], {
    input: JSON.stringify(args.params),
    encoding: 'utf8',
    maxBuffer: 2 ** 26,
    env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: rootDir, SUITAGENT_HOME: db },
  })
  assert.ifError(r.error)
  const value = JSON.parse(r.stdout || r.stderr)
  if (!value.ok) throw Error(value.error)
  if (args.op === 'file.import') creates += value.result.saved.filter((x) => x.created).length
  return { workspace, demo: false, result: value.result }
}
const step = (fn) =>
  act(async () => {
    fn?.()
    await new Promise((r) => setTimeout(r, 5))
  })
const area = () => document.querySelector('.sa-catalog section')
const button = (s) => [...area().querySelectorAll('button')].find((x) => x.textContent.includes(s))
const click = (s) =>
  step(() => {
    const b = button(s)
    assert(b && !b.disabled, s)
    b.dispatchEvent(new window.Event('click', { bubbles: true }))
  })
const select = (id) =>
  step(() => {
    const s = area().querySelector('select')
    Object.defineProperty(s, 'value', { value: id, configurable: true })
    s.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
const render = (m) =>
  step(() =>
    reactRoot.render(
      h(
        WorkspaceScope,
        { workspace, demo: false, locks },
        h(Catalog, {
          matters: [m],
          active: true,
          execute: async (op, p) => invoke(op, p),
          notify: () => {},
          onOpen: () => {},
          onNew: () => {},
          onPeek: () => {},
        }),
      ),
    ),
  )
let n = 0
for (const [a, b, equal] of vectors)
  for (const [left, right] of [
    [a, b],
    [b, a],
  ]) {
    const k = n++,
      dir = join(rootDir, String(k))
    mkdirSync(dir)
    mkdirSync(join(dir, 'a'))
    mkdirSync(join(dir, 'b'))
    const original = join(dir, 'a', left + '資料.txt'),
      next = join(dir, 'b', right + '資料.txt')
    writeFileSync(original, '初始虚构版本 ' + k)
    writeFileSync(next, '另一个虚构版本 ' + k)
    const matter = invoke('matter.create', {
      name: '虚构案' + k,
      client: '虚构',
      kind: '诉讼',
      branchName: '一审',
      requestId: 'matter-' + k,
    })
    await render(matter)
    await select(matter.id)
    picked = original
    await click('选择并预览')
    const confirm = button('确认收到本案')
    const prop = Object.keys(confirm).find((x) => x.startsWith('__reactProps$'))
    const oldConfirm = confirm[prop].onClick
    writeFileSync(original, '确认后换版 ' + k)
    await click('确认收到本案')
    const oldCount = imports
    await step(() => oldConfirm())
    assert.equal(imports, oldCount)
    await click('已核对原案，继续处理')
    const item = invoke('file.intake', { sources: [next] }).items[0]
    const check = invoke('receipt.get', {
      requestId: 'intake-check',
      intakeMatterId: matter.id,
      intakeCandidate: item,
    })
    assert.equal(check.blocked, equal, `${left} / ${right}: CLI`)
    picked = next
    await click('选择并预览')
    const beforeImports = imports,
      beforeCreates = creates
    await click('确认收到本案')
    assert.equal(imports - beforeImports, equal ? 0 : 1, `${left} / ${right}: UI imports`)
    assert.equal(creates - beforeCreates, equal ? 0 : 1, `${left} / ${right}: actual creations`)
    assert.equal(readFileSync(next, 'utf8'), '另一个虚构版本 ' + k)
  }
await step(() => reactRoot.unmount())
console.log('PASS shared kana vectors, both directions, real CLI + Catalog,', n, 'cases; fixtures', rootDir)
