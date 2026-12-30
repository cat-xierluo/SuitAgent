import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  canReadModelCatalog,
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
