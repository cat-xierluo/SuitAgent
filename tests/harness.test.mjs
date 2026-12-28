import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  existsSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
const cli = process.env.SUITAGENT_CLI || resolve('target/debug/suitagent')

for (const tool of ['codex', 'claude']) {
  test(tool + ' 固定入口的发现、启用、内容预览和版本变动', { skip: process.platform === 'win32' }, (t) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'suitagent-fixture-cli-')))
    t.after(() => rmSync(home, { force: true, recursive: true }))
    const bin = join(home, '.local', 'bin')
    mkdirSync(bin, { recursive: true, mode: 0o700 })
    const path = join(bin, tool)
    const script = `#!/bin/sh
set -e
test -z "$OPENAI_API_KEY"
test -z "$ANTHROPIC_API_KEY"
test -z "$SUITAGENT_HOME"
test -z "$CODEX_HOME"
printf '%s\\n' "$@" > "$HOME/arguments"
/bin/cat > "$HOME/received"
echo "仅供验收的答复"
`
    writeFileSync(path, script, { mode: 0o700 })
    const run = (op, p = {}, expected = 0) => {
      const r = spawnSync(cli, ['--demo', op, '-'], {
        cwd: home,
        env: {
          PATH: bin + ':/usr/bin:/bin',
          HOME: home,
          SUITAGENT_HOME: join(home, 'trial'),
          OPENAI_API_KEY: 'synthetic',
          ANTHROPIC_API_KEY: 'synthetic',
          CODEX_HOME: join(home, 'tool'),
        },
        encoding: 'utf8',
        input: JSON.stringify(p),
        timeout: 18000,
      })
      assert.equal(r.status, expected, r.stderr)
      return JSON.parse(expected === 0 ? r.stdout : r.stderr).result
    }
    const match = run('connection.discover').items.find((x) => x.id === tool)
    assert.equal(match?.path, path)
    assert.equal(match.canRun, true)
    const params = { kind: 'harness', harnessId: tool, name: tool, path }
    run('connection.save', params, 2)
    let profile = run('connection.save', { ...params, confirm: true })
    assert.equal(existsSync(join(home, 'received')), false)
    profile = run('connection.test', { id: profile.id, revision: profile.revision, confirm: true })
    assert.match(readFileSync(join(home, 'received'), 'utf8'), /仅回复 OK/)
    const m = run('matter.list')[0]
    const prepare = (requestId) => {
      const task = run('agent.assign', {
        id: m.id,
        branchId: m.branches[0].id,
        roleId: 'research',
        prompt: '核对演示材料',
        requestId,
      })
      const args = {
        id: m.id,
        taskId: task.taskId,
        revision: task.revision,
        connectionId: profile.id,
        connectionRevision: profile.revision,
      }
      const preview = run('connection.preview', args)
      assert.equal(preview.destination, path)
      assert.ok(preview.stdin.includes('核对演示材料'))
      return {
        preview,
        input: { ...args, sourceStamp: preview.sourceStamp, approvalId: preview.approvalId, confirm: true },
      }
    }
    const { preview, input } = prepare('cli-fixture-one')
    assert.doesNotMatch(readFileSync(join(home, 'received'), 'utf8'), /核对演示材料/)
    const answer = run('connection.generate', input)
    assert.equal(answer.status, 'review')
    assert.equal(answer.connection.harnessId, tool)
    assert.equal(readFileSync(join(home, 'received'), 'utf8'), preview.stdin)
    const argv = readFileSync(join(home, 'arguments'), 'utf8')
    assert.match(argv, tool === 'codex' ? /--ignore-user-config/ : /--strict-mcp-config/)
    assert.doesNotMatch(argv, /核对演示材料|青禾/)
    const another = prepare('cli-fixture-two')
    writeFileSync(path, script + '\necho new-version\n', { mode: 0o700 })
    run('connection.generate', another.input, 2)
    assert.equal(readFileSync(join(home, 'received'), 'utf8'), preview.stdin)
    assert.equal(run('matter.get', { id: m.id }).revision, m.revision)
  })
}
