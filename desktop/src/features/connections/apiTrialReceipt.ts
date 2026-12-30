import type { Profile } from './types'

type ApiTrialProfile = Pick<
  Profile,
  | 'id'
  | 'revision'
  | 'kind'
  | 'name'
  | 'preset'
  | 'baseUrl'
  | 'protocol'
  | 'keyMode'
  | 'hasKey'
  | 'keyState'
  | 'model'
  | 'models'
  | 'status'
  | 'verifiedAt'
  | 'servedModel'
>

type RecordValue = Record<string, unknown>
const record = (value: unknown): value is RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const validRevision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const equalModels = (candidate: unknown, prior: readonly string[]) =>
  Array.isArray(candidate) &&
  Array.isArray(prior) &&
  candidate.length === prior.length &&
  candidate.every((model, index) => typeof model === 'string' && model === prior[index])

function credentialAvailable(profile: ApiTrialProfile) {
  return (
    (profile.keyMode === 'none' && profile.keyState === 'none' && !profile.hasKey) ||
    (profile.keyMode === 'session' && profile.keyState === 'session' && profile.hasKey) ||
    (profile.keyMode === 'system' && profile.keyState === 'systemReference' && profile.hasKey)
  )
}

// A test changes only the revision and verification data. It does not change the API destination.
function sameApiConfiguration(candidate: RecordValue, prior: ApiTrialProfile) {
  return (
    prior.kind === 'api' &&
    candidate.kind === 'api' &&
    typeof prior.id === 'string' &&
    !!prior.id.trim() &&
    typeof prior.baseUrl === 'string' &&
    !!prior.baseUrl.trim() &&
    typeof prior.model === 'string' &&
    !!prior.model.trim() &&
    credentialAvailable(prior) &&
    candidate.id === prior.id &&
    candidate.name === prior.name &&
    candidate.preset === prior.preset &&
    candidate.baseUrl === prior.baseUrl &&
    candidate.protocol === prior.protocol &&
    candidate.keyMode === prior.keyMode &&
    candidate.keyState === prior.keyState &&
    candidate.hasKey === prior.hasKey &&
    candidate.model === prior.model &&
    equalModels(candidate.models, prior.models)
  )
}

function freshUtcTimestamp(value: unknown, started: number, now: number) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|\+00:00)$/.test(value) ||
    !Number.isFinite(started) ||
    !Number.isFinite(now)
  )
    return false
  const time = Date.parse(value)
  return (
    Number.isFinite(time) &&
    new Date(time).toISOString().slice(0, 19) === value.slice(0, 19) &&
    time >= Math.floor(started / 1000) * 1000 &&
    time <= now + 5000
  )
}

/** Test completion needs a fresh, revision-bound result for the exact confirmed API profile. */
export function validApiTrialReceipt(
  value: unknown,
  prior: Profile,
  started: number,
  now = Date.now(),
): value is Profile {
  return (
    record(value) &&
    sameApiConfiguration(value, prior) &&
    validRevision(prior.revision) &&
    validRevision(value.revision) &&
    value.revision === prior.revision + 1 &&
    value.status === 'verified' &&
    freshUtcTimestamp(value.verifiedAt, started, now) &&
    (value.servedModel === null ||
      value.servedModel === undefined ||
      (typeof value.servedModel === 'string' && !!value.servedModel.trim()))
  )
}

/** Current local list must contain exactly one matching receipt; an incomplete or old readback is not a new success. */
export function observedApiTrialReceipt(profiles: unknown, receipt: Profile): boolean {
  if (!Array.isArray(profiles)) return false
  const matches = profiles.filter((value) => record(value) && value.id === receipt.id)
  if (matches.length !== 1) return false
  const candidate: unknown = matches[0]
  return (
    record(candidate) &&
    sameApiConfiguration(candidate, receipt) &&
    validRevision(candidate.revision) &&
    candidate.revision === receipt.revision &&
    candidate.status === 'verified' &&
    candidate.verifiedAt === receipt.verifiedAt &&
    candidate.servedModel === receipt.servedModel
  )
}
