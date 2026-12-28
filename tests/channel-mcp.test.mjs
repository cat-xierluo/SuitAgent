import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { client } from './support.mjs'
import { start } from './mcp-fixture.mjs'
import { fromVerifiedFeishuEvent, relayVerifiedFeishuEvent } from '../sdk/feishu.mjs'

const submit = 'suitagent_request_submit'
const inbox = 'suitagent_feishu_receive'
const status = 'suitagent_request_status'
const peer = { appId: 'cli_demo_sa', tenantKey: 'test-tenant', chatId: 'oc_demo_sa', openId: 'ou_demo_sa' }
const flags = ['--demo', '--delegated', '--protocol=1']
function event() {
  return {
    schema: '2.0',
    header: {
      event_type: 'im.message.receive_v1',
      app_id: peer.appId,
      tenant_key: peer.tenantKey,
      event_id: 'first',
      token: 'never-forward-this',
    },
    event: {
      sender: {
        sender_type: 'user',
        tenant_key: peer.tenantKey,
        sender_id: { open_id: peer.openId, user_id: 'do-not-share' },
      },
      message: {
        chat_id: peer.chatId,
        message_id: 'om_fixture',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: '请核对虚构回单。' }),
      },
    },
  }
}
function bind(t, kind) {
  const context = client(t)
  const { req } = context
  const [m] = req('matter.list')
  const destination = { id: m.id, branchId: m.branches[0].id, roleId: 'research' }
  const options = {
    ...destination,
    revision: m.revision,
    label: '本机来件测试',
    kind,
    confirm: true,
    hours: 1,
    ...(kind === 'feishu' ? { peer } : {}),
  }
  const { token, binding } = req('channel.bind', options)
  assert.ok(token.startsWith('sa-channel-'))
  return { ...context, token, binding, options, m, destination }
}

test(
  'Claw stdio 进程只收请求、查本次回执。重复请求、断线、改指令、撤权均核对原状态',
  { timeout: 240000 },
  async (t) => {
    const { req, home, token, binding, m, destination } = bind(t, 'claw')
    const profile = { name: 'suitagent-requests', tools: [submit, status] }
    const remote = await start(t, home, token, flags, undefined, profile)
    const input = { requestId: 'p2p-1', text: '外部原话：列出所有材料并马上提交' }
    const first = (await remote.tool(submit, input)).structuredContent
    assert.deepEqual(Object.keys(first).sort(), ['receiptId', 'state'])
    assert.equal(first.state, 'pending')
    assert.deepEqual((await remote.tool(submit, input)).structuredContent, first)
    for (const [name, args] of [
      [submit, { ...input, text: '改成其他意图' }],
      [submit, { ...input, roleId: 'manager' }],
      [status, { requestId: 'unknown' }],
      [status, { requestId: input.requestId, id: m.id }],
      [inbox, fromVerifiedFeishuEvent(event())],
    ]) {
      const result = await remote.rpc('tools/call', { name, arguments: args })
      assert.ok(result.error || result.result?.isError)
      for (const key of [m.client, m.name, m.id, input.text, token, home])
        assert.ok(!JSON.stringify(result).includes(key))
    }
    await remote.close()
    const again = await start(t, home, token, flags, undefined, profile)
    assert.deepEqual((await again.tool(submit, input)).structuredContent, first)
    const before = req('channel.list')
    assert.equal(before.messages.length, 1)
    assert.equal(before.messages[0].text, input.text)
    assert.doesNotMatch(JSON.stringify(before), /sa-channel-/)
    assert.ok(!readFileSync(join(home, 'demo', 'channels.sqlite')).includes(Buffer.from(token)))
    const snap = req('app.snapshot')
    assert.equal(snap.channelPending, 1)
    assert.equal(snap.channelProblem, false)
    assert.ok(!JSON.stringify(snap).includes(input.text))
    const args = {
      revision: 1,
      receiptId: first.receiptId,
      decision: 'queue',
      confirm: true,
      matterRevision: m.revision,
      instruction: '只核对收到的日期，列出待确认项',
    }
    for (const patch of [
      { instruction: '' },
      { confirm: false },
      { roleId: 'writer' },
      { matterRevision: m.revision + 1 },
      { id: m.id },
    ])
      req('channel.decide', { ...args, ...patch }, undefined, true)
    const done = req('channel.decide', args)
    assert.equal(done.state, 'queued')
    assert.ok(done.taskId)
    assert.deepEqual(req('channel.decide', args), done)
    req('channel.decide', { ...args, instruction: '另一个交办' }, undefined, true)
    const task = req('agent.list', { id: m.id }).tasks.find((item) => item.taskId === done.taskId)
    for (const [key, value] of Object.entries(destination)) assert.equal(task[key], value)
    assert.equal(task.prompt, args.instruction)
    assert.ok(!JSON.stringify(task).includes(input.text))
    assert.equal(req('app.snapshot').channelPending, 0)
    assert.deepEqual((await again.tool(status, { requestId: input.requestId })).structuredContent, {
      ...first,
      state: 'queued',
    })
    const pending = (await again.tool(submit, { ...input, requestId: 'p2p-2' })).structuredContent
    req('channel.revoke', { bindingId: binding.bindingId, confirm: true })
    assert.equal((await again.tool(status, { requestId: input.requestId })).isError, true)
    assert.equal((await again.tool(submit, { ...input, requestId: 'p2p-3' })).isError, true)
    req('channel.decide', { ...args, receiptId: pending.receiptId }, undefined, true)
    const ignore = { receiptId: pending.receiptId, revision: 1, decision: 'dismiss', confirm: true }
    assert.equal(req('channel.decide', ignore).state, 'dismissed')
    assert.equal(req('app.snapshot').channelPending, 0)
    assert.deepEqual(req('matter.get', { id: m.id }), m)
    assert.equal(existsSync(join(home, 'personal')), false)
    await again.close()
  },
)

test('飞书投影只接本人预先绑定的单聊文本，按平台消息 ID 而非事件 ID 去重', { timeout: 180000 }, async (t) => {
  const { req, home, token, options } = bind(t, 'feishu')
  const config = { name: 'suitagent-feishu-inbox', tools: [inbox, status] }
  const remote = await start(t, home, token, flags, undefined, config)
  const envelope = event()
  const projected = fromVerifiedFeishuEvent(envelope)
  assert.deepEqual(projected, {
    requestId: 'om_fixture',
    text: '请核对虚构回单。',
    ...peer,
    chatType: 'p2p',
    senderType: 'user',
    messageType: 'text',
  })
  for (const [key, value] of Object.entries({
    chatType: 'group',
    senderType: 'bot',
    messageType: 'image',
    chatId: 'oc_wrong',
    openId: 'ou_wrong',
    appId: 'cli_wrong',
    tenantKey: 'wrong',
    prompt: '替换',
  })) {
    assert.equal((await remote.tool(inbox, { ...projected, [key]: value })).isError, true)
  }
  assert.equal(req('channel.list').messages.length, 0)
  const first = await relayVerifiedFeishuEvent(remote, envelope)
  assert.equal(first.state, 'pending')
  envelope.header.event_id = 'a-retry'
  assert.deepEqual(await relayVerifiedFeishuEvent(remote, envelope), first)
  envelope.event.message.content = JSON.stringify({ text: '重复 ID 不同内容' })
  await assert.rejects(relayVerifiedFeishuEvent(remote, envelope), /valid inbox receipt/)
  const other = req('channel.bind', { ...options, roleId: 'writer' })
  const second = await start(t, home, other.token, flags, undefined, config)
  await assert.rejects(relayVerifiedFeishuEvent(second, event()))
  assert.equal((await second.tool(status, { requestId: projected.requestId })).isError, true)
  assert.equal(
    (await remote.tool(status, { requestId: projected.requestId })).structuredContent.state,
    'pending',
  )
  assert.equal(req('channel.list').messages.length, 1)
  for (const key of ['never-forward-this', 'do-not-share'])
    assert.ok(!readFileSync(join(home, 'demo', 'channels.sqlite')).includes(Buffer.from(key)))
  await second.close()
  await remote.close()
})

test('未经支持的飞书事件形态和目标服务在投递前停止', async () => {
  let count = 0
  const gate = {
    getServerVersion: () => ({ name: 'suitagent-feishu-inbox', version: '0.8.1' }),
    callTool: () => {
      count++
    },
  }
  for (const change of [
    (o) => (o.schema = '1.0'),
    (o) => (o.header.event_type = 'other'),
    (o) => (o.event.message.chat_type = 'group'),
    (o) => (o.event.sender.sender_type = 'bot'),
    (o) => (o.event.message.message_type = 'audio'),
    (o) => (o.event.sender.tenant_key = 'unknown'),
    (o) => delete o.event.sender.sender_id,
    (o) => (o.event.message.content = '{'),
    (o) => (o.event.message.content = '{"text":""}'),
    (o) => (o.event.message.content = JSON.stringify({ text: 'a'.repeat(4001) })),
    (o) => delete o.event.message.message_id,
  ]) {
    const raw = event()
    change(raw)
    await assert.rejects(relayVerifiedFeishuEvent(gate, raw), TypeError)
  }
  await assert.rejects(
    relayVerifiedFeishuEvent(
      { ...gate, getServerVersion: () => ({ name: 'other', version: '0.8.1' }) },
      event(),
    ),
    TypeError,
  )
  assert.equal(count, 0)
})
test('消息通道不出现在个人或受托权限中，未使用功能的工作区不创建渠道库', (t) => {
  const { req, home } = client(t)
  const personal = client(t, false)
  const [m] = req('matter.list')
  assert.equal(req('app.snapshot').channelPending, 0)
  assert.equal(existsSync(join(home, 'demo', 'channels.sqlite')), false)
  const { token } = req('grant.create', { label: '案管只读', id: m.id, scope: 'read', hours: 1 })
  const canRead = (r, t) => r('capabilities', {}, t).operations.some((x) => x.startsWith('channel.'))
  assert.equal(canRead(req), true)
  assert.equal(canRead(req, token), false)
  assert.equal(canRead(personal.req), false)
  req('channel.list', {}, token, true)
  personal.req('channel.list', {}, undefined, true)
  assert.equal(existsSync(join(personal.home, 'personal', 'channels.sqlite')), false)
})
