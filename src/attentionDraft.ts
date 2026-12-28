import type { Attention } from './model'

export type AttentionDraft = {
  days: string
  decision: string
  revision: number
  dirty: boolean
  busy: boolean
  conflict: boolean
  latest?: Attention
}
export function attentionDraft(value?: Attention): AttentionDraft {
  return {
    days: value?.days?.toString() || '',
    decision: value?.decision || '',
    revision: value?.revision || 0,
    dirty: false,
    busy: false,
    conflict: false,
  }
}
export function attentionObserve(draft: AttentionDraft, value?: Attention): AttentionDraft {
  if (draft.busy) return draft
  if ((value?.revision || 0) < draft.revision) return draft
  if (!draft.dirty) return attentionDraft(value)
  if ((value?.revision || 0) > draft.revision) return { ...draft, conflict: true, latest: value }
  return draft
}
export function attentionKeepMine(draft: AttentionDraft): AttentionDraft {
  if (!draft.latest) return draft
  return { ...draft, revision: draft.latest.revision, latest: undefined, conflict: false, dirty: true }
}

// Keep independent programs and cases separate when protecting close/exit.
export function markAttentionDirty(
  registry: Map<string, Set<string>>,
  id: string,
  branch: string,
  dirty: boolean,
): boolean {
  const entries = registry.get(id) || new Set<string>()
  if (entries.has(branch) === dirty) return false
  if (dirty) {
    entries.add(branch)
    registry.set(id, entries)
  } else {
    entries.delete(branch)
    if (!entries.size) registry.delete(id)
  }
  return true
}
export function attentionDirtyBranch(registry: Map<string, Set<string>>, id: string): string | undefined {
  return registry.get(id)?.values().next().value
}
