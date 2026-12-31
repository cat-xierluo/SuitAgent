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

// A provider announcement is a calendar date, never a comparison with the current clock.
function validDate(value: unknown) {
  if (value === null) return true
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000'))
    return false
  const time = Date.parse(value + 'T00:00:00.000Z')
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

export function validShutdownDates(profile: Fields, metadata: unknown) {
  if (metadata === undefined) return true
  if (
    profile.kind !== 'api' ||
    profile.baseUrl !== 'https://api.openai.com/v1' ||
    (profile.protocol !== 'chat' && profile.protocol !== 'responses') ||
    !Array.isArray(profile.models) ||
    profile.models.length > 3000 ||
    !profile.models.every(modelId) ||
    new Set(profile.models).size !== profile.models.length ||
    !record(metadata)
  )
    return false
  const entries = Object.entries(metadata)
  const ids = new Set(profile.models)
  return (
    entries.length > 0 &&
    entries.length <= 3000 &&
    entries.every(([id, date]) => ids.has(id) && validDate(date))
  )
}

export function sameShutdownDates(value: unknown, expected: unknown) {
  if (value === undefined || expected === undefined) return value === expected
  if (!record(value) || !record(expected)) return false
  const entries = Object.entries(expected)
  return (
    Object.keys(value).length === entries.length &&
    entries.every(([id, date]) => own(value, id) && value[id] === date)
  )
}
