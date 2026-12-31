import type { Profile, RuntimeIdentity } from './types'

// Older backends omit runtime or can return a stale revision: neither is proof.
export function runtimeStatus(p: Profile, detecting: boolean, failed: boolean, states: RuntimeIdentity[]) {
  if (detecting) return 'checking'
  if (failed) return 'failed'
  const status = states.find((item) => item?.profileId === p.id && item.revision === p.revision)?.state
  return status === 'matched' || status === 'missing' || status === 'changed' || status === 'unavailable'
    ? status
    : 'identityUnknown'
}

export function runtimeReady(p: Profile, detecting: boolean, failed: boolean, states: RuntimeIdentity[]) {
  return p.kind !== 'harness' || runtimeStatus(p, detecting, failed, states) === 'matched'
}

export function createScanGate() {
  let version = 0
  return {
    begin: () => ++version,
    current: (candidate: number) => candidate === version,
  }
}
