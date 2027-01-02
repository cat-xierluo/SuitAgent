import assert from 'node:assert/strict'
import test from 'node:test'
import {
  acceptSaved,
  blankContacts,
  readHits,
  readProfile,
  sameFields,
} from '../desktop/src/features/case-contacts/contract.ts'

const token = 'a'.repeat(64)
const initial = {
  id: 'fictional-matter',
  branchId: 'fictional-proceeding-two',
  revision: 0,
  matterToken: token,
  editable: true,
  fields: blankContacts(),
}

test('private receipt binds exact procedure and accepted revision, token and all six fields', () => {
  const loaded = readProfile(initial, initial.id, initial.branchId)
  assert.ok(loaded)
  const fields = { ...blankContacts(), courtCaseNo: '[2026]虚构执恢号', judgePhone: '000-0000-111' }
  const saved = { ...initial, revision: 1, fields }
  assert.deepEqual(acceptSaved(saved, loaded, fields), saved)
  for (const bad of [
    { ...saved, id: 'different' },
    { ...saved, branchId: 'fictional-proceeding-one' },
    { ...saved, revision: 0 },
    { ...saved, revision: 2 },
    { ...saved, matterToken: 'b'.repeat(64) },
    { ...saved, editable: false },
    { ...saved, fields: { ...fields, judgePhone: 'different' } },
    { ...saved, fields: { ...fields, unexpected: 'extra' } },
  ])
    assert.equal(acceptSaved(bad, loaded, fields), undefined)
  assert.equal(sameFields(fields, { ...fields }), true)
})

test('raw-number search returns independent explicit choices, rejects case/branch mismatch and duplicates', () => {
  const ids = ['first', 'restore-one', 'restore-two']
  const make = (branchId, courtCaseNo) => ({
    id: 'matter',
    branchId,
    name: '虚构恢复执行',
    courtCaseNo,
  })
  const hits = [make(ids[1], '[2026]虚构执恢号'), make(ids[2], '（2026）虚构执恢号')]
  assert.deepEqual(readHits(hits, 'matter', ids, '执恢'), hits)
  assert.equal(readHits([hits[0], hits[0]], 'matter', ids, '执恢'), undefined)
  assert.equal(readHits([{ ...hits[0], id: 'other' }], 'matter', ids, '执恢'), undefined)
  assert.equal(readHits([make('unknown', '虚构执恢')], 'matter', ids, '执恢'), undefined)
  assert.equal(readHits(hits, 'matter', ids, '（2026）'), undefined)
  assert.deepEqual(readHits([hits[1]], 'matter', ids, '（2026）'), [hits[1]])
})
