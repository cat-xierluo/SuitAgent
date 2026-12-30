import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { client } from './support.mjs'
import {
  checkedInspection,
  proposalInspectionScope,
} from '../desktop/src/features/calendar/proposalInspectionContract.ts'

const matter = { id: 'synthetic-a', revision: 3 }
const snapshot = {
  workspace: '/synthetic/workspace',
  demo: false,
  matters: [matter],
  calendarProposalInspection: 1,
}
const scope = proposalInspectionScope(snapshot, matter, false, true)
const response = {
  id: matter.id,
  matterRevision: 3,
  previewOnly: true,
  canApply: false,
  adoptionConfirmed: false,
  pending: 0,
  items: [],
  truncated: false,
}
test('只接受当前已取得的精确本人快照能力与案卷修订', () => {
  assert.deepEqual(scope, {
    id: matter.id,
    matterRevision: 3,
    expectedWorkspace: snapshot.workspace,
    expectedDemo: false,
  })
  for (const marker of [undefined, null, '1', 0, 2, true])
    assert.equal(
      proposalInspectionScope({ ...snapshot, calendarProposalInspection: marker }, matter, false, true),
      undefined,
    )
  for (const invalid of [
    null,
    { ...snapshot, workspace: '' },
    { ...snapshot, demo: true },
    { ...snapshot, demo: undefined },
    { ...snapshot, matters: [] },
    { ...snapshot, matters: [{ ...matter, revision: 4 }] },
    { ...snapshot, matters: [{ ...matter, error: '虚构错误' }] },
  ])
    assert.equal(proposalInspectionScope(invalid, matter, false, true), undefined)
  assert.equal(proposalInspectionScope(snapshot, { ...matter, error: '缓存' }, false, true), undefined)
  assert.equal(proposalInspectionScope(snapshot, matter, false, false), undefined)
  assert.equal(proposalInspectionScope(snapshot, { ...matter, revision: 0 }, false, true), undefined)
})
test('只读结果顶层回执范围、标记、数量与历史格式不符时整体拒绝', () => {
  assert.deepEqual(checkedInspection(response, scope), { pending: 0, items: [], truncated: false })
  for (const invalid of [
    null,
    { ...response, id: 'synthetic-b' },
    { ...response, matterRevision: 4 },
    { ...response, previewOnly: false },
    { ...response, canApply: true },
    { ...response, adoptionConfirmed: true },
    { ...response, truncated: undefined },
    { ...response, pending: 1 },
    { ...response, items: [{}] },
    { ...response, items: Array(101).fill({}) },
  ])
    assert.equal(checkedInspection(invalid, scope), undefined)
  const fields = {
    title: '虚构庭审',
    start: '2030-01-05T09:00',
    end: null,
    source: { kind: 'manual', note: '虚构' },
  }
  const item = {
    id: matter.id,
    proposalId: 'calendar-proposal-synthetic',
    revision: 1,
    status: 'pending',
    preview: { ...fields, id: matter.id, kind: '庭审', matterRevision: 3, missing: ['end'] },
    sourceStatus: 'manual',
    matterChanged: false,
    branchAvailable: true,
    historyCoverageComplete: true,
    sourceHistory: [{ ...fields, revision: 1, sourceStatus: 'historical-not-rechecked' }],
    previousPreview: null,
  }
  const valid = { ...response, pending: 1, items: [item] }
  assert.equal(checkedInspection(valid, scope).items[0].preview.end, null)
  for (const invalid of [
    { ...item, id: 'other' },
    { ...item, status: 'adopted' },
    { ...item, sourceStatus: 'verified-current-file' },
    { ...item, preview: { ...item.preview, id: 'other' } },
    { ...item, preview: { ...item.preview, missing: [] } },
    { ...item, preview: { ...item.preview, start: '2030-02-30T09:00' } },
    { ...item, sourceHistory: [] },
    { ...item, sourceHistory: [{ ...item.sourceHistory[0], sourceStatus: 'verified-current-file' }] },
  ])
    assert.equal(checkedInspection({ ...valid, items: [invalid] }, scope), undefined)
  assert.equal(checkedInspection({ ...valid, items: [item, item], pending: 2 }, scope), undefined)
})
test('真实 CLI 返回的空库与候选历史投影可直接由界面只读合同验证', (t) => {
  const c = client(t, false)
  const baseDir = join(c.home, 'synthetic-case')
  mkdirSync(baseDir)
  const m = c.req('matter.create', {
    requestId: 'synthetic-ui',
    name: '虚构案卷',
    client: '虚构主体',
    kind: '诉讼',
    branchName: '一审',
    baseDir,
  })
  function files() {
    const result = []
    function walk(dir) {
      for (const name of readdirSync(dir).sort()) {
        const path = join(dir, name)
        result.push([
          path,
          statSync(path).isDirectory()
            ? 'dir'
            : createHash('sha256').update(readFileSync(path)).digest('hex'),
        ])
        if (statSync(path).isDirectory()) walk(path)
      }
    }
    walk(c.home)
    return result
  }
  const snap = c.req('app.snapshot')
  const actual = proposalInspectionScope(snap, m, false, true)
  assert.ok(actual)
  const before = files()
  const empty = checkedInspection(c.req('calendar.proposal.inspect', actual), actual)
  assert.deepEqual(empty, { pending: 0, items: [], truncated: false })
  assert.deepEqual(files(), before)
  const proposed = {
    id: m.id,
    branchId: m.branches[0].id,
    title: '虚构庭期候选',
    start: '2030-01-05T09:00',
    end: null,
    source: { kind: 'manual', note: '虚构依据' },
  }
  const p = c.req('calendar.proposal.preview', proposed)
  const manual = c.req('calendar.proposal.stage', {
    ...proposed,
    stamp: p.stamp,
    requestId: 'synthetic-ui-stage',
    confirm: true,
  })
  const stored = files()
  const result = checkedInspection(c.req('calendar.proposal.inspect', actual), actual)
  assert.ok(result)
  assert.equal(result.pending, 1)
  assert.equal(result.items[0].preview.title, proposed.title)
  assert.equal(result.items[0].preview.end, null)
  assert.equal(result.items[0].sourceHistory.length, 1)
  assert.deepEqual(files(), stored)

  const shifted = {
    ...proposed,
    start: '2030-01-05T10:00',
    proposalId: manual.proposalId,
    revision: manual.revision,
  }
  const shift = c.req('calendar.proposal.preview', shifted)
  c.req('calendar.proposal.revise', {
    ...shifted,
    stamp: shift.stamp,
    requestId: 'synthetic-ui-shift',
    confirm: true,
  })
  const afterShift = files()
  const shiftedResult = checkedInspection(c.req('calendar.proposal.inspect', actual), actual)
  const revised = shiftedResult.items.find((i) => i.proposalId === manual.proposalId)
  assert.equal(revised.preview.start, shifted.start)
  assert.deepEqual(
    revised.sourceHistory.map((h) => h.start),
    [proposed.start, shifted.start],
  )
  assert.deepEqual(files(), afterShift)

  const path = 'synthetic-notice.txt'
  const quote = '虚构通知：2030年1月5日'
  writeFileSync(join(m.path, path), quote)
  const file = {
    ...proposed,
    source: { kind: 'file', path, version: c.req('file.excerpt', { id: m.id, path }).version, quote },
  }
  const f = c.req('calendar.proposal.preview', file)
  const staged = c.req('calendar.proposal.stage', {
    ...file,
    stamp: f.stamp,
    requestId: 'synthetic-ui-file',
    confirm: true,
  })
  const fileBefore = files()
  const current = checkedInspection(c.req('calendar.proposal.inspect', actual), actual)
  assert.equal(
    current.items.find((i) => i.proposalId === staged.proposalId).sourceStatus,
    'verified-current-file',
  )
  assert.deepEqual(files(), fileBefore)
  writeFileSync(join(m.path, path), '虚构通知已变化')
  const changedBefore = files()
  const changed = checkedInspection(c.req('calendar.proposal.inspect', actual), actual)
  assert.equal(changed.items.find((i) => i.proposalId === staged.proposalId).sourceStatus, 'unverified')
  assert.deepEqual(files(), changedBefore)
  c.req('calendar.proposal.withdraw', {
    id: m.id,
    proposalId: staged.proposalId,
    revision: staged.revision,
    requestId: 'synthetic-ui-withdraw',
    confirm: true,
  })
  const withdrawnBefore = files()
  const withdrawn = checkedInspection(c.req('calendar.proposal.inspect', actual), actual)
  const historic = withdrawn.items.find((i) => i.proposalId === staged.proposalId)
  assert.equal(historic.status, 'withdrawn')
  assert.equal(historic.sourceHistory.at(-1).revision, historic.revision - 1)
  assert.deepEqual(files(), withdrawnBefore)
})
