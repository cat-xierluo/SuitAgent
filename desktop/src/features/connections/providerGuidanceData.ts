import type { Protocol } from './types'

const protocols = ['chat', 'responses', 'anthropic', 'gemini'] as const
const providers = [
  'openai',
  'anthropic',
  'gemini',
  'kimi',
  'deepseek',
  'qwen',
  'zhipu',
  'ollama',
  'magpie',
] as const
const directories = ['sameEndpoint', 'separateDocumentedCatalog', 'manual', 'unknown'] as const
const runtimeFor = {
  standardApiEndpoint: 'standardApi',
  tokenPlanEndpoint: 'approvedInteractiveToolsOnly',
  codingPlanEndpoint: 'approvedInteractiveToolsOnly',
  sharedEndpointUnknown: 'verifyVendorScope',
  operatorControlledGateway: 'verifyOperatorScope',
} as const

type Scope = keyof typeof runtimeFor

export type ProviderGuidance = {
  provider: (typeof providers)[number]
  catalogMode: (typeof directories)[number]
  billingScopeHint: Scope
  allowedRuntimeGuidance: (typeof runtimeFor)[Scope]
  sourceUrl: string
  relatedSourceUrl?: string
  checkedAt: string
  entitlementStatus: 'unknown'
  authenticationStatus: 'notChecked'
  billingStatus: 'unknown'
  note: string
}

export type Inspection = {
  baseUrl: string
  protocol: Protocol
  host: string
  local: boolean
  providerGuidance?: unknown
}

const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const has = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && values.includes(value as T)

const officialHosts = new Set([
  'developers.openai.com',
  'platform.claude.com',
  'aistudio.google.com',
  'platform.kimi.com',
  'www.kimi.com',
  'api-docs.deepseek.com',
  'help.aliyun.com',
  'docs.bigmodel.cn',
  'docs.ollama.com',
  'github.com',
])
function source(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 500) return false
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search &&
      !url.hash &&
      officialHosts.has(url.hostname) &&
      (url.hostname !== 'github.com' ||
        url.pathname === '/yetone/magpie' ||
        url.pathname.startsWith('/yetone/magpie/'))
    )
  } catch {
    return false
  }
}

function checkedDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value + 'T00:00:00Z')
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export function readProviderGuidance(value: unknown): ProviderGuidance | undefined {
  if (
    !record(value) ||
    !has(providers, value.provider) ||
    !has(directories, value.catalogMode) ||
    typeof value.billingScopeHint !== 'string' ||
    !Object.prototype.hasOwnProperty.call(runtimeFor, value.billingScopeHint) ||
    value.allowedRuntimeGuidance !== runtimeFor[value.billingScopeHint as Scope] ||
    value.entitlementStatus !== 'unknown' ||
    value.authenticationStatus !== 'notChecked' ||
    value.billingStatus !== 'unknown' ||
    !source(value.sourceUrl) ||
    (value.relatedSourceUrl !== undefined && !source(value.relatedSourceUrl)) ||
    !checkedDate(value.checkedAt) ||
    typeof value.note !== 'string' ||
    !value.note.trim() ||
    value.note.length > 1200
  )
    return undefined
  return value as ProviderGuidance
}

/** Advisory only: correlate canonical inspection with the exact form address, not a credential or runtime grant. */
export function matchesInspectedAddress(
  raw: string,
  protocol: Protocol | 'auto',
  value: unknown,
): value is Inspection {
  if (
    !record(value) ||
    typeof value.baseUrl !== 'string' ||
    !has(protocols, value.protocol) ||
    typeof value.host !== 'string' ||
    typeof value.local !== 'boolean' ||
    (protocol !== 'auto' && protocol !== value.protocol)
  )
    return false
  try {
    const requested = new URL(raw.trim())
    const result = new URL(value.baseUrl)
    if (
      requested.username ||
      requested.password ||
      requested.search ||
      requested.hash ||
      result.username ||
      result.password ||
      result.search ||
      result.hash
    )
      return false
    if (requested.hostname === 'localhost') requested.hostname = '127.0.0.1'
    if (
      requested.origin !== result.origin ||
      result.hostname !== value.host ||
      value.local !== ['127.0.0.1', '[::1]'].includes(result.hostname)
    )
      return false
    let path = requested.pathname.replace(/\/+$/, '')
    const suffix = [
      ['/chat/completions', 'chat'],
      ['/responses', 'responses'],
      ['/messages', 'anthropic'],
    ].find(([part]) => path.endsWith(part))
    if (suffix) {
      if (value.protocol !== suffix[1]) return false
      path = path.slice(0, -suffix[0].length)
    } else if (/\/models\/[^/]+:(?:generateContent|streamGenerateContent)$/.test(path)) {
      if (value.protocol !== 'gemini') return false
      path = path.replace(/\/models\/[^/]+:(?:generateContent|streamGenerateContent)$/, '')
    } else if (path.endsWith('/models')) path = path.slice(0, -'/models'.length)
    if (!path) path = value.protocol === 'gemini' ? '/v1beta' : '/v1'
    else if (value.protocol === 'anthropic' && path.endsWith('/anthropic')) path += '/v1'
    return result.pathname === path && value.baseUrl === result.origin + path
  } catch {
    return false
  }
}
