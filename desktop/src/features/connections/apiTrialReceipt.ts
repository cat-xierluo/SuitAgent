import type { Connections, Profile } from './types'
import { canReadModelCatalog, currentCatalogProfile } from './modelCatalogReceipt.ts'

type Fields = Record<string, unknown>
const record = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

function connectionList(value: unknown): value is Connections {
  return (
    record(value) &&
    Array.isArray(value.profiles) &&
    Array.isArray(value.presets) &&
    typeof value.secureSupported === 'boolean'
  )
}

export function canTestApi(prior: Profile) {
  return (
    canReadModelCatalog(prior) &&
    typeof prior.baseUrl === 'string' &&
    !!prior.baseUrl.trim() &&
    ['chat', 'responses', 'anthropic', 'gemini'].includes(prior.protocol) &&
    ['saved', 'listed', 'verified'].includes(prior.status) &&
    typeof prior.model === 'string' &&
    !!prior.model.trim() &&
    currentCatalogProfile([prior], prior)
  )
}

// The kernel records a UTC time, using chrono's RFC3339 precision. A recent
// exact revision is required; a timestamp alone never proves a new test.
function freshTimestamp(value: unknown, started: number, now: number): value is string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|\+00:00)$/.test(value) ||
    !Number.isFinite(started) ||
    !Number.isFinite(now) ||
    now < started
  )
    return false
  const instant = Date.parse(value)
  return (
    Number.isFinite(instant) &&
    new Date(instant).toISOString().slice(0, 19) === value.slice(0, 19) &&
    instant >= Math.floor(started / 1000) * 1000 &&
    instant <= now + 5000
  )
}

/** A trial changes only revision and verification fields, never the saved directory or destination. */
export function validApiTrialReceipt(
  value: unknown,
  prior: Profile,
  started: number,
  now: number,
): value is Profile {
  if (
    !record(value) ||
    !canTestApi(prior) ||
    value.revision !== prior.revision + 1 ||
    !Number.isSafeInteger(value.revision) ||
    value.status !== 'verified' ||
    !freshTimestamp(value.verifiedAt, started, now) ||
    value.verifiedAt === prior.verifiedAt ||
    !(value.servedModel === null || (typeof value.servedModel === 'string' && !!value.servedModel.trim()))
  )
    return false
  const expected: Profile = {
    ...prior,
    revision: prior.revision + 1,
    status: 'verified',
    verifiedAt: value.verifiedAt,
    servedModel: value.servedModel as string | null,
  }
  return currentCatalogProfile([value], expected)
}

type Trial = {
  current: () => boolean
  observedProfiles: () => unknown
  request: () => Promise<unknown>
  readBack: () => Promise<unknown>
  now?: () => number
}
type Result =
  { kind: 'confirmed'; connections: Connections; receipt: Profile } | { kind: 'failed' } | { kind: 'stale' }

/** A local preflight and exact readback must agree before publishing a new API test. No retries. */
export async function readApiTrial(prior: Profile, read: Trial): Promise<Result> {
  const now = read.now ?? Date.now
  const currentPrior = () => currentCatalogProfile(read.observedProfiles(), prior)
  const failed = (): Result => ({ kind: read.current() ? 'failed' : 'stale' })
  if (!read.current()) return { kind: 'stale' }
  if (!canTestApi(prior) || !currentPrior()) return failed()
  try {
    const before = await read.readBack()
    if (
      !read.current() ||
      !connectionList(before) ||
      !currentCatalogProfile(before.profiles, prior) ||
      !currentPrior()
    )
      return failed()
    const started = now()
    const receipt = await read.request()
    if (!read.current() || !validApiTrialReceipt(receipt, prior, started, now()) || !currentPrior())
      return failed()
    const after = await read.readBack()
    if (
      !read.current() ||
      !connectionList(after) ||
      !currentCatalogProfile(after.profiles, receipt) ||
      !currentPrior()
    )
      return failed()
    return { kind: 'confirmed', connections: after, receipt }
  } catch {
    return failed()
  }
}
