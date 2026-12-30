import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn, spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  realpathSync,
  writeFileSync,
  readFileSync,
  existsSync,
  chmodSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const cli = process.env.SUITAGENT_CLI || resolve('target/debug/suitagent')

for (const tool of ['codex', 'claude']) {
  test(
    tool + ' 版本读取独立于试答、明确确认并限定已启用程序',
    { skip: process.platform === 'win32' },
    async (t) => {
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'suitagent-version-fixture-')))
      t.after(() => rmSync(home, { recursive: true, force: true }))
      const bin = join(home, '.local', 'bin')
      mkdirSync(bin, { recursive: true, mode: 0o700 })
      const path = join(bin, tool)
      const mode = join(home, 'fixture-mode')
      const marker = join(home, 'fixture-call')
      const expected = tool === 'codex' ? 'codex-cli 1.2.3-beta.1' : '2.3.4 (Claude Code)'
      const script = `#!/bin/sh
test "$#" -eq 1 && test "$1" = --version || exit 2
printf 'version\\n' >> "$HOME/fixture-call"
case "$(/bin/cat "$HOME/fixture-mode")" in
  normal) printf '%s\\n' '${expected}';;
  malformed) printf 'not a version\\n';;
  delayed) /bin/sleep 1; printf '%s\\n' '${expected}';;
  failure) exit 2;;
  slow) /bin/sleep 6; printf 'unexpected continuation\\n' >> "$HOME/fixture-call";;
  long) i=0; while [ "$i" -lt 200 ]; do printf 'ordinary diagnostic line of output\\n'; i=$((i+1)); done;;
esac
`
      writeFileSync(path, script, { mode: 0o700 })
      const fixtureEnv = {
        HOME: home,
        PATH: bin + ':/usr/bin:/bin',
        SUITAGENT_HOME: join(home, 'trial'),
      }
      const run = (op, p = {}, expectedCode = 0, grant) => {
        const result = spawnSync(cli, ['--demo', op, '-'], {
          cwd: home,
          env: {
            ...fixtureEnv,
            ...(grant === undefined ? {} : { SUITAGENT_GRANT: grant }),
          },
          encoding: 'utf8',
          input: JSON.stringify(p),
          timeout: 12000,
        })
        assert.ifError(result.error)
        assert.equal(result.status, expectedCode, result.stderr)
        return JSON.parse(expectedCode === 0 ? result.stdout : result.stderr).result
      }
      const detected = run('connection.discover').items.find((item) => item.id === tool)
      assert.equal(detected?.path, path)
      assert.equal(detected.canRun, true)
      assert(!existsSync(marker))
      const profile = run('connection.save', {
        kind: 'harness',
        name: '虚构本机助理',
        harnessId: tool,
        path,
        confirm: true,
      })
      const input = { id: profile.id, revision: profile.revision, confirm: true }
      assert(!existsSync(marker))
      writeFileSync(mode, 'normal')
      run('connection.version', { id: profile.id, revision: profile.revision }, 2)
      run('connection.version', { ...input, path }, 2)
      const m = run('matter.list')[0]
      const { token } = run('grant.create', { id: m.id, label: '虚构只读助理', scope: 'record', hours: 1 })
      run('connection.version', input, 2, token)
      assert(!existsSync(marker))
      const result = run('connection.version', input)
      assert.equal(result.state, 'read')
      assert.equal(result.version, tool === 'codex' ? '1.2.3-beta.1' : '2.3.4')
      assert.equal(result.profileId, profile.id)
      assert.equal(result.revision, profile.revision)
      assert.equal(result.harnessId, tool)
      assert(Number.isFinite(Date.parse(result.checkedAt)))
      assert.equal(readFileSync(marker, 'utf8'), 'version\n')
      for (const fixture of ['malformed', 'failure', 'long', ...(tool === 'codex' ? ['slow'] : [])]) {
        writeFileSync(mode, fixture)
        const start = Date.now()
        const unknown = run('connection.version', input)
        assert.equal(unknown.state, 'unknown', fixture)
        assert.equal(unknown.version, null, fixture)
        assert(Date.now() - start < 6000, fixture)
      }
      assert(!readFileSync(marker, 'utf8').includes('unexpected continuation'))
      assert.deepEqual(
        run('connection.list').profiles.find((p) => p.id === profile.id),
        profile,
      )
      // Ordinary installation/profile changes that occur during a read must
      // invalidate the in-flight observation, not display the old version.
      async function inFlight(change) {
        writeFileSync(mode, 'delayed')
        const before = readFileSync(marker, 'utf8')
        const child = spawn(cli, ['--demo', 'connection.version', '-'], {
          cwd: home,
          env: fixtureEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
          timeout: 12000,
        })
        const stdout = [],
          stderr = []
        child.stdout.on('data', (data) => stdout.push(data))
        child.stderr.on('data', (data) => stderr.push(data))
        const closed = new Promise((ok, fail) => {
          child.once('error', fail)
          child.once('close', (code) =>
            ok({ code, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }),
          )
        })
        child.stdin.end(JSON.stringify(input))
        const deadline = Date.now() + 750
        try {
          while (readFileSync(marker, 'utf8') === before && Date.now() < deadline) await delay(10)
          assert.notEqual(readFileSync(marker, 'utf8'), before, 'fixture process began')
          change()
          return await closed
        } finally {
          if (child.exitCode === null && child.signalCode === null) child.kill()
          await closed
        }
      }
      if (tool === 'codex') {
        const replaced = await inFlight(() =>
          writeFileSync(path, script + '# newer install\n', { mode: 0o700 }),
        )
        assert.equal(replaced.code, 0, replaced.stderr)
        assert.equal(JSON.parse(replaced.stdout).result.state, 'changed')
        assert.equal(JSON.parse(replaced.stdout).result.version, null)
        // Restore only fixture bytes: the saved identity is now valid again.
        writeFileSync(path, script, { mode: 0o700 })
        writeFileSync(mode, 'normal')
        assert.equal(run('connection.version', input).state, 'read')
      }
      const calls = readFileSync(marker, 'utf8')
      writeFileSync(path, script + '# newer install\n', { mode: 0o700 })
      assert.equal(run('connection.version', input).state, 'changed')
      assert.equal(readFileSync(marker, 'utf8'), calls)
      chmodSync(path, 0o600)
      const observed = run('connection.discover').items.find((item) => item.id === tool)
      const state = observed?.path === path ? 'unavailable' : observed ? 'changed' : 'missing'
      assert.equal(run('connection.version', input).state, state)
      rmSync(path)
      const stillDetected = run('connection.discover').items.find((item) => item.id === tool)
      assert.equal(
        run('connection.version', input).state,
        stillDetected ? (stillDetected.canRun ? 'changed' : 'unavailable') : 'missing',
      )
      assert.equal(readFileSync(marker, 'utf8'), calls)
      if (tool === 'codex') {
        writeFileSync(path, script, { mode: 0o700 })
        const revised = await inFlight(() =>
          run('connection.select', { id: profile.id, revision: profile.revision, model: 'fictional-model' }),
        )
        assert.equal(revised.code, 2)
        assert.equal(revised.stdout, '')
        assert(JSON.parse(revised.stderr).error)
      } else {
        run('connection.select', { id: profile.id, revision: profile.revision, model: 'fictional-model' })
      }
      run('connection.version', input, 2)
    },
  )
}
