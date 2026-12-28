import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { client, cli } from './support.mjs'
import { SuitAgent } from '../sdk/suitagent.mjs'

const get = 'settings.session.get'
const update = 'settings.session.update'
const hash = 'sha256:' + 'a'.repeat(64)

test('工作区隔离、版本化保存、清除与只保存定位', async (t) => {
  const { req, home } = client(t)
  const snapshot = req('app.snapshot')
  const path = join(snapshot.workspace, 'session.sqlite')
  assert.deepEqual(req(get), { revision: 0, tabs: [], active: null })
  assert.equal(existsSync(path), false)
  const m = snapshot.matters[0]
  const tab = {
    id: m.id,
    branchId: m.branches[0].id,
    section: 'read',
    reviewId: null,
    position: { path: '材料/样本.pdf', version: hash, page: 2 },
  }
  const saved = req(update, { revision: 0, tabs: [tab], active: m.id })
  assert.equal(saved.revision, 1)
  assert.deepEqual(req(get), saved)
  const sdk = new SuitAgent({ executable: cli, home })
  assert.deepEqual(await sdk.call(get), { revision: 0, tabs: [], active: null })
  assert.equal(readFileSync(path).includes(Buffer.from('临时意见')), false)
  assert.deepEqual(req(update, { revision: 1, tabs: [], active: null }), {
    revision: 2,
    tabs: [],
    active: null,
  })
})

test('并发冲突拒绝覆盖，受托调用拒绝，非法内容与路径不入库', async (t) => {
  const { req, parallel } = client(t)
  const [m] = req('matter.list')
  const tab = { id: m.id, branchId: null, section: 'overview', position: null, reviewId: null }
  const result = await Promise.allSettled([
    parallel(update, { revision: 0, tabs: [tab], active: null }),
    parallel(update, { revision: 0, tabs: [tab], active: m.id }),
  ])
  assert.equal(result.filter((x) => x.status === 'fulfilled').length, 1)
  assert.equal(result.filter((x) => x.status === 'rejected').length, 1)
  const current = req(get)
  for (const bad of [
    { ...tab, section: 'write' },
    { ...tab, quote: '临时意见' },
    { ...tab, position: { path: '/etc/passwd', version: hash, page: 1 } },
    { ...tab, position: { path: '../x', version: hash, page: 1 } },
    { ...tab, position: { path: 'C:\\x', version: hash, page: 1 } },
    { ...tab, position: { path: 'a', version: hash, page: 0 } },
  ])
    req(update, { revision: current.revision, tabs: [bad], active: m.id }, undefined, true)
  assert.deepEqual(req(get), current)
  const grant = req('grant.create', { id: m.id, label: '虚构', scope: 'read', hours: 1 })
  req(get, {}, grant.token, true)
  req(update, { revision: current.revision, tabs: [], active: null }, grant.token, true)
  req('grant.revoke', { grantId: grant.grantId })
  assert.deepEqual(req(get), current)
})

test('空文件可初始化，损坏文件不覆盖', (t) => {
  const { req } = client(t)
  const path = join(req('app.snapshot').workspace, 'session.sqlite')
  writeFileSync(path, '')
  assert.equal(req(get).revision, 0)
  assert.equal(req(update, { revision: 0, tabs: [], active: null }).revision, 0)
  writeFileSync(path, '虚构损坏内容')
  const before = readFileSync(path)
  req(get, {}, undefined, true)
  req(update, { revision: 0, tabs: [], active: null }, undefined, true)
  assert.deepEqual(readFileSync(path), before)
})
