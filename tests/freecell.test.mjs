import test from 'node:test'
import assert from 'node:assert/strict'
import {
  deal,
  exposed,
  legal,
  moveFreeCellCursor,
  positionSlot,
  suits,
  transfer,
} from '../desktop/src/features/appearance/freecell-rules.ts'
const column = (index) => ({ kind: 'tableau', index })
const cell = (index) => ({ kind: 'cell', index })
const foundation = (index) => ({ kind: 'foundation', index })
const card = (suit, rank) => ({ suit, rank })
const make = (tableau, cells = [null, null, null, null], foundations = [0, 0, 0, 0]) => ({
  tableau: [...tableau, ...Array.from({ length: 8 - tableau.length }, () => [])],
  cells,
  foundations,
})
test('FreeCell deals every card once, with deterministic replay and 8 columns', () => {
  for (let i = 0; i < 100; i++) {
    const board = deal(i)
    assert.deepEqual(board, deal(i))
    assert.deepEqual(
      board.tableau.map((c) => c.length),
      [7, 7, 7, 7, 6, 6, 6, 6],
    )
    assert.equal(new Set(board.tableau.flat().map((c) => c.suit + c.rank)).size, 52)
    assert.deepEqual(board.cells, [null, null, null, null])
    assert.deepEqual(board.foundations, [0, 0, 0, 0])
  }
  assert.notDeepEqual(deal(0), deal(1))
})
test('only exposed cards may move, tableau alternates colors and descends one rank', () => {
  const b = make([[card('S', 8), card('H', 5)], [card('C', 6)], [card('D', 6)], [card('S', 7)]])
  assert.deepEqual(exposed(b, column(0)), card('H', 5))
  assert.equal(legal(b, column(0), column(1)), true)
  for (const i of [0, 2, 3, -1, 8, 1.5]) assert.equal(transfer(b, column(0), column(i)), b)
  assert.equal(transfer(b, column(4), column(1)), b)
  const moved = transfer(b, column(0), column(1))
  assert.deepEqual(moved.tableau[0], [card('S', 8)])
  assert.deepEqual(moved.tableau[1], [card('C', 6), card('H', 5)])
  assert.equal(b.tableau[0].length, 2)
})
test('empty cells hold one card, empty columns accept any exposed card, undo snapshot stays immutable', () => {
  const b = make([[card('S', 2)]], [card('C', 1), null, null, null])
  assert.equal(transfer(b, column(0), cell(0)), b)
  const moved = transfer(b, column(0), cell(1))
  assert.deepEqual(moved.cells[1], card('S', 2))
  assert.deepEqual(transfer(moved, cell(1), column(0)), b)
  assert.deepEqual(b.cells[1], null)
})
test('foundations require matching suit and rank succession, no direct retrieval or same-slot transfer', () => {
  let b = make([[card('S', 2), card('S', 1)], [card('D', 2)]])
  assert.equal(transfer(b, column(0), foundation(1)), b)
  assert.equal(transfer(b, column(1), foundation(3)), b)
  b = transfer(b, column(0), foundation(0))
  assert.equal(b.foundations[0], 1)
  assert.equal(transfer(b, foundation(0), cell(0)), b)
  b = transfer(b, column(0), foundation(0))
  assert.equal(b.foundations[0], 2)
})
test('a complete sequential fixture can finish with 52 legal foundation moves', () => {
  let b = make(suits.map((suit) => Array.from({ length: 13 }, (_, i) => card(suit, 13 - i))))
  for (let i = 0; i < 4; i++)
    for (let n = 1; n <= 13; n++) {
      assert.equal(legal(b, column(i), foundation(i)), true)
      b = transfer(b, column(i), foundation(i))
      assert.equal(b.foundations[i], n)
    }
  assert.equal(
    b.foundations.reduce((a, c) => a + c, 0),
    52,
  )
  assert.equal(b.tableau.flat().length, 0)
})

test('keyboard navigation maps all 16 card positions, row edges and whole-board endpoints', () => {
  assert.deepEqual(
    Array.from({ length: 4 }, (_, i) => positionSlot(cell(i))),
    [0, 1, 2, 3],
  )
  assert.deepEqual(
    Array.from({ length: 4 }, (_, i) => positionSlot(foundation(i))),
    [4, 5, 6, 7],
  )
  assert.deepEqual(
    Array.from({ length: 8 }, (_, i) => positionSlot(column(i))),
    [8, 9, 10, 11, 12, 13, 14, 15],
  )
  for (let i = 0; i < 16; i++) {
    const start = i < 8 ? 0 : 8,
      end = start + 7
    assert.equal(moveFreeCellCursor(i, 'ArrowLeft'), Math.max(start, i - 1))
    assert.equal(moveFreeCellCursor(i, 'ArrowRight'), Math.min(end, i + 1))
    assert.equal(moveFreeCellCursor(i, 'ArrowUp'), i % 8)
    assert.equal(moveFreeCellCursor(i, 'ArrowDown'), (i % 8) + 8)
    assert.equal(moveFreeCellCursor(i, 'Home'), start)
    assert.equal(moveFreeCellCursor(i, 'End'), end)
    assert.equal(moveFreeCellCursor(i, 'Home', true), 0)
    assert.equal(moveFreeCellCursor(i, 'End', true), 15)
  }
})
