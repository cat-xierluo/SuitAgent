import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { t as tr } from '../../i18n'
import { Modal } from '../../shared'
import { Pause, Play, RotateCcw, Undo2 } from '../../icons'
import {
  deal,
  exposed,
  isRed,
  legal,
  moveFreeCellCursor,
  positionSlot,
  samePosition,
  suits,
  transfer,
  type Card,
  type FreeCellKey,
  type Position,
  type Suit,
} from './freecell-rules'
import './freecell.css'

const boardKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'] as const
const marks = { S: '♠', H: '♥', C: '♣', D: '♦' }
const rank = (n: number) => ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'][n - 1]
const cardText = (card: Card) => rank(card.rank) + marks[card.suit]
const pixels: Record<Suit, readonly string[]> = {
  S: ['0001000', '0011100', '0111110', '1111111', '1111111', '0110110', '0011100'],
  H: ['0110110', '1111111', '1111111', '1111111', '0111110', '0011100', '0001000'],
  C: ['0011100', '0011100', '0001000', '1111111', '1111111', '0110110', '0011100'],
  D: ['0001000', '0011100', '0111110', '1111111', '0111110', '0011100', '0001000'],
}
function SuitMark({ suit }: { suit: Suit }) {
  return (
    <svg
      className="fc-suit"
      viewBox="0 0 7 7"
      fill="currentColor"
      shapeRendering="crispEdges"
      role="img"
      aria-label={marks[suit]}
    >
      {pixels[suit].flatMap((row, y) =>
        Array.from(row, (pixel, x) =>
          pixel === '1' ? <rect key={y * 7 + x} x={x} y={y} width="1" height="1" /> : null,
        ),
      )}
    </svg>
  )
}

export default function FreeCell({
  open,
  back,
  close,
}: {
  open: boolean
  back: () => void
  close: () => void
}) {
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 4294967296))
  const [history, setHistory] = useState(() => [deal(seed)])
  const [selected, select] = useState<Position | null>(null)
  const [paused, pause] = useState(false)
  const [cursor, setCursor] = useState(8)
  const boardRef = useRef<HTMLDivElement>(null)
  const helpId = useId()
  const board = history[history.length - 1]
  const placed = board.foundations.reduce((a, b) => a + b, 0)
  const won = placed === 52
  function choose(pos: Position) {
    if (paused || won) return
    setCursor(positionSlot(pos))
    if (selected && legal(board, selected, pos)) {
      const next = transfer(board, selected, pos)
      setHistory((old) => [...old, next])
      select(null)
    } else if (samePosition(selected, pos)) select(null)
    else if (exposed(board, pos)) select(pos)
  }
  function reset(newDeal: boolean) {
    const next = newDeal ? Math.floor(Math.random() * 4294967296) : seed
    setSeed(next)
    setHistory([deal(next)])
    setCursor(8)
    select(null)
    pause(false)
  }
  const selectedCard = selected && exposed(board, selected)
  function keyDown(event: KeyboardEvent<HTMLButtonElement>, slot: number) {
    const key = event.key as FreeCellKey
    if (
      paused ||
      won ||
      !boardKeys.includes(key) ||
      event.altKey ||
      event.shiftKey ||
      event.nativeEvent.isComposing ||
      ((event.ctrlKey || event.metaKey) && key !== 'Home' && key !== 'End')
    )
      return
    event.preventDefault()
    const target = moveFreeCellCursor(slot, key, event.ctrlKey || event.metaKey)
    setCursor(target)
    boardRef.current?.querySelector<HTMLButtonElement>(`[data-slot="${target}"]`)?.focus()
  }
  function tile(pos: Position, label: string, card?: Card, key?: string) {
    const slot = positionSlot(pos)
    const active = samePosition(selected, pos)
    const target = !!selected && legal(board, selected, pos)
    return (
      <button
        type="button"
        key={key}
        className={
          'fc-card' +
          (card ? ' filled' : '') +
          (card && isRed(card) ? ' red' : '') +
          (target ? ' target' : '')
        }
        aria-label={label + (card ? ' · ' + cardText(card) : '')}
        aria-pressed={active}
        data-slot={slot}
        data-focus={cursor === slot && !paused && !won ? '' : undefined}
        tabIndex={cursor === slot ? 0 : -1}
        disabled={paused || won}
        onFocus={() => setCursor(slot)}
        onClick={() => choose(pos)}
        onKeyDown={(event) => keyDown(event, slot)}
      >
        {card ? (
          <>
            {rank(card.rank)}
            <SuitMark suit={card.suit} />
          </>
        ) : pos.kind === 'foundation' ? (
          <SuitMark suit={suits[pos.index]} />
        ) : (
          '·'
        )}
      </button>
    )
  }
  function leave(action: () => void) {
    select(null)
    pause(false)
    action()
  }
  if (!open) return null
  return (
    <Modal title={tr('空当接龙')} close={() => leave(close)} wide>
      <div className="fc-game">
        <div className="sb-stats">
          <span>{tr('按花色从 A 到 K 收齐四组牌。')}</span>
          <b>{placed} / 52</b>
        </div>
        <div className="fc-scroll">
          <div
            className="fc-board"
            role="group"
            aria-label={tr('空当接龙牌面')}
            aria-describedby={helpId}
            ref={boardRef}
          >
            <div className="fc-top">
              <section className="fc-group" aria-label={tr('空格')}>
                <h3>{tr('空格')}</h3>
                <div className="fc-slots">
                  {board.cells.map((card, i) =>
                    tile(
                      { kind: 'cell', index: i },
                      tr('空格 {n}', { n: i + 1 }),
                      card ?? undefined,
                      'c' + i,
                    ),
                  )}
                </div>
              </section>
              <section className="fc-group" aria-label={tr('收牌区')}>
                <h3>{tr('收牌区')}</h3>
                <div className="fc-slots">
                  {board.foundations.map((n, i) =>
                    tile(
                      { kind: 'foundation', index: i },
                      tr('收牌区 {suit}', { suit: marks[suits[i]] }),
                      n ? { suit: suits[i], rank: n } : undefined,
                      'f' + i,
                    ),
                  )}
                </div>
              </section>
            </div>
            <div className="fc-tableau" aria-label={tr('牌列')}>
              {board.tableau.map((column, i) => (
                <div className="fc-column" key={i}>
                  {column.slice(0, -1).map((card) => (
                    <div
                      key={cardText(card)}
                      className={'fc-card filled buried' + (isRed(card) ? ' red' : '')}
                    >
                      {rank(card.rank)}
                      <SuitMark suit={card.suit} />
                    </div>
                  ))}
                  {tile({ kind: 'tableau', index: i }, tr('牌列 {n}', { n: i + 1 }), column.at(-1))}
                </div>
              ))}
            </div>
          </div>
        </div>
        <p role="status" className="sb-help">
          {paused
            ? tr('已暂停，可以随时回来。')
            : won
              ? tr('四组牌全部收齐，完成！')
              : selectedCard
                ? tr('已选择 {card}，点击可放置的位置。', { card: cardText(selectedCard) })
                : tr('点选列底或空格的牌，再点目标；红黑交替、点数递减，每次移动一张。')}
        </p>
        <p className="fc-keyboard-help" id={helpId}>
          {tr('方向键切换牌位，Home / End 移至本行两端，Enter 或空格键选牌和移动。')}
        </p>
        <div className="sb-actions">
          <button
            className="sa-btn"
            type="button"
            onClick={() => {
              setHistory((old) => old.slice(0, -1))
              select(null)
            }}
            disabled={paused || history.length < 2}
          >
            <Undo2 size={14} />
            {tr('退一步')}
          </button>
          <button className="sa-btn" type="button" onClick={() => reset(false)}>
            <RotateCcw size={14} />
            {tr('重来')}
          </button>
          <button className="sa-btn" type="button" onClick={() => reset(true)}>
            {tr('新牌局')}
          </button>
          {!won && (
            <button
              className="sa-btn"
              type="button"
              onClick={() => {
                select(null)
                pause(!paused)
              }}
            >
              {paused ? <Play size={14} /> : <Pause size={14} />} {tr(paused ? '继续' : '暂停')}
            </button>
          )}
          <button className="sa-btn" type="button" onClick={() => leave(back)}>
            {tr('返回游戏选择')}
          </button>
          <button className="sa-btn primary" type="button" onClick={() => leave(close)}>
            {tr('回工作台')}
          </button>
        </div>
      </div>
    </Modal>
  )
}
