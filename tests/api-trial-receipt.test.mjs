import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validApiTrialReceipt, readApiTrial } from '../desktop/src/features/connections/apiTrialReceipt.ts'

const started = Date.parse('2027-01-02T00:00:00.254Z')
const now = started + 2300
const prior = {
  id: 'fixture-api',
  revision: 7,
  kind: 'api',
  name: 'Fictional API',
  preset: 'custom',
  baseUrl: 'https://api.anthropic.com/v1',
  protocol: 'anthropic',
  keyMode: 'session',
  hasKey: true,
  keyState: 'session',
  model: 'current-model',
  models: ['current-model', 'available'],
  status: 'listed',
  modelLifecycle: { 'current-model': 'active', available: 'deprecated', 'old-model': 'retired' },
  modelCapabilities: { 'current-model': { maxOutputTokensParameter: 4096, supportsPdfInput: true } },
  modelsReadAt: '2026-12-21T01:02:03.004Z',
  verifiedAt: null,
  servedModel: null,
}
const valid = {
  ...prior,
  revision: 8,
  status: 'verified',
  verifiedAt: '2027-01-02T00:00:01.123456789+00:00',
  servedModel: 'fictional-served',
}
const check = (value, p = prior) => validApiTrialReceipt(value, p, started, now)
const list = (...profiles) => ({ profiles, presets: [], secureSupported: true })

test('exact new revision and UTC trial touch only verification fields, including prior directory metadata', () => {
  assert(check(valid))
  assert(check({ ...valid, servedModel: null }))
  assert(!check({ ...valid, servedModel: undefined }))
  for (const patch of [
    { id: 'another' },
    { kind: 'harness' },
    { name: 'renamed' },
    { baseUrl: 'https://different.invalid/v1' },
    { preset: 'other' },
    { protocol: 'chat' },
    { model: 'other' },
    { models: ['available'] },
    { keyMode: 'system' },
    { keyState: 'missing' },
    { hasKey: false },
    { revision: 7 },
    { revision: 9 },
    { revision: 8.1 },
    { status: 'listed' },
    { servedModel: [] },
    { servedModel: ' ' },
    { modelsReadAt: '2026-12-22T01:02:03.004Z' },
    { modelLifecycle: undefined },
    { modelLifecycle: { ...prior.modelLifecycle, available: 'active' } },
    { modelCapabilities: undefined },
    { modelCapabilities: { 'current-model': { maxOutputTokensParameter: 4097, supportsPdfInput: true } } },
  ])
    assert(!check({ ...valid, ...patch }), JSON.stringify(patch))
  for (const key of [
    ['none', 'none', false],
    ['system', 'systemReference', true],
  ]) {
    const change = { keyMode: key[0], keyState: key[1], hasKey: key[2] }
    assert(check({ ...valid, ...change }, { ...prior, ...change }))
  }
})

test('wrong time, old trial, overflow and changed shutdown directory never prove fresh verification', () => {
  for (const value of [
    null,
    [],
    prior,
    { id: prior.id },
    { ...valid, verifiedAt: '2027-01-01T23:59:59Z' },
    { ...valid, verifiedAt: '2027-01-02T00:01:00Z' },
    { ...valid, verifiedAt: '2027-01-02T24:00:00Z' },
    { ...valid, verifiedAt: '2027-01-02T00:00:01+01:00' },
  ])
    assert(!check(value))
  assert(!check(valid, { ...prior, status: 'verified', verifiedAt: valid.verifiedAt }))
  assert(!validApiTrialReceipt(valid, prior, started, started - 1))
  assert(
    !check(
      { ...valid, revision: Number.MAX_SAFE_INTEGER + 1 },
      { ...prior, revision: Number.MAX_SAFE_INTEGER },
    ),
  )
  const chat = {
    ...prior,
    protocol: 'chat',
    baseUrl: 'https://api.openai.com/v1',
    models: ['current-model'],
    modelLifecycle: undefined,
    modelCapabilities: undefined,
    modelShutdownDates: { 'current-model': '2028-01-01' },
  }
  const chatReceipt = {
    ...chat,
    revision: 8,
    status: 'verified',
    verifiedAt: valid.verifiedAt,
    servedModel: null,
  }
  assert(check(chatReceipt, chat))
  assert(!check({ ...chatReceipt, modelShutdownDates: { 'current-model': null } }, chat))
})

function fixture({ before = list(prior), after = list(valid), receipt = valid } = {}) {
  let current = true,
    observed = [prior],
    reads = 0,
    requests = 0
  const hooks = {
    current: () => current,
    observedProfiles: () => observed,
    request: async () => {
      requests++
      return receipt
    },
    readBack: async () => {
      reads++
      return reads === 1 ? before : after
    },
    now: () => (reads === 1 && requests === 0 ? started : now),
  }
  return {
    hooks,
    counts: () => ({ reads, requests }),
    leave: () => {
      current = false
    },
    change: () => {
      observed = [{ ...prior, revision: 8 }]
    },
  }
}

test('one test after exact local preflight and exact unique local readback', async () => {
  const f = fixture()
  const result = await readApiTrial(prior, f.hooks)
  assert.equal(result.kind, 'confirmed')
  assert.equal(result.receipt, valid)
  assert.deepEqual(f.counts(), { reads: 2, requests: 1 })
})
test('stale/duplicate/missing prior or changed preflight never issues a test', async () => {
  for (const before of [
    null,
    list(),
    list(prior, prior),
    list({ ...prior, revision: 8 }),
    list({ ...prior, keyState: 'missing' }),
  ]) {
    const f = fixture({ before })
    assert.equal((await readApiTrial(prior, f.hooks)).kind, 'failed')
    assert.equal(f.counts().requests, 0)
  }
  const f = fixture()
  f.leave()
  assert.equal((await readApiTrial(prior, f.hooks)).kind, 'stale')
  assert.deepEqual(f.counts(), { reads: 0, requests: 0 })
})
test('unconfirmed receipt or readback preserves prior and never retries', async () => {
  for (const options of [
    { receipt: prior },
    { receipt: { ...valid, id: 'other' } },
    { after: list(prior) },
    { after: list(valid, valid) },
    { after: list({ ...valid, servedModel: 'changed' }) },
    { after: list({ ...valid, modelLifecycle: undefined }) },
    { after: null },
  ]) {
    const f = fixture(options)
    assert.equal((await readApiTrial(prior, f.hooks)).kind, 'failed')
    assert.equal(f.counts().requests, 1)
  }
  const f = fixture()
  const read = f.hooks.readBack
  let count = 0
  f.hooks.readBack = async () => {
    if (++count === 2) throw Error('fictional readback failure')
    return read()
  }
  assert.equal((await readApiTrial(prior, f.hooks)).kind, 'failed')
  assert.equal(f.counts().requests, 1)
})
test('late receipt, stale visible profile or late readback cannot publish into replacement scope', async () => {
  for (const where of ['preflight', 'request', 'readback', 'visible']) {
    const f = fixture()
    let release
    const held = new Promise((resolve) => {
      release = resolve
    })
    let count = 0
    if (where === 'request') {
      f.hooks.request = () => held
    } else if (where === 'visible') {
      f.hooks.request = () => held
    } else {
      const read = f.hooks.readBack
      f.hooks.readBack = () => (++count === (where === 'preflight' ? 1 : 2) ? held : read())
    }
    const p = readApiTrial(prior, f.hooks)
    await new Promise((resolve) => setImmediate(resolve))
    if (where === 'visible') f.change()
    else f.leave()
    release(
      where === 'request' || where === 'visible' ? valid : where === 'preflight' ? list(prior) : list(valid),
    )
    assert.notEqual((await p).kind, 'confirmed')
  }
})
