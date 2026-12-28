export const tiles = [
  'agent',
  'focus',
  'review',
  'agenda',
  'hearing',
  'recent',
  'sources',
  'records',
  'brief',
  'quick',
] as const
export type TileId = (typeof tiles)[number]
export type Tile = { id: TileId; wide: boolean; tall: boolean }
export const tile = (id: TileId, wide = false, tall = false): Tile => ({
  id,
  wide: id === 'agent' || wide,
  tall,
})
export const layouts = {
  default: [tile('agent', true, true), tile('focus'), tile('review')],
  hearing: [
    tile('hearing'),
    tile('focus'),
    tile('agent'),
    tile('agenda'),
    tile('sources'),
    tile('recent', true),
  ],
  writing: [
    tile('agent'),
    tile('review', false, true),
    tile('sources', false, true),
    tile('records', true),
    tile('quick', true),
  ],
  overview: [
    tile('brief', true),
    tile('agenda'),
    tile('review'),
    tile('recent'),
    tile('focus'),
    tile('agent'),
    tile('quick', true),
  ],
}
export const storageKey = (demo: boolean) => 'suitagent.desk.v1.' + (demo ? 'demo' : 'personal')
// No object or string from a matter, prompt or user file belongs in layout data.
export function normalize(input: unknown): Tile[] {
  if (!Array.isArray(input)) return layouts.default
  const seen = new Set<TileId>(),
    out: Tile[] = []
  for (const it of input) {
    if (!it || !tiles.includes(it.id) || seen.has(it.id)) continue
    seen.add(it.id)
    out.push(tile(it.id, it.wide === true, it.tall === true))
  }
  return seen.has('agent') ? out : layouts.default
}
export function readLayout(raw: string | null): Tile[] {
  try {
    return normalize(JSON.parse(raw || 'null'))
  } catch {
    return layouts.default
  }
}
export function place(list: Tile[], id: TileId, slot: number): Tile[] {
  if (!tiles.includes(id) || !Number.isInteger(slot) || slot < 0 || slot > list.length) return list
  const old = list.findIndex((t) => t.id === id),
    next = list.filter((t) => t.id !== id)
  next.splice(slot - (old >= 0 && old < slot ? 1 : 0), 0, old >= 0 ? list[old] : tile(id))
  return next
}
export function shiftTile(list: Tile[], id: TileId, by: number) {
  const i = list.findIndex((t) => t.id === id)
  if (i < 0 || i + by < 0 || i + by >= list.length) return list
  return place(list, id, i + by + (by > 0 ? 1 : 0))
}
export function resize(list: Tile[], id: TileId, dimensions: Partial<Pick<Tile, 'wide' | 'tall'>>) {
  return list.map((t) => (t.id !== id ? t : tile(id, dimensions.wide ?? t.wide, dimensions.tall ?? t.tall)))
}
export function removeTile(list: Tile[], id: TileId) {
  return id === 'agent' ? list : list.filter((t) => t.id !== id)
}

// Retain only the last unsaved arrangement for each mode when browser storage is unavailable.
// A conversation may unmount the home view, while this module stays alive in its window.
const unsaved = new Map<string, Tile[]>()
export function windowLayout(key: string) {
  const inMemory = unsaved.get(key)
  if (inMemory) return { key, tiles: inMemory, temporary: true }
  try {
    return { key, tiles: readLayout(window.localStorage.getItem(key)), temporary: false }
  } catch {
    return { key, tiles: layouts.default, temporary: false }
  }
}
export function persistLayout(key: string, next: Tile[]) {
  const safe = normalize(next)
  try {
    window.localStorage.setItem(key, JSON.stringify(safe))
    unsaved.delete(key)
  } catch {
    unsaved.set(key, safe)
  }
  return { key, tiles: safe, temporary: unsaved.has(key) }
}
