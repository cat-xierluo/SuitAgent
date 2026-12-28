// Run only against a fresh fixture workspace. Simulate a different historical device number.
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, realpathSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { Script } from 'node:vm'
import assert from 'node:assert/strict'

new Script(readFileSync(new URL('./native-reconnect.js', import.meta.url), 'utf8'))
if (process.platform !== 'darwin') {
  console.log('跳过仅适用 macOS 本机 APFS 的原位置重连演练')
  process.exit(0)
}

const cli = process.env.SUITAGENT_CLI || resolve('target/debug/suitagent')
const desktop = process.env.SUITAGENT_TEST_DESKTOP || resolve('target/debug/suitagent-desktop')
for (const evidence of ['known', 'legacy']) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'suitagent-reconnect-')))
  const env = { ...process.env, SUITAGENT_HOME: home }
  delete env.SUITAGENT_GRANT
  writeFileSync(join(home, '.fixture-only'), 'SuitAgent/test\n')
  function req(op, params) {
    const run = spawnSync(cli, [op, '-'], {
      env,
      input: JSON.stringify(params),
      encoding: 'utf8',
      timeout: 30000,
    })
    assert.ifError(run.error)
    assert.equal(run.status, 0, run.stderr)
    return JSON.parse(run.stdout).result
  }
  try {
    const m = req('matter.create', {
      name: '重连演练',
      client: '虚构甲',
      kind: '非诉',
      branchName: '咨询',
      requestId: 'demo-reconnect',
    })
    assert.ok(realpathSync(m.path).startsWith(join(home, 'personal') + sep))
    const path = join(m.path, '案卷台账.json')
    const ledger = readFileSync(path)
    const file = join(m.path, '核对材料.txt')
    writeFileSync(file, '仅供测试')
    const dbPath = join(home, 'personal', 'ledger.sqlite')
    assert.equal(realpathSync(dbPath), dbPath)
    const db = new DatabaseSync(dbPath)
    const read = 'SELECT identity FROM directory_identity WHERE matter_id = ?'
    const readProof = 'SELECT identity FROM directory_stable_identity WHERE matter_id = ?'
    const identity = db.prepare(read).get(m.id).identity
    const proof = db.prepare(readProof).get(m.id)
    if (!proof) {
      db.close()
      console.log('测试目录无可用 APFS 身份，跳过原位置重连演练')
      rmSync(home, { recursive: true })
      break
    }
    const [, dev, ino] = identity.split(':')
    assert.match(identity, /^unix:\d+:\d+$/)
    if (evidence === 'legacy') {
      assert.equal(db.prepare('DELETE FROM directory_stable_identity WHERE matter_id=?').run(m.id).changes, 1)
    }
    assert.equal(
      db
        .prepare('UPDATE directory_identity SET identity=? WHERE matter_id=?')
        .run(['unix', Number(dev) + 1000, ino].join(':'), m.id).changes,
      1,
    )
    db.close()
    writeFileSync(join(home, '.fixture-reconnect'), m.path)
    const session = spawnSync(desktop, ['--demo'], { env, encoding: 'utf8', timeout: 95000 })
    assert.ifError(session.error)
    const report = JSON.parse(readFileSync(join(home, 'native-result.json'), 'utf8'))
    assert.equal(report.ok, true, JSON.stringify(report))
    assert.equal(session.status, 0, session.stderr)
    assert.equal(report.identityStatus, evidence === 'legacy' ? 'legacy' : 'unknown')
    assert.ok(report.checks.length >= 10)
    const after = req('matter.get', { id: m.id })
    assert.equal(after.writable, true)
    assert.equal(after.id, m.id)
    assert.equal(after.path, m.path)
    assert.equal(after.revision, m.revision)
    const verify = new DatabaseSync(dbPath, { readOnly: true })
    assert.equal(verify.prepare(read).get(m.id).identity, identity)
    assert.deepEqual(verify.prepare(readProof).get(m.id), proof)
    const receipts = verify
      .prepare("SELECT request_id,revision FROM receipts WHERE op='matter.rebind' AND matter_id=?")
      .all(m.id)
    assert.equal(receipts.length, 1)
    assert.equal(receipts[0].revision, m.revision)
    verify.close()
    assert.equal(req('receipt.get', { requestId: receipts[0].request_id }).id, m.id)
    assert.deepEqual(readFileSync(path), ledger)
    assert.equal(readFileSync(file, 'utf8'), '仅供测试')
    console.log(
      'APFS',
      evidence,
      report.checks.length,
      JSON.stringify(report.checks),
      'CLI 重开核实身份、台账和材料',
    )
    rmSync(home, { recursive: true })
  } catch (e) {
    console.error('保留失败样例', home)
    throw e
  }
}
