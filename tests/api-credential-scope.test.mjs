import test from 'node:test'
import assert from 'node:assert/strict'
import {
  sameCanonicalCredentialScope,
  inspectCanonicalCredentialScope,
} from '../desktop/src/features/connections/apiCredentialScope.ts'
const original = {
  id: 'fictional-profile',
  revision: 2,
  kind: 'api',
  name: 'Fictional profile',
  preset: 'custom',
  baseUrl: 'https://fictional.invalid/v1',
  protocol: 'chat',
  keyMode: 'session',
  hasKey: true,
  keyState: 'session',
  models: [],
  model: '',
  status: 'saved',
}
const form = {
  id: original.id,
  revision: original.revision,
  preset: original.preset,
  baseUrl: original.baseUrl + '/chat/completions/',
  protocol: 'auto',
  keyMode: 'session',
}
const receipt = { baseUrl: original.baseUrl, protocol: 'chat', host: 'fictional.invalid', local: false }
const check = (f = form, o = original, r = receipt, p = [original]) =>
  sameCanonicalCredentialScope(f, o, r, p)
test('only exact canonical scope, existing state, unique current revision allows equivalent UI save', () => {
  assert.equal(check(), true)
  for (const patch of [
    { baseUrl: 'https://other.invalid/v1' },
    { baseUrl: 'https://fictional.invalid/v2' },
    { protocol: 'responses' },
    { preset: 'other' },
    { keyMode: 'system' },
    { revision: 3 },
    { id: 'other' },
  ])
    assert.equal(check({ ...form, ...patch }), false)
  for (const patch of [
    { revision: 3 },
    { hasKey: false },
    { keyState: 'missing' },
    { keyMode: 'system' },
    { preset: 'other' },
  ])
    assert.equal(check(form, original, receipt, [{ ...original, ...patch }]), false)
  assert.equal(check(form, original, receipt, [original, original]), false)
  assert.equal(check(form, original, { ...receipt, local: true }), false)
  assert.equal(check(form, original, { ...receipt, baseUrl: 'https://other.invalid/v1' }), false)
  assert.equal(
    check({ ...form, baseUrl: 'https://fictional.invalid/v1/chat/completions', protocol: 'chat' }),
    true,
  )
})
test('credential modes and provider-specific canonical route remain distinct', () => {
  const system = { ...original, keyMode: 'system', keyState: 'systemReference' }
  assert.equal(check({ ...form, keyMode: 'system' }, system, receipt, [system]), true)
  assert.equal(check({ ...form, keyMode: 'system' }, system, receipt, [{ ...system, hasKey: false }]), false)
  const root = { ...original, baseUrl: 'https://api.deepseek.com', preset: 'deepseek' }
  const inspect = { baseUrl: root.baseUrl, protocol: 'chat', host: 'api.deepseek.com', local: false }
  const request = { ...form, baseUrl: 'https://api.deepseek.com/chat/completions', preset: root.preset }
  assert.equal(check(request, root, inspect, [root]), true)
  assert.equal(
    check({ ...request, baseUrl: 'https://api.deepseek.com/v1/chat/completions' }, root, inspect, [root]),
    false,
  )
})
test('fresh inspection and profile reread both required; delayed scope changes stop', async () => {
  let reads = 0,
    current = true,
    observed = [original]
  const run = (overrides = {}) =>
    inspectCanonicalCredentialScope(form, original, {
      inspect: async () => receipt,
      readProfiles: async () => {
        reads++
        return [original]
      },
      observedProfiles: () => observed,
      current: () => current,
      ...overrides,
    })
  assert.equal(await run(), 'same')
  assert.equal(reads, 1)
  assert.equal(
    await run({
      inspect: async () => {
        throw Error('not available')
      },
    }),
    'different',
  )
  assert.equal(await run({ readProfiles: async () => [{ ...original, revision: 3 }] }), 'different')
  assert.equal(
    await run({
      readProfiles: async () => {
        observed = [{ ...original, revision: 3 }]
        return [original]
      },
    }),
    'different',
  )
  observed = [original]
  let finish
  const pending = run({
    inspect: () =>
      new Promise((r) => {
        finish = r
      }),
  })
  current = false
  finish(receipt)
  assert.equal(await pending, 'stale')
  current = true
  let release
  const pendingRead = run({
    readProfiles: () =>
      new Promise((r) => {
        release = r
      }),
  })
  await Promise.resolve()
  current = false
  release([original])
  assert.equal(await pendingRead, 'stale')
  assert.equal(reads, 1)
})
