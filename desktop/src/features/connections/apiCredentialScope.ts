import type { KeyMode, Profile, Protocol } from './types'

type FormScope = {
  id?: string
  revision?: number
  preset: string
  protocol: Protocol | 'auto'
  keyMode: KeyMode
}

type Fields = Record<string, unknown>
const record = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

// The kernel compares canonical address, protocol, preset and key mode. A registered
// system reference or existing session credential is still checked by the kernel at save.
function matchingStoredScope(form: FormScope, original: Profile, profiles: unknown) {
  if (
    original.kind !== 'api' ||
    !form.id ||
    form.id !== original.id ||
    !Number.isSafeInteger(form.revision) ||
    (form.revision ?? 0) <= 0 ||
    form.revision !== original.revision ||
    form.preset !== original.preset ||
    form.keyMode !== original.keyMode ||
    original.hasKey !== true ||
    !(
      (original.keyMode === 'session' && original.keyState === 'session') ||
      (original.keyMode === 'system' && original.keyState === 'systemReference')
    ) ||
    !Array.isArray(profiles)
  )
    return false
  const matches = profiles.filter((value) => record(value) && value.id === original.id)
  if (matches.length !== 1) return false
  const current: unknown = matches[0]
  return (
    record(current) &&
    current.kind === 'api' &&
    current.revision === original.revision &&
    current.baseUrl === original.baseUrl &&
    current.protocol === original.protocol &&
    current.preset === original.preset &&
    current.keyMode === original.keyMode &&
    current.keyState === original.keyState &&
    current.hasKey === true
  )
}

/** Only a fresh local inspect of the same form and unique current revision can prove equivalent scope. */
export function sameCanonicalCredentialScope(
  form: FormScope,
  original: Profile,
  inspection: unknown,
  profiles: unknown,
): boolean {
  return (
    matchingStoredScope(form, original, profiles) &&
    record(inspection) &&
    typeof inspection.baseUrl === 'string' &&
    !!inspection.baseUrl.trim() &&
    typeof inspection.host === 'string' &&
    !!inspection.host.trim() &&
    typeof inspection.local === 'boolean' &&
    inspection.baseUrl === original.baseUrl &&
    inspection.protocol === original.protocol &&
    (form.protocol === 'auto' || inspection.protocol === form.protocol)
  )
}

type LocalScopeCheck = {
  inspect: () => Promise<unknown>
  readProfiles: () => Promise<unknown>
  current: () => boolean
  observedProfiles: () => unknown
}

/** A delayed inspection or profile read may not authorize retaining a prior credential. */
export async function inspectCanonicalCredentialScope(
  form: FormScope,
  original: Profile,
  check: LocalScopeCheck,
): Promise<'same' | 'different' | 'stale'> {
  if (!check.current()) return 'stale'
  try {
    const inspection = await check.inspect()
    if (!check.current()) return 'stale'
    if (!sameCanonicalCredentialScope(form, original, inspection, check.observedProfiles()))
      return 'different'
    const latest = await check.readProfiles()
    if (!check.current()) return 'stale'
    return sameCanonicalCredentialScope(form, original, inspection, latest) &&
      sameCanonicalCredentialScope(form, original, inspection, check.observedProfiles())
      ? 'same'
      : 'different'
  } catch {
    return check.current() ? 'different' : 'stale'
  }
}
