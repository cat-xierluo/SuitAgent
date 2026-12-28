import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { client } from './support.mjs'

const source = readFileSync(new URL('../desktop/src/model.ts', import.meta.url), 'utf8')
const compiled = ts
  .transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  .outputText.replace("import { invoke } from '@tauri-apps/api/core';", 'const invoke = () => {};')
  .replace("'./assignee.ts'", JSON.stringify(new URL('../desktop/src/assignee.ts', import.meta.url).href))
  .replace("'./i18n'", JSON.stringify(new URL('../desktop/src/i18n/index.ts', import.meta.url).href))
const { actions, branchAction, lastEffectiveAction } = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled).toString('base64')
)

test('今日工作中的本人判断覆盖三种界面语言，原样保留负责人', () => {
  for (const name of ['我', '本人', 'Me', 'myself', '私', '自分']) {
    const row = {
      owner: name,
      next: '已指定下一步',
      due: '',
      reviewAt: '',
      blocker: '',
      stage: '',
      done: false,
    }
    assert.equal(branchAction(row).mine, true, name)
    assert.equal(row.owner, name)
  }
  assert.equal(
    branchAction({
      owner: 'Team',
      next: '已指定下一步',
      due: '',
      reviewAt: '',
      blocker: '',
      stage: '',
      done: false,
    }).mine,
    false,
  )
})

test('汇聚程序原因、有效动作和个人决定，完成一项不消除其他原因', () => {
  const b = {
    id: 'b',
    name: '一审',
    owner: '同事',
    next: '跟进',
    blocker: '等待材料',
    reviewAt: '2026-12-01',
    due: '',
    done: false,
  }
  const m = {
    id: 'm',
    name: '虚构案',
    status: 'active',
    revision: 1,
    branches: [b],
    records: [
      { branchId: 'b', createdAt: '2026-12-01T09:00' },
      { branchId: 'b', createdAt: '2026-12-20T09:00', review: { action: '摘录' } },
      { branchId: 'other', createdAt: '2026-12-25T09:00' },
    ],
  }
  const at = new Date(2026, 11, 25, 12)
  const pref = { id: 'm', branchId: 'b', revision: 1, days: 10, decision: '选择方案' }
  assert.equal(lastEffectiveAction(m, 'b'), '2026-12-01T09:00')
  let rows = actions([m], at, [pref])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].mine, true)
  assert.deepEqual(rows[0].reasons, ['已到回看日', '待核实', '待我决定', '久未跟进'])
  rows = actions([{ ...m, branches: [{ ...b, blocker: '' }] }], at, [{ ...pref, decision: '' }])
  assert.deepEqual(rows[0].reasons, ['已到回看日', '久未跟进'])
  assert.equal(actions([{ ...m, status: 'archived' }], at, [pref]).length, 0)
  assert.equal(actions([{ ...m, branches: [{ ...b, done: true }] }], at, [pref]).length, 0)
  assert.deepEqual(actions([{ ...m, error: '不可读' }], at, [pref])[0].reasons, ['原卷待核'])
  assert.equal(actions([{ ...m, branches: [{ ...b, blocker: '', reviewAt: '' }] }], at, []).length, 0)
  assert.deepEqual(
    actions([{ ...m, records: [], branches: [{ ...b, blocker: '', reviewAt: '' }] }], at, [
      { ...pref, decision: '' },
    ])[0].reasons,
    ['有效动作日期待核'],
  )
  assert.equal(
    actions([{ ...m, branches: [{ ...b, blocker: '', reviewAt: '' }] }], at, [
      { ...pref, days: 30, decision: '' },
    ]).length,
    0,
  )
})

test('个人关注独立存储、CAS、身份与案程序绑定', async (t) => {
  const { req, parallel } = client(t)
  const snapshot = req('app.snapshot')
  const m = snapshot.matters.find((x) => !x.error && x.branches.some((b) => !b.done))
  const b = m.branches.find((x) => !x.done)
  assert.deepEqual(req('attention.list'), [])
  assert.equal(existsSync(join(snapshot.workspace, 'attention.sqlite')), false)
  const item = { id: m.id, branchId: b.id, revision: 0, days: 7, decision: '请本人决定' }
  for (const bad of [
    { ...item, days: 0 },
    { ...item, branchId: 'missing' },
    { ...item, actor: '伪造' },
    { ...item, decision: null },
  ])
    req('attention.put', bad, undefined, true)
  const results = await Promise.allSettled([
    parallel('attention.put', item),
    parallel('attention.put', { ...item, decision: '另一个决定' }),
  ])
  assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1)
  const [saved] = req('attention.list')
  assert.equal(saved.revision, 1)
  assert.deepEqual(req('app.snapshot').attention, [saved])
  assert.deepEqual(req('matter.get', { id: m.id }), m)
  req('attention.put', item, undefined, true)
  const other = snapshot.matters.find((x) => x.id !== m.id)
  req('attention.put', { ...item, id: other.id, revision: 0 }, undefined, true)
  const grant = req('grant.create', { id: m.id, label: '虚构', scope: 'record', hours: 1 })
  req('attention.list', {}, grant.token, true)
  req('attention.put', { ...saved, decision: '' }, grant.token, true)
  const handled = req('attention.put', { ...saved, decision: '' })
  assert.equal(handled.days, 7)
  assert.equal(handled.revision, 2)
  assert.equal(req('attention.list')[0].decision, '')
})

const draftSource = readFileSync(new URL('../desktop/src/attentionDraft.ts', import.meta.url), 'utf8')
const draftJs = ts.transpileModule(draftSource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const { attentionDraft, attentionObserve, attentionKeepMine, markAttentionDirty, attentionDirtyBranch } =
  await import('data:text/javascript;base64,' + Buffer.from(draftJs).toString('base64'))

test('关注草稿遇到新版保留输入，只有看过新版后才能选择以新版为基础', () => {
  const initial = { id: 'a', branchId: 'b', revision: 1, days: 7, decision: '原决定' }
  const next = { ...initial, revision: 2, days: 14, decision: '同事窗口的新内容' }
  const mine = { ...attentionDraft(initial), days: '30', decision: '我的内容', dirty: true }
  const conflict = attentionObserve(mine, next)
  assert.equal(conflict.conflict, true)
  assert.equal(conflict.decision, '我的内容')
  assert.deepEqual(conflict.latest, next)
  assert.equal(attentionKeepMine({ ...conflict, latest: undefined }).conflict, true)
  const rebased = attentionKeepMine(conflict)
  assert.equal(rebased.revision, 2)
  assert.equal(rebased.decision, '我的内容')
  assert.equal(rebased.dirty, true)
  assert.equal(rebased.conflict, false)
  assert.equal(attentionObserve(rebased, initial), rebased)
  assert.equal(attentionObserve({ ...rebased, busy: true }, { ...next, revision: 3 }).revision, 2)
  assert.equal(attentionDraft(next).decision, '同事窗口的新内容')
})

test('未保存保护按案卷和程序分别登记及解除', () => {
  const registry = new Map()
  markAttentionDirty(registry, 'a', 'one', true)
  markAttentionDirty(registry, 'a', 'two', true)
  markAttentionDirty(registry, 'b', 'one', true)
  assert.equal(attentionDirtyBranch(registry, 'a'), 'one')
  markAttentionDirty(registry, 'a', 'one', false)
  assert.equal(attentionDirtyBranch(registry, 'a'), 'two')
  assert.equal(attentionDirtyBranch(registry, 'b'), 'one')
  markAttentionDirty(registry, 'a', 'two', false)
  assert.equal(registry.has('a'), false)
  assert.equal(registry.has('b'), true)
})

test('无记录和无效日期不会变成有效动作', () => {
  assert.equal(lastEffectiveAction({ records: [] }, 'b'), undefined)
  assert.equal(
    lastEffectiveAction({ records: [{ branchId: 'b', createdAt: '2026-02-31T10:00' }] }, 'b'),
    undefined,
  )
  assert.equal(
    lastEffectiveAction(
      { records: [{ branchId: 'b', createdAt: '2026-12-01T10:00', review: { action: '摘录' } }] },
      'b',
    ),
    undefined,
  )
})
