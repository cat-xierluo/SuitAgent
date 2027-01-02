import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  canReadModelCatalog,
  changedKnownRetiredModel,
  currentCatalogProfile,
  validModelCatalogReceipt,
  readModelCatalog,
} from '../desktop/src/features/connections/modelCatalogReceipt.ts'
const prior = {
  revision: 7,
  kind: 'api',
  protocol: 'chat',
  preset: 'custom',
  baseUrl: 'https://fiction.invalid/v1',
  keyMode: 'session',
  hasKey: true,
  keyState: 'session',
  model: 'manual-model',
  models: ['old-catalog'],
  status: 'listed',
  verifiedAt: null,
  servedModel: null,
  id: 'fixture-profile',
  name: '合成接入',
}
const good = { ...prior, revision: 8, models: ['catalog-a', 'catalog-b'], status: 'listed' }
const list = (p) => ({ profiles: [p], presets: [], secureSupported: false })
const check = (value, p = prior) => validModelCatalogReceipt(value, p)
test('fresh directory retains manually supplied default; only genuinely empty selection takes first model', () => {
  assert(check(good))
  const empty = { ...prior, model: '', models: [], status: 'saved' }
  assert(check({ ...good, model: good.models[0] }, empty))
  assert(!check({ ...good, model: good.models[0] }))
  assert(!check({ ...good, model: '' }, empty))
})
test('catalog cannot become a new trial or erase previous actual verification', () => {
  const oldTrial = {
    ...prior,
    status: 'verified',
    verifiedAt: '2026-12-30T00:00:00Z',
    servedModel: 'manual-model',
  }
  const retained = {
    ...good,
    status: 'verified',
    verifiedAt: oldTrial.verifiedAt,
    servedModel: oldTrial.servedModel,
  }
  assert(check(retained, oldTrial))
  assert(!check(good, oldTrial))
  assert(!check({ ...retained, verifiedAt: '2026-12-30T00:05:00Z' }, oldTrial))
  assert(!check(retained))
})
test('stale, malformed, empty or duplicate directory receipt cannot authorize success', () => {
  for (const value of [
    null,
    [],
    prior,
    { ...good, revision: 9 },
    { ...good, revision: 8.5 },
    { ...good, models: [] },
    { ...good, models: ['catalog-a', 'catalog-a'] },
    { ...good, models: [''] },
    { ...good, models: [1] },
    { ...good, models: Array.from({ length: 3001 }, (_, i) => 'x' + i) },
    { ...good, baseUrl: 'https://other.invalid/v1' },
    { ...good, protocol: 'responses' },
    { ...good, keyMode: 'system' },
    { ...good, keyState: 'missing' },
    { ...good, hasKey: false },
  ])
    assert(!check(value), JSON.stringify(value).slice(0, 200))
  assert(!canReadModelCatalog({ ...prior, kind: 'harness' }))
  assert(!canReadModelCatalog({ ...prior, keyState: 'missing', hasKey: false }))
})
test('current local profile must be unique and retain exact saved directory and trial evidence', () => {
  assert(currentCatalogProfile([prior], prior))
  for (const profiles of [
    null,
    [],
    [prior, prior],
    [{ ...prior, revision: 8 }],
    [{ ...prior, models: ['wrong'] }],
    [{ ...prior, model: 'other' }],
    [{ ...prior, status: 'verified' }],
    [{ ...prior, verifiedAt: 'other' }],
  ])
    assert(!currentCatalogProfile(profiles, prior))
})
const hooks = (args = {}) => ({
  current: () => true,
  observedProfiles: () => [prior],
  request: async () => good,
  readBack: async () => list(good),
  ...args,
})
test('valid receipt publishes only confirmed readback, not stale or erroneous local data', async () => {
  assert.deepEqual(await readModelCatalog(prior, hooks()), { kind: 'confirmed', connections: list(good) })
  for (const args of [
    { request: async () => prior },
    { request: async () => ({ ...good, models: [] }) },
    { readBack: async () => list(prior) },
    { readBack: async () => list({ ...good, model: 'catalog-a' }) },
    { readBack: async () => list({ ...good, models: ['wrong'] }) },
    {
      readBack: async () => {
        throw Error('fixture')
      },
    },
  ])
    assert.equal((await readModelCatalog(prior, hooks(args))).kind, 'failed')
  let reads = 0
  const r = await readModelCatalog(
    prior,
    hooks({
      request: async () => {
        throw Error('fixture')
      },
      readBack: async () => {
        reads++
        return list(good)
      },
    }),
  )
  assert.equal(r.kind, 'failed')
  assert.equal(reads, 0)
})
test('delayed result, readback or changed original state cannot publish into the replacement view', async () => {
  for (const step of ['request', 'readBack']) {
    let live = true,
      release,
      enter
    const started = new Promise((r) => {
      enter = r
    })
    const value = step === 'request' ? good : list(good)
    const pending = readModelCatalog(
      prior,
      hooks({
        current: () => live,
        [step]: () =>
          new Promise((r) => {
            release = () => r(value)
            enter()
          }),
      }),
    )
    await started
    live = false
    release()
    assert.deepEqual(await pending, { kind: 'stale' })
  }
  let observed = [prior]
  const result = await readModelCatalog(
    prior,
    hooks({
      observedProfiles: () => observed,
      readBack: async () => {
        observed = [{ ...prior, revision: 99 }]
        return list(good)
      },
    }),
  )
  assert.equal(result.kind, 'failed')
})

const anthropic = { ...prior, protocol: 'anthropic' }
const retired = {
  ...anthropic,
  revision: 8,
  models: [],
  modelLifecycle: { 'manual-model': 'retired', 'old-catalog': 'retired' },
}
test('complete all-retired Anthropic directory keeps prior default and can remain genuinely unselected', () => {
  assert(check(retired, anthropic))
  assert(check({ ...retired, model: '' }, { ...anthropic, model: '', models: [], status: 'saved' }))
  assert(!check({ ...retired, model: 'old-catalog' }, anthropic))
  assert(
    !check({ ...retired, model: 'old-catalog' }, { ...anthropic, model: '', models: [], status: 'saved' }),
  )
})

test('lifecycle evidence is complete, bounded, protocol-specific, and agrees with selectable models', () => {
  const mixed = {
    ...retired,
    models: ['active-model', 'unknown-model', 'deprecated-model'],
    modelLifecycle: {
      'manual-model': 'retired',
      'active-model': 'active',
      'unknown-model': 'unknown',
      'deprecated-model': 'deprecated',
    },
  }
  assert(check(mixed, anthropic))
  const invalid = [
    { ...retired, modelLifecycle: undefined },
    { ...retired, modelLifecycle: {} },
    { ...retired, modelLifecycle: { 'manual-model': 'unknown' } },
    { ...retired, modelLifecycle: { 'manual-model': 'deprecated' } },
    { ...retired, modelLifecycle: { 'manual-model': 'future' } },
    { ...retired, modelLifecycle: { '': 'retired' } },
    {
      ...retired,
      modelLifecycle: Object.fromEntries(Array.from({ length: 3001 }, (_, i) => ['x' + i, 'retired'])),
    },
    { ...retired, modelLifecycle: [] },
    { ...mixed, modelLifecycle: { 'active-model': 'active' } },
    { ...mixed, modelLifecycle: { ...mixed.modelLifecycle, 'extra-active': 'active' } },
    { ...mixed, models: ['manual-model', ...mixed.models] },
    { ...mixed, modelLifecycle: { ...mixed.modelLifecycle, 'active-model': 'retired' } },
    { ...mixed, modelLifecycle: null },
  ]
  for (const bad of invalid) assert(!check(bad, anthropic), JSON.stringify(bad).slice(0, 150))
  assert(!check({ ...retired, protocol: 'chat' }, prior))
  assert(!check({ ...good, modelLifecycle: mixed.modelLifecycle }, prior))
  assert(check({ ...good, protocol: 'anthropic' }, anthropic)) // older kernel, nonempty
  // A legacy response may not silently discard previously observed lifecycle evidence.
  assert(
    !check({ ...good, protocol: 'anthropic' }, { ...anthropic, modelLifecycle: { 'old-catalog': 'active' } }),
  )
  const verified = {
    ...anthropic,
    status: 'verified',
    servedModel: 'manual-model',
    verifiedAt: '2026-12-30T00:00:00Z',
  }
  assert(
    check(
      {
        ...retired,
        status: verified.status,
        servedModel: verified.servedModel,
        verifiedAt: verified.verifiedAt,
      },
      verified,
    ),
  )
  assert(!check(retired, verified))
})

test('same revision readback must reproduce lifecycle evidence, regardless of key order', async () => {
  const read = (reply) =>
    readModelCatalog(
      anthropic,
      hooks({
        observedProfiles: () => [anthropic],
        request: async () => retired,
        readBack: async () => list(reply),
      }),
    )
  assert.equal(
    (await read({ ...retired, modelLifecycle: { 'old-catalog': 'retired', 'manual-model': 'retired' } }))
      .kind,
    'confirmed',
  )
  for (const value of [
    { ...retired, modelLifecycle: undefined },
    { ...retired, modelLifecycle: { 'manual-model': 'retired' } },
    { ...retired, modelLifecycle: { 'manual-model': 'retired', 'old-catalog': 'active' } },
    { ...retired, revision: 9 },
  ])
    assert.equal((await read(value)).kind, 'failed')
})

test('acquisition time belongs to matching complete receipt and exact readback, not the trial', async () => {
  const old = { ...prior, modelsReadAt: '2026-12-29T00:00:00.123Z' }
  const fresh = { ...good, modelsReadAt: '2026-12-30T00:00:00.456Z' }
  assert(check(fresh, old))
  assert(check(fresh))
  assert(check({ ...fresh, modelsReadAt: old.modelsReadAt }, old))
  assert(!check(good, old))
  for (const modelsReadAt of [null, '', '2026-02-30T00:00:00.000Z', '2026-12-30T00:00:00Z', 'unknown'])
    assert(!check({ ...fresh, modelsReadAt }, old))
  const read = (reply) =>
    readModelCatalog(
      old,
      hooks({
        observedProfiles: () => [old],
        request: async () => fresh,
        readBack: async () => list(reply),
      }),
    )
  assert.equal((await read(fresh)).kind, 'confirmed')
  assert.equal((await read(good)).kind, 'failed')
  assert.equal((await read({ ...fresh, modelsReadAt: old.modelsReadAt })).kind, 'failed')
  assert(!currentCatalogProfile([{ ...old, modelsReadAt: fresh.modelsReadAt }], old))
})

test('changed manual retired model follows validated prior directory and existing trimmed selection rule', () => {
  const profile = {
    ...prior,
    protocol: 'anthropic',
    model: 'saved-retired',
    models: ['available', 'other'],
    modelLifecycle: {
      'saved-retired': 'retired',
      'other-retired': 'retired',
      available: 'active',
      other: 'unknown',
    },
  }
  assert.equal(changedKnownRetiredModel(profile, 'saved-retired'), false)
  assert.equal(changedKnownRetiredModel(profile, ' saved-retired '), false)
  assert.equal(changedKnownRetiredModel(profile, ' other-retired '), true)
  assert.equal(changedKnownRetiredModel(profile, 'available'), false)
  assert.equal(changedKnownRetiredModel(profile, 'new-manual'), false)
  assert.equal(changedKnownRetiredModel(profile, 'OTHER-RETIRED'), false)
  for (const invalid of [
    { ...profile, protocol: 'chat' },
    { ...profile, modelLifecycle: undefined },
    { ...profile, models: ['available', 'other', 'other-retired'] },
    {
      ...profile,
      modelLifecycle: { 'saved-retired': 'retired', 'other-retired': 'retired', available: 'active' },
    },
    { ...profile, kind: 'harness' },
  ])
    assert.equal(changedKnownRetiredModel(invalid, 'other-retired'), false)
})
