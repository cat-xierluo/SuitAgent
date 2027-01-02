import { t } from '../../i18n/index.ts'
import type { FieldType } from './types'

export type UiError = { key: string; values?: Record<string, string | number>; prefix?: string }
export class SheetError extends Error {
  readonly issue: UiError
  constructor(key: string, values?: Record<string, string | number>) {
    super(t(key, values))
    this.issue = { key, values }
  }
}

export const MAX_BYTES = 2 * 1024 * 1024
export const MAX_ROWS = 3000
export const MAX_COLUMNS = 100
export type Table = { headers: string[]; rows: string[][]; lines: number[] }
export type Delimiter = ',' | '\t'
export type DelimiterChoice = Delimiter | 'auto'
export type DelimiterSelection = DelimiterChoice | 'file'

export function delimiterForFile(name: string): DelimiterChoice {
  return /\.csv$/i.test(name) ? ',' : /\.tsv$/i.test(name) ? '\t' : 'auto'
}

/** CSV/TSV: quoted delimiters, doubled quotes and quoted line breaks are preserved. */
export function parseSheet(input: string, delimiter: Delimiter): Table {
  if (new TextEncoder().encode(input).length > MAX_BYTES)
    throw new SheetError('内容超过 2 MB，请拆分后导入。')
  const text = input.replace(/^\uFEFF/, '')
  const records: string[][] = []
  const lines: number[] = []
  let row: string[] = [],
    cell = '',
    quoted = false,
    afterQuote = false,
    line = 1,
    start = 1
  const pushCell = () => {
    row.push(cell)
    if (row.length > MAX_COLUMNS)
      throw new SheetError('第 {line} 行超过 {max} 列。', { line: start, max: MAX_COLUMNS })
    cell = ''
    afterQuote = false
  }
  const pushRow = () => {
    pushCell()
    // Empty physical lines are ignored; delimiters in a line remain meaningful.
    if (row.some((value) => value !== '') || row.length > 1) {
      records.push(row)
      lines.push(start)
      if (records.length > MAX_ROWS + 1) throw new SheetError('最多导入 {max} 行数据。', { max: MAX_ROWS })
    }
    row = []
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          quoted = false
          afterQuote = true
        }
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') i++
        cell += '\n'
        line++
      } else cell += ch
    } else if (ch === delimiter) pushCell()
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      pushRow()
      line++
      start = line
    } else if (ch === '"') {
      if (cell !== '' || afterQuote) throw new SheetError('第 {line} 行引号位置不正确。', { line: line })
      quoted = true
    } else {
      if (afterQuote) throw new SheetError('第 {line} 行引号后有多余内容。', { line: line })
      cell += ch
    }
  }
  if (quoted) throw new SheetError('第 {line} 行的引号未闭合。', { line: start })
  if (row.length || cell !== '' || afterQuote) pushRow()
  if (records.length < 2) throw new SheetError('请提供表头和至少一行数据。')
  const headers = records[0]
  for (let i = 1; i < records.length; i++) {
    if (records[i].length !== headers.length)
      throw new SheetError('第 {line} 行有 {columns} 列，表头有 {headers} 列，请检查分隔符或引号。', {
        line: lines[i],
        columns: records[i].length,
        headers: headers.length,
      })
  }
  return { headers, rows: records.slice(1), lines: lines.slice(1) }
}

// Use unquoted separators in the first record the parser would retain.
// Empty physical lines and empty quoted single cells are ignored by parseSheet.
function headerSeparators(input: string) {
  let start = input.startsWith('\uFEFF') ? 1 : 0
  while (start < input.length) {
    const end = start + (input.startsWith('""', start) ? 2 : 0)
    if (input[end] !== '\n' && input[end] !== '\r') break
    start = end + (input[end] === '\r' && input[end + 1] === '\n' ? 2 : 1)
  }
  let quoted = false,
    commas = false,
    tabs = false
  for (let i = start; i < input.length; i++) {
    const c = input[i]
    if (c === '"') {
      if (quoted && input[i + 1] === '"') i++
      else quoted = !quoted
    } else if (!quoted && (c === '\n' || c === '\r')) break
    else if (!quoted && c === ',') commas = true
    else if (!quoted && c === '\t') tabs = true
  }
  return { commas, tabs }
}

export function parseDelimitedSheet(
  input: string,
  choice: DelimiterSelection = 'auto',
  fileDelimiter?: Delimiter,
): Table {
  if (new TextEncoder().encode(input).length > MAX_BYTES)
    throw new SheetError('内容超过 2 MB，请拆分后导入。')
  if (choice === 'file') {
    if (!fileDelimiter)
      throw new SheetError('无法确定表格分隔符，请选择 CSV（逗号）或 TSV（制表符）后重新解析。')
    const parsed = parseSheet(input, fileDelimiter)
    if (parsed.headers.length === 1) {
      const { commas, tabs } = headerSeparators(input)
      const alternate = fileDelimiter === ',' ? '\t' : ','
      if (alternate === ',' ? commas : tabs) {
        let other: Table | undefined
        try {
          other = parseSheet(input, alternate)
        } catch (error) {
          if (!(error instanceof SheetError)) throw error
        }
        if (other && other.headers.length > 1)
          throw new SheetError(
            '文件扩展名解析为单列，但表头存在另一种有效的分隔方式。请明确选择 CSV（逗号）或 TSV（制表符）后重新解析。',
          )
      }
    }
    return parsed
  }
  if (choice !== 'auto') return parseSheet(input, choice)
  const { commas, tabs } = headerSeparators(input)
  if (!commas || !tabs) return parseSheet(input, tabs ? '\t' : ',')
  // Mixed unquoted separators can create different valid identifiers. Never
  // choose by frequency; retain the existing explicit parser and its errors.
  const candidates = ([',', '\t'] as const).flatMap((delimiter) => {
    try {
      return [parseSheet(input, delimiter)]
    } catch (error) {
      if (!(error instanceof SheetError)) throw error
      return []
    }
  })
  if (candidates.length === 1) return candidates[0]
  throw new SheetError('无法确定表格分隔符，请选择 CSV（逗号）或 TSV（制表符）后重新解析。')
}

export function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  if (y < 1 || m < 1 || m > 12 || d < 1) return false
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)
  return d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
}
export function invalidValue(type: FieldType, value: string, options: string[] = []): string | null {
  if (!value.trim()) return null
  const v = value.trim()
  if (type === 'number' && !/^-?\d+(?:\.\d+)?$/.test(v)) return t('应为十进制数字，不含千分位')
  if (type === 'money' && !/^-?\d+(?:\.\d{1,2})?$/.test(v)) return t('应为金额，最多两位小数，不含千分位')
  if (type === 'date' && !validDate(v)) return t('应为真实日期 YYYY-MM-DD')
  if (type === 'select' && !options.includes(v)) return t('不在字段选项中')
  if (type === 'node' && v !== 'done') return t('节点只能填 done 或留空')
  return null
}
export function inferType(header: string, values: string[]): FieldType {
  const items = values.map((v) => v.trim()).filter(Boolean)
  if (!items.length) return 'text'
  if (items.every(validDate)) return 'date'
  // Keep identifiers and numbers with leading zeros as text.
  if (items.some((v) => /^-?0\d/.test(v))) return 'text'
  if (/金额|费用|价款/.test(header) && items.every((v) => !invalidValue('money', v))) return 'money'
  if (items.every((v) => !invalidValue('number', v))) return 'number'
  return 'text'
}
