import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  existsSync,
  readFileSync,
  truncateSync,
  statSync,
  symlinkSync,
  renameSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
const bin = process.env.CASE_INTAKE_CLI
if (!bin) throw Error('CASE_INTAKE_CLI is required')
const root = mkdtempSync(join(tmpdir(), 'case-intake-receipt-')),
  home = join(root, 'home'),
  db = [join(root, 'one'), join(root, 'two')]
mkdirSync(home)
const env = (i) => ({ PATH: '/usr/bin:/bin', HOME: home, TMPDIR: root, SUITAGENT_HOME: db[i] })
function call(i, op, p = {}, failure = false, token) {
  const e = env(i)
  if (token) e.SUITAGENT_GRANT = token
  const q = spawnSync(bin, [op, '-'], {
    input: JSON.stringify(p),
    encoding: 'utf8',
    env: e,
    maxBuffer: 2 ** 24,
  })
  assert.ifError(q.error)
  if (failure) {
    assert.notEqual(q.status, 0)
    return JSON.parse(q.stderr).error
  }
  assert.equal(q.status, 0, q.stderr)
  return JSON.parse(q.stdout).result
}
const create = (i, name, req) =>
  call(i, 'matter.create', { name, client: '虚构联系人', kind: '诉讼', branchName: '一审', requestId: req })
const a = create(0, '甲案', 'a'),
  c = create(1, '甲案', 'c')
let b = create(0, '乙案', 'b')
b = call(0, 'matter.update', { id: b.id, revision: b.revision, requestId: 'rename-b', name: a.name })
assert.equal(a.name, b.name)
assert.notEqual(a.id, b.id)
const src = join(root, '材料.txt')
writeFileSync(src, '虚构原文')
const legacy = join(root, '旧调用.txt')
writeFileSync(legacy, '旧调用内容')
assert.equal(
  call(0, 'file.import', { id: a.id, revision: a.revision, sources: [legacy], requestId: null }).saved[0]
    .created,
  true,
)
console.log('PASS 旧 file.import 可按原语义使用')
const pre = call(0, 'file.intake', { sources: [src] }).items
const req = 'intake-' + randomUUID(),
  p = { id: a.id, revision: a.revision, sources: [src], expected: pre, requestId: req }
assert.equal(call(0, 'receipt.get', { requestId: req, intakeMatterId: a.id }).state, 'unknown')
assert.equal(
  call(0, 'receipt.get', { requestId: 'intake-check', intakeMatterId: a.id, intakeCandidate: pre[0] })
    .blocked,
  false,
)
assert.equal(existsSync(join(db[0], 'personal', 'intake-receipts.sqlite')), false)
const first = call(0, 'file.import', p)
assert.equal(first.saved[0].created, true)
assert.equal(statSync(join(db[0], 'personal', 'intake-receipts.sqlite')).mode & 0o777, 0o600)
const status = call(0, 'receipt.get', { requestId: req, intakeMatterId: a.id })
assert.equal(status.state, 'completed')
assert.deepEqual(status.result, first)
assert.equal(status.intent.id, a.id)
assert.equal(status.intent.expected[0].version, pre[0].version)
const history = call(0, 'receipt.get', { requestId: 'intake-list', intakeMatterId: a.id })
assert.equal(history.state, 'list')
assert.equal(history.records.length, 1)
assert.equal(history.records[0].requestId, req)
assert.equal(history.records[0].result.saved[0].created, true)
assert.equal(call(0, 'receipt.get', { requestId: 'intake-list', intakeMatterId: b.id }).records.length, 0)
assert.deepEqual(call(0, 'file.import', p), first)
const moved = join(root, '已移走的虚构文件.txt')
renameSync(join(a.path, '00 收件', '材料.txt'), moved)
assert.deepEqual(call(0, 'file.import', p), first)
assert(!existsSync(join(a.path, '00 收件', '材料.txt')))
assert.equal(readFileSync(moved, 'utf8'), '虚构原文')
renameSync(moved, join(a.path, '00 收件', '材料.txt'))
console.log('PASS 已成功请求重放仅返回历史回执，现场文件移走也不新建')
assert.match(call(0, 'file.import', { ...p, id: b.id }, true), /不一致/)
assert.match(call(0, 'receipt.get', { requestId: req, intakeMatterId: b.id }, true), /不存在|无权/)
assert.equal(call(1, 'receipt.get', { requestId: req, intakeMatterId: c.id }).state, 'unknown')
const decoy = join(root, '虚构外部目标.txt')
writeFileSync(decoy, '不可改写')
symlinkSync(decoy, join(db[1], 'personal', 'intake-receipts.sqlite'))
assert.match(call(1, 'receipt.get', { requestId: req, intakeMatterId: c.id }, true), /不安全|无法打开|权限/)
assert.equal(readFileSync(decoy, 'utf8'), '不可改写')
const grant = call(0, 'grant.create', { id: a.id, label: '虚构授权', scope: 'record', hours: 1 }).token
assert.match(call(0, 'receipt.get', { requestId: req, intakeMatterId: a.id }, true, grant), /本人/)
assert(!existsSync(join(b.path, '00 收件', '材料.txt')) && !existsSync(join(c.path, '00 收件', '材料.txt')))
assert.equal(readFileSync(src, 'utf8'), '虚构原文')
console.log('PASS 完成回执、同号重放、跨案跨库和受托拒绝')
const same = call(0, 'file.import', { ...p, requestId: 'intake-' + randomUUID() })
assert.equal(same.saved[0].created, false)
const renamed = join(root, '改名材料.txt')
writeFileSync(renamed, '虚构原文')
const renamedPreview = call(0, 'file.intake', { sources: [renamed] }).items
assert.equal(
  call(0, 'receipt.get', {
    requestId: 'intake-check',
    intakeMatterId: a.id,
    intakeCandidate: renamedPreview[0],
  }).reason,
  'duplicate',
)
assert.match(
  call(
    0,
    'file.import',
    { ...p, sources: [renamed], expected: renamedPreview, requestId: 'intake-' + randomUUID() },
    true,
  ),
  /相同版本/,
)
assert(!existsSync(join(a.path, '00 收件', '改名材料.txt')))
assert.equal(readFileSync(renamed, 'utf8'), '虚构原文')
writeFileSync(src, '虚构异文')
const other = call(0, 'file.intake', { sources: [src] }).items
assert.match(call(0, 'file.import', { ...p, expected: other }, true), /不一致/)
const conflict = call(0, 'file.import', { ...p, expected: other, requestId: 'intake-' + randomUUID() })
assert.equal(conflict.saved.length, 0)
assert.equal(conflict.rejected.length, 1)
assert.equal(readFileSync(join(a.path, '00 收件', '材料.txt'), 'utf8'), '虚构原文')
console.log('PASS 同件去重、同名异文保留原件')
const big = join(root, '中断.txt')
writeFileSync(big, '')
truncateSync(big, 32 * 1024 * 1024)
const snapshot = call(0, 'file.intake', { sources: [big] }).items,
  stoppedId = 'intake-' + randomUUID()
const arg = { id: b.id, revision: b.revision, sources: [big], expected: snapshot, requestId: stoppedId }
const child = spawn(bin, ['file.import', '-'], { env: env(0), stdio: ['pipe', 'pipe', 'pipe'] })
child.stdin.end(JSON.stringify(arg))
let observed = false
const journal = join(db[0], 'personal', 'intake-receipts.sqlite')
for (let k = 0; k < 500; k++) {
  if (existsSync(journal)) {
    const q = spawnSync(
      '/usr/bin/sqlite3',
      [journal, `SELECT count(*) FROM intake_receipts WHERE request_id='${stoppedId}'`],
      { encoding: 'utf8', env: env(0) },
    )
    if (q.status === 0 && q.stdout.trim() === '1') {
      observed = true
      break
    }
  }
  if (child.exitCode !== null) break
  await new Promise((r) => setTimeout(r, 2))
}
assert(observed, '没有观察到持久意图，不能声称中断验证')
child.kill('SIGSTOP')
const target = join(b.path, '00 收件', '中断.txt')
if (existsSync(target)) {
  child.kill('SIGKILL')
  throw Error('中断时目标已出现，不能声称写前中断')
}
child.kill('SIGKILL')
await once(child, 'close')
assert(!existsSync(target))
assert.equal(call(0, 'receipt.get', { requestId: stoppedId, intakeMatterId: b.id }).state, 'pending')
assert.equal(
  call(0, 'receipt.get', { requestId: 'intake-check', intakeMatterId: b.id, intakeCandidate: snapshot[0] })
    .reason,
  'pending',
)
assert.equal(
  call(0, 'receipt.get', { requestId: 'intake-list', intakeMatterId: b.id }).records[0].state,
  'pending',
)
assert.match(call(0, 'file.import', arg, true), /待核/)
const otherId = 'intake-' + randomUUID()
assert.match(call(0, 'file.import', { ...arg, requestId: otherId }, true), /未明收件/)
assert.equal(call(0, 'receipt.get', { requestId: otherId, intakeMatterId: b.id }).state, 'unknown')
assert(!existsSync(target))
console.log('PASS 写前真实终止；重开待核，同号和新号同目标均不重发')
const archived = call(0, 'matter.update', {
  id: a.id,
  revision: a.revision,
  requestId: 'archive-a',
  status: 'archived',
})
assert.equal(archived.status, 'archived')
const beforeArchiveReplay = readFileSync(join(a.path, '00 收件', '材料.txt'))
assert.match(call(0, 'file.import', p, true), /归档/)
assert.deepEqual(readFileSync(join(a.path, '00 收件', '材料.txt')), beforeArchiveReplay)
const archivedReceipt = call(0, 'receipt.get', { requestId: req, intakeMatterId: a.id })
assert.equal(archivedReceipt.state, 'completed')
assert.deepEqual(archivedReceipt.result, first)
console.log('PASS 归档后原号拒绝导入、文件不变，原回执仍可查询')
console.log('fixture', root)
