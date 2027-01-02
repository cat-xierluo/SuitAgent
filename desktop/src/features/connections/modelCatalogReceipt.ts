import type { Connections, Profile } from './types'
import { sameShutdownDates, validShutdownDates } from './modelShutdownDates.ts'
import { sameCapabilities, validCapabilities } from './modelCapabilities.ts'

type Fields = Record<string, unknown>
const record = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const revision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

const credentialReady = (profile: Profile) =>
  (profile.keyMode === 'none' && profile.keyState === 'none' && profile.hasKey === false) ||
  (profile.keyMode === 'session' && profile.keyState === 'session' && profile.hasKey === true) ||
  (profile.keyMode === 'system' && profile.keyState === 'systemReference' && profile.hasKey === true)

export function canReadModelCatalog(profile: Profile) {
  return profile.kind === 'api' && revision(profile.revision) && credentialReady(profile)
}

// Listing models must not change endpoint or credential identity.
function sameConnection(candidate: Fields, prior: Profile) {
  return (
    prior.kind === 'api' &&
    candidate.kind === 'api' &&
    typeof prior.id === 'string' &&
    !!prior.id &&
    candidate.id === prior.id &&
    candidate.name === prior.name &&
    candidate.preset === prior.preset &&
    candidate.baseUrl === prior.baseUrl &&
    candidate.protocol === prior.protocol &&
    candidate.keyMode === prior.keyMode &&
    candidate.keyState === prior.keyState &&
    candidate.hasKey === prior.hasKey
  )
}

function sameDirectory(value: unknown, expected: string[]) {
  return (
    Array.isArray(value) &&
    Array.isArray(expected) &&
    value.length === expected.length &&
    value.every((item, i) => typeof item === 'string' && item === expected[i])
  )
}

// The kernel emits a local UTC acquisition timestamp with millisecond precision.
export function validModelsReadAt(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString() === value
}

function optionalReadTime(value: unknown) {
  return value === undefined || validModelsReadAt(value)
}

function sameSnapshot(value: Fields, expected: Profile) {
  return (
    sameConnection(value, expected) &&
    revision(value.revision) &&
    value.revision === expected.revision &&
    value.model === expected.model &&
    sameDirectory(value.models, expected.models) &&
    validLifecycle(expected.protocol, expected.models, expected.modelLifecycle) &&
    sameLifecycle(value.modelLifecycle, expected.modelLifecycle) &&
    validCapabilities({ ...expected }, expected.modelCapabilities) &&
    (expected.modelCapabilities === undefined || validModelsReadAt(expected.modelsReadAt)) &&
    validCapabilities(value, value.modelCapabilities) &&
    sameCapabilities(value.modelCapabilities, expected.modelCapabilities) &&
    validShutdownDates({ ...expected }, expected.modelShutdownDates) &&
    validShutdownDates(value, value.modelShutdownDates) &&
    (expected.modelShutdownDates === undefined || validModelsReadAt(expected.modelsReadAt)) &&
    sameShutdownDates(value.modelShutdownDates, expected.modelShutdownDates) &&
    optionalReadTime(expected.modelsReadAt) &&
    value.modelsReadAt === expected.modelsReadAt &&
    value.status === expected.status &&
    value.verifiedAt === expected.verifiedAt &&
    value.servedModel === expected.servedModel
  )
}

/** Scope and revision of both the original confirmation and current list are unambiguous. */
export function currentCatalogProfile(profiles: unknown, expected: Profile) {
  if (!Array.isArray(profiles)) return false
  const matches = profiles.filter((item) => record(item) && item.id === expected.id)
  return matches.length === 1 && record(matches[0]) && sameSnapshot(matches[0], expected)
}

/** The kernel reports a bounded and deduplicated directory of selectable models. */
function validDirectory(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 3000 &&
    value.every((id) => typeof id === 'string' && !!id.trim()) &&
    new Set(value).size === value.length
  )
}

// An optional lifecycle map is evidence from a complete Anthropic directory.
// All non-retired entries must occur in models, and retired entries must not.
function validLifecycle(protocol: unknown, models: unknown, metadata: unknown) {
  if (metadata === undefined) return true // legacy, nonempty receipt remains compatible
  if (protocol !== 'anthropic' || !validDirectory(models) || !record(metadata)) return false
  const entries = Object.entries(metadata)
  if (!entries.length || entries.length > 3000) return false
  const directory = new Set(models)
  const available = new Set<string>()
  for (const [id, status] of entries) {
    if (
      !id ||
      id.length > 160 ||
      !/^[A-Za-z0-9_./:-]+$/.test(id) ||
      id.includes('..') ||
      id.split('/').some((part) => !part || part === '.') ||
      id.startsWith('-') ||
      id.startsWith(':') ||
      id.endsWith(':') ||
      id.startsWith('sk-') ||
      id.startsWith('AIza') ||
      !['active', 'deprecated', 'retired', 'unknown'].includes(status as string)
    )
      return false
    if (status === 'retired') {
      if (directory.has(id)) return false
    } else {
      available.add(id)
      if (!directory.has(id)) return false
    }
  }
  return available.size === directory.size
}

function sameLifecycle(value: unknown, expected: unknown) {
  if (value === undefined || expected === undefined) return value === expected
  if (!record(value) || !record(expected)) return false
  const entries = Object.entries(expected)
  return (
    Object.keys(value).length === entries.length &&
    entries.every(([id, status]) => Object.prototype.hasOwnProperty.call(value, id) && value[id] === status)
  )
}

export function allModelsRetired(profile: Profile) {
  return (
    profile.kind === 'api' &&
    profile.modelLifecycle !== undefined &&
    validDirectory(profile.models) &&
    profile.models.length === 0 &&
    validLifecycle(profile.protocol, profile.models, profile.modelLifecycle)
  )
}

export function retiredModels(profile: Profile) {
  if (
    profile.kind !== 'api' ||
    !profile.modelLifecycle ||
    !validLifecycle(profile.protocol, profile.models, profile.modelLifecycle)
  )
    return new Set<string>()
  return new Set(
    Object.entries(profile.modelLifecycle)
      .filter(([, state]) => state === 'retired')
      .map(([id]) => id),
  )
}

export function knownRetiredModel(profile: Profile, model: string) {
  return retiredModels(profile).has(model)
}

/** Match the existing selection rule without treating historical defaults or unknown IDs as retired. */
export function changedKnownRetiredModel(profile: Profile, value: string) {
  const model = value.trim()
  return model !== profile.model && knownRetiredModel(profile, model)
}

export function validModelCatalogReceipt(value: unknown, prior: Profile): value is Profile {
  return (
    record(value) &&
    sameConnection(value, prior) &&
    credentialReady(prior) &&
    revision(prior.revision) &&
    revision(value.revision) &&
    value.revision === prior.revision + 1 &&
    validDirectory(value.models) &&
    validLifecycle(value.protocol, value.models, value.modelLifecycle) &&
    (prior.modelLifecycle === undefined || value.modelLifecycle !== undefined) &&
    validCapabilities(value, value.modelCapabilities) &&
    (value.modelCapabilities === undefined || validModelsReadAt(value.modelsReadAt)) &&
    validShutdownDates(value, value.modelShutdownDates) &&
    (value.modelShutdownDates === undefined || validModelsReadAt(value.modelsReadAt)) &&
    optionalReadTime(value.modelsReadAt) &&
    (prior.modelsReadAt === undefined || value.modelsReadAt !== undefined) &&
    (value.models.length > 0 || value.modelLifecycle !== undefined) &&
    typeof prior.model === 'string' &&
    value.model === (prior.model || value.models[0] || '') &&
    // A catalog is not a new trial. Preserve an existing verification or report only listed.
    (prior.status === 'verified'
      ? value.status === 'verified' &&
        value.verifiedAt === prior.verifiedAt &&
        value.servedModel === prior.servedModel
      : value.status === 'listed' && value.verifiedAt == null && value.servedModel == null)
  )
}

type ReadCatalog = {
  current: () => boolean
  observedProfiles: () => unknown
  request: () => Promise<unknown>
  readBack: () => Promise<unknown>
}
type CatalogResult =
  { kind: 'confirmed'; connections: Connections } | { kind: 'failed'; error?: unknown } | { kind: 'stale' }

function connectionList(value: unknown): value is Connections {
  return (
    record(value) &&
    Array.isArray(value.profiles) &&
    Array.isArray(value.presets) &&
    typeof value.secureSupported === 'boolean'
  )
}

/** The local readback is applied only after it proves the exact fresh receipt. */
export async function readModelCatalog(prior: Profile, read: ReadCatalog): Promise<CatalogResult> {
  if (!read.current()) return { kind: 'stale' }
  if (!canReadModelCatalog(prior) || !currentCatalogProfile(read.observedProfiles(), prior))
    return { kind: 'failed' }
  let receipt: unknown
  try {
    receipt = await read.request()
  } catch (error) {
    return read.current() ? { kind: 'failed', error } : { kind: 'stale' }
  }
  if (!read.current()) return { kind: 'stale' }
  if (!validModelCatalogReceipt(receipt, prior) || !currentCatalogProfile(read.observedProfiles(), prior))
    return { kind: 'failed' }
  try {
    const connections = await read.readBack()
    if (!read.current()) return { kind: 'stale' }
    return connectionList(connections) &&
      currentCatalogProfile(connections.profiles, receipt) &&
      currentCatalogProfile(read.observedProfiles(), prior)
      ? { kind: 'confirmed', connections }
      : { kind: 'failed' }
  } catch {
    return read.current() ? { kind: 'failed' } : { kind: 'stale' }
  }
}
