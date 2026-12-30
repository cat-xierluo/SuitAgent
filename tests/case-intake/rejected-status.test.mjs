import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const bin = process.env.CASE_INTAKE_CLI
if (!bin) throw Error('CASE_INTAKE_CLI is required')
const root = mkdtempSync(join(tmpdir(), 'intake-rejected-'))
const home = join(root, 'home')
mkdirSync(home)
const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: root, SUITAGENT_HOME: join(root, 'db') }
function call(op, p, failure = false) {
  const q = spawnSync(bin, [op, '-'], { input: JSON.stringify(p), env, encoding: 'utf8' })
  assert.ifError(q.error)
  if (failure) {
    assert.notEqual(q.status, 0)
    return JSON.parse(q.stderr).error
  }
  assert.equal(q.status, 0, q.stderr)
  return JSON.parse(q.stdout).result
}
const matter = call('matter.create', {
  name: 'Fictional case',
  client: 'Fictional contact',
  kind: '诉讼',
  branchName: '一审',
  requestId: 'create',
})
function source(folder, name, content) {
  const dir = join(root, folder)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, name)
  writeFileSync(path, content)
  return path
}
const target = (name) => join(matter.path, '00 收件', name)
const request = (path) => ({
  id: matter.id,
  revision: matter.revision,
  sources: [path],
  expected: call('file.intake', { sources: [path] }).items,
  requestId: 'intake-' + randomUUID(),
})
const check = (p) =>
  call('receipt.get', {
    intakeMatterId: matter.id,
    requestId: 'intake-check',
    intakeCandidate: p.expected[0],
  })
const status = (p) => call('receipt.get', { intakeMatterId: matter.id, requestId: p.requestId })

const old = source('old', 'a.txt', 'old content')
call('file.import', { id: matter.id, revision: matter.revision, sources: [old] })
const incoming = source('incoming', 'a.txt', 'new content')
const rejected = request(incoming)
const result = call('file.import', rejected)
assert.equal(result.saved.length, 0)
assert.equal(result.rejected.length, 1)
assert.equal(status(rejected).state, 'completed')
assert.equal(readFileSync(target('a.txt'), 'utf8'), 'old content')
renameSync(target('a.txt'), join(root, 'old-reviewed.txt'))
const fresh = request(incoming)
assert.deepEqual(check(fresh), { state: 'check', intakeProtocol: 1, blocked: true, reason: 'rejected' })
assert.match(call('file.import', fresh, true), /拒绝回执/)
assert.equal(status(fresh).state, 'unknown')
assert.deepEqual(call('file.import', rejected), result)
assert.equal(readFileSync(incoming, 'utf8'), 'new content')
assert(!existsSync(target('a.txt')))
console.log('PASS completed rejection is distinct and still blocks fresh and replay writes')

const pendingPath = source('pending', 'b.txt', 'before preview')
const pending = request(pendingPath)
writeFileSync(pendingPath, 'after preview')
assert.match(call('file.import', pending, true), /预览不一致/)
assert.equal(status(pending).state, 'pending')
assert.equal(check(request(pendingPath)).reason, 'pending')
const overlappingBoth = request(source('both', 'b.txt', 'new content'))
assert.equal(check(overlappingBoth).reason, 'pending')
assert.match(call('file.import', overlappingBoth, true), /未明收件/)
assert(!existsSync(target('b.txt')))
console.log('PASS genuinely unknown write takes precedence over matching rejected history')

const unrelated = request(source('other', 'c.txt', 'unrelated content'))
assert.equal(check(unrelated).blocked, false)
const saved = call('file.import', unrelated)
assert.equal(saved.saved[0].created, true)
assert.equal(status(unrelated).state, 'completed')
const duplicate = request(source('duplicate', 'd.txt', 'unrelated content'))
assert.equal(check(duplicate).reason, 'duplicate')
assert.match(call('file.import', duplicate, true), /相同版本/)
assert(!existsSync(target('d.txt')))
console.log('PASS unrelated material can be received and completed duplicate remains distinct')
