// Offline consumer example. Run in an isolated directory with the optional
// @modelcontextprotocol/sdk v1 dependency, passing an absolute SuitAgent CLI path.
// This script acts as both owner and remote for a disposable demo only.
// Never put owner SDK access or a real workspace path in an external bot.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { SuitAgent } from './suitagent.mjs'
import { relayVerifiedFeishuEvent } from './feishu.mjs'

const executable = process.argv[2]
const peer = { appId: 'app_demo', tenantKey: 'tenant_demo', chatId: 'oc_demo', openId: 'ou_demo' }
const requestId = 'om_demo_01'
const text = '请核对虚构回单。'
const status = 'suitagent_request_status'

// For real deployments verification, decryption and freshness checks belong to
// a separate trusted receiver. This sample is a synthetic, already decoded event.
const event = {
  schema: '2.0',
  header: {
    event_type: 'im.message.receive_v1',
    app_id: peer.appId,
    tenant_key: peer.tenantKey,
    event_id: 'evt_demo',
  },
  event: {
    sender: { sender_type: 'user', tenant_key: peer.tenantKey, sender_id: { open_id: peer.openId } },
    message: {
      chat_id: peer.chatId,
      message_id: requestId,
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text }),
    },
  },
}

async function exercise(owner, home, matter, kind) {
  const feishu = kind === 'feishu'
  const name = feishu ? 'suitagent_feishu_receive' : 'suitagent_request_submit'
  const { binding, token } = await owner.call('channel.bind', {
    kind,
    label: 'Isolated ' + kind,
    id: matter.id,
    revision: matter.revision,
    branchId: matter.branches[0].id,
    roleId: 'research',
    hours: 1,
    confirm: true,
    ...(feishu ? { peer } : {}),
  })
  const client = new Client({ name: 'suitagent-demo-consumer', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: executable,
    args: ['--demo', '--delegated', '--protocol=1', 'mcp', 'serve'],
    env: { SUITAGENT_HOME: home, SUITAGENT_GRANT: token },
    stderr: 'ignore',
  })
  try {
    await client.connect(transport)
    assert.equal(client.getServerVersion()?.name, feishu ? 'suitagent-feishu-inbox' : 'suitagent-requests')
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [name, status].sort())
    const send = async () =>
      feishu
        ? relayVerifiedFeishuEvent(client, event)
        : (await client.callTool({ name, arguments: { requestId, text } })).structuredContent
    const first = await send()
    assert.deepEqual(Object.keys(first).sort(), ['receiptId', 'state'])
    assert.equal(first.state, 'pending')
    assert.deepEqual(await send(), first)
    const query = () => client.callTool({ name: status, arguments: { requestId } })
    assert.deepEqual((await query()).structuredContent, first)

    // The remote can never decide. Only this temporary owner dismisses the item.
    const { messages } = await owner.call('channel.list')
    const [row, duplicate] = messages.filter((m) => m.bindingId === binding.bindingId)
    assert.ok(row && row.receiptId === first.receiptId && !duplicate)
    await owner.call('channel.decide', {
      receiptId: row.receiptId,
      revision: row.revision,
      decision: 'dismiss',
      confirm: true,
    })
    assert.deepEqual((await query()).structuredContent, { ...first, state: 'dismissed' })
    await owner.call('channel.revoke', { bindingId: binding.bindingId, confirm: true })
    assert.equal((await query()).isError, true)
    console.log(kind + ' demo PASS · pending → duplicate → dismissed → revoked')
  } finally {
    await client.close()
  }
}

async function main() {
  if (!executable || !isAbsolute(executable) || process.env.SUITAGENT_GRANT) throw Error()
  const home = await mkdtemp(join(tmpdir(), 'suitagent-message-demo-'))
  try {
    const owner = new SuitAgent({ home, executable, demo: true })
    const [matter] = await owner.matters()
    const before = await owner.call('agent.list', { id: matter.id })
    for (const kind of ['claw', 'feishu']) await exercise(owner, home, matter, kind)
    assert.deepEqual(await owner.call('agent.list', { id: matter.id }), before)
    assert.equal((await owner.matter(matter.id)).revision, matter.revision)
  } finally {
    // Only the temporary profile created by this invocation.
    await rm(home, { recursive: true, force: true })
  }
}

main().catch(() => {
  console.error('Demo failed. Check the absolute CLI path, version, SDK dependency and owner environment.')
  process.exitCode = 1
})
