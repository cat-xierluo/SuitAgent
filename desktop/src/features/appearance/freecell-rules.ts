// A single-card FreeCell ruleset. All board state is immutable and window-local.
export const suits = ['S', 'H', 'C', 'D'] as const
export type Suit = (typeof suits)[number]
export type Card = Readonly<{ suit: Suit; rank: number }>
export type Board = Readonly<{
  tableau: readonly (readonly Card[])[]
  cells: readonly (Card | null)[]
  foundations: readonly number[]
}>
export type Position = Readonly<{ kind: 'tableau' | 'cell' | 'foundation'; index: number }>

// Focus follows the board's two rows: cells/foundations above tableau ends.
export type FreeCellKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End'
export const positionSlot = (position: Position) =>
  position.kind === 'tableau'
    ? position.index + 8
    : position.kind === 'foundation'
      ? position.index + 4
      : position.index

export function moveFreeCellCursor(slot: number, key: FreeCellKey, wholeBoard = false): number {
  const row = Math.floor(slot / 8),
    column = slot % 8
  switch (key) {
    case 'ArrowLeft':
      return row * 8 + Math.max(0, column - 1)
    case 'ArrowRight':
      return row * 8 + Math.min(7, column + 1)
    case 'ArrowUp':
      return column
    case 'ArrowDown':
      return 8 + column
    case 'Home':
      return wholeBoard ? 0 : row * 8
    case 'End':
      return wholeBoard ? 15 : row * 8 + 7
  }
}

export function deal(seed: number): Board {
  const cards = suits.flatMap((suit) => Array.from({ length: 13 }, (_, i) => ({ suit, rank: i + 1 })))
  let random = seed >>> 0
  for (let i = cards.length - 1; i > 0; i--) {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0
    const j = Math.floor((random / 4294967296) * (i + 1))
    ;[cards[i], cards[j]] = [cards[j], cards[i]]
  }
  const tableau: Card[][] = Array.from({ length: 8 }, () => [])
  cards.forEach((card, i) => tableau[i % 8].push(card))
  return { tableau, cells: [null, null, null, null], foundations: [0, 0, 0, 0] }
}

export const samePosition = (a: Position | null, b: Position) => a?.kind === b.kind && a.index === b.index
const validIndex = (p: Position) =>
  Number.isInteger(p.index) && p.index >= 0 && p.index < (p.kind === 'tableau' ? 8 : 4)
export const isRed = (card: Card) => card.suit === 'H' || card.suit === 'D'

export function exposed(board: Board, from: Position): Card | undefined {
  if (!validIndex(from)) return
  if (from.kind === 'tableau') return board.tableau[from.index].at(-1)
  if (from.kind === 'cell') return board.cells[from.index] ?? undefined
}

export function legal(board: Board, from: Position, to: Position): boolean {
  if (!validIndex(to) || samePosition(from, to)) return false
  const card = exposed(board, from)
  if (!card) return false
  if (to.kind === 'cell') return board.cells[to.index] === null
  if (to.kind === 'foundation')
    return suits[to.index] === card.suit && board.foundations[to.index] + 1 === card.rank
  const top = exposed(board, to)
  return !top || (isRed(top) !== isRed(card) && top.rank === card.rank + 1)
}

export function transfer(board: Board, from: Position, to: Position): Board {
  const card = exposed(board, from)
  if (!card || !legal(board, from, to)) return board
  const tableau = board.tableau.map((column) => [...column])
  const cells = [...board.cells]
  const foundations = [...board.foundations]
  if (from.kind === 'cell') cells[from.index] = null
  else tableau[from.index].pop()
  if (to.kind === 'cell') cells[to.index] = card
  else if (to.kind === 'foundation') foundations[to.index] = card.rank
  else tableau[to.index].push(card)
  return { tableau, cells, foundations }
}
