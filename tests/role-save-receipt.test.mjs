import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  validRoleSaveReceipt,
  currentSavedRole,
  sameRole,
  roleList,
} from '../desktop/src/features/settings/roleSaveReceipt.ts'
const submitted = { roleId: 'manager', name: 'Fictional', instruction: 'Do not trim  ', revision: 8 }
const receipt = { ...submitted, revision: 9 }
const other = { ...receipt, roleId: 'research' }
test('write receipt must match exact role, intent and next safe revision', () => {
  assert(validRoleSaveReceipt(receipt, submitted))
  for (const wrong of [
    null,
    { ...receipt, roleId: 'writer' },
    submitted,
    { ...receipt, revision: 10 },
    { ...receipt, name: 'Changed' },
    { ...receipt, instruction: 'Do not trim' },
    { ...receipt, revision: NaN },
  ])
    assert(!validRoleSaveReceipt(wrong, submitted))
})
test('only one matching current role and exact revision/content confirms a historical receipt', () => {
  assert.deepEqual(currentSavedRole({ roles: [other, receipt] }, receipt), {
    kind: 'confirmed',
    role: receipt,
  })
  const newer = { ...receipt, revision: 10, instruction: 'Different' }
  assert.deepEqual(currentSavedRole({ roles: [newer, other] }, receipt), { kind: 'changed', role: newer })
  for (const result of [
    null,
    {},
    { roles: [] },
    { roles: [receipt, receipt] },
    { roles: [submitted] },
    { roles: [{ ...receipt, instruction: 'Different' }] },
    { roles: [other] },
  ])
    assert.deepEqual(currentSavedRole(result, receipt), { kind: 'unconfirmed' })
  assert(!sameRole(other, receipt))
  assert.equal(roleList({ roles: [receipt, { ...other, revision: '9' }] }), undefined)
})
