import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { client } from './support.mjs'

function setup(req) {
  const m = req('matter.list').find((x) => x.records.some((r) => r.review?.action === '提交'))
  const r = m.records.find((x) => x.review?.action === '提交')
  return {
    m,
    r,
    draft: {
      id: m.id,
      draftId: `review-draft-${randomUUID()}`,
      revision: 0,
      branchId: r.branchId,
      recordId: r.id,
      reference: r.reference,
      action: '退回',
      fields: { note: '虚构意见', owner: '我', reviewAt: '2026-12-30' },
    },
  }
}
test('草稿跨进程、按版本防覆盖、绑定案卷且受托不可读取', (t) => {
  const { req } = client(t)
  const { m, draft } = setup(req)
  req('review.draft.put', { ...draft, actor: '冒用' }, undefined, true)
  const saved = req('review.draft.put', draft)
  assert.equal(saved.revision, 1)
  assert.equal(req('review.draft.list', { id: m.id })[0].fields.note, '虚构意见')
  req('review.draft.put', { ...draft, revision: 0, fields: { note: '另窗口' } }, undefined, true)
  req(
    'review.draft.put',
    { ...draft, revision: 1, reference: { ...draft.reference, path: '其他文件' } },
    undefined,
    true,
  )
  const other = req('matter.list').find((x) => x.id !== m.id)
  req('review.draft.put', { ...draft, id: other.id, revision: 1 }, undefined, true)
  const grant = req('grant.create', { id: m.id, label: '虚构', scope: 'record', hours: 1 })
  req('review.draft.list', { id: m.id }, grant.token, true)
  req('grant.revoke', { grantId: grant.grantId })
  req('review.draft.list', { id: m.id }, grant.token, true)
  assert.equal(req('review.draft.put', { ...draft, revision: 1, fields: { note: '续写' } }).revision, 2)
  req('review.draft.delete', { id: m.id, draftId: draft.draftId, revision: 1 }, undefined, true)
  req('review.draft.delete', { id: m.id, draftId: draft.draftId, revision: 2 })
  assert.deepEqual(req('review.draft.list', { id: m.id }), [])
})
test('换版、已处理和提交回执均不自动恢复；意见保留', (t) => {
  const { req } = client(t)
  const { m, r, draft } = setup(req)
  req('review.draft.put', draft)
  const submitted = req('work.record', {
    id: m.id,
    branchId: r.branchId,
    revision: m.revision,
    requestId: 'test-other-review',
    reference: r.reference,
    review: {
      action: '退回',
      subject: r.review.subject,
      parentId: r.id,
      owner: '我',
      reviewAt: '2026-12-30',
    },
    note: '另一窗口已处理',
    minutes: 0,
  })
  let saved = req('review.draft.list', { id: m.id })
  assert.equal(saved[0].state, 'handled')
  assert.equal(saved[0].fields.note, '虚构意见')
  const fresh = {
    ...draft,
    draftId: `review-draft-${randomUUID()}`,
    recordId: null,
    reference: { ...r.reference, quote: '虚构引文' },
    action: '提交',
  }
  req('review.draft.put', fresh)
  req('work.record', {
    id: m.id,
    branchId: r.branchId,
    revision: submitted.revision,
    requestId: fresh.draftId,
    reference: fresh.reference,
    review: { action: '提交', subject: '虚构标题', owner: '我' },
    note: '提交一次',
    minutes: 0,
  })
  saved = req('review.draft.list', { id: m.id })
  assert.equal(
    saved.some((x) => x.draftId === fresh.draftId),
    false,
  )
  req('review.draft.put', { ...fresh, revision: 1 }, undefined, true)
  writeFileSync(join(m.path, r.reference.path), '虚构新版')
  assert.equal(req('review.draft.list', { id: m.id })[0].state, 'handled')
  const unbound = {
    ...fresh,
    draftId: `review-draft-${randomUUID()}`,
    reference: { path: r.reference.path, version: r.reference.version },
  }
  req('review.draft.put', unbound, undefined, true)
})

test('换版与只读保留旧意见，新版须明确重新关联；工作区隔离', (t) => {
  const first = client(t)
  const second = client(t)
  const { m, r, draft } = setup(first.req)
  first.req('review.draft.put', draft)
  second.req('review.draft.list', { id: m.id }, undefined, true)
  assert.deepEqual(second.req('review.draft.list', { id: second.req('matter.list')[0].id }), [])
  writeFileSync(join(m.path, r.reference.path), '独立虚构新版')
  let row = first.req('review.draft.list', { id: m.id })[0]
  assert.equal(row.state, 'changed')
  assert.equal(row.fields.note, '虚构意见')
  const version = 'sha256:' + createHash('sha256').update('独立虚构新版').digest('hex')
  const newer = {
    ...draft,
    draftId: `review-draft-${randomUUID()}`,
    action: '提交',
    reference: { path: r.reference.path, version, page: r.reference.page },
  }
  first.req('review.draft.put', newer)
  assert.equal(
    first.req('review.draft.list', { id: m.id }).find((x) => x.draftId === newer.draftId).state,
    'ready',
  )
  first.req('matter.update', {
    id: m.id,
    revision: m.revision,
    requestId: `archive-${randomUUID()}`,
    status: 'archived',
  })
  row = first.req('review.draft.list', { id: m.id }).find((x) => x.draftId === newer.draftId)
  assert.equal(row.state, 'readonly')
  first.req('review.draft.put', { ...newer, revision: 1, fields: { note: '被拒绝的变更' } }, undefined, true)
  assert.equal(
    first.req('review.draft.list', { id: m.id }).find((x) => x.draftId === newer.draftId).fields.note,
    '虚构意见',
  )
})

test('异常或符号链接草稿库不覆盖现有文件', (t) => {
  const { req, home } = client(t)
  const { m, draft } = setup(req)
  const target = join(home, '虚构外部文件')
  writeFileSync(target, '必须保留')
  symlinkSync(target, join(home, 'demo', 'review-drafts.sqlite'))
  req('review.draft.put', draft, undefined, true)
  req('review.draft.list', { id: m.id }, undefined, true)
  assert.equal(readFileSync(target, 'utf8'), '必须保留')
})
