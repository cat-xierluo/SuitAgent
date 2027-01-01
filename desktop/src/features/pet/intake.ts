/** Tentative next steps from the names of already-previewed materials, never their contents. */
export type IntakeRoute =
  | 'contract-review'
  | 'hearing-candidate'
  | 'deadline-check'
  | 'evidence-review'
  | 'document-draft'
  | 'batch-review'
  | 'identify-material'
  | 'archive-only'

export type IntakeReason =
  'filename-hint' | 'no-supported-hint' | 'invalid-name' | 'unsupported-type' | 'user-option'
export type IntakeSuggestion = {
  route: IntakeRoute
  reason: IntakeReason
  /** Positions in this exact preview batch, not case or file identities. */
  itemIndexes: number[]
}

export type PetIntakeProposal =
  | { status: 'empty' | 'invalid-batch'; suggestions: [] }
  | { status: 'needs-confirmation'; suggestions: IntakeSuggestion[]; rejectedCount: number }

type Preview = {
  items: readonly { name: string }[]
  rejected: readonly unknown[]
}

const maxFiles = 100
const maxNameLength = 255
const documents = /^(?:pdf|docx?|txt|md|rtf|odt|eml)$/
const images = /^(?:jpe?g|png|tiff?|bmp|webp|heic)$/
const tables = /^(?:xlsx?|csv)$/
const accepted = new RegExp([documents.source, images.source, tables.source, '^pptx$'].join('|'))

const rules: ReadonlyArray<{ route: IntakeRoute; extensions: RegExp; clue: RegExp }> = [
  {
    route: 'contract-review',
    extensions: documents,
    clue: /合同|协议|契約|合意書|\b(?:contract|agreement)\b/u,
  },
  {
    route: 'hearing-candidate',
    extensions: new RegExp(documents.source + '|' + images.source),
    clue: /开庭通知|庭期通知|开庭传票|期日通知|口頭弁論期日|\b(?:hearing notice|hearing summons)\b/u,
  },
  {
    route: 'deadline-check',
    extensions: new RegExp(documents.source + '|' + images.source),
    clue: /送达回证|送达凭证|送達証明|送達報告|\b(?:proof of service|service receipt)\b/u,
  },
  {
    route: 'evidence-review',
    extensions: new RegExp(documents.source + '|' + images.source),
    clue: /聊天记录|转账记录|转账截图|证据|聊天截图|チャット履歴|振込記録|証拠|\b(?:evidence|chat logs?|transfer records?|transfer screenshots?)\b/u,
  },
  {
    route: 'document-draft',
    extensions: documents,
    clue: /(?:诉状|起诉状|答辩状|律师函|訴状|答弁書|通知書).*(?:草稿|初稿|下書き)|(?:草稿|初稿|下書き).*(?:诉状|起诉状|答辩状|律师函|訴状|答弁書|通知書)|\b(?:pleading|complaint|legal letter)\s+draft\b|\bdraft\s+(?:pleading|complaint|legal letter)\b/u,
  },
  {
    route: 'batch-review',
    extensions: tables,
    clue: /清册|案件列表|案件清单|案件一覧|案件リスト|\b(?:case roster|case list|matter list)\b/u,
  },
]

function routesFor(name: string): { routes: IntakeRoute[]; reason: IntakeReason; archiveEligible: boolean } {
  // Only a basename from file.intake is meaningful. Do not classify directory names,
  // partial/truncated names or arbitrary text. Invalid records stay unresolved.
  if (
    typeof name !== 'string' ||
    !name ||
    name.length > maxNameLength ||
    /[\u0000-\u001f\u007f<>:"/\\|?*]/u.test(name) ||
    name.startsWith('.')
  )
    return { routes: ['identify-material'], reason: 'invalid-name', archiveEligible: false }

  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  if (!accepted.test(ext))
    return { routes: ['identify-material'], reason: 'unsupported-type', archiveEligible: false }
  const stem = name
    .slice(0, dot > 0 ? dot : undefined)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')

  const routes = rules.filter((r) => r.extensions.test(ext) && r.clue.test(stem)).map((r) => r.route)
  return routes.length
    ? { routes, reason: 'filename-hint', archiveEligible: true }
    : { routes: ['identify-material'], reason: 'no-supported-hint', archiveEligible: true }
}

/**
 * A bounded, pure projection of the file.intake preview. Every output is a
 * suggestion for human confirmation, including seemingly unambiguous names.
 * It never returns case, procedure, deadline, skill, model or execution data.
 */
export function proposeIntake(preview: Preview): PetIntakeProposal {
  if (preview.items.length + preview.rejected.length > maxFiles)
    return { status: 'invalid-batch', suggestions: [] }
  if (!preview.items.length && !preview.rejected.length) return { status: 'empty', suggestions: [] }

  const byRoute = new Map<string, IntakeSuggestion>()
  function add(route: IntakeRoute, reason: IntakeReason, index: number) {
    const key = route + ':' + reason
    let group = byRoute.get(key)
    if (!group) {
      group = { route, reason, itemIndexes: [] }
      byRoute.set(key, group)
    }
    group.itemIndexes.push(index)
  }
  const archiveIndexes: number[] = []
  preview.items.forEach((item, index) => {
    const { routes, reason, archiveEligible } = routesFor(item.name)
    if (archiveEligible) archiveIndexes.push(index)
    for (const route of routes) add(route, reason, index)
  })
  // Archive only is an explicit alternative, never an inferred choice.
  archiveIndexes.forEach((index) => add('archive-only', 'user-option', index))
  return {
    status: 'needs-confirmation',
    suggestions: [...byRoute.values()],
    rejectedCount: preview.rejected.length,
  }
}
