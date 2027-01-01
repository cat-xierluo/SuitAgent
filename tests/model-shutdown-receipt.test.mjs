import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  currentCatalogProfile,
  readModelCatalog,
  validModelCatalogReceipt,
} from '../desktop/src/features/connections/modelCatalogReceipt.ts'
const prior = {
  revision: 1,
  kind: 'api',
  protocol: 'chat',
  preset: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  keyMode: 'session',
  hasKey: true,
  keyState: 'session',
  model: 'fictional-model',
  models: ['fictional-model', 'another-model', 'unknown-model'],
  status: 'listed',
  verifiedAt: null,
  servedModel: null,
  id: 'fixture-profile',
  name: 'Synthetic profile',
  modelsReadAt: '2026-12-29T12:00:00.123Z',
  modelShutdownDates: { 'fictional-model': '2000-02-29', 'another-model': null },
}
const fresh = {
  ...prior,
  revision: 2,
  modelsReadAt: '2026-12-30T12:00:00.456Z',
  modelShutdownDates: { 'fictional-model': '2096-02-29', 'another-model': null },
}
test('exact dates and null are bound to current revision and timestamp', () => {
  assert(currentCatalogProfile([prior], prior))
  assert(
    currentCatalogProfile(
      [{ ...prior, modelShutdownDates: { 'another-model': null, 'fictional-model': '2000-02-29' } }],
      prior,
    ),
  )
  for (const dates of [
    undefined,
    { 'fictional-model': null },
    { 'fictional-model': '2000-02-28', 'another-model': null },
  ])
    assert(!currentCatalogProfile([{ ...prior, modelShutdownDates: dates }], prior))
})
test('complete catalog accepts explicit absence; rejects invalid scope, calendar, and membership', () => {
  assert(validModelCatalogReceipt(fresh, prior))
  assert(validModelCatalogReceipt({ ...fresh, modelShutdownDates: undefined }, prior))
  assert(validModelCatalogReceipt({ ...fresh, protocol: 'responses' }, { ...prior, protocol: 'responses' }))
  for (const dates of [
    null,
    {},
    [],
    { 'fictional-model': '0000-01-01' },
    { 'fictional-model': '2027-02-29' },
    { 'fictional-model': '2028-02-30' },
    { 'fictional-model': '2028-2-09' },
    { 'fictional-model': '2028-01-01Z' },
    { 'fictional-model': false },
    { unlisted: '2028-01-01' },
  ])
    assert(!validModelCatalogReceipt({ ...fresh, modelShutdownDates: dates }, prior), JSON.stringify(dates))
  for (const scope of [
    { baseUrl: 'https://fiction.invalid/v1' },
    { protocol: 'anthropic' },
    { protocol: 'gemini' },
  ])
    assert(!validModelCatalogReceipt({ ...fresh, ...scope }, { ...prior, ...scope }))
  assert(
    !validModelCatalogReceipt({ ...fresh, modelsReadAt: undefined }, { ...prior, modelsReadAt: undefined }),
  )
})
test('date mismatch or stale request never publishes; clear and exact readback do', async () => {
  for (const [value, expected] of [
    [fresh, 'confirmed'],
    [{ ...fresh, modelShutdownDates: prior.modelShutdownDates }, 'failed'],
    [{ ...fresh, modelShutdownDates: undefined }, 'failed'],
  ]) {
    const result = await readModelCatalog(prior, {
      current: () => true,
      observedProfiles: () => [prior],
      request: async () => fresh,
      readBack: async () => ({ profiles: [value], presets: [], secureSupported: false }),
    })
    assert.equal(result.kind, expected)
  }
  const clear = { ...fresh, modelShutdownDates: undefined }
  assert.equal(
    (
      await readModelCatalog(prior, {
        current: () => true,
        observedProfiles: () => [prior],
        request: async () => clear,
        readBack: async () => ({ profiles: [clear], presets: [], secureSupported: false }),
      })
    ).kind,
    'confirmed',
  )
  let current = true
  assert.equal(
    (
      await readModelCatalog(prior, {
        current: () => current,
        observedProfiles: () => [prior],
        request: async () => {
          current = false
          return fresh
        },
        readBack: async () => {
          throw Error('must not read stale')
        },
      })
    ).kind,
    'stale',
  )
})
