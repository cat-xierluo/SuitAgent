import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { client, cli } from './support.mjs'
import { SuitAgent } from '../sdk/suitagent.mjs'
import { branchMatches, caseMatchesQuery } from '../desktop/src/features/portfolio/matching.ts'

const get = 'settings.portfolio.get'
const update = 'settings.portfolio.update'
const config = {
  filter: 'mine',
  view: 'followup',
  query: '虚构检索',
  owner: '本人',
  kind: '诉讼',
  issue: 'blocked',
  sort: [{ key: 'date', direction: -1 }],
  columns: ['stage', 'date'],
}
const view = { id: 'view-1', name: '本人待办', config }

test('保存、更新、默认、移除与工作区隔离，不覆盖侧栏', async (t) => {
  const { req, home } = client(t)
  const snapshot = req('app.snapshot')
  const path = join(snapshot.workspace, 'preferences.sqlite')
  assert.deepEqual(req(get), { revision: 0, views: [], defaultId: null })
  assert.equal(existsSync(path), false)
  const sidebar = req('settings.sidebar.update', { revision: 0, hidden: ['calendar'] })
  const saved = req(update, { revision: 0, views: [view], defaultId: view.id })
  assert.equal(saved.revision, 1)
  assert.deepEqual(req(get), saved)
  assert.deepEqual(req('settings.sidebar.get'), sidebar)
  const personal = new SuitAgent({ executable: cli, home })
  assert.deepEqual(await personal.call(get), { revision: 0, views: [], defaultId: null })
  const revised = req(update, {
    ...saved,
    views: [{ ...view, name: '改名', config: { ...config, query: '' } }],
  })
  assert.equal(revised.revision, 2)
  assert.deepEqual(req(update, revised), revised)
  assert.deepEqual(req(update, { ...revised, views: [], defaultId: null }), {
    revision: 3,
    views: [],
    defaultId: null,
  })
  assert.deepEqual(req('settings.sidebar.get'), sidebar)
})

test('同版本并发只接受一次，校验未知字段、重复和受托权限', async (t) => {
  const { req, parallel } = client(t)
  const results = await Promise.allSettled([
    parallel(update, { revision: 0, views: [view], defaultId: null }),
    parallel(update, { revision: 0, views: [{ ...view, id: 'other' }], defaultId: null }),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const saved = req(get)
  assert.match(req(update, { revision: 0, views: [], defaultId: null }, undefined, true), /别处/)
  for (const payload of [
    { ...saved, defaultId: 'missing' },
    { ...saved, views: [view, view] },
    { ...saved, views: [{ ...view, config: { ...config, fullCase: '不应保存' } }] },
    { ...saved, views: [{ ...view, config: { ...config, columns: ['name'] } }] },
    { ...saved, views: [{ ...view, config: { ...config, sort: [{ key: 'date', direction: 0 }] } }] },
    { ...saved, surprise: true },
  ])
    req(update, payload, undefined, true)
  const [m] = req('matter.list')
  const { token } = req('grant.create', { id: m.id, label: '虚构', scope: 'read', hours: 1 })
  req(get, {}, token, true)
  req(update, saved, token, true)
  assert.deepEqual(req(get), saved)
})

test('异常设置库保留原件，空库可恢复', (t) => {
  const { req } = client(t)
  const path = join(req('app.snapshot').workspace, 'preferences.sqlite')
  writeFileSync(path, '')
  assert.deepEqual(req(get), { revision: 0, views: [], defaultId: null })
  assert.equal(req(update, { revision: 0, views: [view], defaultId: null }).revision, 1)
})

test('损坏文件不会被覆盖', (t) => {
  const { req } = client(t)
  const path = join(req('app.snapshot').workspace, 'preferences.sqlite')
  const contents = '虚构损坏设置库'
  writeFileSync(path, contents)
  req(get, {}, undefined, true)
  req(update, { revision: 0, views: [view], defaultId: null }, undefined, true)
  assert.equal(readFileSync(path, 'utf8'), contents)
})

test('组合筛选和程序检索落在同一程序', () => {
  const m = { name: '虚构青禾案', client: '虚构客户' }
  const a = { name: '一审', stage: '办理', blocker: '待核', next: '提交答复', owner: '本人' }
  const b = { name: '保全', stage: '办理', blocker: '', next: '检索二号', owner: '他人' }
  const criteria = { owner: '本人', issue: 'blocked', filter: 'all', query: '检索二号' }
  assert.equal(caseMatchesQuery(m, criteria.query), false)
  assert.equal(
    branchMatches(m, a, criteria, () => true),
    false,
  )
  assert.equal(
    branchMatches(m, b, criteria, () => true),
    false,
  )
  assert.equal(
    branchMatches(m, a, { ...criteria, query: '青禾' }, () => true),
    true,
  )
  assert.equal(
    branchMatches(m, b, { ...criteria, query: '青禾' }, () => true),
    false,
  )
  assert.equal(
    branchMatches(m, b, { ...criteria, owner: '', issue: '', query: '检索二号' }, () => true),
    true,
  )
})
