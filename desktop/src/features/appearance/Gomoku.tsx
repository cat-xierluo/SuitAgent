import { useRef, useState, type KeyboardEvent } from 'react'
import { t as tr } from '../../i18n'
import { Pause, Play, RotateCcw, Undo2 } from '../../icons'
import { Modal } from '../../shared'
import {
  boardSize,
  canPlace,
  drawn,
  moveCursor,
  newBoard,
  place,
  type BoardKey,
  type Stone,
} from './gomoku-rules'
import './gomoku.css'

const coordinates = Array.from({ length: boardSize }, (_, n) => n)
const center = Math.floor((boardSize * boardSize) / 2)
const columnName = (column: number) => String.fromCharCode(65 + column)
const stoneName = (stone: Stone) => tr(stone === 'black' ? '黑棋' : '白棋')
const boardKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'] as const

function PixelStone({ stone }: { stone: Stone }) {
  return (
    <svg className={'gm-stone ' + stone} viewBox="0 0 9 9" aria-hidden="true" shapeRendering="crispEdges">
      <path className="gm-rim" d="M3 0h3v1h2v2h1v3H8v2H6v1H3V8H1V6H0V3h1V1h2z" />
      <path className="gm-core" d="M3 1h3v1h1v1h1v3H7v1H6v1H3V7H2V6H1V3h1V2h1z" />
      <path className="gm-glint" d="M3 2h2v1H3v2H2V3h1z" />
    </svg>
  )
}

export default function Gomoku({
  open,
  back,
  close,
}: {
  open: boolean
  back: () => void
  close: () => void
}) {
  const [history, setHistory] = useState(() => [newBoard()])
  const [cursor, setCursor] = useState(center)
  const [paused, pause] = useState(false)
  const boardRef = useRef<HTMLDivElement>(null)
  const board = history[history.length - 1]
  const finished = !!board.winner || drawn(board)
  const win = new Set(board.winningCells)

  function choose(cell: number) {
    if (paused) return
    setCursor(cell)
    setHistory((old) => {
      const current = old[old.length - 1]
      const next = place(current, cell)
      return current === next ? old : [...old, next]
    })
  }
  function keyDown(event: KeyboardEvent<HTMLButtonElement>, cell: number) {
    const key = event.key as BoardKey
    if (
      !boardKeys.includes(key) ||
      event.altKey ||
      event.shiftKey ||
      event.nativeEvent.isComposing ||
      ((event.ctrlKey || event.metaKey) && key !== 'Home' && key !== 'End')
    )
      return
    event.preventDefault()
    const target = moveCursor(cell, key, event.ctrlKey || event.metaKey)
    setCursor(target)
    boardRef.current?.querySelector<HTMLButtonElement>(`[data-cell="${target}"]`)?.focus()
  }
  function undo() {
    if (paused || history.length < 2) return
    setCursor(board.last ?? center)
    setHistory((old) => (old.length > 1 ? old.slice(0, -1) : old))
  }
  function restart() {
    setHistory([newBoard()])
    setCursor(center)
    pause(false)
  }
  function leave(action: () => void) {
    pause(false)
    action()
  }
  if (!open) return null
  return (
    <Modal
      title={tr('五子棋')}
      subtitle={tr('本机双人轮流落子，黑棋先行，连续五颗或更多即胜。')}
      close={() => leave(close)}
      wide
    >
      <div className="gm-game">
        <div className="gm-summary" role="status">
          <span className="gm-turn">
            {!drawn(board) && <PixelStone stone={board.winner ?? board.next} />}{' '}
            {paused
              ? tr('已暂停，可以随时回来。')
              : board.winner
                ? tr('{stone}获胜！', { stone: stoneName(board.winner) })
                : drawn(board)
                  ? tr('棋盘已满，平局。')
                  : tr('轮到{stone}落子', { stone: stoneName(board.next) })}
          </span>
          <span className="gm-moves">{tr('已落子 {n} / 225', { n: board.moves })}</span>
        </div>
        <div className="gm-scroll">
          <div className="gm-board" role="group" aria-label={tr('十五路棋盘')} ref={boardRef}>
            <div className="gm-row gm-axis" aria-hidden="true">
              <span />
              {coordinates.map((col) => (
                <span key={col}>{columnName(col)}</span>
              ))}
            </div>
            {coordinates.map((row) => (
              <div className="gm-row" key={row}>
                <span className="gm-axis" aria-hidden="true">
                  {row + 1}
                </span>
                {coordinates.map((column) => {
                  const cell = row * boardSize + column,
                    stone = board.cells[cell],
                    last = board.last === cell,
                    winning = win.has(cell)
                  return (
                    <button
                      type="button"
                      className="gm-cell"
                      key={cell}
                      data-cell={cell}
                      data-stone={stone ?? undefined}
                      data-top={row === 0 ? '' : undefined}
                      data-bottom={row === boardSize - 1 ? '' : undefined}
                      data-left={column === 0 ? '' : undefined}
                      data-right={column === boardSize - 1 ? '' : undefined}
                      data-last={last ? '' : undefined}
                      data-win={winning ? '' : undefined}
                      data-focus={cursor === cell ? '' : undefined}
                      tabIndex={cursor === cell ? 0 : -1}
                      aria-disabled={paused || !canPlace(board, cell)}
                      aria-label={tr('第 {row} 行，{column} 列：{state}', {
                        row: row + 1,
                        column: columnName(column),
                        state: [
                          stone ? stoneName(stone) : tr('空交点'),
                          last ? tr('最后一手') : '',
                          winning ? tr('获胜连线') : '',
                        ]
                          .filter(Boolean)
                          .join(' · '),
                      })}
                      onFocus={() => setCursor(cell)}
                      onClick={() => choose(cell)}
                      onKeyDown={(event) => keyDown(event, cell)}
                    >
                      {stone && <PixelStone stone={stone} />}
                      {last && <span className="gm-last" aria-hidden="true" />}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        </div>
        <p className="gm-help">
          {tr(
            '自由规则，不设禁手。点击空交点落子；键盘方向键移动，回车或空格落子，Home / End 到行首或行末。',
          )}
        </p>
        <div className="sb-actions">
          <button type="button" className="sa-btn" onClick={undo} disabled={paused || history.length < 2}>
            <Undo2 size={14} /> {tr('退一步')}
          </button>
          <button type="button" className="sa-btn" onClick={restart}>
            <RotateCcw size={14} /> {tr('重来')}
          </button>
          {!finished && (
            <button type="button" className="sa-btn" onClick={() => pause(!paused)}>
              {paused ? <Play size={14} /> : <Pause size={14} />} {tr(paused ? '继续' : '暂停')}
            </button>
          )}
          <button type="button" className="sa-btn" onClick={() => leave(back)}>
            {tr('返回游戏选择')}
          </button>
          <button type="button" className="sa-btn primary" onClick={() => leave(close)}>
            {tr('回工作台')}
          </button>
        </div>
      </div>
    </Modal>
  )
}
