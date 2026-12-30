import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn, spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  existsSync,
  renameSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

const cli = process.env.SUITAGENT_CLI || resolve('target/debug/suitagent')
const protocol = { outputProtocol: 'claude-json' }
const valid = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  num_turns: 1,
  result: '完整合成答复\n另起一行',
  stop_reason: 'end_turn',
  terminal_reason: 'completed',
  result_index: 0,
  queued_turn_count: 0,
  usage: { synthetic: '不应保存的合成内部记录' },
}
const envelope = (fields = {}) => JSON.stringify({ ...valid, ...fields }) + '\n'

test(
  '显式 Claude JSON 试答和逐次审批，默认文本不变，失败不落地或重新启动',
  {
    skip: process.platform === 'win32',
  },
  async (t) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'suitagent-fixture-claude-json-')))
    t.after(() => rmSync(home, { force: true, recursive: true }))
    const bin = join(home, '.local', 'bin')
    mkdirSync(bin, { recursive: true, mode: 0o700 })
    const path = join(bin, 'claude')
    const events = join(home, 'fixture-events')
    const calls = join(home, 'calls')
    const argvFile = join(home, 'args')
    const script = `#!/bin/sh
set -e
echo called >> "$HOME/calls"
printf '%s\\n' "$@" > "$HOME/args"
/bin/cat > "$HOME/input"
if [ -f "$HOME/pause" ]; then
    echo ready > "$HOME/ready"
    n=0
    while [ ! -f "$HOME/release" ] && [ "$n" -lt 100 ]; do
        /bin/sleep 0.05
        n=$((n+1))
    done
fi
case " $* " in
  *" --output-format json "*) /bin/cat "$HOME/fixture-events"
     if [ -f "$HOME/exit-error" ]; then exit 1; fi ;;

  *) echo '传统文本答复' ;;
esac
`
    writeFileSync(path, script, { mode: 0o700 })
    writeFileSync(join(bin, 'codex'), script, { mode: 0o700 })
    writeFileSync(events, envelope())
    const count = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0)
    const run = (op, p = {}, status = 0) => {
      const r = spawnSync(cli, ['--demo', op, '-'], {
        cwd: home,
        env: { PATH: bin + ':/usr/bin:/bin', HOME: home, SUITAGENT_HOME: join(home, 'trial') },
        input: JSON.stringify(p),
        encoding: 'utf8',
        timeout: 18000,
      })
      assert.equal(r.status, status, r.stderr)
      assert.doesNotMatch(r.stderr, /不应保存的合成内部记录|合成失败详情/)
      return JSON.parse(status === 0 ? r.stdout : r.stderr).result
    }
    let profile = run('connection.save', {
      kind: 'harness',
      harnessId: 'claude',
      name: 'Claude',
      path,
      confirm: true,
    })
    const codex = run('connection.save', {
      kind: 'harness',
      harnessId: 'codex',
      name: 'Codex',
      path: join(bin, 'codex'),
      confirm: true,
    })
    const api = run('connection.save', {
      kind: 'api',
      name: 'Synthetic API',
      protocol: 'chat',
      baseUrl: 'http://127.0.0.1:3425/v1',
      keyMode: 'none',
      model: 'fixture-model',
    })
    const testArgs = () => ({ id: profile.id, revision: profile.revision, confirm: true })
    run('connection.test', { ...testArgs(), ...protocol, confirm: false }, 2)
    run('connection.test', { ...testArgs(), outputProtocol: null }, 2)
    run('connection.test', { id: codex.id, revision: codex.revision, confirm: true, ...protocol }, 2)
    run('connection.test', { id: api.id, revision: api.revision, confirm: true, ...protocol }, 2)
    assert.equal(count(), 0)
    writeFileSync(events, envelope({ is_error: true, result: '合成失败详情' }))
    const failedTrial = run('connection.test', { ...testArgs(), ...protocol, classifyTestFailure: true })
    assert.equal(failedTrial.testFailure.stage, 'execution')
    assert.equal(run('connection.list').profiles.find((v) => v.id === profile.id).revision, profile.revision)
    writeFileSync(events, envelope())
    profile = run('connection.test', testArgs())
    assert.equal(profile.status, 'verified')
    assert.doesNotMatch(readFileSync(argvFile, 'utf8'), /--output-format\njson\n/)
    profile = run('connection.test', { ...testArgs(), ...protocol })
    assert.equal(profile.status, 'verified')
    assert.equal(count(), 3)
    const argv = readFileSync(argvFile, 'utf8')
    assert.match(argv, /--output-format\njson\n/)
    assert.match(argv, /--tools\n\n/)
    assert.match(argv, /--strict-mcp-config\n/)
    assert.match(argv, /--safe-mode\n/)
    assert.match(argv, /--permission-prompts\nnone\n/)
    assert.match(argv, /--no-session-persistence\n/)
    const m = run('matter.list')[0]
    const args = (name) => {
      const task = run('agent.assign', {
        id: m.id,
        branchId: m.branches[0].id,
        roleId: 'research',
        prompt: '合成任务',
        requestId: name,
      })
      return {
        id: m.id,
        taskId: task.taskId,
        revision: task.revision,
        connectionId: profile.id,
        connectionRevision: profile.revision,
      }
    }
    const preview = (a, mode = {}) => {
      const p = run('connection.preview', { ...a, ...mode })
      return { ...a, ...mode, sourceStamp: p.sourceStamp, approvalId: p.approvalId, confirm: true }
    }
    const noCall = (fn) => {
      const before = count()
      fn()
      assert.equal(count(), before)
    }
    for (const unsupported of [api, codex]) {
      const other = args('unsupported-' + unsupported.kind)
      noCall(() =>
        run(
          'connection.preview',
          { ...other, connectionId: unsupported.id, connectionRevision: unsupported.revision, ...protocol },
          2,
        ),
      )
    }
    const a = args('old-text')
    const p = preview(a)
    noCall(() => run('connection.generate', { ...p, ...protocol }, 2))
    const old = run('connection.generate', p)
    assert.equal(old.output, '传统文本答复\n')
    assert.equal(old.connection.outputProtocol, undefined)
    assert.doesNotMatch(readFileSync(argvFile, 'utf8'), /--output-format\njson\n/)

    const b = args('claude-json')
    const shown = run('connection.preview', { ...b, ...protocol })
    assert.equal(shown.outputProtocol, 'claude-json')
    const confirmed = {
      ...b,
      ...protocol,
      sourceStamp: shown.sourceStamp,
      approvalId: shown.approvalId,
      confirm: true,
    }
    const { outputProtocol: omitted, ...withoutProtocol } = confirmed
    assert.equal(omitted, 'claude-json')
    noCall(() => run('connection.generate', withoutProtocol, 2))
    noCall(() => run('connection.generate', { ...confirmed, outputProtocol: 'unknown' }, 2))
    noCall(() => run('connection.generate', { ...confirmed, outputProtocol: 'codex-jsonl' }, 2))
    noCall(() => run('connection.generate', { ...confirmed, confirm: false }, 2))
    const answer = run('connection.generate', confirmed)
    assert.equal(answer.status, 'review')
    assert.equal(answer.output, valid.result)
    assert.equal(answer.connection.outputProtocol, 'claude-json')
    assert.equal(readFileSync(join(home, 'input'), 'utf8'), shown.stdin)
    noCall(() => run('connection.generate', confirmed, 2))

    const cancelled = preview(args('dismissed'), protocol)
    run('connection.dismiss', { approvalId: cancelled.approvalId })
    noCall(() => run('connection.generate', cancelled, 2))
    const validJson = envelope()
    for (const [label, raw] of [
      ['error-flag', envelope({ is_error: true, result: '合成失败详情' })],
      ['error-subtype', envelope({ subtype: 'error_during_execution', result: '合成失败详情' })],
      ['http-error', envelope({ api_error_status: 401, result: '合成失败详情' })],
      ['blocked', envelope({ num_turns: 0, terminal_reason: null })],
      ['unknown-subtype', envelope({ subtype: 'unknown' })],
      ['wrong-type', envelope({ type: 'assistant' })],
      ['no-terminal', '{}'],
      ['max-tokens', envelope({ stop_reason: 'max_tokens' })],
      ['not-complete', envelope({ terminal_reason: 'aborted_streaming' })],
      ['queued', envelope({ queued_turn_count: 1 })],
      ['second-result', envelope({ result_index: 1 })],
      ['earlier', envelope({ earlier_results: ['此前答复'] })],
      ['malformed', validJson.slice(0, -3)],
      ['multiple', validJson + validJson],
      ['duplicate-field', validJson.replace('"is_error":false', '"is_error":true,"is_error":false')],
      ['empty', envelope({ result: ' ' })],
      ['no-result', envelope({ result: undefined })],
      ['output-cap', 'x'.repeat(2 * 1024 * 1024 + 1)],
      ['nonzero-exit', validJson],
    ]) {
      writeFileSync(events, raw)
      if (label === 'nonzero-exit') writeFileSync(join(home, 'exit-error'), '')
      const bad = preview(args(label), protocol)
      const before = count()
      run('connection.generate', bad, 2)
      if (label === 'nonzero-exit') rmSync(join(home, 'exit-error'))
      assert.equal(count(), before + 1)
      noCall(() => run('connection.generate', bad, 2))
      const queued = run('agent.list', { id: m.id }).tasks.find((task) => task.taskId === bad.taskId)
      assert.equal(queued.status, 'queued')
      assert.ok(!queued.output)
    }
    writeFileSync(events, envelope())
    const changed = preview(args('changed-revision'), protocol)
    profile = run('connection.select', {
      id: profile.id,
      revision: profile.revision,
      model: 'synthetic-model',
    })
    noCall(() => run('connection.generate', changed, 2))
    const replaced = preview(args('changed-file'), protocol)
    const inflight = preview(args('changed-while-running'), protocol)
    writeFileSync(join(home, 'pause'), '')
    const before = count()
    const child = spawn(cli, ['--demo', 'connection.generate', '-'], {
      cwd: home,
      env: { PATH: bin + ':/usr/bin:/bin', HOME: home, SUITAGENT_HOME: join(home, 'trial') },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = '',
      stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    const done = new Promise((res, rej) => {
      child.once('error', rej)
      child.once('close', res)
    })
    child.stdin.end(JSON.stringify(inflight))
    try {
      const readyDeadline = Date.now() + 4000
      while (!existsSync(join(home, 'ready')) && Date.now() < readyDeadline) await delay(20)
      assert.ok(existsSync(join(home, 'ready')), 'synthetic child received the approved input')
      const next = join(bin, 'new-claude')
      writeFileSync(next, script + '\n# changed\n', { mode: 0o700 })
      renameSync(next, path)
    } finally {
      writeFileSync(join(home, 'release'), '')
    }
    assert.equal(await done, 2, stdout + stderr)
    assert.match(stderr, /工具路径或内容已变化/)
    assert.equal(count(), before + 1)
    assert.equal(
      run('agent.list', { id: m.id }).tasks.find((task) => task.taskId === inflight.taskId).status,
      'queued',
    )
    noCall(() => run('connection.generate', replaced, 2))
  },
)
