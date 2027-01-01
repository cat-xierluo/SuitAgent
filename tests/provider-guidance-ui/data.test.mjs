import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  guidanceMatchesInspection,
  matchesInspectedAddress,
  readProviderGuidance,
} from '../../desktop/src/features/connections/providerGuidanceData.ts'

const openai = {
  provider: 'openai',
  catalogMode: 'sameEndpoint',
  billingScopeHint: 'standardApiEndpoint',
  allowedRuntimeGuidance: 'standardApi',
  sourceUrl: 'https://developers.openai.com/api/reference/resources/models/methods/list',
  checkedAt: '2026-12-30',
  entitlementStatus: 'unknown',
  authenticationStatus: 'notChecked',
  billingStatus: 'unknown',
  note: 'Synthetic documentation note',
}
const minimax = {
  ...openai,
  provider: 'minimax',
  billingScopeHint: 'sharedEndpointUnknown',
  allowedRuntimeGuidance: 'verifyVendorScope',
  sourceUrl: 'https://platform.minimax.cn/docs/api-reference/models/anthropic/list-models',
  relatedSourceUrl: 'https://platform.minimax.cn/docs/m-plan/faq',
  checkedAt: '2027-01-01',
}
const inspection = {
  baseUrl: 'https://api.minimax.cn/anthropic/v1',
  protocol: 'anthropic',
  host: 'api.minimax.cn',
  local: false,
  providerGuidance: minimax,
}

test('provider-specific source and origin, never inferred account eligibility', () => {
  assert.deepEqual(readProviderGuidance(openai), openai)
  assert.deepEqual(readProviderGuidance(minimax), minimax)
  assert(guidanceMatchesInspection(inspection, minimax))
  assert(!guidanceMatchesInspection(inspection, openai))
  for (const patch of [
    { provider: 'unverified' },
    { entitlementStatus: 'confirmed' },
    { billingStatus: 'free' },
    { authenticationStatus: 'verified' },
    { checkedAt: '2027-02-29' },
    { allowedRuntimeGuidance: 'standardApi' },
    { sourceUrl: 'https://developers.openai.com/' },
    { sourceUrl: 'https://platform.minimax.cn.example.test/docs' },
    { sourceUrl: 'https://platform.minimax.cn/docs?fixture=1' },
    { sourceUrl: 'http://platform.minimax.cn/docs' },
    { sourceUrl: 'https://platform.minimax.cn:8443/docs' },
    { relatedSourceUrl: 'https://platform.minimax.io/docs#section' },
    { relatedSourceUrl: 'https://platform.minimax.cn@invalid.test/docs' },
    { note: '' },
  ])
    assert.equal(readProviderGuidance({ ...minimax, ...patch }), undefined, JSON.stringify(patch))
})

test('current normalized inspection accepts only related exact form address and explicit protocol', () => {
  for (const input of [
    'https://api.minimax.cn/anthropic',
    'https://api.minimax.cn/anthropic/v1',
    'https://api.minimax.cn:443/anthropic/v1/',
    'https://api.minimax.cn/anthropic/v1/messages',
  ])
    assert(matchesInspectedAddress(input, 'auto', inspection), input)
  assert(matchesInspectedAddress(inspection.baseUrl, 'anthropic', inspection))
  for (const input of [
    'https://api.minimax.cn/v1',
    'https://api.minimax.io/anthropic/v1',
    'https://api.minimax.cn:8443/anthropic/v1',
    'https://api.minimax.cn/anthropic/v1?mode=fixture',
    'https://api.minimax.cn/anthropic/../anthropic/v1',
  ])
    assert(!matchesInspectedAddress(input, 'auto', inspection), input)
  assert(!matchesInspectedAddress(inspection.baseUrl, 'chat', inspection))
  for (const patch of [
    { baseUrl: 'https://api.minimax.cn/anthropic/v1/' },
    { local: true },
    { protocol: 'unknown' },
    { host: 'api.minimax.io' },
  ])
    assert(!matchesInspectedAddress(inspection.baseUrl, 'auto', { ...inspection, ...patch }))
})

test('Gemini full invocation paths follow the kernel last models split, including nested resource names', () => {
  const gemini = {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    protocol: 'gemini',
    host: 'generativelanguage.googleapis.com',
    local: false,
  }
  for (const path of [
    '/v1beta/models/model:generateContent',
    '/v1beta/models/publisher/model:generateContent',
    '/v1beta/models/publisher/model:streamGenerateContent',
    '/v1beta/models',
  ])
    assert(matchesInspectedAddress('https://generativelanguage.googleapis.com' + path, 'auto', gemini), path)
  const custom = { ...gemini, baseUrl: 'https://api.example.test/v1beta', host: 'api.example.test' }
  assert(matchesInspectedAddress(custom.baseUrl + '/models/publisher/model:generateContent', 'auto', custom))
  assert(!matchesInspectedAddress(custom.baseUrl + '/models/publisher/model:generateContent', 'chat', custom))
  for (const path of [
    '/v1beta/models/publisher/model:generateContent/extra',
    '/v1beta//models/publisher/model:generateContent',
    '/v1beta/models/publisher/../model:generateContent',
  ])
    assert(!matchesInspectedAddress('https://api.example.test' + path, 'auto', custom), path)
  assert(!matchesInspectedAddress(inspection.baseUrl, 'auto', { ...inspection, protocol: 'chat' }))
})
