// A single catalogue drives both the full toolbox and quick panel. Preferences
// contain only these identifiers; calculation inputs/results never enter storage.
export const legalTools = [
  { id: 'fee', label: '法院费用估算' },
  { id: 'period', label: '期间日期估算' },
  { id: 'interest', label: '普通单利估算' },
  { id: 'delay', label: '迟延履行加倍部分债务利息估算' },
  { id: 'lpr', label: 'LPR 历史查询' },
  { id: 'liberty-compensation', label: '国家赔偿人身自由估算' },
  { id: 'lost-income', label: '民事人身损害误工费估算' },
  { id: 'employment-compensation', label: '经济补偿与违法解除赔偿金估算' },
  { id: 'civil-compensation', label: '民事人身损害伤残与死亡赔偿基础估算' },
  { id: 'overtime-pay', label: '标准工时加班工资估算' },
] as const
export type LegalToolId = (typeof legalTools)[number]['id']
const defaultPins: LegalToolId[] = ['period', 'fee', 'interest', 'delay']
const known = (value: unknown): value is LegalToolId => legalTools.some((tool) => tool.id === value)
export const pinsKey = (demo: boolean) => 'suitagent.legal-tools.pins.v1.' + (demo ? 'demo' : 'personal')

export function readPins(raw: string | null): LegalToolId[] {
  try {
    if (raw === null) return [...defaultPins]
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) return [...defaultPins]
    return [...new Set(value.filter(known))]
  } catch {
    return [...defaultPins]
  }
}

export function togglePin(pins: readonly LegalToolId[], id: LegalToolId): LegalToolId[] {
  if (!known(id)) return [...pins]
  return pins.includes(id) ? pins.filter((pin) => pin !== id) : [...pins, id]
}

export function movePin(pins: readonly LegalToolId[], id: LegalToolId, direction: -1 | 1): LegalToolId[] {
  const from = pins.indexOf(id)
  const to = from + direction
  const next = [...pins]
  if (from < 0 || to < 0 || to >= next.length) return next
  ;[next[from], next[to]] = [next[to], next[from]]
  return next
}

export function reorderPin(
  pins: readonly LegalToolId[],
  fromId: LegalToolId,
  toId: LegalToolId,
): LegalToolId[] {
  const from = pins.indexOf(fromId)
  const to = pins.indexOf(toId)
  const next = [...pins]
  if (from < 0 || to < 0 || from === to) return next
  next.splice(from, 1)
  next.splice(to, 0, fromId)
  return next
}

// Storage failures keep the current window's preference; mode slots remain separate.
const temporary = new Map<string, LegalToolId[]>()
export function loadPins(key: string): LegalToolId[] {
  if (temporary.has(key)) return [...temporary.get(key)!]
  try {
    return readPins(window.localStorage.getItem(key))
  } catch {
    return readPins(null)
  }
}
export function savePins(key: string, pins: readonly LegalToolId[]) {
  const value = readPins(JSON.stringify(pins))
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
    temporary.delete(key)
  } catch {
    temporary.set(key, value)
  }
}
