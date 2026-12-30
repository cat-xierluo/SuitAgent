import test from 'node:test'
import assert from 'node:assert/strict'
import {
  delimiterForFile,
  parseDelimitedSheet,
  SheetError,
} from '../desktop/src/features/projects/sheet-parser.ts'

const rows = '编号\t事项,说明\nA01\t已收件,待核\nA02\t已归档,待确认'

test('明确 TSV 文件保持逗号、编号及标题，CSV 同样尊重明确扩展', () => {
  assert.equal(delimiterForFile('demo.TSV'), '\t')
  assert.equal(delimiterForFile('demo.CSV'), ',')
  assert.equal(delimiterForFile('demo.txt'), 'auto')
  assert.deepEqual(parseDelimitedSheet(rows, delimiterForFile('demo.tsv')), {
    headers: ['编号', '事项,说明'],
    rows: [
      ['A01', '已收件,待核'],
      ['A02', '已归档,待确认'],
    ],
    lines: [2, 3],
  })
  const csv = 'code,"title, details"\r\nA01,"Read\tfile, then review"\r\nA02,"She said ""yes"""'
  const expected = {
    headers: ['code', 'title, details'],
    rows: [
      ['A01', 'Read\tfile, then review'],
      ['A02', 'She said "yes"'],
    ],
    lines: [2, 3],
  }
  assert.deepEqual(parseDelimitedSheet(csv, delimiterForFile('demo.csv')), expected)
  assert.deepEqual(parseDelimitedSheet(csv), expected)
})

test('粘贴内容两种解释均合法时不猜测编号，显式选择才继续', () => {
  assert.throws(
    () => parseDelimitedSheet(rows),
    (e) => e instanceof SheetError && /分隔符/.test(e.issue.key),
  )
  assert.deepEqual(parseDelimitedSheet(rows, '\t').rows[0], ['A01', '已收件,待核'])
  assert.deepEqual(parseDelimitedSheet(rows, ',').rows[0], ['A01\t已收件', '待核'])
})

test('自动识别跳过空行及 BOM，保留实际行号、单列和带引号的换行', () => {
  const tab = '\uFEFF\r\n""\r\n编号\t标题\r\nA01\t"记录一,记录二"'
  assert.deepEqual(parseDelimitedSheet(tab), {
    headers: ['编号', '标题'],
    rows: [['A01', '记录一,记录二']],
    lines: [4],
  })
  assert.deepEqual(parseDelimitedSheet('\n编号\nA01\nA02'), {
    headers: ['编号'],
    rows: [['A01'], ['A02']],
    lines: [3, 4],
  })
  assert.deepEqual(parseDelimitedSheet('编号,标题\nA01,"第一行\n第二行"').rows, [['A01', '第一行\n第二行']])
  assert.throws(() => parseDelimitedSheet('编号,标题\nA01'), SheetError)
})

test('两种分隔符都见于表头时只接受结构唯一的合法解释', () => {
  const data = '编号\t事项,说明\nA01\t已收件\nA02\t待确认'
  assert.deepEqual(parseDelimitedSheet(data).rows, [
    ['A01', '已收件'],
    ['A02', '待确认'],
  ])
})

test('导入与换版预览共享表格解析且编号可按原值精确配对', () => {
  const input = '编号\t标题\t备注,说明,分段\nA01\t虚构标题\t已收件,待核,登记\nA02\t另一标题\t已读,待补,核对'
  assert.throws(() => parseDelimitedSheet(input), SheetError)
  const parsed = parseDelimitedSheet(input, '\t')
  const code = parsed.headers.indexOf('编号')
  const title = parsed.headers.indexOf('标题')
  const prior = new Map([
    ['A01', '旧标题'],
    ['A02', '另一标题'],
  ])
  assert.deepEqual(
    parsed.rows.map((row) => [row[code], row[title], prior.get(row[code])]),
    [
      ['A01', '虚构标题', '旧标题'],
      ['A02', '另一标题', '另一标题'],
    ],
  )
})
