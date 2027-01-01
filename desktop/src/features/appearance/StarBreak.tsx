import { t as tr } from '../../i18n'
import { useState, type ReactNode } from 'react'
import { ArrowRight, Pause, Play, RotateCcw, Undo2 } from '../../icons'
import { Modal } from '../../shared'
import FreeCell from './FreeCell'
import Gomoku from './Gomoku'
import { advance, charts, choices } from './stars'
import './stars.css'

// The game deliberately accepts only a logo. Closing it leaves the underlying
// editor mounted. Nothing here needs a workspace, clock, account or storage.
function Cat() {
  return (
    <svg className="sb-cat" viewBox="0 0 24 19" shapeRendering="crispEdges" aria-hidden="true">
      <path fill="#fffefa" d="M4 3h2v2h2v2h5V5h2V3h2v11h-2v2h3v-2h2V9h2v7h-2v2H4v-2H2V8h2Z" />
      <path fill="#173562" d="M6 9h2v2H6zm6 0h2v2h-2zM9 12h2v1H9zM4 15h2v1H4zm7 0h2v1h-2z" />
      <path fill="#ffbb5e" d="M6 6v1H5V6zm10 0v1h-1V6zM9 11h2v1H9z" />
    </svg>
  )
}
export default function StarBreak({ children }: { children: ReactNode }) {
  const [open, show] = useState(false)
  const [game, chooseGame] = useState<'chooser' | 'stars' | 'freecell' | 'gomoku'>('chooser')
  const [index, level] = useState(0)
  const [path, move] = useState([0])
  const [paused, pause] = useState(false)
  const chart = charts[index]
  const now = path[path.length - 1]
  const options = choices(chart, path)
  const won = path.length === chart.points.length
  const trapped = !won && !options.length
  const close = () => {
    show(false)
    pause(false)
    chooseGame('chooser')
  }
  function restart(i: number) {
    level(i)
    move([0])
    pause(false)
  }
  function step(n: number) {
    if (!paused) move((old) => advance(chart, old, n))
  }
  function undo() {
    if (!paused) move((old) => (old.length > 1 ? old.slice(0, -1) : old))
  }
  return (
    <>
      <button
        className="sb-logo"
        type="button"
        title={tr('休息一下 · 游戏选择')}
        aria-haspopup="dialog"
        aria-label={tr('SuitAgent · 休息一下')}
        onClick={() => show(true)}
      >
        {children}
      </button>
      {open && game === 'chooser' && (
        <Modal title={tr('休息一下')} subtitle={tr('选一个小游戏，随时返回工作台。')} close={close}>
          <div className="sb-chooser">
            <button type="button" className="sa-btn" data-focus onClick={() => chooseGame('freecell')}>
              <span className="sb-chooser-icon" aria-hidden="true">
                A♠
              </span>
              <span>
                {tr('空当接龙')}
                <small>{tr('52 张牌，四个空格，四组收牌。')}</small>
              </span>
            </button>
            <button type="button" className="sa-btn" onClick={() => chooseGame('gomoku')}>
              <span className="sb-chooser-icon" aria-hidden="true">
                ◼◻
              </span>
              <span>
                {tr('五子棋')}
                <small>{tr('十五路棋盘，黑白双人对弈。')}</small>
              </span>
            </button>
            <button type="button" className="sa-btn" onClick={() => chooseGame('stars')}>
              <span className="sb-chooser-icon" aria-hidden="true">
                ✦
              </span>
              <span>
                {tr('小猫摘星')}
                <small>{tr('沿线走过七颗星，每颗只走一次。')}</small>
              </span>
            </button>
          </div>
        </Modal>
      )}
      <FreeCell open={open && game === 'freecell'} back={() => chooseGame('chooser')} close={close} />
      <Gomoku open={open && game === 'gomoku'} back={() => chooseGame('chooser')} close={close} />
      {open && game === 'stars' && (
        <Modal
          title={tr('小猫摘星')}
          subtitle={tr('第 {n} 张星图 · {title}', { n: index + 1, title: tr(chart.title) })}
          close={close}
          onKeyDown={(e) => {
            if (e.metaKey || e.altKey || e.ctrlKey || e.nativeEvent.isComposing) return
            if (!e.repeat && /^[1-7]$/.test(e.key)) {
              e.preventDefault()
              step(Number(e.key) - 1)
            }
            if (e.key === 'Backspace') {
              e.preventDefault()
              undo()
            }
          }}
        >
          <div className="sb-game">
            <div className="sb-stats">
              <span>{tr('沿线走过七颗星，每颗只走一次。')}</span>
              <b>
                {path.length} / {chart.points.length}
              </b>
            </div>
            <div className={'sb-night' + (won ? ' sb-won' : '')} role="group" aria-label={tr('星图')}>
              <svg viewBox="0 0 480 220" className="sb-wires" aria-hidden="true">
                {chart.lines.map(([a, b], i) => {
                  const lit =
                    path.includes(a) && path.includes(b) && Math.abs(path.indexOf(a) - path.indexOf(b)) === 1
                  return (
                    <line
                      key={i}
                      x1={chart.points[a][0]}
                      y1={chart.points[a][1]}
                      x2={chart.points[b][0]}
                      y2={chart.points[b][1]}
                      className={lit ? 'lit' : ''}
                    />
                  )
                })}
              </svg>
              {chart.points.map(([x, y], i) => {
                const here = i === now,
                  done = path.includes(i),
                  canGo = options.includes(i)
                const state = here ? '小猫在此' : done ? '已点亮' : canGo ? '可前往' : '未连通'
                return (
                  <button
                    key={i}
                    type="button"
                    className={'sb-node' + (here ? ' here' : done ? ' lit' : canGo ? ' available' : '')}
                    style={{ left: x / 4.8 + '%', top: y / 2.2 + '%' }}
                    data-focus={i === options[0] ? '' : undefined}
                    aria-label={tr('星 {n} · {state}', { n: i + 1, state: tr(state) })}
                    tabIndex={paused ? -1 : 0}
                    aria-disabled={paused || !canGo}
                    onClick={() => step(i)}
                  >
                    {here && <Cat />}
                    <span>{i + 1}</span>
                  </button>
                )
              })}
              {paused && (
                <button type="button" className="sb-paused" onClick={() => pause(false)}>
                  <Play size={16} /> {tr('继续摘星')}
                </button>
              )}
            </div>
            <p role="status" className="sb-help">
              {paused
                ? tr('已暂停，可以随时回来。')
                : won
                  ? index === charts.length - 1
                    ? tr('四张星图都点亮了，小猫下班啦。')
                    : tr('七颗星都亮了，去下一张星图吧。')
                  : trapped
                    ? tr('这里走不通了，退一步换条路试试。')
                    : tr('点蓝色的星，或按数字 {numbers} 前进。', {
                        numbers: options.map((n) => n + 1).join('、'),
                      })}
            </p>
            <div className="sb-actions">
              <button className="sa-btn" type="button" onClick={undo} disabled={path.length === 1 || paused}>
                <Undo2 size={14} />
                {tr('退一步')}
              </button>
              <button className="sa-btn" type="button" onClick={() => restart(index)}>
                <RotateCcw size={14} />
                {tr('重来')}
              </button>
              {!won && (
                <button type="button" className="sa-btn" onClick={() => pause(!paused)}>
                  {paused ? <Play size={14} /> : <Pause size={14} />}
                  {paused ? tr('继续') : tr('暂停')}
                </button>
              )}
              <button
                type="button"
                className="sa-btn"
                onClick={() => {
                  pause(false)
                  chooseGame('chooser')
                }}
              >
                {tr('返回游戏选择')}
              </button>
              {won ? (
                <button
                  type="button"
                  className="sa-btn primary"
                  onClick={() => restart((index + 1) % charts.length)}
                >
                  {index === charts.length - 1 ? tr('再玩一轮') : tr('下一张')}
                  <ArrowRight size={14} />
                </button>
              ) : (
                <button type="button" className="sa-btn primary" onClick={close}>
                  {tr('回工作台')}
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
