import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  currentCatalogProfile,
  readModelCatalog,
  validModelCatalogReceipt,
} from '../desktop/src/features/connections/modelCatalogReceipt.ts'

const prior = {
  revision: 7,
  kind: 'api',
  protocol: 'chat',
  preset: 'kimi',
  baseUrl: 'https://api.moonshot.cn/v1',
  keyMode: 'session',
  hasKey: true,
  keyState: 'session',
  model: 'fictional-model',
  models: ['fictional-model', 'unknown-model'],
  modelCapabilities: {
    'fictional-model': { contextWindow: 64000, supportsImageInput: false, supportsReasoning: true },
  },
  modelsReadAt: '2026-12-29T12:00:00.123Z',
  status: 'listed',
  verifiedAt: null,
  servedModel: null,
  id: 'fictional-profile',
  name: 'Synthetic Kimi',
}
const fresh = {
  ...prior,
  revision: 8,
  modelsReadAt: '2026-12-30T12:00:00.456Z',
  modelCapabilities: {
    'fictional-model': { contextWindow: 128000, supportsImageInput: true },
    'unknown-model': { supportsVideoInput: false },
  },
}
const list = (p) => ({ profiles: [p], presets: [], secureSupported: false })

test('snapshot includes exact declared capabilities and acquisition time, independent of map order', () => {
  assert(currentCatalogProfile([prior], prior))
  assert(
    currentCatalogProfile(
      [
        {
          ...fresh,
          modelCapabilities: {
            'unknown-model': { supportsVideoInput: false },
            'fictional-model': { supportsImageInput: true, contextWindow: 128000 },
          },
        },
      ],
      fresh,
    ),
  )
  for (const value of [
    { ...prior, modelCapabilities: undefined },
    { ...prior, modelCapabilities: { 'fictional-model': { contextWindow: 64000 } } },
    {
      ...prior,
      modelCapabilities: { ...prior.modelCapabilities, 'unknown-model': { supportsReasoning: false } },
    },
    {
      ...prior,
      modelCapabilities: {
        'fictional-model': { contextWindow: 64000, supportsImageInput: true, supportsReasoning: true },
      },
    },
  ])
    assert(!currentCatalogProfile([value], prior))
})

test('receipt validates standard API scope, safe field values, time and catalog membership', () => {
  assert(validModelCatalogReceipt(fresh, prior))
  assert(validModelCatalogReceipt({ ...fresh, modelCapabilities: undefined }, prior))
  const invalid = [
    null,
    {},
    [],
    { 'fictional-model': {} },
    { 'fictional-model': { contextWindow: 0 } },
    { 'fictional-model': { contextWindow: 1.25 } },
    { 'fictional-model': { contextWindow: Number.MAX_SAFE_INTEGER + 1 } },
    { 'fictional-model': { supportsImageInput: 'false' } },
    { 'fictional-model': { supportsImageInput: null } },
    { 'fictional-model': { unknownField: true } },
    { absent: { supportsReasoning: true } },
  ]
  for (const modelCapabilities of invalid)
    assert(!validModelCatalogReceipt({ ...fresh, modelCapabilities }, prior))
  for (const id of ['', 'invalid model', '../outside']) {
    assert(
      !validModelCatalogReceipt(
        { ...fresh, models: [id], modelCapabilities: { [id]: { supportsImageInput: true } } },
        prior,
      ),
    )
  }
  const legacy = { ...prior, modelsReadAt: undefined, modelCapabilities: undefined }
  assert(!validModelCatalogReceipt({ ...fresh, modelsReadAt: undefined }, legacy))
  for (const baseUrl of [
    'https://api.kimi.com/coding/v1',
    'http://127.0.0.1:18081/v1',
    'https://api.moonshot.cn:8443/v1',
  ]) {
    const other = { ...prior, baseUrl, modelCapabilities: undefined }
    assert(!validModelCatalogReceipt({ ...fresh, baseUrl }, other))
  }
  const responses = { ...prior, protocol: 'responses', modelCapabilities: undefined }
  assert(!validModelCatalogReceipt({ ...fresh, protocol: 'responses' }, responses))
})

test('exact readback rejects changed or absent metadata and preserves historical state on failure', async () => {
  const hooks = {
    current: () => true,
    observedProfiles: () => [prior],
    request: async () => fresh,
    readBack: async () => list(fresh),
  }
  assert.equal((await readModelCatalog(prior, hooks)).kind, 'confirmed')
  for (const receipt of [
    { ...fresh, modelCapabilities: undefined },
    { ...fresh, modelCapabilities: prior.modelCapabilities },
    { ...fresh, modelsReadAt: prior.modelsReadAt },
  ])
    assert.equal(
      (await readModelCatalog(prior, { ...hooks, readBack: async () => list(receipt) })).kind,
      'failed',
    )
  const omitted = { ...fresh, modelCapabilities: undefined }
  assert.equal(
    (
      await readModelCatalog(prior, {
        ...hooks,
        request: async () => omitted,
        readBack: async () => list(omitted),
      })
    ).kind,
    'confirmed',
  )
})

const gemini = {
  ...prior,
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  protocol: 'gemini',
  preset: 'gemini',
  modelCapabilities: {
    'fictional-model': {
      inputTokenLimit: 64000,
      outputTokenLimit: 2048,
      supportsThinking: false,
      generationMethods: ['countTokens', 'generateContent'],
    },
    'unknown-model': { outputTokenLimit: 1024 },
  },
}
const geminiFresh = {
  ...fresh,
  baseUrl: gemini.baseUrl,
  protocol: gemini.protocol,
  preset: gemini.preset,
  modelCapabilities: {
    'fictional-model': {
      inputTokenLimit: 128000,
      supportsThinking: true,
      generationMethods: ['generateContent'],
    },
  },
}

test('Gemini exact declared input/output/thinking/methods are distinct and readback uses equal array contents', () => {
  assert(currentCatalogProfile([structuredClone(gemini)], gemini))
  assert(validModelCatalogReceipt(geminiFresh, gemini))
  assert(currentCatalogProfile([structuredClone(geminiFresh)], geminiFresh))
  assert(validModelCatalogReceipt({ ...geminiFresh, modelCapabilities: undefined }, gemini))
  for (const generationMethods of [
    ['generateContent', 'countTokens'],
    ['generateContent', 'generateContent'],
    [],
    ['embedContent'],
    ['generateContent', 'bad method'],
    ['generateContent', false],
    ['generateContent', 'z'.repeat(65)],
    'generateContent',
  ]) {
    const invalid = { ...geminiFresh, modelCapabilities: { 'fictional-model': { generationMethods } } }
    assert(!validModelCatalogReceipt(invalid, gemini))
  }
  for (const fields of [
    { contextWindow: 64000 },
    { supportsReasoning: false },
    { inputTokenLimit: 0 },
    { outputTokenLimit: 1.5 },
    { outputTokenLimit: Number.MAX_SAFE_INTEGER + 1 },
    { supportsThinking: 'false' },
    { supportsThinking: null },
  ])
    assert(
      !validModelCatalogReceipt({ ...geminiFresh, modelCapabilities: { 'fictional-model': fields } }, gemini),
    )
  assert(!validModelCatalogReceipt({ ...fresh, modelCapabilities: gemini.modelCapabilities }, prior))
  for (const baseUrl of [
    'https://generativelanguage.googleapis.com/v1',
    'https://generativelanguage.googleapis.com:8443/v1beta',
    'http://127.0.0.1:18881/v1',
  ]) {
    assert(
      !validModelCatalogReceipt(
        { ...geminiFresh, baseUrl },
        { ...gemini, baseUrl, modelCapabilities: undefined },
      ),
    )
  }
  assert(
    !validModelCatalogReceipt(
      { ...geminiFresh, protocol: 'chat' },
      { ...gemini, protocol: 'chat', modelCapabilities: undefined },
    ),
  )
  assert(
    !validModelCatalogReceipt(
      {
        ...geminiFresh,
        models: ['group/model'],
        modelCapabilities: { 'group/model': { supportsThinking: false } },
      },
      { ...gemini, model: 'fictional-model' },
    ),
  )
})

test('Gemini receipt readback rejects changed or missing method evidence and retains old snapshot', async () => {
  const hooks = {
    current: () => true,
    observedProfiles: () => [gemini],
    request: async () => structuredClone(geminiFresh),
    readBack: async () => list(structuredClone(geminiFresh)),
  }
  assert.equal((await readModelCatalog(gemini, hooks)).kind, 'confirmed')
  for (const declaration of [
    {
      ...geminiFresh.modelCapabilities['fictional-model'],
      generationMethods: ['countTokens', 'generateContent'],
    },
    { ...geminiFresh.modelCapabilities['fictional-model'], generationMethods: undefined },
    { ...geminiFresh.modelCapabilities['fictional-model'], supportsThinking: false },
  ])
    assert.equal(
      (
        await readModelCatalog(gemini, {
          ...hooks,
          readBack: async () =>
            list({ ...geminiFresh, modelCapabilities: { 'fictional-model': declaration } }),
        })
      ).kind,
      'failed',
    )
  const omitted = { ...geminiFresh, modelCapabilities: undefined }
  assert.equal(
    (
      await readModelCatalog(gemini, {
        ...hooks,
        request: async () => omitted,
        readBack: async () => list(omitted),
      })
    ).kind,
    'confirmed',
  )
})
