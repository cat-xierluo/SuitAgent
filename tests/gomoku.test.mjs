import assert from 'node:assert/strict'
import test from 'node:test'
import {
  boardArea,
  boardSize,
  canPlace,
  drawn,
  moveCursor,
  newBoard,
  place,
} from '../desktop/src/features/appearance/gomoku-rules.ts'

function game(black, white) {
  let board = newBoard()
  for (let i = 0; i < Math.max(black.length, white.length); i++) {
    if (i < black.length) {
      assert.equal(board.next, 'black')
      const next = place(board, black[i])
      assert.notEqual(next, board)
      board = next
    }
    if (i < white.length) {
      assert.equal(board.next, 'white')
      const next = place(board, white[i])
      assert.notEqual(next, board)
      board = next
    }
  }
  return board
}

test('15×15 board alternates colors, rejects occupied and invalid cells, and never mutates earlier boards', () => {
  const first = newBoard()
  assert.equal(boardSize, 15)
  assert.equal(boardArea, 225)
  assert.equal(first.cells.length, 225)
  assert.ok(first.cells.every((x) => x === null))
  assert.equal(first.next, 'black')
  const second = place(first, 112)
  assert.equal(second.last, 112)
  assert.equal(second.cells[112], 'black')
  assert.equal(first.cells[112], null)
  assert.equal(second.next, 'white')
  const third = place(second, 113)
  assert.equal(third.next, 'black')
  assert.equal(third.moves, 2)
  assert.equal(third.cells[113], 'white')
  assert.equal(second.cells[113], null)
  for (const invalid of [112, 113, -1, 225, 2.5, NaN, Infinity]) {
    assert.equal(canPlace(third, invalid), false)
    assert.equal(place(third, invalid), third)
  }
})

test('horizontal, vertical and both diagonal wins include all five cells at board edges', () => {
  const waiting = [210, 212, 214, 216]
  for (const path of [
    [0, 1, 2, 3, 4],
    [0, 15, 30, 45, 60],
    [0, 16, 32, 48, 64],
    [14, 28, 42, 56, 70],
  ]) {
    const board = game(path, waiting)
    assert.equal(board.winner, 'black')
    assert.deepEqual(board.winningCells, path)
    assert.equal(drawn(board), false)
    assert.equal(place(board, 222), board)
  }
  const white = game([0, 2, 4, 6, 8], [14, 29, 44, 59, 74])
  assert.equal(white.winner, 'white')
  assert.deepEqual(white.winningCells, [14, 29, 44, 59, 74])
})

test('free-style overline and intersecting wins are valid, but gaps and row wraps are not', () => {
  const overline = game([0, 1, 2, 4, 5, 3], [210, 212, 214, 216, 218])
  assert.equal(overline.winner, 'black')
  assert.deepEqual(overline.winningCells, [0, 1, 2, 3, 4, 5])
  const center = 112
  const cross = game([110, 111, 113, 114, 82, 97, 127, 142, center], [0, 2, 4, 6, 8, 10, 12, 14])
  assert.equal(cross.winner, 'black')
  assert.deepEqual(cross.winningCells, [82, 97, 110, 111, 112, 113, 114, 127, 142])
  const gap = game([0, 1, 3, 4, 5], [210, 212, 214, 216])
  assert.equal(gap.winner, null)
  const wrap = game([12, 13, 14, 15, 16], [210, 212, 214, 216])
  assert.equal(wrap.winner, null)
})

test('full no-win board is a draw, not another available move', () => {
  const black = [],
    white = []
  for (let row = 0; row < boardSize; row++)
    for (let col = 0; col < boardSize; col++)
      ((row + Math.floor(col / 2)) % 2 === 0 ? black : white).push(row * boardSize + col)
  assert.deepEqual([black.length, white.length], [113, 112])
  const board = game(black, white)
  assert.equal(board.moves, boardArea)
  assert.equal(board.winner, null)
  assert.equal(drawn(board), true)
  assert.equal(place(board, 0), board)
})

test('roving keyboard cursor stays in bounds and respects row and board ends', () => {
  assert.equal(moveCursor(0, 'ArrowLeft'), 0)
  assert.equal(moveCursor(14, 'ArrowRight'), 14)
  assert.equal(moveCursor(15, 'ArrowLeft'), 15)
  assert.equal(moveCursor(0, 'ArrowUp'), 0)
  assert.equal(moveCursor(224, 'ArrowDown'), 224)
  assert.equal(moveCursor(112, 'ArrowUp'), 97)
  assert.equal(moveCursor(112, 'ArrowDown'), 127)
  assert.equal(moveCursor(112, 'Home'), 105)
  assert.equal(moveCursor(112, 'End'), 119)
  assert.equal(moveCursor(112, 'Home', true), 0)
  assert.equal(moveCursor(112, 'End', true), 224)
})
