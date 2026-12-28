import { t } from '../i18n'
import type { Execute } from '../types'

type Entry = {
  id: string
  example: boolean
  name: string
  summary: string
  maintainer: string
  license: string
  version: string
  permissions: string[]
  versions: string[]
  installed: string | null
  enabled: boolean
  previous: string | null
  canUpdate: boolean
  installable: boolean
  reason: string | null
  changes: string
}

export type Connector = Entry & {
  kind: 'connector'
  service: string
  transport: 'stdio'
  protocolVersion: string
  tools: string[]
}
export type Plugin = Entry & { kind: 'plugin'; members: Record<string, string> }
export type Item = (Entry & { kind: 'skill' }) | Connector | Plugin

// Future host contract only. It has no implementation, IPC operation or grants in P1.
export interface ConnectorHost {
  test(service: Connector): Promise<{ tools: string[]; protocolVersion: string }>
  bind(service: Connector, workspace: string): Promise<{ binding: string }>
  authorize(binding: string, tools: string[], expiresAt: number): Promise<{ grantId: string }>
  revoke(grantId: string): Promise<void>
}

export type Catalog = {
  source: string
  serial: number
  commit: string
  minClient: string
  origin: 'bundled' | 'cached'
  expired: boolean
  items: Item[]
}
export type Content = { id: string; version: string; name: string; sha256: string; content: string }

// Labels for the public built-in examples; document text remains the exact host response.
export function itemName(item: Item): string {
  if (!item.example) return item.name
  const names: Record<string, string> = {
    'demo-intake-check': '材料清点练习',
    'demo-inbox': '来件接口示例',
    'demo-intake-kit': '清点组合示例',
  }
  return names[item.id] ? t(names[item.id]) : item.name
}

export function itemSummary(item: Item): string {
  if (!item.example) return item.summary
  const summaries: Record<string, string> = {
    'demo-intake-check': '本地文档示例，用于练习材料清点。',
    'demo-inbox': '模拟来件接口，仅供查看，不连接服务。',
    'demo-intake-kit': '模拟清点组合，仅供查看，不运行插件。',
  }
  return summaries[item.id] ? t(summaries[item.id]) : item.summary
}

// Translate only the exact release notes shipped in the signed exercise.
// All other notes, including later revisions, remain verbatim.
export function versionNote(item: Item, version: string | null, notes: string | null): string {
  if (item.example && item.id === 'demo-intake-check') {
    if (version === '0.1.0' && notes === '初版练习') return t('初版练习')
    if (version === '0.1.1' && notes === '补充草稿区分') return t('补充草稿区分')
  }
  return notes || '—'
}

export async function checkPreview(
  execute: Execute,
  demo: boolean,
  preview: { catalog: Catalog; item: Item; content: Content },
) {
  const fresh = await execute<Catalog>('extensions.list', {})
  const item = fresh.items.find(
    (x) => x.id === preview.item.id && x.kind === 'skill' && x.enabled && (demo || !x.example),
  )
  if (
    !item ||
    item.installed !== preview.content.version ||
    fresh.source !== preview.catalog.source ||
    fresh.serial !== preview.catalog.serial ||
    fresh.origin !== preview.catalog.origin ||
    fresh.commit !== preview.catalog.commit ||
    fresh.expired !== preview.catalog.expired
  )
    throw new Error(t('技能已停用或版本已变化，请重新选择。'))
  const content = await execute<Content>('extensions.use', { id: item.id })
  if (
    content.id !== preview.content.id ||
    content.version !== preview.content.version ||
    content.name !== preview.content.name ||
    content.sha256 !== preview.content.sha256 ||
    content.content !== preview.content.content
  )
    throw new Error(t('技能已停用或版本已变化，请重新选择。'))
  return content
}
