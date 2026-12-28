import assert from 'node:assert/strict'
import { spawnSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'

export const cli =
  process.env.SUITAGENT_CLI ||
  resolve('target/debug', process.platform === 'win32' ? 'suitagent.exe' : 'suitagent')
export function client(t, demo = true) {
  const home = mkdtempSync(join(tmpdir(), 'suitagent-cli-'))
  const prefix = demo ? ['--demo'] : []
  function env(token) {
    const e = { ...process.env, SUITAGENT_HOME: home }
    delete e.SUITAGENT_GRANT
    if (token !== undefined) e.SUITAGENT_GRANT = token
    return e
  }
  t.after(() => rmSync(home, { recursive: true, force: true }))
  function req(op, p = {}, token, fail = false) {
    // Unknown operations (including private ledger helpers) can be rejected
    // before the CLI reads stdin. Exercise that boundary without a pipe race.
    const input = JSON.stringify(p)
    const fixture = join(home, '.rejected-input')
    let fd, r
    if (fail) {
      writeFileSync(fixture, input, { flag: 'wx', mode: 0o600 })
      fd = openSync(fixture, 'r')
    }
    try {
      r = spawnSync(cli, [...prefix, op, '-'], {
        env: env(token),
        ...(fd === undefined ? { input } : { stdio: [fd, 'pipe', 'pipe'] }),
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      })
    } finally {
      if (fd !== undefined) {
        closeSync(fd)
        unlinkSync(fixture)
      }
    }
    assert.ifError(r.error)
    if (fail) {
      assert.equal(r.status, 2, op + ' 应被拒绝')
      assert.equal(r.stdout, '')
      const message = JSON.parse(r.stderr).error
      assert.ok(message)
      return message
    }
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout).result
  }
  async function parallel(op, p) {
    return JSON.parse(
      (await promisify(execFile)(cli, [...prefix, op, JSON.stringify(p)], { env: env(), encoding: 'utf8' }))
        .stdout,
    ).result
  }
  return { req, parallel, home }
}
