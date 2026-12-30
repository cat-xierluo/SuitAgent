import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  validApiTrialReceipt,
  observedApiTrialReceipt,
} from '../desktop/src/features/connections/apiTrialReceipt.ts'
const started = Date.parse('2026-12-30T00:00:00.254Z')
const now = started + 2300
const prior = {
  id: 'fixture-api',
  revision: 7,
  kind: 'api',
  name: '虚构接入',
  preset: 'custom',
  baseUrl: 'https://fiction.invalid/v1',
  protocol: 'chat',
  keyMode: 'session',
  hasKey: true,
  keyState: 'session',
  model: 'demo-model',
  models: ['demo-model', 'other'],
  status: 'saved',
  verifiedAt: null,
  servedModel: null,
}
const valid = {
  ...prior,
  revision: 8,
  status: 'verified',
  verifiedAt: '2026-12-30T00:00:01.123456789+00:00',
  servedModel: 'demo-model',
}
const check = (value, p = prior) => validApiTrialReceipt(value, p, started, now)
test('exact fresh revision success and matching readback', () => {
  assert(check(valid))
  assert(check({ ...valid, servedModel: null }))
  assert(observedApiTrialReceipt([valid], valid))
  assert(observedApiTrialReceipt([{ ...valid, id: 'unrelated' }, valid], valid))
})
test('old/partial/malformed response must not be credited as success', () => {
  for (const value of [
    null,
    [],
    prior,
    { id: prior.id, revision: 8 },
    { ...valid, status: 'saved' },
    { ...valid, revision: 7 },
    { ...valid, revision: 9 },
    { ...valid, revision: 8.1 },
    { ...valid, servedModel: [] },
    { ...valid, verifiedAt: '2026-12-29T23:59:59Z' },
    { ...valid, verifiedAt: '2026-12-30T00:01:00Z' },
    { ...valid, verifiedAt: '2026-12-30T24:00:00Z' },
    { ...valid, verifiedAt: '2026-12-30T00:00:01+01:00' },
  ])
    assert(!check(value), JSON.stringify(value))
})
test('destination, model and credential states cannot change under the test receipt', () => {
  for (const changes of [
    { id: 'other' },
    { kind: 'harness' },
    { baseUrl: 'https://other.invalid/v1' },
    { protocol: 'responses' },
    { preset: 'other' },
    { model: 'other' },
    { models: ['other'] },
    { keyMode: 'system' },
    { hasKey: false },
    { keyState: 'missing' },
  ])
    assert(!check({ ...valid, ...changes }), JSON.stringify(changes))
  for (const [keyMode, keyState, hasKey] of [
    ['none', 'none', false],
    ['system', 'systemReference', true],
  ]) {
    const a = { ...prior, keyMode, keyState, hasKey },
      b = { ...valid, keyMode, keyState, hasKey }
    assert(check(b, a))
  }
})
test('readback must be current, unique and preserve verified fields', () => {
  for (const profiles of [
    null,
    [],
    [prior],
    [valid, valid],
    [{ ...valid, revision: 9 }],
    [{ ...valid, status: 'saved' }],
    [{ ...valid, verifiedAt: '2026-12-30T00:00:02Z' }],
    [{ ...valid, servedModel: 'other' }],
    [{ ...valid, model: 'other' }],
    [{ ...valid, baseUrl: 'https://other.invalid/v1' }],
    [{ ...valid, hasKey: false, keyState: 'missing' }],
  ])
    assert(!observedApiTrialReceipt(profiles, valid), JSON.stringify(profiles))
})
