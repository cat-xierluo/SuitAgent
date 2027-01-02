import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const root = mkdtempSync(join(tmpdir(), 'case-intake-kana-repro-')),
  home = join(root, 'home')
mkdirSync(home)
const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: root, SUITAGENT_HOME: join(root, 'db') }
const bin = process.env.CASE_INTAKE_CLI
if (!bin) throw Error('CASE_INTAKE_CLI required')
function call(op, p, fail = false) {
  const q = spawnSync(bin, [op, '-'], { input: JSON.stringify(p), encoding: 'utf8', env })
  if (fail) {
    assert.notEqual(q.status, 0)
    return JSON.parse(q.stderr)
  }
  assert.equal(q.status, 0, q.stderr)
  return JSON.parse(q.stdout).result
}
const a = call('matter.create', {
  name: '虚构案',
  client: '虚构',
  kind: '诉讼',
  branchName: '一审',
  requestId: 'a',
})
const first = join(root, 'かな.txt'),
  second = join(root, 'さし.txt')
writeFileSync(first, '甲')
writeFileSync(second, '乙')
const original = call('file.intake', { sources: [first] }).items[0]
writeFileSync(first, '已更换')
const result = call(
  'file.import',
  {
    id: a.id,
    revision: a.revision,
    sources: [first],
    expected: [original],
    requestId: 'intake-1b0b5735-a980-4a12-96f3-8a189ae3c000',
  },
  true,
)
assert.match(result.error, /预览不一致/)
const other = call('file.intake', { sources: [second] }).items[0]
const check = call('receipt.get', { intakeMatterId: a.id, requestId: 'intake-check', intakeCandidate: other })
assert.equal(check.blocked, false)
assert.equal(
  call('receipt.get', {
    intakeMatterId: a.id,
    requestId: 'intake-check',
    intakeCandidate: { ...other, name: original.name },
  }).blocked,
  true,
)
const voiced = join(root, 'が.txt'),
  alternate = join(root, 'alternate.txt')
writeFileSync(voiced, '丙')
writeFileSync(alternate, '丁')
const voicedOld = call('file.intake', { sources: [voiced] }).items[0]
writeFileSync(voiced, '更换')
call(
  'file.import',
  {
    id: a.id,
    revision: a.revision,
    sources: [voiced],
    expected: [voicedOld],
    requestId: 'intake-1b0b5735-a980-4a12-96f3-8a189ae3c001',
  },
  true,
)
const alternateItem = call('file.intake', { sources: [alternate] }).items[0]
assert.equal(
  call('receipt.get', {
    intakeMatterId: a.id,
    requestId: 'intake-check',
    intakeCandidate: { ...alternateItem, name: 'か\u3099.txt' },
  }).blocked,
  true,
)
console.log('PASS unrelated kana allowed; same target and canonical kana variants blocked', root)
