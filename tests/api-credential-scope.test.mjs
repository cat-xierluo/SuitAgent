import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  sameCanonicalCredentialScope,
  inspectCanonicalCredentialScope,
} from '../desktop/src/features/connections/apiCredentialScope.ts'

const original = {
  id: 'fixture-profile',
  revision: 7,
  kind: 'api',
  name: '合成接入',
  preset: 'custom',
  protocol: 'chat',
  baseUrl: 'https://fiction.invalid/v1',
  keyMode: 'session',
  hasKey: true,
  keyState: 'session',
  model: 'fixture-model',
  models: [],
  status: 'saved',
}
const form = {
  id: original.id,
  revision: original.revision,
  preset: original.preset,
  protocol: 'auto',
  keyMode: original.keyMode,
}
const inspection = {
  baseUrl: original.baseUrl,
  protocol: original.protocol,
  host: 'fiction.invalid',
  local: false,
}
const same = (scope = form, parsed = inspection, profiles = [original]) =>
  sameCanonicalCredentialScope(scope, original, parsed, profiles)
const checks = (args = {}) => ({
  inspect: async () => inspection,
  readProfiles: async () => [original],
  current: () => true,
  observedProfiles: () => [original],
  ...args,
})
test('an equivalent canonical scope with a unique matching current revision may retain its recorded credential', () => {
  assert(same())
  assert(same({ ...form, protocol: 'chat' }))
})
test('different address, protocol, preset or credential mode cannot retain the prior credential', () => {
  for (const parsed of [
    null,
    {},
    { ...inspection, baseUrl: 'https://other.invalid/v1' },
    { ...inspection, baseUrl: 'https://fiction.invalid/other' },
    { ...inspection, protocol: 'responses' },
    { ...inspection, host: undefined },
  ])
    assert(!same(form, parsed))
  for (const scope of [
    { ...form, protocol: 'responses' },
    { ...form, preset: 'other' },
    { ...form, keyMode: 'system' },
    { ...form, keyMode: 'none' },
    { ...form, id: 'other' },
    { ...form, revision: 8 },
  ])
    assert(!same(scope))
})
test('missing, duplicate, stale or mismatched stored scope does not prove credential equivalence', () => {
  for (const list of [
    null,
    [],
    [original, original],
    [{ ...original, revision: 8 }],
    [{ ...original, hasKey: false, keyState: 'missing' }],
    [{ ...original, baseUrl: 'https://other.invalid/v1' }],
    [{ ...original, protocol: 'responses' }],
    [{ ...original, preset: 'other' }],
    [{ ...original, keyMode: 'system', keyState: 'systemReference' }],
  ])
    assert(!same(form, inspection, list))
})
test('fresh inspection and local list are required; failures and changed revisions remain different', async () => {
  assert.equal(await inspectCanonicalCredentialScope(form, original, checks()), 'same')
  assert.equal(
    await inspectCanonicalCredentialScope(
      form,
      original,
      checks({
        inspect: async () => {
          throw Error('fixture')
        },
      }),
    ),
    'different',
  )
  assert.equal(
    await inspectCanonicalCredentialScope(
      form,
      original,
      checks({
        readProfiles: async () => {
          throw Error('fixture')
        },
      }),
    ),
    'different',
  )
  assert.equal(
    await inspectCanonicalCredentialScope(
      form,
      original,
      checks({ readProfiles: async () => [{ ...original, revision: 8 }] }),
    ),
    'different',
  )
  let reads = 0
  assert.equal(
    await inspectCanonicalCredentialScope(
      form,
      original,
      checks({
        inspect: async () => ({ ...inspection, baseUrl: 'https://other.invalid/v1' }),
        readProfiles: async () => {
          reads++
          return [original]
        },
      }),
    ),
    'different',
  )
  assert.equal(reads, 0)
})
test('a delayed inspection or profile read cannot authorize a stale form and scope', async () => {
  for (const stage of ['inspect', 'readProfiles']) {
    let live = true,
      release,
      entered
    const ready = new Promise((r) => {
      entered = r
    })
    const deferred = () =>
      new Promise((r) => {
        release = () => r(stage === 'inspect' ? inspection : [original])
        entered()
      })
    const pending = inspectCanonicalCredentialScope(
      form,
      original,
      checks({ current: () => live, [stage]: deferred }),
    )
    await ready
    live = false
    release()
    assert.equal(await pending, 'stale')
  }
  let read = 0
  const r = await inspectCanonicalCredentialScope(
    form,
    original,
    checks({ observedProfiles: () => (++read === 1 ? [original] : [{ ...original, revision: 8 }]) }),
  )
  assert.equal(r, 'different')
})
