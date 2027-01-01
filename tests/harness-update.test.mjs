import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  realpathSync,
  writeFileSync,
  readFileSync,
  existsSync,
  symlinkSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
const cli = process.env.SUITAGENT_CLI || resolve('target/debug/suitagent')

for (const tool of ['codex', 'claude']) {
  test(tool + ' 本机参考检查默认离线且安装来源未验证', { skip: process.platform === 'win32' }, (t) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'suitagent-update-fixture-')))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const bin = join(home, '.local', 'bin')
    const version = tool === 'codex' ? '1.2.3' : '2.3.4'
    const real =
      tool === 'codex'
        ? join(
            home,
            '.codex',
            'packages',
            'standalone',
            'releases',
            version + '-x86_64-unknown-linux-musl',
            'bin',
            'codex',
          )
        : join(home, '.local', 'share', 'claude', 'versions', version)
    mkdirSync(bin, { recursive: true, mode: 0o700 })
    mkdirSync(join(real, '..'), { recursive: true, mode: 0o700 })
    const marker = join(home, 'calls')
    const mode = join(home, 'mode')
    writeFileSync(mode, 'read')
    const script = `#!/bin/sh
test "$#" -eq 1 && test "$1" = --version || exit 2
printf 'version\\n' >> "$HOME/calls"
if [ "$(/bin/cat "$HOME/mode")" = read ]; then printf '%s\\n' '${tool === 'codex' ? 'codex-cli ' + version : version + ' (Claude Code)'}'; else printf 'unknown\\n'; fi
`
    writeFileSync(real, script, { mode: 0o700 })
    symlinkSync(real, join(bin, tool))
    const run = (op, p = {}, code = 0) => {
      const result = spawnSync(cli, ['--demo', op, '-'], {
        cwd: home,
        env: { HOME: home, SUITAGENT_HOME: join(home, 'work'), PATH: bin + ':/usr/bin:/bin' },
        input: JSON.stringify(p),
        encoding: 'utf8',
        timeout: 12000,
      })
      assert.ifError(result.error)
      assert.equal(result.status, code, result.stderr)
      return JSON.parse(code ? result.stderr : result.stdout).result
    }
    const discovered = run('connection.discover').items.find((x) => x.id === tool)
    assert.equal(discovered?.path, real)
    assert(discovered.canRun)
    const profile = run('connection.save', {
      kind: 'harness',
      name: '虚构本机助理',
      harnessId: tool,
      path: real,
      confirm: true,
    })
    const input = { id: profile.id, revision: profile.revision, confirm: true }
    run('connection.update.inspect', { id: profile.id, revision: profile.revision }, 2)
    run('connection.update.inspect', { ...input, url: 'https://fixture.invalid' }, 2)
    run('connection.update.inspect', { ...input, checkLatest: 'true' }, 2)
    assert(!existsSync(marker))
    const result = run('connection.update.inspect', input)
    assert.equal(result.state, 'notRequested')
    assert.equal(result.current, version)
    assert.equal(result.referenceChannel, null)
    assert.equal(result.referenceSource, null)
    assert.equal(result.officialReferenceVersion, null)
    assert.equal(result.sourceHint, tool === 'codex' ? 'codexStandaloneLayout' : 'claudeNativeLayout')
    assert.equal(result.sourceVerified, false)
    assert.equal(result.managedUpdate, false)
    assert.equal(result.revision, profile.revision)
    assert(Number.isFinite(Date.parse(result.checkedAt)))
    assert.equal(readFileSync(marker, 'utf8'), 'version\n')
    // A requested upstream reference with no valid local observation does not
    // make a network request; the local unknown is reported instead.
    writeFileSync(mode, 'unknown')
    const unknown = run('connection.update.inspect', { ...input, checkLatest: true })
    assert.equal(unknown.state, 'unknown')
    assert.equal(unknown.current, null)
    assert.equal(unknown.officialReferenceVersion, null)
    assert.equal(unknown.managedUpdate, false)
    assert.equal(readFileSync(marker, 'utf8'), 'version\nversion\n')
    assert.deepEqual(
      run('connection.list').profiles.find((p) => p.id === profile.id),
      profile,
    )
    writeFileSync(real, script + '# fixture replacement\n', { mode: 0o700 })
    const changed = run('connection.update.inspect', { ...input, checkLatest: true })
    assert.equal(changed.state, 'changed')
    assert.equal(changed.officialReferenceVersion, null)
    assert.equal(readFileSync(marker, 'utf8'), 'version\nversion\n')
  })
}
