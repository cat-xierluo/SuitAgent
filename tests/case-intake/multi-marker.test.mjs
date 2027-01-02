import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseHTML } from 'linkedom'
import React, { act } from 'react'

const base = process.env.CASE_INTAKE_REPLAY_ROOT
const phase = process.argv[2]
const run = phase === 'begin' ? mkdtempSync(join(base, 'tmp', 'multi-marker-')) : process.argv[3]
const db = ['甲库', '乙库'].map((x) => join(run, x))
const roots = db.map((p) => join(p, 'personal'))
const temp = join(base, 'tmp')
const home = join(base, 'home')
const file = (name, content) => {
  const path = join(run, name)
  writeFileSync(path, content)
  return path
}
const local = (m, n) => join(m.path, '00 收件', n)
function command(bin, w, args, input) {
  const p = spawnSync(process.env.CASE_INTAKE_CLI, args, {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { HOME: home, TMPDIR: temp, SUITAGENT_HOME: db[w], PATH: '/usr/bin:/bin' },
  })
  if (p.error) throw p.error
  assert.equal(p.signal, null)
  return JSON.parse(p.stdout || p.stderr)
}
const cli = (w, op, arg) => {
  assert(['matter.create', 'library.scan', 'matter.get', 'file.intake', 'receipt.get'].includes(op))
  const x = command('suitagent', w, [op, '-'], arg)
  assert(x.ok, JSON.stringify(x))
  return x.result
}
const matter =
  phase === 'reopen'
    ? JSON.parse(readFileSync(join(run, 'fixture.json'), 'utf8')).matter
    : [0, 1].map((w) =>
        cli(w, 'matter.create', {
          requestId: 'fictional-create-' + w,
          name: '虚构同名案',
          client: '虚构主体',
          kind: '诉讼',
          branchName: '虚构程序',
        }),
      )
const [a, b] = matter
const { window, document } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>')
Object.assign(globalThis, {
  window,
  document,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
})
const storageFile = join(run, 'local-storage.json')
const storage = new Map(phase === 'reopen' ? JSON.parse(readFileSync(storageFile, 'utf8')) : [])
const flush = () => writeFileSync(storageFile, JSON.stringify([...storage]))
const fixedIds = process.env.CASE_INTAKE_REVERSE
  ? [
      '22222222-2222-4222-8222-222222222222',
      '11111111-1111-4111-8111-111111111111',
      '33333333-3333-4333-8333-333333333333',
    ]
  : [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
    ]
let uid = phase === 'reopen' ? 2 : 0
Object.defineProperty(globalThis, 'crypto', {
  value: { randomUUID: () => fixedIds[uid++] },
  configurable: true,
})
Object.defineProperty(window, 'localStorage', {
  value: {
    get length() {
      return storage.size
    },
    key: (i) => [...storage.keys()][i] ?? null,
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => {
      storage.set(k, String(v))
      flush()
    },
    removeItem: (k) => {
      storage.delete(k)
      flush()
    },
  },
  configurable: true,
})
const { createRoot } = await import('react-dom/client')
const { Catalog, WorkspaceScope, setLanguage } = await import('../../catalog-bundle.mjs')
const root = createRoot(document.querySelector('#root'))
const h = React.createElement
const locks = new Map()
const business = [],
  outcomes = []
let w = 0,
  picker = null,
  fault = null
const gate = () => {
  let open
  const promise = new Promise((resolve) => (open = resolve))
  return { open, promise }
}
globalThis.caseIntakePicker = async () => picker
globalThis.caseIntakeInvoke = async (cmd, args) => {
  assert.equal(cmd, 'connection_scoped')
  const i = roots.indexOf(args.workspace)
  assert(i >= 0 && !args.demo)
  const op = args.op
  const f = op === 'file.import' ? fault : null
  if (op === 'file.import') {
    fault = null
    business.push(structuredClone(args))
  }
  if (f?.before) await f.before.promise
  const opResult =
    op === 'scope.probe'
      ? { ok: true, result: { protocol: 1 } }
      : command('suitagent', i, [op, '-'], args.params)
  const res = opResult.ok
    ? { ok: true, response: { workspace: args.workspace, demo: false, result: opResult.result } }
    : opResult
  if (op === 'file.import') outcomes.push(res)
  if (f?.after) await f.after.promise
  if (f?.lost) throw Error('Synthetic IPC loses the completed reply')
  if (!res.ok) throw Error(res.error)
  return res.response
}
const execute = async (op, p) => {
  assert.equal(op, 'library.scan')
  return cli(w, op, p)
}
const render = async () =>
  act(async () =>
    root.render(
      h(
        WorkspaceScope,
        { workspace: roots[w], demo: false, locks },
        h(Catalog, {
          matters: [matter[w]],
          active: true,
          execute,
          notify: () => {},
          onOpen: () => {},
          onNew: () => {},
          onPeek: () => {},
        }),
      ),
    ),
  )
const area = () => document.querySelector('.sa-catalog section')
const label = (s) => [...area().querySelectorAll('button')].find((x) => x.textContent.includes(s))
const alert = () => area().querySelector('[role=alert]')?.textContent || ''
const status = () => area().querySelector('[role=status]')?.textContent || ''
const text = () => area().textContent
const hit = (el) => el.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true }))
const click = async (s) =>
  act(async () => {
    const el = label(s)
    assert(el && !el.disabled, s + ' ' + text())
    hit(el)
  })
const preview = async (p) => {
  picker = p
  await click('选择并预览')
}
const select = async (m) =>
  act(async () => {
    const s = area().querySelector('select')
    assert([...s.options].some((x) => x.getAttribute('value') === m.id))
    Object.defineProperty(s, 'value', { configurable: true, get: () => m.id })
    s.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
const goto = async (i) => {
  w = i
  await render()
  await select(matter[i])
}
const retain = () => {
  const el = label('确认收到本案')
  assert(el)
  const k = Object.keys(el).find((x) => x.startsWith('__reactProps$'))
  assert.equal(typeof el[k]?.onClick, 'function')
  return el[k].onClick
}
const totals = () => [
  business.length,
  outcomes.filter((v) => v.ok && v.response.result.saved.some((x) => x.created)).length,
]
const delta = ([r, c]) => {
  const [rr, cc] = totals()
  return [rr - r, cc - c]
}
const guidance = {
  'zh-CN': [
    '退出应用后此提示不会保留',
    '文件可能已收到或仍会写入',
    '重新扫描并进入原案',
    '按文件名打开文件，与来源核对内容版本',
    '未查到不代表旧请求未执行',
    '请勿直接重新收取',
  ],
  'en-US': [
    'will not be retained after quitting the app',
    'may already have been received or may still be written',
    'Rescan here, open the original case',
    'compare the file name and content version with the source',
    'does not prove the earlier request was not executed',
    'do not receive it again without checking',
  ],
  'ja-JP': [
    'アプリを終了すると、この通知は残りません',
    '既に受領済み、または後から書き込まれる可能性',
    '再スキャンして元の案件を開き',
    'ファイル名と内容の版を出所と照合',
    '見つからなくても前の要求が未実行とは限りません',
    '確認せずに再受領しないでください',
  ],
}
const closeName = {
  'zh-CN': '已核对原案',
  'en-US': 'I checked the original case',
  'ja-JP': '元の案件を確認し、今回の保留を終了',
}
const closeText = {
  'zh-CN': ['结果未作判断', '旧请求仍可能稍后写入原案', '重新扫描并进入原案', '勿直接重收'],
  'en-US': [
    'without deciding the result',
    'may still write to the original case',
    'First rescan and open that case',
    'do not receive it again without checking',
  ],
  'ja-JP': [
    '結果を判断せず確認を終了',
    '後から元の案件に書き込む可能性',
    '先に再スキャンして元の案件を開き',
    '確認せずに再受領しないでください',
  ],
}
async function language(lang) {
  await act(async () => setLanguage(lang))
  await render()
}
async function verifyGuidance(p) {
  for (const [lang, parts] of Object.entries(guidance)) {
    await language(lang)
    assert(alert().includes(p), lang)
    assert(alert().includes(a.name), lang)
    for (const part of parts) assert(alert().includes(part), lang + ' ' + part + ' ' + alert())
    assert.equal(alert().split(parts[0]).length - 1, 1, lang)
  }
  await language('zh-CN')
}
async function end(lang) {
  const start = totals()
  await language(lang)
  await click(closeName[lang])
  for (const part of closeText[lang]) assert(status().includes(part), lang + ' ' + status())
  assert.equal(alert(), '')
  assert.deepEqual(delta(start), [0, 0])
  await language('zh-CN')
}
const show = (label, data) => console.log(label, JSON.stringify(data))
await goto(0)
const record = (lo, hi) => [lo, hi]
if (phase === 'begin') {
  const oldFile = file('old-pending.txt', '首次虚构版本')
  await preview(oldFile)
  writeFileSync(oldFile, '确认前换版虚构内容')
  await click('确认收到本案')
  assert.equal(business.length, 1)
  assert.equal(outcomes.at(-1).ok, false)
  await click('已核对原案，继续处理')
  assert.match(alert(), /其他材料可重新选择/)
  const second = file('new-lost.txt', '不重合的第二件，真实落盘')
  await preview(second)
  fault = { lost: true }
  await click('确认收到本案')
  assert.equal(business.length, 2)
  assert.equal(outcomes.at(-1).response.result.saved[0].created, true)
  assert(alert().includes(second))
  const all = [...storage.entries()].map(([key, value]) => JSON.parse(value))
  assert.equal(all.length, 2)
  assert.equal(all[0].reviewed, true)
  assert.equal(all[1].reviewed, undefined)
  writeFileSync(join(run, 'fixture.json'), JSON.stringify({ matter, pid: process.pid, oldFile, second }))
  show('BEFORE_CLOSE', {
    pid: process.pid,
    fixture: run,
    requests: business.map((x) => x.params.requestId),
    created: 1,
  })
} else {
  const meta = JSON.parse(readFileSync(join(run, 'fixture.json'), 'utf8'))
  assert.notEqual(process.pid, meta.pid)
  assert(area().querySelector('[role=alert] > p').textContent.includes(meta.second))
  assert(alert().includes(meta.oldFile))
  await click(meta.oldFile)
  assert(area().querySelector('[role=alert] > p').textContent.includes(meta.oldFile))
  await click(meta.second)
  assert(area().querySelector('[role=alert] > p').textContent.includes(meta.second))
  await click('查询本案收件记录')
  assert(text().includes(meta.second))
  assert(text().includes('已记录当时结果'))
  await click('查询本次回执')
  assert.match(status(), /已查到本次回执/)
  await click('已核对原案，继续处理')
  assert(alert().includes(meta.oldFile))
  const third = file('third-new.txt', '与两件都无关的第三件')
  await preview(third)
  await click('确认收到本案')
  assert.deepEqual(totals(), [1, 1])
  assert.match(status(), /已收到本案/)
  assert.equal(readFileSync(local(a, 'new-lost.txt'), 'utf8'), '不重合的第二件，真实落盘')
  const h = cli(0, 'receipt.get', { requestId: 'intake-list', intakeMatterId: a.id }).records
  assert.equal(h.length, 3)
  assert(h.some((x) => x.state === 'pending') && h.some((x) => x.state === 'completed'))
  show('REOPEN_SECOND_MARKER_RESOLVED', {
    oldPid: meta.pid,
    newPid: process.pid,
    storedMarkers: storage.size,
    historyStates: h.map((x) => x.state),
    thirdRequestAndCreate: totals(),
    fixture: run,
  })
}
await act(async () => root.unmount())
