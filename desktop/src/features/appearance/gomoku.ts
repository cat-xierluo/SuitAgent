// Free-style local two-player rules. All board state is immutable.
export const boardSize = 15
export const boardArea = boardSize * boardSize
export type Stone = 'black' | 'white'
export type GomokuBoard = Readonly<{
  cells: readonly (Stone | null)[]
  next: Stone
  moves: number
  last: number | null
  winner: Stone | null
  winningCells: readonly number[]
}>
export function newBoard(): GomokuBoard {
  return {
    cells: Array(boardArea).fill(null),
    next: 'black',
    moves: 0,
    last: null,
    winner: null,
    winningCells: [],
  }
}
export const drawn = (board: GomokuBoard) => !board.winner && board.moves === boardArea
export const validCell = (cell: number) => Number.isInteger(cell) && cell >= 0 && cell < boardArea
export const canPlace = (board: GomokuBoard, cell: number) =>
  validCell(cell) && !board.winner && !drawn(board) && board.cells[cell] === null

const rowOf = (cell: number) => Math.floor(cell / boardSize)
const columnOf = (cell: number) => cell % boardSize
const inside = (row: number, column: number) =>
  row >= 0 && row < boardSize && column >= 0 && column < boardSize

export function place(board: GomokuBoard, cell: number): GomokuBoard {
  if (!canPlace(board, cell)) return board
  const cells = [...board.cells]
  const stone = board.next
  cells[cell] = stone
  const row = rowOf(cell),
    column = columnOf(cell)
  const winning = new Set<number>()
  for (const [dr, dc] of [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ]) {
    const line = [cell]
    for (const sign of [-1, 1]) {
      let r = row + sign * dr,
        c = column + sign * dc
      while (inside(r, c) && cells[r * boardSize + c] === stone) {
        line.push(r * boardSize + c)
        r += sign * dr
        c += sign * dc
      }
    }
    if (line.length >= 5) for (const n of line) winning.add(n)
  }
  return {
    cells,
    next: stone === 'black' ? 'white' : 'black',
    moves: board.moves + 1,
    last: cell,
    winner: winning.size ? stone : null,
    winningCells: [...winning].sort((a, b) => a - b),
  }
}

export type BoardKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End'
export function moveCursor(cell: number, key: BoardKey, wholeBoard = false): number {
  if (!validCell(cell)) return cell
  const row = rowOf(cell),
    col = columnOf(cell)
  switch (key) {
    case 'ArrowLeft':
      return row * boardSize + Math.max(0, col - 1)
    case 'ArrowRight':
      return row * boardSize + Math.min(boardSize - 1, col + 1)
    case 'ArrowUp':
      return Math.max(0, row - 1) * boardSize + col
    case 'ArrowDown':
      return Math.min(boardSize - 1, row + 1) * boardSize + col
    case 'Home':
      return wholeBoard ? 0 : row * boardSize
    case 'End':
      return wholeBoard ? boardArea - 1 : row * boardSize + boardSize - 1
  }
}
