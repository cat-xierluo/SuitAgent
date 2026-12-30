import type { Snapshot } from '../../model'
import type { Matter } from '../../types'

export type InspectionScope = {
  id: string
  matterRevision: number
  expectedWorkspace: string
  expectedDemo: boolean
}

export function proposalInspectionScope(
  snapshot: Snapshot | null,
  matter: Matter,
  demo: boolean,
  active: boolean,
): InspectionScope | undefined {
  if (
    !active ||
    !snapshot ||
    snapshot.calendarProposalInspection !== 1 ||
    typeof snapshot.workspace !== 'string' ||
    !snapshot.workspace.trim() ||
    typeof snapshot.demo !== 'boolean' ||
    snapshot.demo !== demo ||
    !Array.isArray(snapshot.matters) ||
    typeof matter.id !== 'string' ||
    !matter.id ||
    matter.error ||
    !Number.isSafeInteger(matter.revision) ||
    matter.revision <= 0 ||
    !snapshot.matters.some((m) => m.id === matter.id && m.revision === matter.revision && !m.error)
  )
    return undefined
  return {
    id: matter.id,
    matterRevision: matter.revision,
    expectedWorkspace: snapshot.workspace,
    expectedDemo: snapshot.demo,
  }
}

type Source = { kind: 'manual' } | { kind: 'file'; path: string }
export type Fields = { title: string; start: string | null; end: string | null; source: Source }
type History = Fields & { revision: number }
type Item = {
  proposalId: string
  revision: number
  status: 'pending' | 'withdrawn'
  preview: Fields
  sourceStatus: 'manual' | 'verified-current-file' | 'unverified'
  matterChanged: boolean
  branchAvailable: boolean
  historyCoverageComplete: boolean
  sourceHistory: History[]
  previousPreview: History | null
}
export type Inspection = { items: Item[]; pending: number; truncated: boolean }
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown, max: number): v is string => typeof v === 'string' && !!v.trim() && v.length <= max
const revision = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
function date(v: unknown): v is string | null {
  if (v === null) return true
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return false
  const d = new Date(v + ':00Z')
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 16) === v
}
function fields(v: unknown): Fields | undefined {
  if (
    !object(v) ||
    !text(v.title, 1200) ||
    !date(v.start) ||
    !date(v.end) ||
    (v.start !== null && v.end !== null && v.start >= v.end) ||
    !object(v.source)
  )
    return undefined
  const s = v.source
  const source: Source | undefined =
    s.kind === 'manual' && text(s.note, 8192)
      ? { kind: 'manual' }
      : s.kind === 'file' &&
          text(s.path, 2048) &&
          !s.path.includes('\\') &&
          s.path.split('/').every((part) => !!part && part !== '.' && part !== '..') &&
          text(s.quote, 8192) &&
          text(s.version, 512) &&
          text(s.excerptStamp, 512) &&
          (s.page === null || revision(s.page))
        ? { kind: 'file', path: s.path }
        : undefined
  return source ? { title: v.title, start: v.start, end: v.end, source } : undefined
}
function history(v: unknown): History | undefined {
  const f = fields(v)
  if (!f || !object(v) || !revision(v.revision) || v.sourceStatus !== 'historical-not-rechecked')
    return undefined
  return { ...f, revision: v.revision }
}
export function checkedInspection(raw: unknown, scope: InspectionScope): Inspection | undefined {
  if (
    !object(raw) ||
    raw.id !== scope.id ||
    raw.matterRevision !== scope.matterRevision ||
    raw.previewOnly !== true ||
    raw.canApply !== false ||
    raw.adoptionConfirmed !== false ||
    typeof raw.truncated !== 'boolean' ||
    !Array.isArray(raw.items) ||
    raw.items.length > 100 ||
    typeof raw.pending !== 'number' ||
    !Number.isSafeInteger(raw.pending) ||
    raw.pending < 0
  )
    return undefined
  const items: Item[] = []
  const ids = new Set<string>()
  for (const item of raw.items) {
    if (
      !object(item) ||
      item.id !== scope.id ||
      !text(item.proposalId, 128) ||
      ids.has(item.proposalId) ||
      !revision(item.revision) ||
      (item.status !== 'pending' && item.status !== 'withdrawn') ||
      (item.sourceStatus !== 'manual' &&
        item.sourceStatus !== 'verified-current-file' &&
        item.sourceStatus !== 'unverified') ||
      typeof item.matterChanged !== 'boolean' ||
      typeof item.branchAvailable !== 'boolean' ||
      typeof item.historyCoverageComplete !== 'boolean' ||
      !Array.isArray(item.sourceHistory) ||
      item.sourceHistory.length > 128 ||
      !object(item.preview) ||
      item.preview.id !== scope.id ||
      item.preview.kind !== '庭审' ||
      !revision(item.preview.matterRevision) ||
      (!item.matterChanged && item.preview.matterRevision !== scope.matterRevision)
    )
      return undefined
    const preview = fields(item.preview)
    if (!preview || (preview.source.kind === 'manual') !== (item.sourceStatus === 'manual')) return undefined
    const missing = (['start', 'end'] as const).filter((key) => preview[key] === null)
    if (
      !Array.isArray(item.preview.missing) ||
      JSON.stringify(item.preview.missing) !== JSON.stringify(missing)
    )
      return undefined
    const sourceHistory: History[] = []
    for (const h of item.sourceHistory) {
      const row = history(h)
      if (!row || row.revision > item.revision || row.revision <= (sourceHistory.at(-1)?.revision ?? 0))
        return undefined
      sourceHistory.push(row)
    }
    const previousPreview = item.previousPreview === null ? null : history(item.previousPreview)
    if (previousPreview === undefined || (previousPreview && previousPreview.revision >= item.revision))
      return undefined
    if (
      item.historyCoverageComplete &&
      (!sourceHistory.length ||
        previousPreview !== null ||
        sourceHistory.at(-1)?.revision !== item.revision - (item.status === 'withdrawn' ? 1 : 0))
    )
      return undefined
    ids.add(item.proposalId)
    items.push({
      proposalId: item.proposalId,
      revision: item.revision,
      status: item.status,
      preview,
      sourceStatus: item.sourceStatus,
      matterChanged: item.matterChanged,
      branchAvailable: item.branchAvailable,
      historyCoverageComplete: item.historyCoverageComplete,
      sourceHistory,
      previousPreview,
    })
  }
  if (raw.pending !== items.filter((i) => i.status === 'pending').length) return undefined
  return { items, pending: raw.pending, truncated: raw.truncated }
}
