import test from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { client } from './support.mjs'

const book =
  '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="合成清册" sheetId="1" r:id="rId1"/></sheets></workbook>'
const rels =
  '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'
const styles = '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>'
const text = (coordinate, value) =>
  `<c r="${coordinate}" t="inlineStr"><is><t xml:space="preserve">${value}</t></is></c>`
const empty = (coordinate) => `<c r="${coordinate}" s="1"/>`
const row = (n, cells) => `<row r="${n}">${cells.join('')}</row>`
const header = [text('A1', '编号'), text('B1', '标题')]
const data = [text('A3', '0017'), text('B3', '虚构案')]
const base64 = (rows) => {
  const parts = {
    '[Content_Types].xml': '<Types/>',
    'xl/workbook.xml': book,
    'xl/_rels/workbook.xml.rels': rels,
    'xl/styles.xml': styles,
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${rows.join('')}</sheetData></worksheet>`,
  }
  return Buffer.from(
    zipSync(Object.fromEntries(Object.entries(parts).map(([name, body]) => [name, strToU8(body)]))),
  ).toString('base64')
}

test('XLSX preview ignores trailing cells that contain formatting but no values', (t) => {
  const { req } = client(t)
  const first = base64([row(1, header), row(3, [...data, empty('D3')]), row(5, [text('B5', '后续')])])
  assert.deepEqual(req('project.preview', { base64: first }), { sheets: ['合成清册'] })
  const expected = {
    sheets: ['合成清册'],
    table: {
      headers: ['编号', '标题'],
      rows: [
        ['0017', '虚构案'],
        ['', '后续'],
      ],
      lines: [3, 5],
    },
  }
  assert.deepEqual(req('project.preview', { base64: first, sheet: '合成清册' }), expected)
  const second = base64([
    row(1, [...header, empty('D1')]),
    row(3, [...data, empty('D3')]),
    row(5, [text('B5', '后续'), empty('D5')]),
  ])
  assert.deepEqual(req('project.preview', { base64: second, sheet: '合成清册' }), expected)
  assert.deepEqual(req('project.list'), [])
})

test('XLSX preview preserves real values, intentionally unnamed columns and physical row numbers', (t) => {
  const { req } = client(t)
  const explicit = base64([
    row(1, [...header, empty('C1'), empty('D1')]),
    row(3, [...data, text('C3', '保留未命名列')]),
    row(5, [text('B5', '后续')]),
  ])
  assert.deepEqual(req('project.preview', { base64: explicit, sheet: '合成清册' }).table, {
    headers: ['编号', '标题', ''],
    rows: [
      ['0017', '虚构案', '保留未命名列'],
      ['', '后续', ''],
    ],
    lines: [3, 5],
  })
  const interior = base64([
    row(1, [text('A1', '编号'), empty('B1'), text('C1', '备注'), empty('D1')]),
    row(3, [text('A3', '0007'), text('C3', ' ')]),
  ])
  assert.deepEqual(req('project.preview', { base64: interior, sheet: '合成清册' }).table, {
    headers: ['编号', '', '备注'],
    rows: [['0007', '', ' ']],
    lines: [3],
  })
  const namedEmpty = base64([
    row(1, [...header, text('C1', '可选备注'), empty('D1')]),
    row(3, [...data, empty('D3')]),
  ])
  assert.deepEqual(req('project.preview', { base64: namedEmpty, sheet: '合成清册' }).table, {
    headers: ['编号', '标题', '可选备注'],
    rows: [['0017', '虚构案', '']],
    lines: [3],
  })
  const spaced = base64([row(1, [...header, text('C1', ' '), empty('D1')]), row(3, [...data, empty('D3')])])
  assert.deepEqual(req('project.preview', { base64: spaced, sheet: '合成清册' }).table, {
    headers: ['编号', '标题', ' '],
    rows: [['0017', '虚构案', '']],
    lines: [3],
  })
  const spacedValue = base64([
    row(1, [...header, empty('C1'), empty('D1')]),
    row(3, [...data, text('C3', ' ')]),
  ])
  assert.deepEqual(req('project.preview', { base64: spacedValue, sheet: '合成清册' }).table, {
    headers: ['编号', '标题', ''],
    rows: [['0017', '虚构案', ' ']],
    lines: [3],
  })
  const tooWide = base64([row(1, header), row(3, [...data, text('C3', '非空越界')])])
  assert.match(
    req('project.preview', { base64: tooWide, sheet: '合成清册' }, undefined, true),
    /第 3 行超过表头列数/,
  )
  assert.deepEqual(req('project.list'), [])
})
