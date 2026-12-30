export type Protocol = 'chat' | 'responses' | 'anthropic' | 'gemini'
export type KeyMode = 'none' | 'session' | 'system'
export type ModelLifecycle = 'active' | 'deprecated' | 'retired' | 'unknown'
export interface ModelCapabilities {
  contextWindow?: number
  supportsImageInput?: boolean
  supportsVideoInput?: boolean
  supportsReasoning?: boolean
  inputTokenLimit?: number
  outputTokenLimit?: number
  supportsThinking?: boolean
  generationMethods?: string[]
  maxOutputTokensParameter?: number
  supportsPdfInput?: boolean
  supportsStructuredOutputs?: boolean
}
export interface Preset {
  id: string
  name: string
  baseUrl: string
  protocol: Protocol
  hint: string
}
export interface Detected {
  id: string
  label: string
  path: string
  canRun: boolean
  detail: string
}
export interface RuntimeIdentity {
  profileId: string
  revision: number
  state: 'matched' | 'missing' | 'changed' | 'unavailable' | 'unknown'
}
export interface Profile {
  id: string
  revision: number
  kind: 'api' | 'harness'
  name: string
  preset: string
  baseUrl: string
  protocol: Protocol | 'harness'
  keyMode: KeyMode
  hasKey: boolean
  keyState: 'none' | 'systemReference' | 'session' | 'missing'
  model: string
  models: string[]
  modelLifecycle?: Record<string, ModelLifecycle>
  modelShutdownDates?: Record<string, string | null>
  modelCapabilities?: Record<string, ModelCapabilities>
  modelsReadAt?: string
  status: 'saved' | 'listed' | 'verified'
  verifiedAt?: string | null
  harnessId?: string
  path?: string
  detail?: string
  servedModel?: string | null
}
export function ready(p?: Profile) {
  return !!p && (p.kind === 'harness' || (!!p.model && (p.keyMode === 'none' || p.hasKey)))
}
export function usable(p?: Profile, model = p?.model || '') {
  return !!p && (p.kind === 'harness' || (!!model.trim() && (p.keyMode === 'none' || p.hasKey)))
}
export function selectable(p: Profile) {
  return usable(p, p.model || p.models[0] || '')
}
export type ProfileRead = 'loading' | 'ready' | 'failed'

export interface ConnectionOptions {
  profiles: Profile[]
  profileRead?: ProfileRead
  onConnections: () => void
  reloadProfiles: () => Promise<void>
  requestState: (sending: boolean) => void
}
export interface Connections {
  profiles: Profile[]
  presets: Preset[]
  secureSupported: boolean
}

export interface Route {
  roleId: 'manager' | 'research' | 'writer'
  profileId: string
  profileRevision: number
  name: string
  protocol: string
  model: string
  state: 'ready' | 'changed' | 'removed' | 'unavailable'
}
export interface Routes {
  revision: number
  routes: Route[]
}
