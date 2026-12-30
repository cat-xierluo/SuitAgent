import type { Profile } from './types'

export type OutputProtocol = 'codex-jsonl' | 'claude-json'

// Explicit adapter support is advertised by the current kernel. Never infer
// support from the program name or accept an unknown/ambiguous capabilities list.
export function advertisedOutputProtocol(profile?: Profile): OutputProtocol | undefined {
  if (profile?.kind !== 'harness') return undefined
  const expected =
    profile.harnessId === 'codex' ? 'codex-jsonl' : profile.harnessId === 'claude' ? 'claude-json' : undefined
  const list: unknown = profile.outputProtocols
  return expected && Array.isArray(list) && list.length === 1 && list[0] === expected ? expected : undefined
}

export function previewMatchesOutput(
  expected: OutputProtocol | undefined,
  preview: { kind: unknown; outputProtocol?: unknown },
): boolean {
  if (preview.outputProtocol !== expected) return false
  return expected === undefined || preview.kind === 'harness'
}
