export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export type Payload = { [key: string]: Json }
export interface Options {
  executable?: string
  home?: string
  demo?: boolean
  delegated?: boolean
}
export interface Operation {
  summary: string
  effect: 'read' | 'write' | 'request' | 'export'
  required: string[]
  optional: string[]
  result: string
  notes?: string
}
export class SuitAgentError extends Error {
  code: number | null
  reason: string | null
}
export class SuitAgent {
  constructor(options?: Options)
  schema(): Record<string, Operation>
  schema(op: string): Operation
  call(op: string, payload?: Payload): Promise<Json>
  capabilities(): Promise<Json>
  matters(): Promise<Json>
  matter(id: string): Promise<Json>
  connections(): Promise<Json>
  models(payload: Payload): Promise<Json>
  previewConnection(payload: Payload): Promise<Json>
  generateConnection(payload: Payload): Promise<Json>
}
