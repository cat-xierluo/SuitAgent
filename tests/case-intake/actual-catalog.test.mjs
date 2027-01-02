import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  renameSync,
  existsSync,
  statSync,
  truncateSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
if (!process.env.CASE_INTAKE_CLI || !process.env.CASE_INTAKE_LINKEDOM || !process.env.CASE_INTAKE_BUNDLE)
  throw Error('CASE_INTAKE_CLI, CASE_INTAKE_LINKEDOM and CASE_INTAKE_BUNDLE are required')
const { parseHTML } = await import(pathToFileURL(process.env.CASE_INTAKE_LINKEDOM).href)
const run = mkdtempSync(join(tmpdir(), 'case-intake-catalog-')),
  home = join(run, 'home'),
  db = [join(run, 'a'), join(run, 'b')]
mkdirSync(home)
const roots = db.map((x) => join(x, 'personal'))
function cli(i, op, p = {}) {
  const q = spawnSync(process.env.CASE_INTAKE_CLI, [op, '-'], {
    input: JSON.stringify(p),
    encoding: 'utf8',
    env: { HOME: home, TMPDIR: run, PATH: '/usr/bin:/bin', SUITAGENT_HOME: db[i] },
    maxBuffer: 2 ** 26,
  })
  if (q.error) throw q.error
  let v = JSON.parse(q.stdout || q.stderr)
  if (!v.ok) throw Error(v.error)
  return v.result
}
const mk = (i, name, id) =>
  cli(i, 'matter.create', { name, kind: '诉讼', client: '虚构同一联系人', branchName: '一审', requestId: id })
let a = mk(0, '甲案', 'a')
let b = mk(0, '乙案', 'b')
b = cli(0, 'matter.update', { id: b.id, revision: b.revision, name: a.name, requestId: 'rename-b' })
assert.equal(a.name, b.name)
assert.equal(a.client, b.client)
assert.notEqual(a.id, b.id)
const c = mk(1, '甲案', 'c')
const path = (m, n) => join(m.path, '00 收件', n)
const source = (dir, name, text) => {
  const d = join(run, dir)
  mkdirSync(d, { recursive: true })
  let p = join(d, name)
  writeFileSync(p, text)
  return p
}
const one = source('one', '材料.txt', '虚构甲'),
  two = source('two', '材料.txt', '虚构乙')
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
const store = new Map()
let denyStorage = false
Object.defineProperty(window, 'localStorage', {
  value: {
    get length() {
      return store.size
    },
    key: (i) => [...store.keys()][i] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      if (denyStorage && k.startsWith('suitagent.intake.pending.v1:')) throw Error('fixture storage denied')
      store.set(k, String(v))
    },
    removeItem: (k) => store.delete(k),
  },
  configurable: true,
})
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createElement: h, act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { Catalog, WorkspaceScope, setLanguage } = await import(
  pathToFileURL(process.env.CASE_INTAKE_BUNDLE).href
)
let i = 0,
  active = true,
  picked = null,
  old = false,
  legacyReceipt = false,
  fault = null,
  lockedProbe = null,
  reviewListing = null,
  calls = [],
  opened = [],
  created = 0
const locks = new Map()
const gate = () => {
  let release
  const promise = new Promise((r) => {
    release = r
  })
  return { promise, release }
}
globalThis.caseIntakePicker = async () => await picked
globalThis.caseIntakeInvoke = async (cmd, args) => {
  assert.equal(cmd, 'connection_scoped')
  calls.push(args.op)
  const n = roots.indexOf(args.workspace)
  assert(n >= 0)
  if (old) throw Error('fixture old bridge')
  if (args.op === 'scope.probe') {
    const g = lockedProbe
    lockedProbe = null
    if (g) await g.promise
    return { workspace: args.workspace, demo: false, result: { protocol: 1 } }
  }
  if (args.op === 'connection.discover')
    return { workspace: args.workspace, demo: false, result: { runtime: [] } }
  if (args.op === 'receipt.get' && legacyReceipt)
    return { workspace: args.workspace, demo: false, result: { state: 'unknown' } }
  if (args.op === 'file.import' && fault) {
    const f = fault
    fault = null
    const result = cli(n, args.op, args.params)
    created += result.saved.filter((item) => item.created).length
    if (f.hold) await f.hold.promise
    if (f.lost) throw Error('fixture lost reply')
    return { workspace: args.workspace, demo: false, result }
  }
  const result = cli(n, args.op, args.params)
  if (args.op === 'file.list' && reviewListing) {
    return { workspace: args.workspace, demo: false, result: await reviewListing(result, args.params) }
  }
  if (args.op === 'file.import') created += result.saved.filter((item) => item.created).length
  return { workspace: args.workspace, demo: false, result }
}
const root = createRoot(document.querySelector('#root')),
  step = (fn) =>
    act(async () => {
      fn?.()
      await new Promise((r) => setTimeout(r, 5))
    })
const render = (matters = i ? [c] : [a, b]) =>
  step(() =>
    root.render(
      h(
        WorkspaceScope,
        { workspace: roots[i], demo: false, locks },
        h(Catalog, {
          matters,
          active,
          execute: async (op, p) => cli(i, op, p),
          notify: () => {},
          onOpen: (...x) => opened.push(x),
          onNew: () => {},
          onPeek: () => {},
        }),
      ),
    ),
  )
const area = () => document.querySelector('.sa-catalog section'),
  text = () => area().textContent
const button = (s) => [...area().querySelectorAll('button')].find((x) => x.textContent.includes(s))
const fire = (x, event) => x.dispatchEvent(new window.Event(event, { bubbles: true, cancelable: true }))
const click = async (s) =>
  step(() => {
    let b = button(s)
    assert(b && !b.disabled, s)
    fire(b, 'click')
  })
const select = async (id) =>
  step(() => {
    let e = area().querySelector('select')
    Object.defineProperty(e, 'value', { value: id, configurable: true })
    fire(e, 'change')
  })
const preview = async (p) => {
  picked = p
  await click('选择并预览')
}
const count = () => calls.filter((x) => x === 'file.import').length
const pass = (s) => console.log('PASS', s)
await render()
await select(a.id)
const pickerHold = gate()
await preview(pickerHold.promise)
i = 1
await render()
await step(() => pickerHold.release(one))
assert(!button('确认收到本案') && !calls.includes('file.intake'))
i = 0
await render()
await select(a.id)
await preview(null)
assert(!button('确认收到本案'))
const unsupported = source('unsupported', '材料.exe', '虚构数据')
await preview(unsupported)
assert(text().includes('未能完成预览') && !button('确认收到本案'))
await preview(one)
assert(text().includes(one) && text().includes(a.id))
await click('取消预览')
assert(!existsSync(path(a, '材料.txt')) && count() === 0)
pass('选择迟到跨区丢弃及取消零写')
await preview(one)
await select(b.id)
await select(a.id)
assert(!button('确认收到本案'))
await preview(one)
const before = a
a = cli(0, 'matter.update', { id: a.id, revision: a.revision, requestId: 'change', client: '虚构新修订' })
await render()
assert(!button('确认收到本案'))
assert.throws(() => cli(0, 'file.import', { id: a.id, revision: before.revision, sources: [one] }))
pass('切案和真实案修订失效')
await preview(one)
const g = gate()
lockedProbe = g
await click('确认收到本案')
active = false
await render()
await step(() => g.release())
assert.equal(count(), 0)
active = true
await render()
assert(!button('确认收到本案'))
pass('探测中离页不发写入')
await preview(one)
const successButton = button('确认收到本案')
const successProp = Object.keys(successButton).find((key) => key.startsWith('__reactProps$'))
assert(successProp)
const successCallback = successButton[successProp].onClick
await step(() => {
  let x = button('确认收到本案')
  fire(x, 'click')
  fire(x, 'click')
})
assert.equal(count(), 1)
assert.equal(created, 1)
assert.equal(readFileSync(path(a, '材料.txt'), 'utf8'), '虚构甲')
assert(!existsSync(path(b, '材料.txt')) && !existsSync(path(c, '材料.txt')))
assert(!text().includes('本机保留了本次确认信息'))
const renamed = source('renamed', '改名材料.txt', '虚构甲')
await preview(renamed)
await click('确认收到本案')
assert.equal(count(), 1)
assert.equal(created, 1)
assert(text().includes('本案有相同版本的收件记录'))
assert(!existsSync(path(a, '改名材料.txt')))
assert.equal(readFileSync(renamed, 'utf8'), '虚构甲')
pass('不同文件名的同件有历史记录时不重复复制')
const originalInode = statSync(path(a, '材料.txt')).ino
await step(() => successCallback())
assert.equal(count(), 1)
assert.equal(created, 1)
assert.equal(statSync(path(a, '材料.txt')).ino, originalInode)
renameSync(path(a, '材料.txt'), join(run, 'success-moved.txt'))
await step(() => successCallback())
assert.equal(count(), 1)
assert.equal(created, 1)
assert(!existsSync(path(a, '材料.txt')))
await preview(one)
assert(button('确认收到本案'))
await click('确认收到本案')
assert.equal(count(), 2)
assert.equal(created, 2)
assert.notEqual(statSync(path(a, '材料.txt')).ino, originalInode)
pass('已成功旧回调在同版存在和移走后均零调用零创建；重新预览确认才新建')
pass('连续确认仅一次且隔离双库')
await step(() => {
  const x = [...document.querySelectorAll('button')].find((z) => z.textContent.includes('重新扫描'))
  assert(x)
  fire(x, 'click')
})
const row = [...document.querySelectorAll('.ct-row')].find((x) => x.textContent.includes('材料.txt'))
assert(row && row.textContent.includes(a.name))
const format = document.querySelector('select[aria-label="限定文件类型"]')
assert(format)
await step(() => {
  Object.defineProperty(format, 'value', { value: '图片', configurable: true })
  fire(format, 'change')
})
assert(![...document.querySelectorAll('.ct-row')].some((x) => x.textContent.includes('材料.txt')))
await step(() => {
  Object.defineProperty(format, 'value', { value: '文本', configurable: true })
  fire(format, 'change')
})
assert([...document.querySelectorAll('.ct-row')].some((x) => x.textContent.includes('材料.txt')))
await step(() =>
  fire(
    [...document.querySelectorAll('.ct-row')].find((x) => x.textContent.includes('材料.txt')),
    'dblclick',
  ),
)
assert.equal(opened.at(-1)[0], a.id)
assert.equal(opened.at(-1)[1].path, '00 收件/材料.txt')
assert.ok(opened.at(-1)[1].version)
pass('目录重扫后在原案按版本打开')
const ino = statSync(path(a, '材料.txt')).ino
await preview(one)
assert(text().includes('同名同版文件'))
assert(!button('确认收到本案'))
renameSync(path(a, '材料.txt'), join(run, 'moved.txt'))
assert(!button('确认收到本案'))
assert.equal(count(), 2)
await click('结束核对')
await preview(one)
assert(button('确认收到本案'))
await click('取消预览')
assert.equal(statSync(join(run, 'moved.txt')).ino, ino)
assert(!existsSync(path(a, '材料.txt')))
pass('同版只读核对后移走不能重写，重选才可预览')
const seed = cli(0, 'file.intake', { sources: [one] }).items
cli(0, 'file.import', { id: a.id, revision: a.revision, sources: [one], expected: seed })
await preview(two)
assert(text().includes('同名内容不同'))
assert(!button('确认收到本案'))
await click('取消预览')
await select(b.id)
await preview(two)
await click('确认收到本案')
assert.equal(readFileSync(path(b, '材料.txt'), 'utf8'), '虚构乙')
assert.equal(readFileSync(path(a, '材料.txt'), 'utf8'), '虚构甲')
pass('同名异文不覆盖且另一案独立')
const huge = source('huge', '大.txt', '')
truncateSync(huge, 25 * 1024 * 1024)
const large = cli(0, 'file.intake', { sources: [huge] }).items
cli(0, 'file.import', { id: b.id, revision: b.revision, sources: [huge], expected: large })
await preview(huge)
assert(text().includes('尚未核实'))
assert(!button('确认收到本案'))
pass('超过读取上限不误报无重复')
const changed = source('changed', '换版.txt', '旧')
await preview(changed)
writeFileSync(changed, '新')
await click('确认收到本案')
assert(text().includes('结果待核') && !existsSync(path(b, '换版.txt')))
assert(text().includes('本机保留了本次确认信息'))
assert(text().includes('查不到不代表未写'))
assert(text().includes('请勿自动重收'))
const changedRequests = count()
await click('查询本次回执')
assert(text().includes('本次结果仍未明'))
assert.equal(count(), changedRequests)
old = true
await click('已核对原案')
assert(text().includes('结果待核'))
old = false
await render([{ ...a }, { ...b, writable: false }])
assert(button('已核对原案').disabled)
await render()
await click('已核对原案')
assert(text().includes('原请求仍未明') && !button('确认收到本案'))
assert(text().includes('仍会写入'))
await preview(changed)
assert(button('确认收到本案'))
const priorBlocked = count()
await click('确认收到本案')
assert.equal(count(), priorBlocked)
assert(text().includes('本案有相同来源或可能相同目标的未明收件'))
pass('换版拒绝待核，失权与守卫失败不可结束，人工核对后新预览')
old = true
await preview(changed)
assert(text().includes('尚未核实'))
assert(!button('确认收到本案'))
old = false
pass('旧桥不降级业务调用')
legacyReceipt = true
const legacyFile = source('legacy', '旧端检查.txt', '虚构旧端')
await preview(legacyFile)
const beforeLegacy = count()
await click('确认收到本案')
assert.equal(count(), beforeLegacy)
assert(text().includes('工作区守卫不可用'))
legacyReceipt = false
await preview(legacyFile)
denyStorage = true
await click('确认收到本案')
assert.equal(count(), beforeLegacy)
assert(text().includes('无法安全读取或保存本机待核信息'))
denyStorage = false
await select(a.id)
await select(b.id)
pass('旧回执能力或本地确认记录不可用时零导入')
await select(a.id)
const race = source('race', '竞争.txt', '新')
await preview(race)
writeFileSync(path(a, '竞争.txt'), '原件')
await click('确认收到本案')
assert(text().includes('有文件未能收取'))
assert(!text().includes('本机保留了本次确认信息'))
assert.equal(readFileSync(path(a, '竞争.txt'), 'utf8'), '原件')
pass('导入后出现同名冲突真实拒绝')

// A recorded rejected result remains blocked, but is not an unknown request.
renameSync(path(a, '竞争.txt'), join(run, '已另行整理的旧文件.txt'))
assert(!existsSync(path(a, '竞争.txt')))
const rejectedHistory = cli(0, 'receipt.get', { requestId: 'intake-list', intakeMatterId: a.id })
const rejectedRecord = rejectedHistory.records.find((r) => r.intent.expected[0].name === '竞争.txt')
assert.equal(rejectedRecord.state, 'completed')
assert.equal(rejectedRecord.result.rejected.length, 1)
assert.equal(rejectedRecord.result.saved.length, 0)
const rejectedPreview = cli(0, 'file.intake', { sources: [race] }).items[0]
const check = cli(0, 'receipt.get', {
  requestId: 'intake-check',
  intakeMatterId: a.id,
  intakeCandidate: rejectedPreview,
})
assert.equal(check.blocked, true)
assert.equal(check.reason, 'rejected')
for (const [lang, hint, historyHint, confirm, choose, checkHistory] of [
  ['zh-CN', '本案有相关拒绝回执', '已记录拒绝', '确认收到本案', '选择并预览', '查询本案收件记录'],
  [
    'en-US',
    'This case has a related rejected receipt',
    'Rejection recorded',
    'Confirm receipt into this case',
    'Choose and preview one file',
    'Check this case’s receipts',
  ],
  [
    'ja-JP',
    'この案件には関連する拒否記録があります',
    '拒否結果を記録済み',
    'この案件への受領を確認',
    'ファイルを1件選択して確認',
    'この案件の受領記録を確認',
  ],
]) {
  await step(() => setLanguage(lang))
  await render()
  picked = race
  await click(choose)
  const n = count()
  await click(confirm)
  assert.equal(count(), n)
  assert(text().includes(hint), text())
  assert.equal(readFileSync(race, 'utf8'), '新')
  assert(!existsSync(path(a, '竞争.txt')))
  await click(checkHistory)
  assert(text().includes(historyHint), text())
}
await step(() => setLanguage('zh-CN'))
await render()
pass('完成拒绝与未知回执分别显示，仍禁止重发并保留原件')

await select(b.id)
const lost = source('lost', '回执.txt', '已写')
await preview(lost)
const beforeOldSuccess = count()
const beforeOldSuccessCreated = created
await step(() => successCallback())
assert.equal(count(), beforeOldSuccess)
assert.equal(created, beforeOldSuccessCreated)
assert(button('确认收到本案') && text().includes('回执.txt'))
const priorConfirm = button('确认收到本案')
const priorProps = Object.keys(priorConfirm).find((key) => key.startsWith('__reactProps$'))
assert(priorProps)
const priorCallback = priorConfirm[priorProps].onClick
const wait = gate()
fault = { hold: wait, lost: true }
await click('确认收到本案')
assert.equal(readFileSync(path(b, '回执.txt'), 'utf8'), '已写')
const issued = count()
assert(button('确认收到本案').disabled)
assert(text().includes('本机保留了本次确认信息'))
assert.equal(text().split('本机保留了本次确认信息').length - 1, 1)
for (const [lang, hint] of [
  ['en-US', 'This confirmation is stored locally'],
  ['ja-JP', '今回の確認情報はこの端末に保存されています'],
]) {
  await step(() => setLanguage(lang))
  await render()
  assert(text().includes(hint))
}
await step(() => setLanguage('zh-CN'))
await render()
await step(() => {
  fire(button('确认收到本案'), 'click')
  for (const key of ['Enter', ' ']) {
    const event = new window.Event('keydown', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'key', { value: key })
    button('确认收到本案').dispatchEvent(event)
  }
  priorCallback()
})
assert.equal(count(), issued)
await click('查询本次回执')
assert(text().includes('已查到本次回执'))
assert(text().includes('回执记载当时创建'))
assert(text().includes('当前文件状态须另行核对'))
assert.equal(count(), issued)
active = false
await render()
i = 1
active = true
await render()
await select(c.id)
assert(!text().includes('回执.txt'))
assert(!text().includes('本机保留了本次确认信息'))
const afterFirstIssueCreated = created
await step(() => {
  priorCallback()
  successCallback()
})
assert.equal(count(), issued)
assert.equal(created, afterFirstIssueCreated)
i = 0
await render()
await select(b.id)
assert(text().includes('结果待核') && !button('已核对原案').disabled)
assert(text().includes('原请求仍在等待返回'))
assert(text().includes('仍会写入'))
const sent = count()
await click('已核对原案')
assert.equal(count(), sent)
assert(text().includes('结果未作判断'))
assert(text().includes('旧请求仍可能稍后写入原案'))
await step(() => {
  priorCallback()
  successCallback()
})
assert.equal(count(), sent)
assert.equal(created, afterFirstIssueCreated)
assert(!button('确认收到本案'))
await preview(lost)
assert(text().includes('同名同版文件') && !button('确认收到本案'))
assert.equal(count(), sent)
await click('结束核对')
const newer = source('newer', '新尝试.txt', '另一笔虚构材料')
await preview(newer)
await step(() => priorCallback())
assert.equal(count(), sent)
const newerHold = gate()
fault = { hold: newerHold, lost: true }
await click('确认收到本案')
const newerCount = count()
const newerCreated = created
assert(text().includes('新尝试.txt'))
await step(() => {
  successCallback()
  priorCallback()
})
assert.equal(count(), newerCount)
assert.equal(created, newerCreated)
assert(text().includes('新尝试.txt') && text().includes('结果待核'))
await step(() => wait.release())
assert(text().includes('新尝试.txt') && text().includes('结果待核'))
assert.equal(count(), newerCount)
assert.equal(created, newerCreated)
assert(button('选择并预览').disabled)
await step(() => newerHold.release())
assert(text().includes('新尝试.txt') && text().includes('结果待核'))
await click('已核对原案')
pass('人工核对后不重发，旧回执迟到不解锁新尝试')
i = 1
await render()
await select(c.id)
const late = source('late', '迟到.txt', '虚构')
await preview(late)
const hold = gate()
fault = { hold, lost: false }
await click('确认收到本案')
active = false
await render()
i = 0
active = true
await render()
await select(a.id)
await step(() => hold.release())
assert(!text().includes('迟到.txt'))
i = 1
await render()
await select(c.id)
assert(text().includes('结果待核') && text().includes('迟到.txt'))
await click('已核对原案')
await preview(late)
assert(text().includes('同名同版文件'))
pass('成功回执迟到不串案，人工结束后重验')
for (const lang of ['en-US', 'ja-JP']) {
  await step(() => setLanguage(lang))
  await render()
  assert(text().includes(lang === 'en-US' ? 'no proceeding is assigned' : '手続は未指定'))
}
pass('三语范围文案')
await step(() => setLanguage('zh-CN'))
i = 0
const pagedRoot = mk(0, '大案卷', 'paged-root')
const pagedIntake = mk(0, '大收件目录', 'paged-intake')
const fill = (folder, count) => {
  for (let index = 0; index < count; index++) {
    writeFileSync(join(folder, `page-${String(index).padStart(3, '0')}.txt`), '虚构')
  }
}
const list = (m, path, offset) => cli(0, 'file.list', { id: m.id, path, offset, limit: 200 })
fill(pagedRoot.path, 201 - list(pagedRoot, '', 0).total)
mkdirSync(path(pagedIntake, ''), { recursive: true })
fill(path(pagedIntake, ''), 200)
const conflictName = 'zzz-existing.txt'
writeFileSync(path(pagedIntake, conflictName), '原件')
for (const [matter, folder] of [
  [pagedRoot, ''],
  [pagedIntake, '00 收件'],
]) {
  const first = list(matter, folder, 0)
  const second = list(matter, folder, 200)
  assert.deepEqual(
    [first.total, first.entries.length, first.skipped, first.truncated, second.offset, second.entries.length],
    [201, 200, 0, false, 200, 1],
  )
}
assert.equal(list(pagedIntake, '00 收件', 200).entries[0].name, conflictName)
const fresh = source('paged-new', 'fresh.txt', '虚构新件')
const pages = []
reviewListing = (page, params) => {
  pages.push([params.id, params.path, page.offset])
  return page
}
const importCount = count()
await render([pagedRoot, pagedIntake])
await select(pagedRoot.id)
await preview(fresh)
assert.equal(count(), importCount)
assert(!existsSync(path(pagedRoot, 'fresh.txt')))
assert(button('确认收到本案'), '根目录 201 项应可确认')
assert.deepEqual(
  pages.filter(([id, folder]) => id === pagedRoot.id && folder === '').map(([, , offset]) => offset),
  [0, 200],
)
await click('取消预览')
await select(pagedIntake.id)
await preview(fresh)
assert(button('确认收到本案'), '收件目录 201 项应可确认')
assert.deepEqual(
  pages.filter(([id, folder]) => id === pagedIntake.id && folder === '00 收件').map(([, , offset]) => offset),
  [0, 200],
)
assert.equal(count(), importCount)
assert(!existsSync(path(pagedIntake, 'fresh.txt')))
await click('确认收到本案')
assert.equal(count(), importCount + 1)
assert.equal(readFileSync(path(pagedIntake, 'fresh.txt'), 'utf8'), '虚构新件')
assert(!existsSync(path(pagedRoot, 'fresh.txt')))
pass('根目录与收件目录各 201 项均完成分页，确认前零写，确认后仅写所选案')

await preview(source('paged-conflict', conflictName, '不同内容'))
assert(text().includes('同名内容不同') && !button('确认收到本案'))
assert.equal(count(), importCount + 1)
assert.equal(readFileSync(path(pagedIntake, conflictName), 'utf8'), '原件')
pass('第二页同名异件阻止确认并保留原件')

const another = source('paged-another', 'another.txt', '虚构另件')
const repeated = list(pagedIntake, '00 收件', 0).entries[0]
for (const alter of [
  (page) => ({ ...page, entries: [] }),
  (page) => ({ ...page, offset: 0 }),
  (page) => ({ ...page, total: page.total + 1 }),
  (page) => ({ ...page, entries: [repeated, ...page.entries.slice(1)] }),
  (page) => ({ ...page, skipped: 1 }),
  (page) => ({ ...page, truncated: true }),
  () => {
    throw Error('fixture missing page')
  },
]) {
  pages.length = 0
  reviewListing = (page, params) => {
    pages.push([params.id, params.path, page.offset])
    return page.offset === 200 ? alter(page) : page
  }
  await preview(another)
  assert(
    pages.some(([id, folder, offset]) => id === pagedIntake.id && folder === '00 收件' && offset === 200),
  )
  assert(text().includes('尚未核实') && !button('确认收到本案'))
  assert.equal(count(), importCount + 1)
}
assert(!existsSync(path(pagedIntake, 'another.txt')))
pass('第二页缺失、错位、总数变化、重复、跳过、截断或读取失败均禁止确认')

const pageHold = gate()
pages.length = 0
reviewListing = async (page, params) => {
  pages.push([params.id, params.path, page.offset])
  if (page.offset === 200) await pageHold.promise
  return page
}
await preview(another)
assert(pages.some(([id, folder, offset]) => id === pagedIntake.id && folder === '00 收件' && offset === 200))
assert(area().querySelector('select').disabled && !button('确认收到本案'))
await render([pagedRoot])
await select(pagedRoot.id)
await step(() => pageHold.release())
assert(!button('确认收到本案') && !text().includes('尚未核实'))
assert.equal(count(), importCount + 1)
assert(!existsSync(path(pagedRoot, 'another.txt')) && !existsSync(path(pagedIntake, 'another.txt')))
reviewListing = null
await preview(another)
assert(button('确认收到本案') && text().includes(pagedRoot.name))
await click('取消预览')
assert.equal(count(), importCount + 1)
pass('同工作区切案后丢弃迟到页，新案必须重新预览')

const rejectedCase = mk(0, '拒绝回执测试', 'rejected-reply')
const rejectedSource = source('rejected-reply', '待收.txt', '虚构来源')
const rejectedTarget = path(rejectedCase, '待收.txt')
await render([rejectedCase, pagedRoot])
await select(rejectedCase.id)
await preview(rejectedSource)
mkdirSync(path(rejectedCase, ''), { recursive: true })
writeFileSync(rejectedTarget, '虚构已有文件')
const beforeRejection = count()
const beforeRejectionCreated = created
fault = { lost: true }
await click('确认收到本案')
assert.equal(count(), beforeRejection + 1)
assert.equal(created, beforeRejectionCreated)
assert(text().includes('结果待核'))

const receiptList = () => cli(0, 'receipt.get', { requestId: 'intake-list', intakeMatterId: rejectedCase.id })
const recorded = receiptList()
assert.equal(recorded.records.length, 1)
const [rejection] = recorded.records
assert.equal(rejection.state, 'completed')
assert.deepEqual(rejection.result.saved, [])
assert.equal(rejection.result.rejected[0].name, '待收.txt')
const markerRecords = () => [...store].filter(([key]) => key.startsWith('suitagent.intake.pending.v1:'))
const beforeLookupMarkers = markerRecords()
const beforeLookup = calls.length
await click('查询本次回执')
assert(calls.slice(beforeLookup).includes('receipt.get'))
assert.deepEqual(markerRecords(), beforeLookupMarkers)
const assertRecorded = (hint, unknown, pendingGuidance) => {
  assert(!text().includes(unknown), 'a verified rejection still appears unconfirmed')
  assert(!text().includes(pendingGuidance))
  assert(text().includes(hint))
  assert(text().includes(rejection.result.rejected[0].reason))
}
const rejectionLocales = [
  [
    'zh-CN',
    '已记录收件拒绝。请人工核对原案收件目录，可能留有未完成文件。请勿重发。',
    '结果待核',
    '本机保留了本次确认信息',
  ],
  [
    'en-US',
    'Intake rejection recorded. Manually check the original case’s intake folder for possible incomplete files. Do not resend.',
    'Result unconfirmed',
    'This confirmation is stored locally',
  ],
  [
    'ja-JP',
    '受領の拒否が記録されています。未完了のファイルが残っている可能性があるため、元の案件の受領フォルダーを手動で確認してください。再送しないでください。',
    '結果は未確認',
    '今回の確認情報はこの端末に保存されています',
  ],
]
const checkRejectionLocales = async () => {
  for (const [lang, hint, unknown, pendingGuidance] of rejectionLocales) {
    await step(() => setLanguage(lang))
    await render([rejectedCase, pagedRoot])
    assertRecorded(hint, unknown, pendingGuidance)
  }
  await step(() => setLanguage('zh-CN'))
  await render([rejectedCase, pagedRoot])
}
await checkRejectionLocales()
await step(() => root.render(null))
await render([rejectedCase, pagedRoot])
await select(rejectedCase.id)
assert(text().includes('结果待核'))
await click('已核对原案')
assert(!text().includes('原请求仍未明'))
await checkRejectionLocales()

// Review can advance to another marker in the same case. Its outcome is still unknown.
const [rejectedMarkerKey, rejectedMarkerRaw] = beforeLookupMarkers.find(([key]) =>
  key.endsWith(':' + rejection.requestId),
)
const unknownRequest = 'intake-fictional-missing-receipt'
store.set(
  rejectedMarkerKey.slice(0, -rejection.requestId.length) + unknownRequest,
  JSON.stringify({ ...JSON.parse(rejectedMarkerRaw), requestId: unknownRequest }),
)
await render([rejectedCase, pagedRoot])
await click('已核对原案')
assert(text().includes('结果待核') && !text().includes('已记录收件拒绝'))
await click('查询本次回执')
assert(text().includes('本次结果仍未明'))

assert.equal(count(), beforeRejection + 1)
assert.equal(created, beforeRejectionCreated)
const lookupCalls = calls.slice(beforeLookup)
assert(
  lookupCalls.every((op) => ['scope.probe', 'receipt.get', 'matter.get', 'connection.discover'].includes(op)),
  JSON.stringify(lookupCalls),
)
assert.deepEqual(receiptList(), recorded)
assert.equal(readFileSync(rejectedSource, 'utf8'), '虚构来源')
assert.equal(readFileSync(rejectedTarget, 'utf8'), '虚构已有文件')
await select(pagedRoot.id)
assert(!text().includes('已记录收件拒绝'))
pass('丢失应答的拒绝回执三语一致，查核零额外导入，切案无串报')

await step(() => root.unmount())
console.log('PASS all; fixture', run)
