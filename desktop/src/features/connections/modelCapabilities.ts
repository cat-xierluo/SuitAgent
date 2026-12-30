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

const flags = new Set(['supportsImageInput', 'supportsVideoInput', 'supportsReasoning'])

// Only the explicitly documented standard Kimi directory has this field.
export function validCapabilities(profile: Fields, metadata: unknown) {
  if (metadata === undefined) return true
  if (
    profile.kind !== 'api' ||
    profile.protocol !== 'chat' ||
    profile.baseUrl !== 'https://api.moonshot.cn/v1' ||
    !Array.isArray(profile.models) ||
    profile.models.length > 3000 ||
    !profile.models.every(modelId) ||
    new Set(profile.models).size !== profile.models.length ||
    !record(metadata)
  )
    return false
  const ids = new Set(profile.models)
  const entries = Object.entries(metadata)
  return (
    entries.length > 0 &&
    entries.length <= 3000 &&
    entries.every(([id, entry]) => {
      if (!ids.has(id) || !record(entry)) return false
      const fields = Object.entries(entry)
      return (
        fields.length > 0 &&
        fields.every(([key, value]) =>
          key === 'contextWindow'
            ? typeof value === 'number' && Number.isSafeInteger(value) && value > 0
            : flags.has(key) && typeof value === 'boolean',
        )
      )
    })
  )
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
        fields.every(([key, field]) => own(actual, key) && actual[key] === field)
      )
    })
  )
}

export function selectedCapabilities(profile: Profile, model: string): ModelCapabilities | undefined {
  if (!validCapabilities({ ...profile }, profile.modelCapabilities)) return
  const map = profile.modelCapabilities
  return map && own(map, model) ? map[model] : undefined
}
