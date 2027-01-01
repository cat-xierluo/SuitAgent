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
  'minimax',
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

const officialHosts: Record<ProviderGuidance['provider'], readonly string[]> = {
  openai: ['developers.openai.com'],
  anthropic: ['platform.claude.com'],
  gemini: ['aistudio.google.com'],
  kimi: ['platform.kimi.com', 'www.kimi.com'],
  deepseek: ['api-docs.deepseek.com'],
  qwen: ['help.aliyun.com'],
  zhipu: ['docs.bigmodel.cn'],
  minimax: ['platform.minimax.cn', 'platform.minimax.io'],
  ollama: ['docs.ollama.com'],
  magpie: ['github.com'],
}
function source(provider: ProviderGuidance['provider'], value: unknown): value is string {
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
      officialHosts[provider].includes(url.hostname) &&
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
    !source(value.provider, value.sourceUrl) ||
    (value.relatedSourceUrl !== undefined && !source(value.provider, value.relatedSourceUrl)) ||
    !checkedDate(value.checkedAt) ||
    typeof value.note !== 'string' ||
    !value.note.trim() ||
    value.note.length > 1200
  )
    return undefined
  return value as ProviderGuidance
}

// A returned provider is not inferred by the renderer. Reject a known provider
// attached to a different inspected origin, while keeping the local kernel authoritative.
const providerOrigins: Record<ProviderGuidance['provider'], readonly string[]> = {
  openai: ['https://api.openai.com'],
  anthropic: ['https://api.anthropic.com'],
  gemini: ['https://generativelanguage.googleapis.com'],
  kimi: ['https://api.moonshot.cn', 'https://api.kimi.com', 'https://api.kimi.ai'],
  deepseek: ['https://api.deepseek.com'],
  qwen: [
    'https://dashscope.aliyuncs.com',
    'https://token-plan.cn-beijing.maas.aliyuncs.com',
    'https://coding.dashscope.aliyuncs.com',
  ],
  zhipu: ['https://open.bigmodel.cn'],
  minimax: ['https://api.minimax.cn', 'https://api.minimax.io', 'https://api-us.minimax.io'],
  ollama: ['http://127.0.0.1:11434'],
  magpie: ['http://127.0.0.1:3425'],
}
export function guidanceMatchesInspection(inspection: Inspection, guidance: ProviderGuidance): boolean {
  try {
    return providerOrigins[guidance.provider].includes(new URL(inspection.baseUrl).origin)
  } catch {
    return false
  }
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
    const trimmed = raw.trim()
    if (
      trimmed.length > 480 ||
      !/^[\x21-\x7e]+$/.test(trimmed) ||
      /[?#@\\%]/.test(trimmed) ||
      trimmed.split('/').some((part) => part === '.' || part === '..') ||
      !/^https?:\/\/[^/]/.test(trimmed)
    )
      return false
    const rest = trimmed.slice(trimmed.indexOf('://') + 3)
    const typedHost = rest.split('/')[0].toLowerCase()
    const requested = new URL(trimmed)
    const result = new URL(value.baseUrl)
    const typedLocal = ['localhost', '127.0.0.1', '[::1]'].includes(requested.hostname)
    if (
      rest.includes('//') ||
      typedHost.endsWith(':') ||
      requested.username ||
      requested.password ||
      requested.port === '0' ||
      requested.search ||
      requested.hash ||
      requested.hostname.endsWith('.') ||
      requested.hostname.startsWith('.') ||
      requested.hostname.includes('..') ||
      (!typedLocal && requested.protocol !== 'https:') ||
      (typedLocal &&
        typedHost !== requested.hostname &&
        typedHost !==
          requested.hostname + ':' + (requested.port || (requested.protocol === 'https:' ? '443' : '80'))) ||
      result.username ||
      result.password ||
      result.search ||
      result.hash
    )
      return false
    if (requested.hostname === 'localhost') requested.hostname = '127.0.0.1'
    if (requested.origin !== result.origin || result.hostname !== value.host || value.local !== typedLocal)
      return false
    // Match the kernel's receipt normalization, including its last /models/ split:
    // Gemini model resource names may contain more than one path segment.
    let path = requested.pathname.replace(/\/+$/, '')
    let inferred: Protocol | undefined
    const suffix = (
      [
        ['/chat/completions', 'chat'],
        ['/responses', 'responses'],
        ['/messages', 'anthropic'],
      ] as const
    ).find(([part]) => path.endsWith(part))
    if (suffix) {
      inferred = suffix[1]
      path = path.slice(0, -suffix[0].length)
    } else {
      const models = path.lastIndexOf('/models/')
      if (
        models !== -1 &&
        /:(?:generateContent|streamGenerateContent)$/.test(path.slice(models + '/models/'.length))
      ) {
        inferred = 'gemini'
        path = path.slice(0, models)
      } else if (path.endsWith('/models')) path = path.slice(0, -'/models'.length)
    }
    if (
      !/^[a-zA-Z0-9/._~-]*$/.test(path) ||
      path.includes('//') ||
      path.split('/').some((part) => part.startsWith('sk-') || part.startsWith('AIza') || part.length > 100)
    )
      return false
    const host = requested.hostname
    const deepseekDefault = host === 'api.deepseek.com' && requested.protocol === 'https:' && !requested.port
    const expected =
      protocol !== 'auto'
        ? protocol
        : (inferred ??
          (host === 'api.anthropic.com'
            ? 'anthropic'
            : host === 'generativelanguage.googleapis.com'
              ? 'gemini'
              : host === 'api.openai.com'
                ? 'responses'
                : (deepseekDefault ||
                      ['api.minimax.cn', 'api.minimax.io', 'api-us.minimax.io'].includes(host)) &&
                    path === '/anthropic/v1' &&
                    !requested.port
                  ? 'anthropic'
                  : path.endsWith('/v1beta')
                    ? 'gemini'
                    : path.endsWith('/anthropic')
                      ? 'anthropic'
                      : 'chat'))
    if (value.protocol !== expected || (inferred && inferred !== expected)) return false
    if (!path && !(deepseekDefault && (expected === 'chat' || expected === 'responses')))
      path = expected === 'gemini' ? '/v1beta' : '/v1'
    else if (expected === 'anthropic' && path.endsWith('/anthropic')) path += '/v1'
    const base = result.origin + path
    return base.length <= 480 && result.pathname === (path || '/') && value.baseUrl === base
  } catch {
    return false
  }
}
