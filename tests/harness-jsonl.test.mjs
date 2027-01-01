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
const protocol = { outputProtocol: 'codex-jsonl' }
const begin = [{ type: 'thread.started', thread_id: 'fixture' }, { type: 'turn.started' }]
const item = (type, text, id) => ({ type: 'item.completed', item: { type, id, text } })
const last = item('agent_message', '完整合成答复\n另起一行', 'last')
const end = { type: 'turn.completed', usage: { input_tokens: 12, output_tokens: 3 } }
const valid = [
  ...begin,
  item('agent_message', '不是最终答复', 'first'),
  item('reasoning', '不应保存的合成内部记录', 'reason'),
  last,
  end,
]
const jsonl = (events) => events.map((value) => JSON.stringify(value)).join('\n') + '\n'

test(
  '显式 JSONL 试答和逐次审批，默认文本不变，失败不落地或重新启动',
  {
    skip: process.platform === 'win32',
  },
  async (t) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'suitagent-fixture-jsonl-')))
    t.after(() => rmSync(home, { force: true, recursive: true }))
    const bin = join(home, '.local', 'bin')
    mkdirSync(bin, { recursive: true, mode: 0o700 })
    const path = join(bin, 'codex')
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
  *" --json "*) /bin/cat "$HOME/fixture-events" ;;
  *) echo '传统文本答复' ;;
esac
`
    writeFileSync(path, script, { mode: 0o700 })
    writeFileSync(join(bin, 'claude'), script, { mode: 0o700 })
    writeFileSync(events, jsonl(valid))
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
      harnessId: 'codex',
      name: 'Codex',
      path,
      confirm: true,
    })
    const claude = run('connection.save', {
      kind: 'harness',
      harnessId: 'claude',
      name: 'Claude',
      path: join(bin, 'claude'),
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
    run('connection.test', { id: claude.id, revision: claude.revision, confirm: true, ...protocol }, 2)
    run('connection.test', { id: api.id, revision: api.revision, confirm: true, ...protocol }, 2)
    assert.equal(count(), 0)
    writeFileSync(events, jsonl([...begin, last]))
    const failedTrial = run('connection.test', { ...testArgs(), ...protocol, classifyTestFailure: true })
    assert.equal(failedTrial.testFailure.stage, 'execution')
    assert.equal(run('connection.list').profiles.find((v) => v.id === profile.id).revision, profile.revision)
    writeFileSync(
      events,
      jsonl(begin) +
        '{"type":"item.completed","item":{"type":"agent_message","id":"fixture","text":"first","text":"second"}}\n' +
        jsonl([end]),
    )
    const malformedTrial = run('connection.test', { ...testArgs(), ...protocol, classifyTestFailure: true })
    assert.equal(malformedTrial.testFailure.stage, 'execution')
    assert.equal(run('connection.list').profiles.find((v) => v.id === profile.id).revision, profile.revision)
    writeFileSync(events, jsonl(valid))
    profile = run('connection.test', testArgs())
    assert.equal(profile.status, 'verified')
    assert.doesNotMatch(readFileSync(argvFile, 'utf8'), /--json/)
    profile = run('connection.test', { ...testArgs(), ...protocol })
    assert.equal(profile.status, 'verified')
    assert.equal(count(), 4)
    const argv = readFileSync(argvFile, 'utf8')
    assert.match(argv, /--json\n/)
    assert.match(argv, /--sandbox\nread-only\n/)
    assert.match(argv, /--ignore-user-config\n/)
    assert.match(argv, /--disable\nshell_tool\n/)
    assert.match(argv, /--no-subagents\n/)
    assert.match(argv, /-\n$/)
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
    for (const unsupported of [api, claude]) {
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
    assert.doesNotMatch(readFileSync(argvFile, 'utf8'), /--json/)

    const b = args('jsonl')
    const shown = run('connection.preview', { ...b, ...protocol })
    assert.equal(shown.outputProtocol, 'codex-jsonl')
    const confirmed = {
      ...b,
      ...protocol,
      sourceStamp: shown.sourceStamp,
      approvalId: shown.approvalId,
      confirm: true,
    }
    const { outputProtocol: omitted, ...withoutProtocol } = confirmed
    assert.equal(omitted, 'codex-jsonl')
    noCall(() => run('connection.generate', withoutProtocol, 2))
    noCall(() => run('connection.generate', { ...confirmed, outputProtocol: 'unknown' }, 2))
    noCall(() => run('connection.generate', { ...confirmed, confirm: false }, 2))
    const answer = run('connection.generate', confirmed)
    assert.equal(answer.status, 'review')
    assert.equal(answer.output, last.item.text)
    assert.equal(answer.connection.outputProtocol, 'codex-jsonl')
    assert.equal(readFileSync(join(home, 'input'), 'utf8'), shown.stdin)
    noCall(() => run('connection.generate', confirmed, 2))

    const cancelled = preview(args('dismissed'), protocol)
    run('connection.dismiss', { approvalId: cancelled.approvalId })
    noCall(() => run('connection.generate', cancelled, 2))
    for (const [label, raw] of [
      [
        'ambiguous-text',
        jsonl(begin) +
          '{"type":"item.completed","item":{"id":"fixture","type":"agent_message","text":"first fixture","text":"second fixture"}}\n' +
          jsonl([end]),
      ],
      ['no-terminal', jsonl([...begin, last])],
      ['error', jsonl([...begin, last, { type: 'error', message: '合成失败详情' }, end])],
      ['failed', jsonl([...begin, last, { type: 'turn.failed', error: { message: '合成失败详情' } }])],
      ['malformed', jsonl([...begin, last]) + 'not json\n'],
      ['multiple', jsonl([...valid, ...valid])],
      ['unknown', jsonl([...begin, last, { type: 'unknown' }, end])],
      ['empty', jsonl([...begin, item('agent_message', ' ', 'empty'), end])],
    ]) {
      writeFileSync(events, raw)
      const bad = preview(args(label), protocol)
      const before = count()
      run('connection.generate', bad, 2)
      assert.equal(count(), before + 1)
      noCall(() => run('connection.generate', bad, 2))
      const queued = run('agent.list', { id: m.id }).tasks.find((task) => task.taskId === bad.taskId)
      assert.equal(queued.status, 'queued')
      assert.ok(!queued.output)
    }
    writeFileSync(events, jsonl(valid))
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
      const next = join(bin, 'new-codex')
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
