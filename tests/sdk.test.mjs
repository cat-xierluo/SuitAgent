import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { SuitAgent, SuitAgentError } from '../sdk/suitagent.mjs'

const temp = await mkdtemp(path.join(tmpdir(), 'suitagent-sdk-'))
const fake = path.join(temp, 'fake-cli')
const shellFixture = { skip: process.platform === 'win32' && 'fixture uses a POSIX shebang' }
await writeFile(
  fake,
  `#!/usr/bin/env node
let s=''; process.stdin.setEncoding('utf8'); process.stdin.on('data',x=>s+=x); process.stdin.on('end',()=>{
const op=process.argv.at(-2); const p=JSON.parse(s);
if(p.fail){ console.error('fictional-secret'); process.exit(2); }
if(p.bad){ process.stdout.write(JSON.stringify({ok:true,version:'0.6',protocol:1,op:'wrong',result:{}})); return; }
process.stdout.write(JSON.stringify({ok:true,version:'0.6',protocol:1,op,result:{args:process.argv.slice(2),input:p,grant:process.env.SUITAGENT_GRANT||null}}));
});
`,
  { mode: 0o700 },
)

test(
  'SDK validates operations, stdin, responses, confirmation and delegated environment',
  shellFixture,
  async () => {
    const old = process.env.SUITAGENT_GRANT
    process.env.SUITAGENT_GRANT = 'fictional-grant'
    try {
      const client = new SuitAgent({ executable: fake, home: temp, demo: true })
      const result = await client.call('connection.save', { key: 'fictional-secret' })
      assert.deepEqual(result.args, ['--protocol', '1', '--demo', 'connection.save', '-'])
      assert.equal(result.input.key, 'fictional-secret')
      assert.equal(result.grant, 'fictional-grant')
      await assert.rejects(client.call('--help'), /not allowed/)
      await assert.rejects(client.call('matter.list', { value: NaN }), /JSON object/)
      await assert.rejects(client.call('agent.models'), /confirmation/)
      await assert.rejects(client.call('connection.test', {}), /confirmation/)
      await assert.rejects(client.models({}), /confirmation/)
      assert.equal((await client.models({ confirm: true })).input.confirm, true)
      await assert.rejects(client.generateConnection({ confirm: true }), /preview/)
      await assert.rejects(client.call('matter.list', { bad: true }), /结构无效/)
      await assert.rejects(
        client.call('matter.list', { fail: true }),
        (e) => e instanceof SuitAgentError && e.code === 2 && !e.message.includes('fictional-secret'),
      )
      const sent = await client.generateConnection({
        confirm: true,
        approvalId: 'ticket',
        sourceStamp: 'stamp',
      })
      assert.equal(sent.input.approvalId, 'ticket')
    } finally {
      if (old === undefined) delete process.env.SUITAGENT_GRANT
      else process.env.SUITAGENT_GRANT = old
    }
  },
)

test('isolated CLI interoperability with Python', async (t) => {
  const cli =
    process.env.SUITAGENT_CLI ||
    path.resolve('target/debug', process.platform === 'win32' ? 'suitagent.exe' : 'suitagent')
  if (!cli || !path.isAbsolute(cli)) return t.skip('set SUITAGENT_CLI to the isolated 0.6 CLI')
  const home = path.join(temp, 'home')
  const old = process.env.SUITAGENT_GRANT
  delete process.env.SUITAGENT_GRANT
  try {
    const client = new SuitAgent({ executable: cli, home, demo: true })
    const capabilities = await client.capabilities()
    assert.equal(capabilities.demo, true)
    assert.ok(capabilities.operations.includes('matter.list'))
    assert.deepEqual(Object.keys(client.schema()).sort(), [...capabilities.operations].sort())
    const delegated = new SuitAgent({ executable: cli, home, demo: true, delegated: true })
    await assert.rejects(delegated.matters(), (e) => e.code === 2 && e.reason === 'access_denied')
    const matters = await client.matters()
    const saved = await client.call('connection.save', {
      kind: 'api',
      name: '虚构本机服务',
      preset: 'custom',
      protocol: 'chat',
      baseUrl: 'http://127.0.0.1:12345/v1',
      model: 'example',
      keyMode: 'none',
    })
    const connections = await client.connections()
    assert.equal(connections.profiles[0].id, saved.id)
    await assert.rejects(
      client.matter('fictional-missing-id'),
      (e) => e instanceof SuitAgentError && e.code !== 0,
    )
    const py = `import json, sys\nsys.path.insert(0, sys.argv[1])\nfrom suitagent import SuitAgent\nc=SuitAgent(executable=sys.argv[2],home=sys.argv[3],demo=True)\nprint(json.dumps([c.capabilities(),c.matters(),c.connections()],ensure_ascii=True))`
    const env = { ...process.env, SUITAGENT_HOME: home }
    delete env.SUITAGENT_GRANT
    const run = spawnSync('python3', ['-B', '-c', py, path.resolve('sdk'), cli, home], {
      encoding: 'utf8',
      env,
    })
    if (run.error?.code === 'ENOENT') return t.skip('python3 unavailable')
    assert.equal(run.status, 0, 'Python client failed')
    const [pCap, pMatters, pConnections] = JSON.parse(run.stdout)
    assert.deepEqual(pCap, capabilities)
    assert.deepEqual(pMatters, matters)
    assert.deepEqual(pConnections, connections)
    assert.equal(Array.isArray(pConnections.profiles), true)
  } finally {
    if (old === undefined) delete process.env.SUITAGENT_GRANT
    else process.env.SUITAGENT_GRANT = old
  }
})

test('Python validation and secret handling', shellFixture, (t) => {
  const py = `import sys\nsys.path.insert(0,sys.argv[1])\nfrom suitagent import SuitAgent, SuitAgentError\nc=SuitAgent(executable=sys.argv[2],home=sys.argv[3],demo=True)\nassert 'connection.generate' in c.schema() and 'approvalId' in c.schema('connection.generate')['required']\nr=c.call('connection.save',{'key':'fictional-secret'})\nassert r['args']==['--protocol','1','--demo','connection.save','-'] and r['input']['key']=='fictional-secret'\nfor op,p in [('--help',{}),('agent.models',{}),('connection.test',{}),('connection.generate',{'confirm':True})]:\n try: c.call(op,p)\n except ValueError: pass\n else: raise AssertionError(op)\ntry: c.call('matter.list',{'fail':True})\nexcept SuitAgentError as e: assert e.code==2 and 'fictional-secret' not in str(e)\nelse: raise AssertionError('failure')\n`
  const env = { ...process.env }
  delete env.SUITAGENT_GRANT
  const run = spawnSync('python3', ['-B', '-c', py, path.resolve('sdk'), fake, temp], {
    encoding: 'utf8',
    env,
  })
  if (run.error?.code === 'ENOENT') return t.skip('python3 unavailable')
  assert.equal(run.status, 0, run.stderr)
})

test('Python SDK rejects lossy object-key conversion before calling the CLI', shellFixture, (t) => {
  const py = `import sys
sys.path.insert(0,sys.argv[1])
from suitagent import SuitAgent
c=SuitAgent(executable=sys.argv[2],home=sys.argv[3],demo=True)
for payload in [
    {1: '数字键'},
    {'values': {1: '整数', '1': '字符串'}},
    {'rows': [{'values': {None: '空键'}}]},
    {'rows': ({'values': {False: '布尔键'}},)},
    {'values': {1.5: '小数键'}},
]:
    try: c.call('matter.list', payload)
    except ValueError as e: assert 'keys must be strings' in str(e)
    else: raise AssertionError('non-string object key was sent')
shared={'001':'首项','1':'次项','中文':'保留'}
assert c.call('matter.list', {'rows': [shared, shared], 'array': (1, 2)})['input'] == {
    'rows': [shared, shared], 'array': [1, 2]
}
cyclic={}
cyclic['self']=cyclic
try: c.call('matter.list', cyclic)
except ValueError: pass
else: raise AssertionError('cycle accepted')
`
  const env = { ...process.env }
  delete env.SUITAGENT_GRANT
  const run = spawnSync('python3', ['-B', '-c', py, path.resolve('sdk'), fake, temp], {
    encoding: 'utf8',
    env,
  })
  if (run.error?.code === 'ENOENT') return t.skip('python3 unavailable')
  assert.equal(run.status, 0, run.stderr)
})

test('Python SDK retains literal numeric-looking field IDs and leaves rejected projects unchanged', (t) => {
  const cli =
    process.env.SUITAGENT_CLI ||
    path.resolve('target/debug', process.platform === 'win32' ? 'suitagent.exe' : 'suitagent')
  const home = path.join(temp, 'key-contract-home')
  const py = `import sys
sys.path.insert(0,sys.argv[1])
from suitagent import SuitAgent
c=SuitAgent(executable=sys.argv[2],home=sys.argv[3],demo=True)
fields=[{'id':k,'name':n,'type':'text'} for k,n in [('1','字段一'),('001','独立编号')]]
row={'id':'row-a','code':'0001','name':'虚构行','matterId':'','values':{1:'意外数字键'},'closed':False}
payload={'requestId':'key-contract','name':'虚构清册','client':'','kind':'','category':'','fields':fields,'rows':[row]}
assert c.call('project.list') == []
try: c.call('project.create', payload)
except ValueError as e: assert 'keys must be strings' in str(e)
else: raise AssertionError('non-string field ID was normalized into a saved project')
assert c.call('project.list') == []
row['values']={'1':'普通字段','001':'保留前导零'}
created=c.call('project.create',payload)
assert created['rows'][0]['values']==row['values']
assert c.call('project.get',{'id':created['id']})==created
assert c.call('project.create',payload)==created
`
  const env = { ...process.env }
  delete env.SUITAGENT_GRANT
  const run = spawnSync('python3', ['-B', '-c', py, path.resolve('sdk'), cli, home], {
    encoding: 'utf8',
    env,
  })
  if (run.error?.code === 'ENOENT') return t.skip('python3 unavailable')
  assert.equal(run.status, 0, run.stderr)
})

test.after(async () => {
  await rm(temp, { recursive: true, force: true })
})
