import type { Execute, FileRef } from '../../types'

export type ReadFile = {
  path: string
  name: string
  extension: string
  size: number
  version: string
  kind: 'pdf' | 'image' | 'text' | 'docx' | 'unsupported'
  text: string | null
  base64: string | null
}

export async function readPreview(execute: Execute, matterId: string, ref: FileRef) {
  const file = await execute<ReadFile>('file.read', { id: matterId, path: ref.path })
  const current = { path: ref.path, version: file.version }
  if (!ref.version && (ref.page || ref.quote || ref.paragraph || ref.highlight))
    return { state: 'unverified', current } as const
  if (ref.version && ref.version !== file.version) return { state: 'changed', current } as const

  return { state: 'ready', file } as const
}

export function hasSourceDigest(ref: Pick<FileRef, 'version'>) {
  return /^sha256:[0-9a-f]{64}$/.test(ref.version || '')
}

type SourceScan = {
  items: { path: string; isDir: boolean; version: string | null; state: string }[]
  skipped: number
  truncated: boolean
}

export async function checkMovedSource(execute: Execute, matterId: string, ref: FileRef) {
  if (!hasSourceDigest(ref)) return { state: 'no-digest' } as const
  const scan = await execute<SourceScan>('library.scan', { id: matterId })
  if (scan.skipped || scan.truncated || scan.items.some((item) => item.state === 'unverified'))
    return { state: 'incomplete' } as const
  const matches = scan.items.filter((item) => !item.isDir && item.version === ref.version)
  if (!matches.length) return { state: 'missing' } as const
  if (matches.length > 1) return { state: 'multiple' } as const
  if (matches[0].path === ref.path) return { state: 'at-original-path' } as const
  return { state: 'found', ref: { ...ref, path: matches[0].path } } as const
}

export async function findMovedSource(execute: Execute, matterId: string, ref: FileRef) {
  const result = await checkMovedSource(execute, matterId, ref)
  if (result.state === 'found') return result.ref
}
