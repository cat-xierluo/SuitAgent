import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { start } from './mcp-fixture.mjs'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { client, cli } from './support.mjs'

function scenario(t) {
  const ctx = client(t)
  const [m, b] = ctx.req('matter.list')
  const f = m.records.find((r) => r.reference?.page === 2).reference
  const base = {
    id: m.id,
    branchId: m.branches[0].id,
    revision: m.revision,
    attachments: [{ path: f.path, version: f.version }],
  }
  return { ...ctx, m, b, base }
}
const draft = { counterparty: '演练相对方', scope: '单案一审', fee: '模拟费用一万元' }
const confirm = (t) => ({ id: t.snapshot.id, filingId: t.filingId, stamp: t.stamp, confirm: true })
const bind = (req, profile) => req('connector.bind', { profile, revision: req('connector.get').revision })

test(
  '两套内置 stdio MCP 服务映射不同工具。改变绑定后必须重核，原号仍向原系统查回',
  { timeout: 180000 },
  (t) => {
    const { req, home, m, base } = scenario(t)
    const settings = req('connector.get')
    assert.equal(settings.profile, 'native')
    assert.deepEqual(
      settings.profiles.map((p) => p.tools[0]),
      [undefined, 'oa_check', 'intake_review'],
    )
    for (const profile of ['demo', 'partner']) {
      const r = req('connector.probe', { profile })
      assert.equal(r.protocol, '2025-11-25')
      assert.deepEqual(r.rows, [
        { code: '17', missing: [], status: '待核对' },
        { code: '18', missing: [], status: '待核对' },
        { code: '19', missing: ['案卷'], status: '缺卷' },
      ])
    }
    req('connector.bind', { profile: 'partner', revision: 0, executable: 'other' }, undefined, true)
    req('connector.probe', { profile: 'other' }, undefined, true)
    bind(req, 'demo')
    req('connector.bind', { profile: 'native', revision: 0 }, undefined, true)
    let f = req('filing.prepare', { ...base, ...draft, requestId: 'probe-a' })
    assert.equal(f.snapshot.service, settings.profiles[1].service)
    bind(req, 'partner')
    req('filing.confirm', confirm(f), undefined, true)
    assert.equal(req('filing.list', { id: m.id })[0].status, 'prepared')
    bind(req, 'demo')
    req('filing.confirm', confirm(f), undefined, true)
    req('filing.discard', confirm(f))
    const oldStamp = f.stamp
    f = req('filing.prepare', { ...base, ...draft, requestId: 'probe-a-fresh' })
    assert.notEqual(f.stamp, oldStamp)
    const waiting = req('filing.confirm', { ...confirm(f), simulateInterruption: true })
    assert.equal(waiting.status, 'checking')
    req('filing.confirm', confirm(f), undefined, true)
    bind(req, 'partner')
    const query = { id: m.id, filingId: f.filingId }
    const back = req('filing.reconcile', query)
    assert.equal(back.receipt.service, settings.profiles[1].service)
    assert.deepEqual(req('filing.reconcile', query), back)
    assert.equal(back.receipt.stamp, f.stamp)
    assert.deepEqual(req('matter.get', { id: m.id }), m)
    const other = req('filing.prepare', {
      ...base,
      ...draft,
      branchId: m.branches[1].id,
      requestId: 'probe-b',
    })
    const done = req('filing.confirm', confirm(other))
    assert.equal(done.status, 'received')
    assert.equal(done.receipt.service, settings.profiles[2].service)
    for (const name of ['demo-oa-a.sqlite', 'demo-oa-b.sqlite']) {
      const data = readFileSync(join(home, 'demo', name))
      for (const secret of [
        m.name,
        m.client,
        m.path,
        base.attachments[0].path,
        draft.fee,
        draft.counterparty,
      ]) {
        assert.ok(secret && !data.includes(Buffer.from(secret)))
      }
    }
    assert.equal(existsSync(join(home, 'personal')), false)
  },
)
const target = (req) => {
  const config = req('connector.get')
  return {
    service: config.profiles.find((s) => s.id === config.profile).service,
    bindingRevision: config.revision,
  }
}
test('本机收件服务尚未打开即失败，保留待确认的核对单，不误报已发出', (t) => {
  const { req, home, m, base } = scenario(t)
  const ticket = req('filing.prepare', { ...base, ...draft, requestId: 'no-inbox' })
  mkdirSync(join(home, 'demo', 'demo-firm-inbox.sqlite'))
  assert.match(req('filing.confirm', confirm(ticket), undefined, true), /尚未发出/)
  assert.deepEqual(req('filing.list', { id: m.id })[0], ticket)
  assert.equal(req('filing.discard', confirm(ticket)).status, 'discarded')
})
const state = 'suitagent_intake_status',
  prep = 'suitagent_prepare_intake'
test('外部助理只能在所授范围准备一张模拟单。撤权对已开的 stdio 会话生效', { timeout: 120000 }, async (t) => {
  const { req, home, m, b, base } = scenario(t)
  const p = { ...base, ...target(req), label: '演练交接', hours: 1 }
  req('handoff.create', { ...p, hours: 25 }, undefined, true)
  req('handoff.create', { ...p, branchId: b.branches[0].id }, undefined, true)
  const { token, grantId } = req('handoff.create', p)
  const list = req('handoff.list', { id: m.id })
  assert.equal(list.length, 1)
  assert.ok(!JSON.stringify(list).includes(token))
  assert.ok(!readFileSync(join(home, 'demo', 'intake-handoff.sqlite')).includes(Buffer.from(token)))
  req('matter.list', {}, token, true)
  req('filing.prepare', { ...base, ...draft, requestId: 'try' }, token, true)
  await (await start(t, home, token, ['--protocol', '1', '--demo'], 'unknown-version')).close()
  const { rpc, tool, close } = await start(
    t,
    home,
    token,
    ['--demo', '--delegated', '--protocol=1'],
    '2025-06-18',
  )
  assert.ok((await tool(state, { id: b.id })).isError)
  assert.ok((await tool(prep, { ...draft, confirm: true })).isError)
  assert.ok((await tool(prep, { ...draft, attachments: [] })).isError)
  assert.equal((await rpc('tools/call', { name: 'filing.confirm', arguments: {} })).error.code, -32602)
  const before = (await tool(state)).structuredContent
  assert.equal(before.current, true)
  assert.equal(before.ticket, null)
  assert.equal(before.attachmentCount, 1)
  const prepared = await tool(prep, draft)
  assert.equal(prepared.structuredContent.status, 'prepared')
  assert.deepEqual(await tool(prep, draft), prepared)
  assert.ok((await tool(prep, { ...draft, fee: '不同' })).isError)
  const check = (await tool(state)).structuredContent
  assert.deepEqual(check.ticket, prepared.structuredContent)
  for (const secret of [m.client, m.name, m.id, base.attachments[0].path, draft.fee, 'sha256:', token]) {
    assert.ok(!JSON.stringify([check, prepared]).includes(secret))
  }
  req('handoff.revoke', { id: b.id, grantId }, undefined, true)
  req('handoff.revoke', { id: m.id, grantId })
  assert.ok((await tool(state)).isError)
  assert.ok((await tool(prep, draft)).isError)
  await close()
  assert.deepEqual(req('handoff.list', { id: m.id }), [])
  const rows = req('filing.list', { id: m.id })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].requestId, list[0].requestId)
  assert.equal(rows[0].status, 'prepared')
  assert.deepEqual(req('matter.get', { id: m.id }), m)
  assert.equal(req('filing.confirm', confirm(rows[0])).status, 'received')
  assert.deepEqual(req('matter.get', { id: m.id }), m)
})
test(
  '接入身份、案卷状态与版本逐次核对，不允许借用普通授权或把演练搬到个人区',
  { timeout: 120000 },
  async (t) => {
    const { req, home, m, base } = scenario(t)
    const p = { ...base, ...target(req), label: '仅限演练', hours: 1 }
    const normal = req('grant.create', { id: m.id, label: '只读', scope: 'read', hours: 1 })
    for (const op of ['connector.get', 'handoff.list', 'handoff.create'])
      req(op, op === 'connector.get' ? {} : p, normal.token, true)
    const personal = client(t, false)
    personal.req('connector.get', {}, undefined, true)
    personal.req('handoff.create', p, undefined, true)
    for (const grant of ['', normal.token]) {
      const r = spawnSync(cli, ['--demo', 'mcp', 'serve'], {
        env: { ...process.env, SUITAGENT_GRANT: grant, SUITAGENT_HOME: home },
        input: '',
        encoding: 'utf-8',
      })
      assert.equal(r.status, 2)
      assert.equal(r.stdout, '')
      assert.ok(!grant || !r.stderr.includes(grant))
    }
    const { token } = req('handoff.create', p)
    const old = await start(t, home, token)
    bind(req, 'partner')
    assert.equal((await old.tool(state)).structuredContent.current, false)
    assert.ok((await old.tool(prep, draft)).isError)
    bind(req, 'native')
    req('handoff.create', p, undefined, true)
    assert.equal((await old.tool(state)).structuredContent.current, false)
    assert.ok((await old.tool(prep, draft)).isError)
    await old.close()
    const fresh = req('handoff.create', { ...p, ...target(req) })
    const s = await start(t, home, fresh.token)
    assert.equal((await s.tool(state)).structuredContent.current, true)
    req('work.record', {
      id: m.id,
      branchId: base.branchId,
      revision: m.revision,
      minutes: 0,
      requestId: 'changed',
      note: '模拟补充新事实',
    })
    assert.equal((await s.tool(state)).structuredContent.current, false)
    assert.ok((await s.tool(prep, draft)).isError)
    assert.deepEqual(req('filing.list', { id: m.id }), [])
    await s.close()
  },
)
