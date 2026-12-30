import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  unlinkSync,
  chmodSync,
  existsSync,
  rmSync,
  readdirSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runtimeReady, runtimeStatus } from '../desktop/src/features/connections/runtimeStatus.ts'

const cli = process.env.SUITAGENT_CLI
const digest = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')

test(
  'real kernel identity snapshot drives frontend readiness without executing fake',
  { skip: !cli || process.platform === 'win32' },
  (t) => {
    const home = mkdtempSync(join(tmpdir(), 'runtime-identity-'))
    const alternate = mkdtempSync(join(tmpdir(), 'runtime-alternate-'))
    t.after(() => {
      rmSync(home, { recursive: true, force: true })
      rmSync(alternate, { recursive: true, force: true })
    })
    const bin = join(home, '.local', 'bin')
    mkdirSync(bin, { recursive: true, mode: 0o700 })
    const file = join(bin, 'codex'),
      marker = join(home, 'executed')
    const original = '#!/bin/sh\ntouch "$HOME/executed"\n'
    writeFileSync(file, original, { mode: 0o700 })
    const env = {
      HOME: home,
      PATH: bin + ':' + alternate + ':/usr/bin:/bin',
      TMPDIR: home,
      SUITAGENT_HOME: join(home, 'workspace'),
    }
    function call(op, params = {}, status = 0) {
      const r = spawnSync(cli, ['--demo', op, '-'], {
        cwd: '/',
        env,
        input: JSON.stringify(params),
        encoding: 'utf8',
      })
      assert.equal(r.status, status, r.stderr)
      return status === 0 ? JSON.parse(r.stdout).result : r.stderr
    }
    const found = call('connection.discover').items.find((x) => x.id === 'codex')
    assert.equal(found.path, file)
    const profile = call('connection.save', {
      kind: 'harness',
      name: 'Fictional',
      harnessId: 'codex',
      path: file,
      confirm: true,
    })
    const snapshot = () => call('connection.discover', { includeRuntime: true })
    const state = (p) => runtimeStatus(p, false, false, snapshot().runtime)
    assert.equal(state(profile), 'matched')
    const reopened = call('connection.list').profiles.find((entry) => entry.id === profile.id)
    assert.equal(reopened.revision, profile.revision)
    assert.equal(runtimeReady(reopened, false, false, snapshot().runtime), true)
    assert.equal(runtimeReady(profile, false, false, snapshot().runtime), true)
    assert.equal(runtimeReady(profile, false, false, []), false)
    assert.equal(
      runtimeReady({ ...profile, revision: profile.revision + 1 }, false, false, snapshot().runtime),
      false,
    )
    assert.equal('runtime' in call('connection.discover'), false)
    assert.equal(existsSync(marker), false)
    const result = snapshot()
    assert.deepEqual(Object.keys(result.runtime[0]).sort(), ['profileId', 'revision', 'state'])
    assert.equal(JSON.stringify(result.runtime).includes(file), false)
    assert.doesNotMatch(JSON.stringify(result.runtime), /sha256|fingerprint|executed/)
    assert.deepEqual(
      call('connection.discover', { includeRuntime: true, path: '/fictional/outside', fingerprint: 'secret' })
        .runtime,
      result.runtime,
    )
    const findDb = (dir) =>
      readdirSync(dir, { withFileTypes: true }).flatMap((x) =>
        x.isDirectory()
          ? findDb(join(dir, x.name))
          : x.name === 'connections.sqlite'
            ? [join(dir, x.name)]
            : [],
      )
    const db = findDb(join(home, 'workspace'))[0]
    const before = digest(db)
    snapshot()
    assert.equal(digest(db), before)
    unlinkSync(file)
    assert.notEqual(state(profile), 'matched')
    const moved = join(alternate, 'codex')
    writeFileSync(moved, original, { mode: 0o700 })
    assert.equal(state(profile), 'changed')
    unlinkSync(moved)
    writeFileSync(file, original, { mode: 0o700 })
    assert.equal(state(profile), 'matched')
    chmodSync(file, 0o600)
    assert.notEqual(state(profile), 'matched')
    chmodSync(file, 0o700)
    writeFileSync(file, original + '# changed\n')
    assert.equal(state(profile), 'changed')
    const second = call('connection.save', {
      kind: 'harness',
      name: 'Fictional again',
      harnessId: 'codex',
      path: file,
      confirm: true,
    })
    const after = snapshot().runtime
    assert.equal(runtimeReady(profile, false, false, after), false)
    assert.equal(runtimeReady(second, false, false, after), true)
    assert.equal(existsSync(marker), false)
  },
)
