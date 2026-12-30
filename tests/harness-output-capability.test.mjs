import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, renameSync, rmSync, realpathSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const cli = process.env.SUITAGENT_CLI || resolve('target/debug/suitagent')

function fixture(t, executable, announced) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'suitagent-fixture-output-capability-')))
  t.after(() => rmSync(home, { force: true, recursive: true }))
  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true, mode: 0o700 })
  // Discovery can inspect these ordinary fictional files, but this test should never launch them.
  const script = '#!/bin/sh\necho unexpected > "$HOME/executed"\n'
  for (const name of ['codex', 'claude', 'dsh']) writeFileSync(join(bin, name), script, { mode: 0o700 })
  const run = (op, input = {}, status = 0) => {
    const result = spawnSync(executable, ['--demo', op, '-'], {
      cwd: home,
      env: { PATH: bin + ':/usr/bin:/bin', HOME: home, SUITAGENT_HOME: join(home, 'trial') },
      input: JSON.stringify(input),
      encoding: 'utf8',
      timeout: 18000,
    })
    assert.equal(result.status, status, result.stderr)
    return JSON.parse(status === 0 ? result.stdout : result.stderr).result
  }
  const expected = { codex: 'codex-jsonl', claude: 'claude-json' }
  const profileByTool = new Map()
  for (const [harnessId, protocol] of Object.entries(expected)) {
    const profile = run('connection.save', {
      kind: 'harness',
      harnessId,
      name: 'fixture-' + harnessId,
      path: join(bin, harnessId),
      confirm: true,
      // A caller-supplied response field cannot advertise unsupported options.
      outputProtocols: ['arbitrary'],
    })
    if (announced) assert.deepEqual(profile.outputProtocols, [protocol])
    else assert.equal(profile.outputProtocols, undefined)
    profileByTool.set(harnessId, profile)
  }
  const api = run('connection.save', {
    kind: 'api',
    name: 'fixture-api',
    protocol: 'chat',
    baseUrl: 'http://127.0.0.1:3425/v1',
    model: 'fixture-model',
    keyMode: 'none',
  })
  assert.equal(api.outputProtocols, undefined)
  assert.equal(run('connection.discover').items.find((item) => item.id === 'dsh').canRun, false)
  run(
    'connection.save',
    { kind: 'harness', harnessId: 'dsh', name: 'fixture-dsh', path: join(bin, 'dsh'), confirm: true },
    2,
  )
  const listed = run('connection.list').profiles
  for (const [id, profile] of profileByTool) {
    const row = listed.find((item) => item.id === profile.id)
    assert.equal(row.revision, profile.revision)
    assert.deepEqual(row.outputProtocols, announced ? [expected[id]] : undefined)
  }
  assert.equal(listed.find((row) => row.id === api.id).outputProtocols, undefined)
  if (announced) {
    const codex = profileByTool.get('codex')
    const state = () =>
      run('connection.discover', { includeRuntime: true }).runtime.find((v) => v.profileId === codex.id)
    assert.equal(state().state, 'matched')
    // Change a normal synthetic program after enablement. Adapter support is
    // still advertised, while the independent runtime status refuses readiness.
    const changed = join(bin, 'changed')
    writeFileSync(changed, script + '# changed\n', { mode: 0o700 })
    renameSync(changed, join(bin, 'codex'))
    assert.equal(state().state, 'changed')
    const row = run('connection.list').profiles.find((item) => item.id === codex.id)
    assert.deepEqual(row.outputProtocols, ['codex-jsonl'])
    assert.equal(row.revision, codex.revision)
    run(
      'connection.test',
      { id: codex.id, revision: codex.revision, confirm: true, outputProtocol: 'codex-jsonl' },
      2,
    )
  }
  assert.equal(existsSync(join(home, 'executed')), false)
}

test(
  '适配器能力由当前内核声明，与程序版本、实时身份和模型可用性独立',
  { skip: process.platform === 'win32' },
  (t) => fixture(t, cli, true),
)
test(
  '旧内核没有能力字段，不能推断已实现可选输出',
  {
    skip: process.platform === 'win32' || !process.env.SUITAGENT_LEGACY_CLI,
  },
  (t) => fixture(t, process.env.SUITAGENT_LEGACY_CLI, false),
)
