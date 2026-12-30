import type { ModelCapabilities, Profile } from './types'

type Fields = Record<string, unknown>
const record = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const own = (value: Fields, key: string) => Object.prototype.hasOwnProperty.call(value, key)

const modelId = (id: unknown): id is string =>
  typeof id === 'string' &&
  id.length > 0 &&
  id.length <= 160 &&
  /^[A-Za-z0-9_./:-]+$/.test(id) &&
  !id.includes('..') &&
  id.split('/').every((part) => !!part && part !== '.') &&
  !id.startsWith('-') &&
  !id.startsWith(':') &&
  !id.endsWith(':') &&
  !id.startsWith('sk-') &&
  !id.startsWith('AIza')

const kimiFlags = new Set(['supportsImageInput', 'supportsVideoInput', 'supportsReasoning'])
const anthropicFlags = new Set([
  'supportsImageInput',
  'supportsPdfInput',
  'supportsThinking',
  'supportsStructuredOutputs',
])
const positiveInteger = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

// Only explicitly documented standard directories have these fields.
function scope(profile: Fields) {
  if (profile.kind !== 'api') return undefined
  if (profile.protocol === 'chat' && profile.baseUrl === 'https://api.moonshot.cn/v1') return 'kimi'
  if (profile.protocol === 'gemini' && profile.baseUrl === 'https://generativelanguage.googleapis.com/v1beta')
    return 'gemini'
  if (profile.protocol === 'anthropic' && profile.baseUrl === 'https://api.anthropic.com/v1')
    return 'anthropic'
}

// The kernel emits deduplicated, sorted names and only attaches these declarations
// to selectable generateContent models. This is not a capability check for the app.
function validGenerationMethods(value: unknown) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 64 &&
    value.includes('generateContent') &&
    value.every(
      (method, index) =>
        typeof method === 'string' &&
        /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(method) &&
        (index === 0 || value[index - 1] < method),
    )
  )
}

function validField(provider: 'kimi' | 'gemini' | 'anthropic', key: string, value: unknown) {
  if (provider === 'kimi') {
    return key === 'contextWindow' ? positiveInteger(value) : kimiFlags.has(key) && typeof value === 'boolean'
  }
  if (provider === 'anthropic') {
    return key === 'inputTokenLimit' || key === 'maxOutputTokensParameter'
      ? positiveInteger(value)
      : anthropicFlags.has(key) && typeof value === 'boolean'
  }
  if (key === 'inputTokenLimit' || key === 'outputTokenLimit') return positiveInteger(value)
  if (key === 'supportsThinking') return typeof value === 'boolean'
  return key === 'generationMethods' && validGenerationMethods(value)
}

// A standard Anthropic declaration is only emitted for selectable directory IDs.
// Validate the lifecycle even when rendering an initial list rather than readback.
function validAnthropicLifecycle(ids: Set<unknown>, lifecycle: unknown) {
  if (!record(lifecycle)) return false
  const entries = Object.entries(lifecycle)
  if (!entries.length || entries.length > 3000) return false
  const available = new Set()
  for (const [id, state] of entries) {
    if (!modelId(id)) return false
    if (state === 'retired') {
      if (ids.has(id)) return false
    } else {
      if (!ids.has(id) || !['active', 'deprecated', 'unknown'].includes(state as string)) return false
      available.add(id)
    }
  }
  return available.size === ids.size
}

export function validCapabilities(profile: Fields, metadata: unknown) {
  if (metadata === undefined) return true
  const provider = scope(profile)
  if (
    !provider ||
    !Array.isArray(profile.models) ||
    profile.models.length > 3000 ||
    !profile.models.every(
      (id) => modelId(id) && (provider !== 'gemini' || (!id.includes('/') && !id.includes(':'))),
    ) ||
    new Set(profile.models).size !== profile.models.length ||
    !record(metadata)
  )
    return false
  const ids = new Set(profile.models)
  if (provider === 'anthropic' && !validAnthropicLifecycle(ids, profile.modelLifecycle)) return false
  const entries = Object.entries(metadata)
  return (
    entries.length > 0 &&
    entries.length <= 3000 &&
    entries.every(([id, entry]) => {
      if (!ids.has(id) || !record(entry)) return false
      const fields = Object.entries(entry)
      return fields.length > 0 && fields.every(([key, value]) => validField(provider, key, value))
    })
  )
}

function sameField(actual: unknown, expected: unknown) {
  if (Array.isArray(expected))
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((method, index) => actual[index] === method)
    )
  return actual === expected
}

export function sameCapabilities(value: unknown, expected: unknown) {
  if (value === undefined || expected === undefined) return value === expected
  if (!record(value) || !record(expected)) return false
  const entries = Object.entries(expected)
  return (
    Object.keys(value).length === entries.length &&
    entries.every(([id, declaration]) => {
      if (!own(value, id) || !record(declaration) || !record(value[id])) return false
      const actual = value[id] as Fields
      const fields = Object.entries(declaration)
      return (
        Object.keys(actual).length === fields.length &&
        fields.every(([key, field]) => own(actual, key) && sameField(actual[key], field))
      )
    })
  )
}

export function selectedCapabilities(profile: Profile, model: string): ModelCapabilities | undefined {
  if (!validCapabilities({ ...profile }, profile.modelCapabilities)) return
  const map = profile.modelCapabilities
  return map && own(map, model) ? map[model] : undefined
}
