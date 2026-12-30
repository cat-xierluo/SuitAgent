import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { client } from './support.mjs'
import { SuitAgent } from '../sdk/suitagent.mjs'

const get = 'settings.sidebar.get'
const update = 'settings.sidebar.update'

test('侧栏随工作区持久化，SDK 与桌面快照一致，收起所有业务也能访问原案', async (t) => {
  const { req, home } = client(t)
  const before = req('app.snapshot')
  const original = req(get)
  assert.deepEqual(before.sidebar, original)
  assert.equal(before.sidebarProblem, false)
  assert.equal(original.revision, 0)
  assert.deepEqual(original.hidden, [])
  assert.equal(original.showRecent, true)
  assert.deepEqual(original.available, [
    'home',
    'today',
    'cases',
    'projects',
    'files',
    'calendar',
    'agents',
    'legal-tools',
  ])
  assert.equal(existsSync(join(before.workspace, 'preferences.sqlite')), false)
  const sdk = new SuitAgent({
    executable:
      process.env.SUITAGENT_CLI ||
      join(process.cwd(), 'target', 'debug', process.platform === 'win32' ? 'suitagent.exe' : 'suitagent'),
    home,
    demo: true,
  })
  const personal = new SuitAgent({ executable: sdk.executable, home })
  const changed = await sdk.call(update, {
    revision: 0,
    hidden: [...original.available].reverse(),
    showRecent: false,
  })
  assert.deepEqual(changed.hidden, original.available)
  assert.equal(changed.revision, 1)
  assert.deepEqual(await personal.call(get), original)
  assert.deepEqual(req(get), changed)
  const after = req('app.snapshot')
  assert.deepEqual(after.sidebar, changed)
  assert.deepEqual(after.matters, before.matters)
  assert.deepEqual(after.events, before.events)
  assert.deepEqual(after.agentInbox, before.agentInbox)
  assert.equal(req('matter.get', { id: before.matters[0].id }).name, before.matters[0].name)
  assert.deepEqual(req(update, { revision: 1, showRecent: false }), changed)
  assert.deepEqual(req(update, { revision: 1, hidden: [] }), { ...original, revision: 2, showRecent: false })
  assert.deepEqual(req(update, { revision: 2, showRecent: true }), { ...original, revision: 3 })
})

test('并发修改只接受同一版本的一份，受托身份不得读写其他偏好', async (t) => {
  const { req, parallel } = client(t)
  const start = req(get)
  const calls = await Promise.allSettled(
    ['projects', 'calendar'].map((item) => parallel(update, { revision: start.revision, hidden: [item] })),
  )
  assert.equal(calls.filter((x) => x.status === 'fulfilled').length, 1)
  const saved = req(get)
  assert.equal(saved.revision, 1)
  assert.equal(saved.hidden.length, 1)
  assert.match(req(update, { revision: 0, hidden: [] }, undefined, true), /已在别处/)
  const [m] = req('matter.list')
  for (const scope of ['read', 'record']) {
    const { token, grantId } = req('grant.create', { id: m.id, label: '虚构测试', scope, hours: 1 })
    assert.ok(!req('capabilities', {}, token).operations.some((op) => op.startsWith('settings.')))
    assert.match(req(get, {}, token, true), /授权|未开放/)
    assert.match(req(update, { revision: 1, hidden: [] }, token, true), /授权|未开放/)
    req('app.snapshot', {}, token, true)
    req('grant.revoke', { grantId })
    req(get, {}, token, true)
    req(update, { revision: 1, hidden: [] }, token, true)
  }
  assert.deepEqual(req(get), saved)
})

test('固定入口、未知偏好、重复标识、错误版本和无效字段均被拒绝', (t) => {
  const { req } = client(t)
  const initial = req(get)
  for (const p of [
    {},
    { revision: 0 },
    { hidden: ['calendar'] },
    { revision: '0', hidden: [] },
    { revision: 0, showRecent: 1 },
    { revision: 0, hidden: null },
    { revision: 0, hidden: 'agents' },
    { revision: 0, hidden: ['home', 'home'] },
    { revision: 0, hidden: ['settings'] },
    { revision: 0, hidden: ['more'] },
    { revision: 0, hidden: ['connections'] },
    { revision: 0, hidden: [], send: true },
  ])
    req(update, p, undefined, true)
  assert.deepEqual(req(get), initial)
})

test('首次写入在建表前中断时，可按默认侧栏继续，读取不修改空文件', (t) => {
  const { req } = client(t)
  const before = req('app.snapshot')
  const path = join(before.workspace, 'preferences.sqlite')
  writeFileSync(path, '')
  assert.deepEqual(req(get), before.sidebar)
  assert.equal(req('app.snapshot').sidebarProblem, false)
  assert.equal(readFileSync(path).length, 0)
  const saved = req(update, { revision: 0, hidden: ['agents'] })
  assert.equal(saved.revision, 1)
  assert.deepEqual(saved.hidden, ['agents'])
  assert.deepEqual(req(get), saved)
})

test('偏好位置出现其他 SQLite 数据库时，不在其中建表或写入显示偏好', (t) => {
  const { req } = client(t)
  const before = req('app.snapshot')
  const path = join(before.workspace, 'preferences.sqlite')
  const other = readFileSync(join(before.workspace, 'ledger.sqlite'))
  assert.match(other.subarray(0, 16).toString(), /^SQLite format 3/)
  writeFileSync(path, other)
  req(get, {}, undefined, true)
  req(update, { revision: 0, hidden: ['today'] }, undefined, true)
  const after = req('app.snapshot')
  assert.equal(after.sidebarProblem, true)
  assert.deepEqual(after.matters, before.matters)
  assert.deepEqual(readFileSync(path), other)
})

test('偏好库损坏时仍能打开案卷与处理工作，不覆盖损坏的偏好文件', (t) => {
  const { req } = client(t)
  const before = req('app.snapshot')
  const path = join(before.workspace, 'preferences.sqlite')
  const sample = 'invalid preference fixture'.repeat(40)
  writeFileSync(path, sample)
  req(get, {}, undefined, true)
  req(update, { revision: 0, hidden: ['files'] }, undefined, true)
  const after = req('app.snapshot')
  assert.equal(after.sidebarProblem, true)
  assert.equal(after.sidebar, null)
  assert.deepEqual(after.matters, before.matters)
  assert.equal(readFileSync(path, 'utf8'), sample)
})
