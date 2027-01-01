import test from 'node:test'
import assert from 'node:assert/strict'
import { proposeIntake } from '../desktop/src/features/pet/intake.ts'

const proposal = (names, rejected = []) =>
  proposeIntake({
    items: names.map((name) => ({ name, source: '/ignored/合同/开庭通知.pdf', version: 'synthetic' })),
    rejected,
  })

test('tentative intake identifies only filename clues in the preview, across three languages', () => {
  for (const [name, route] of [
    ['合同草稿.docx', 'contract-review'],
    ['Draft_Contract.DOCX', 'contract-review'],
    ['契約書案.pdf', 'contract-review'],
    ['开庭通知.pdf', 'hearing-candidate'],
    ['hearing-notice.pdf', 'hearing-candidate'],
    ['口頭弁論期日通知.png', 'hearing-candidate'],
    ['送达回证.pdf', 'deadline-check'],
    ['proof_of_service.pdf', 'deadline-check'],
    ['送達証明.pdf', 'deadline-check'],
    ['聊天记录.pdf', 'evidence-review'],
    ['Transfer Screenshot.PNG', 'evidence-review'],
    ['振込記録.jpg', 'evidence-review'],
    ['答辩状初稿.docx', 'document-draft'],
    ['draft complaint.docx', 'document-draft'],
    ['答弁書下書き.docx', 'document-draft'],
    ['批量案件清册.xlsx', 'batch-review'],
    ['case-roster.csv', 'batch-review'],
    ['案件一覧.xlsx', 'batch-review'],
  ]) {
    const result = proposal([name])
    assert.deepEqual(result, {
      status: 'needs-confirmation',
      suggestions: [
        { route, reason: 'filename-hint', itemIndexes: [0] },
        { route: 'archive-only', reason: 'user-option', itemIndexes: [0] },
      ],
      rejectedCount: 0,
    })
  }
})

test('extension, parent path, and generic labels alone cannot establish a material kind', () => {
  const result = proposal([
    '未命名.pdf',
    'draft.docx',
    'IMG_0001.jpg',
    '账册.xlsx',
    '合同.exe',
    '开庭通知.csv',
  ])
  assert.deepEqual(result.suggestions, [
    { route: 'identify-material', reason: 'no-supported-hint', itemIndexes: [0, 1, 2, 3, 5] },
    { route: 'identify-material', reason: 'unsupported-type', itemIndexes: [4] },
    { route: 'archive-only', reason: 'user-option', itemIndexes: [0, 1, 2, 3, 5] },
  ])
})

test('mixed and conflicting clues stay separate, even for duplicate names', () => {
  const result = proposal(
    ['合同证据.pdf', '开庭通知.pdf', '未命名.pdf', '开庭通知.pdf'],
    [{ name: '合同.pdf' }],
  )
  assert.equal(result.status, 'needs-confirmation')
  assert.equal(result.rejectedCount, 1)
  assert.deepEqual(result.suggestions, [
    { route: 'contract-review', reason: 'filename-hint', itemIndexes: [0] },
    { route: 'evidence-review', reason: 'filename-hint', itemIndexes: [0] },
    { route: 'hearing-candidate', reason: 'filename-hint', itemIndexes: [1, 3] },
    { route: 'identify-material', reason: 'no-supported-hint', itemIndexes: [2] },
    { route: 'archive-only', reason: 'user-option', itemIndexes: [0, 1, 2, 3] },
  ])
})

test('invalid basename records do not infer a material type', () => {
  const result = proposal([
    '../合同.pdf',
    'C:\\合同.pdf',
    '.合同.pdf',
    '合同.pdf\n',
    '合同' + 'a'.repeat(256) + '.pdf',
  ])
  assert.deepEqual(result.suggestions, [
    {
      route: 'identify-material',
      reason: 'invalid-name',
      itemIndexes: [0, 1, 2, 3, 4],
    },
  ])
})

test('archive-only is offered for accepted, ambiguous previews but never invalid or unsupported items', () => {
  assert.deepEqual(proposal(['材料.pptx', '合同.exe', '../合同.pdf']).suggestions, [
    { route: 'identify-material', reason: 'no-supported-hint', itemIndexes: [0] },
    { route: 'identify-material', reason: 'unsupported-type', itemIndexes: [1] },
    { route: 'identify-material', reason: 'invalid-name', itemIndexes: [2] },
    { route: 'archive-only', reason: 'user-option', itemIndexes: [0] },
  ])
})

test('empty, rejected-only, and oversized preview handling never implies success', () => {
  assert.deepEqual(proposal([]), { status: 'empty', suggestions: [] })
  assert.deepEqual(proposal([], [{ name: '合同.pdf' }]), {
    status: 'needs-confirmation',
    suggestions: [],
    rejectedCount: 1,
  })
  assert.deepEqual(proposal(Array(100).fill('合同.pdf'), [{}]), { status: 'invalid-batch', suggestions: [] })
  assert.equal(proposal(Array(100).fill('合同.pdf')).suggestions[0].itemIndexes.length, 100)
})

test('input is not mutated; outputs contain no names, paths, versions, dates or target identities', () => {
  const preview = Object.freeze({
    items: Object.freeze([
      Object.freeze({
        name: '2027-01-01送达回证.pdf',
        source: '/fictional/matter-a',
        size: 1,
        version: 'old',
      }),
    ]),
    rejected: Object.freeze([]),
  })
  const result = proposeIntake(preview)
  assert.deepEqual(result, proposeIntake(preview))
  assert.deepEqual(Object.keys(result), ['status', 'suggestions', 'rejectedCount'])
  assert.ok(!JSON.stringify(result).includes('2027'))
  assert.ok(!JSON.stringify(result).includes('fictional'))
  assert.ok(!JSON.stringify(result).includes('old'))
})
