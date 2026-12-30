// Offline protocol experiment only. No DSH or production integration is invoked.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'

const fixture = `let x=''; process.stdin.setEncoding('utf8'); process.stdin.on('data',v=>x+=v); process.stdin.on('end',()=>{const mode=process.argv[1]; if(mode==='timeout') return setTimeout(()=>{},10000); if(mode==='cancel') return process.kill(process.pid,'SIGTERM'); if(mode==='error') {console.log(JSON.stringify({type:'error',message:x}));return process.exit(1)}; const session={type:'session',sessionId:'fictional-session'}; const final={type:'final',sessionId:'fictional-session',reason:{kind:mode==='aborted'?'aborted':'completed'},answer:x}; const emit=v=>console.log(JSON.stringify(v)); if(mode==='split') { emit(session); const b=Buffer.from(JSON.stringify(final)+'\\n'); const i=b.indexOf(Buffer.from('虚')); process.stdout.write(b.subarray(0,i+1)); setTimeout(()=>{ process.stdout.write(b.subarray(i+1)); },100); return; } if(mode==='null') emit(null); else {if(mode!=='no-session') emit(session); if(mode==='wrong-session') final.sessionId='other'; if(mode==='no-id') delete final.sessionId; if(mode==='no-answer') delete final.answer; if(mode==='null-reason') final.reason=null; if(mode!=='missing') emit(final); if(mode==='duplicate') emit(final); if(mode==='trailing') emit({type:'status'}); } process.exit(mode==='badexit'?1:0)})`
function run(mode, input, timeout = 1000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', fixture, mode], {
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    let output = '',
      timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeout)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (b) => {
      output += b
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      let events
      try {
        events = output.trim().split('\n').filter(Boolean).map(JSON.parse)
      } catch {
        events = []
      }
      const valid = events.every(
        (e) => e && typeof e === 'object' && !Array.isArray(e) && typeof e.type === 'string',
      )
      const finals = valid ? events.filter((e) => e.type === 'final') : []
      const sessions = valid ? events.filter((e) => e.type === 'session') : []
      const ok =
        !timedOut &&
        !signal &&
        code === 0 &&
        valid &&
        !events.some((e) => e.type === 'error') &&
        sessions.length === 1 &&
        events[0] === sessions[0] &&
        typeof sessions[0].sessionId === 'string' &&
        sessions[0].sessionId.length > 0 &&
        finals.length === 1 &&
        events.at(-1) === finals[0] &&
        finals[0].reason?.kind === 'completed' &&
        finals[0].sessionId === sessions[0].sessionId &&
        typeof finals[0].answer === 'string' &&
        finals[0].answer.trim().length > 0
      resolve({ ok, code, signal, timedOut, answer: ok ? finals[0].answer : undefined })
    })
    child.stdin.end(input)
  })
}
test('stdin remains literal and is not interpreted by a shell', async () => {
  const sample = 'fictional $(touch forbidden) ; `secret`\n'
  const r = await run('completed', sample)
  assert.equal(r.ok, true)
  assert.equal(r.answer, sample)
})
test('exit and final reason must both indicate completion', async () => {
  assert.equal((await run('badexit', 'private')).ok, false)
  assert.equal((await run('aborted', 'private')).ok, false)
})
test('missing final, error, cancellation and timeout fail without exposing input', async () => {
  for (const mode of ['missing', 'error', 'cancel', 'timeout']) {
    const r = await run(mode, 'private example', mode === 'timeout' ? 100 : 1000)
    assert.equal(r.ok, false)
    assert.equal(JSON.stringify(r).includes('private example'), false)
  }
})

test('malformed or inconsistent event streams fail closed', async () => {
  for (const mode of [
    'null',
    'no-session',
    'wrong-session',
    'no-id',
    'no-answer',
    'null-reason',
    'duplicate',
    'trailing',
  ]) {
    const result = await run(mode, 'fictional private input')
    assert.equal(result.ok, false, mode)
    assert.equal(JSON.stringify(result).includes('fictional private input'), false)
  }
})

test('UTF-8 split across stdout chunks preserves Chinese characters', async () => {
  const sample = '虚构材料'
  const result = await run('split', sample)
  assert.equal(result.ok, true)
  assert.equal(result.answer, sample)
})
