import test from 'node:test'
import assert from 'node:assert/strict'
import {
  delimiterForFile,
  parseDelimitedSheet,
  parseSheet,
  SheetError,
  MAX_BYTES,
  MAX_ROWS,
  MAX_COLUMNS,
} from '../desktop/src/features/projects/sheet-parser.ts'

const mixed =
  '编号\t标题\t备注,说明,分段\n0017\tFictional updated\tread,review,record\n0018\tFictional new\tread,verify,save'

test('mixed unquoted separators cannot silently change an identifier when both interpretations are valid', () => {
  assert.throws(
    () => parseDelimitedSheet(mixed),
    (error) => error instanceof SheetError && error.issue.key.startsWith('无法确定表格分隔符'),
  )
  assert.deepEqual(parseDelimitedSheet(mixed, '\t'), {
    headers: ['编号', '标题', '备注,说明,分段'],
    rows: [
      ['0017', 'Fictional updated', 'read,review,record'],
      ['0018', 'Fictional new', 'read,verify,save'],
    ],
    lines: [2, 3],
  })
  assert.deepEqual(parseDelimitedSheet(mixed, ','), parseSheet(mixed, ','))
  assert.equal(parseDelimitedSheet(mixed, ',').rows[0][0], '0017\tFictional updated\tread')
})

test('file extensions are explicit defaults; plain text remains automatic', () => {
  assert.equal(delimiterForFile('fictional.TSV'), '\t')
  assert.equal(delimiterForFile('fictional.CSV'), ',')
  assert.equal(delimiterForFile('fictional.TXT'), 'auto')
  assert.equal(delimiterForFile('fictional.csv.txt'), 'auto')
  const data = '编号,标题,备注\t说明\n0017,Fictional,read\tverify'
  assert.deepEqual(parseDelimitedSheet(data, delimiterForFile('fictional.CSV')).rows, [
    ['0017', 'Fictional', 'read\tverify'],
  ])
  assert.deepEqual(parseDelimitedSheet(mixed, delimiterForFile('fictional.TSV')).rows[0], [
    '0017',
    'Fictional updated',
    'read,review,record',
  ])
})

test('unambiguous quoted content, BOM, empty rows, actual physical lines and leading zeros remain exact', () => {
  const rows =
    '\uFEFF\r\n""\r\n编号\t标题\r\n0017\t"Record, note\r\nSecond line"\r\n0018\t"He said ""hello"""'
  const expected = {
    headers: ['编号', '标题'],
    rows: [
      ['0017', 'Record, note\nSecond line'],
      ['0018', 'He said "hello"'],
    ],
    lines: [4, 6],
  }
  assert.deepEqual(parseDelimitedSheet(rows), expected)
  assert.deepEqual(parseDelimitedSheet(rows, '\t'), parseSheet(rows, '\t'))
  const csv = 'code,"title, detail"\n0017,"tab\tinside, quote ""yes"""'
  assert.deepEqual(parseDelimitedSheet(csv), parseSheet(csv, ','))
  assert.deepEqual(parseDelimitedSheet('\ncode\n0017\n0018'), {
    headers: ['code'],
    rows: [['0017'], ['0018']],
    lines: [3, 4],
  })
})

test('only one structurally valid mixed interpretation may be selected; invalid data and limits remain rejected', () => {
  const one = '编号\t事项,说明\nA01\t已收件\nA02\t待确认'
  assert.deepEqual(parseDelimitedSheet(one), parseSheet(one, '\t'))
  for (const bad of [
    '编号,标题\n0017',
    '编号,标题\n0017,"unclosed',
    '编号,标题\n0017,"text"extra',
    'x'.repeat(MAX_BYTES + 1),
  ]) {
    assert.throws(() => parseDelimitedSheet(bad), SheetError)
    assert.throws(() => parseDelimitedSheet(bad, ','), SheetError)
  }
})

// Blank records can be large while the actual table remains small.
test('bounded input with a long empty physical prefix uses linear scanning and preserves the line number', () => {
  const count = 262144
  const rows = parseDelimitedSheet('\n'.repeat(count) + 'code\tname\n0017\tFictional')
  assert.deepEqual(rows, { headers: ['code', 'name'], rows: [['0017', 'Fictional']], lines: [count + 2] })
})

test('existing explicit and automatic row/column limits remain unchanged', () => {
  const large = 'code,name\n' + Array.from({ length: MAX_ROWS + 1 }, (_, i) => `${i},Fictional`).join('\n')
  const wide =
    Array.from({ length: MAX_COLUMNS + 1 }, (_, i) => `Col${i}`).join(',') +
    '\n' +
    Array(MAX_COLUMNS + 1)
      .fill('Fictional')
      .join(',')
  for (const value of [large, wide]) {
    assert.throws(() => parseDelimitedSheet(value), SheetError)
    assert.throws(() => parseDelimitedSheet(value, ','), SheetError)
  }
})

test('file-derived one-column mismatch requires explicit selection in both directions, but manual literal and genuine code-only remain', () => {
  for (const [content, wrong, correct] of [
    ['code\tname\n0017\tFictional', ',', '\t'],
    ['code,name\n0017,Fictional', '\t', ','],
  ]) {
    assert.throws(
      () => parseDelimitedSheet(content, 'file', wrong),
      (err) => err instanceof SheetError && err.issue.key.startsWith('文件扩展名解析为单列'),
    )
    assert.deepEqual(parseDelimitedSheet(content, wrong, wrong), parseSheet(content, wrong))
    assert.equal(parseDelimitedSheet(content, wrong).headers.length, 1)
    assert.deepEqual(parseDelimitedSheet(content, correct, wrong).rows, [['0017', 'Fictional']])
    assert.deepEqual(parseDelimitedSheet(content, 'file', correct), parseSheet(content, correct))
    assert.deepEqual(parseDelimitedSheet('code\n0017', 'file', wrong).rows, [['0017']])
  }
  assert.deepEqual(parseDelimitedSheet('"code\tname"\n"0017\tFictional"', 'file', ',').rows, [
    ['0017\tFictional'],
  ])
  assert.deepEqual(parseDelimitedSheet(mixed, 'file', '\t'), parseSheet(mixed, '\t'))
})
