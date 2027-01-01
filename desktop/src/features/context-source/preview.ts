export const contextFileLimit = 512 * 1024
export const contextExcerptLimit = 2000

export type ContextErrorCode = 'type' | 'size' | 'encoding' | 'content' | 'read'
export class ContextPreviewError extends Error {
  readonly code: ContextErrorCode
  constructor(code: ContextErrorCode) {
    super(code)
    this.code = code
  }
}

export type ContextFile = Pick<File, 'name' | 'size' | 'type' | 'arrayBuffer'>
export type ContextPreview = { name: string; size: number; text: string }

export async function readContextFile(file: ContextFile): Promise<ContextPreview> {
  if (
    !/\.(?:txt|md|markdown)$/i.test(file.name) ||
    !['', 'text/plain', 'text/markdown', 'text/x-markdown', 'application/octet-stream'].includes(
      file.type.toLowerCase(),
    )
  ) {
    throw new ContextPreviewError('type')
  }
  if (!Number.isSafeInteger(file.size) || file.size > contextFileLimit || file.size < 1) {
    throw new ContextPreviewError('size')
  }
  let bytes: ArrayBuffer
  try {
    bytes = await file.arrayBuffer()
  } catch {
    throw new ContextPreviewError('read')
  }
  if (bytes.byteLength !== file.size || bytes.byteLength > contextFileLimit)
    throw new ContextPreviewError('read')
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new ContextPreviewError('encoding')
  }
  // Keep the text literal, never interpreting markup, attachments or links.
  // Normalize line endings to the textarea's displayed UTF-16 representation.
  text = text.replace(/\r\n?/g, '\n')
  if (!text.trim() || /[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f-\u009f]/u.test(text))
    throw new ContextPreviewError('content')
  return { name: file.name, size: file.size, text }
}

export function contextExcerpt(text: string, from: number, to: number): string | undefined {
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < 0 ||
    to > text.length ||
    to <= from ||
    to - from > contextExcerptLimit
  )
    return
  // Do not put a partial surrogate pair on the clipboard.
  if (
    /^[\uDC00-\uDFFF]/u.test(text.slice(from, from + 1)) ||
    /[\uD800-\uDBFF]$/u.test(text.slice(to - 1, to))
  )
    return
  const selection = text.slice(from, to)
  if (selection.trim()) return selection
}
