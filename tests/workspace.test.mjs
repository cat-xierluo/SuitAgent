import test from 'node:test'
import assert from 'node:assert/strict'
import { client } from './support.mjs'
import { join } from 'node:path'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'

test('从第 2 页退回，一审换经办人，保全不动。换版复核拒绝，旧回执可查', (t) => {
  const { req } = client(t)
  const [m] = req('matter.list')
  const r = m.records.find((r) => r.review?.action === '提交')
  const { path, version } = r.reference
  assert.equal(r.reference.page, 2)
  const file = req('file.read', { id: m.id, path })
  assert.equal(file.version, version)
  assert.equal(file.kind, 'pdf')
  const hits = req('file.search', { id: m.id, query: '签收' }).hits
  assert.ok(hits.some((h) => h.page === 2 && h.version === version))
  const p = {
    id: m.id,
    branchId: r.branchId,
    revision: m.revision,
    minutes: 0,
    requestId: 'return-a1',
    reference: r.reference,
    note: '补充技术验收依据',
    next: '核验签收范围',
    review: { ...r.review, parentId: r.id, action: '退回', owner: '陈律师', reviewAt: '2026-12-25' },
  }
  const next = req('work.record', p)
  assert.deepEqual(next.branches[1], m.branches[1])
  assert.equal(next.branches[0].owner, '陈律师')
  assert.equal(next.branches[0].reviewAt, '2026-12-25')
  assert.equal(next.records[0].reference.page, 2)
  req('work.record', { ...p, requestId: 'repeat', revision: next.revision }, undefined, true)
  const original = join(m.path, path)
  writeFileSync(original, '虚构替代版')
  const replay = req('work.record', p)
  assert.deepEqual(replay, next)
  assert.match(
    req('work.record', { ...p, requestId: 'stale', revision: next.revision }, undefined, true),
    /换版/,
  )
  assert.equal(req('matter.get', { id: m.id }).revision, next.revision)
})
test('正式日程写回原卷，独立咨询不会建案，写作排期不更改期限或工时', (t) => {
  const { req } = client(t)
  const [m] = req('matter.list')
  const common = {
    id: '',
    branchId: m.branches[0].id,
    kind: '庭审',
    start: '2027-01-06T09:00',
    end: '2027-01-06T11:00',
    title: '证据交换',
    notes: '',
    remindAt: '',
    revision: 0,
  }
  const p = { id: m.id, event: common, revision: m.revision, requestId: 'hearing' }
  const updated = req('matter.event.save', p)
  assert.deepEqual(updated, req('matter.event.save', p))
  const planned = updated.events[0]
  const file = JSON.parse(readFileSync(join(m.path, '案卷台账.json'), 'utf8')).matter
  assert.deepEqual(file.events, [planned])
  req('calendar.save', { ...planned, fromMatter: true, requestId: 'no' }, undefined, true)
  req('calendar.delete', { id: planned.id, revision: 1, requestId: 'no-2' }, undefined, true)
  let e = req('calendar.save', {
    ...common,
    matterId: '',
    branchId: '',
    kind: '咨询',
    title: '未建案咨询',
    requestId: 'consult',
  })
  assert.ok(e.id)
  const w = req('calendar.save', {
    ...common,
    matterId: m.id,
    kind: '写作',
    title: '撰写答复稿',
    requestId: 'writing',
  })
  req('calendar.save', { ...w, start: '2027-01-07T08:00', end: '2027-01-07T10:00', requestId: 'move' })
  assert.equal(req('calendar.list').length, 3)
  assert.equal(req('matter.list').length, 4)
  assert.deepEqual(req('matter.get', { id: m.id }), updated)
  assert.deepEqual(updated.records, m.records)
  assert.deepEqual(updated.branches, m.branches)
  const repaired = req('matter.event.delete', {
    id: m.id,
    revision: updated.revision,
    event: { id: planned.id, revision: 1 },
    requestId: 'cancel',
  })
  assert.equal(repaired.events?.length || 0, 0)
  assert.equal(req('calendar.list').length, 2)
})
test('复制材料不会覆盖同名文件，移动后检索找到原件的新位置', (t) => {
  const { req, home } = client(t, false)
  const m = req('matter.create', {
    name: '中文材料',
    kind: '非诉',
    client: '测试客户',
    branchName: '咨询',
    requestId: 'case',
  })
  const source = join(home, '现场笔记.md')
  writeFileSync(source, '签收和验收分开记录')
  const p = { id: m.id, revision: 1, sources: [source] }
  let v = req('file.import', p)
  assert.equal(v.saved[0].created, true)
  assert.equal(req('file.import', p).saved[0].created, false)
  writeFileSync(source, '另一份记录')
  assert.equal(req('file.import', p).rejected.length, 1)
  const q = { id: m.id, query: '验收' }
  const dest = join(m.path, v.saved[0].path)
  assert.equal(req('file.search', q).hits[0].path, v.saved[0].path)
  renameSync(dest, join(m.path, '证据.md'))
  assert.equal(req('file.search', q).hits[0].path, '证据.md')
  assert.equal(readFileSync(source, 'utf8'), '另一份记录')
  req('file.read', { id: m.id, path: '../现场笔记.md' }, undefined, true)
})

test('同程序有两处待复核，通过一处仍显示另一处回看日，换版可以重提', (t) => {
  const { req } = client(t)
  const m = req('matter.list')[0]
  const pending = m.records.find((r) => r.review?.action === '提交')
  const work = {
    id: m.id,
    branchId: pending.branchId,
    note: '请核对',
    reference: pending.reference,
    minutes: 0,
  }
  const added = req('work.record', {
    ...work,
    requestId: 'extra',
    revision: m.revision,
    next: '另核落款',
    review: { action: '提交', subject: '落款', owner: '我', reviewAt: '2031-06-18' },
  })
  const after = req('work.record', {
    ...work,
    requestId: 'accept-first',
    revision: added.revision,
    review: { action: '通过', subject: '一审', parentId: pending.id },
  })
  assert.equal(after.branches[0].reviewAt, '2031-06-18')
  assert.equal(after.branches[0].stage, '待复核')
  assert.equal(after.branches[0].next, '另核落款')
  const f = work.reference.path
  writeFileSync(join(m.path, f), '已替换虚构文件')
  const { version } = req('file.read', { id: m.id, path: f })
  const replaced = req('work.record', {
    ...work,
    reference: { path: f, version },
    requestId: 'replace',
    revision: after.revision,
    review: {
      action: '提交',
      subject: '落款复核',
      parentId: added.records[0].id,
      owner: '我',
      reviewAt: '2031-06-20',
    },
  })
  assert.equal(replaced.records[0].reference.version, version)
  assert.equal(replaced.branches[0].reviewAt, '2031-06-20')
})
