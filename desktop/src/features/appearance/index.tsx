import { t as tr } from '../../i18n'
import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import {
  Check,
  Grid3X3,
  IconStyle,
  Pointer,
  Sparkles,
  Settings2,
  BriefcaseBusiness,
  CalendarDays,
  FileText,
  Search,
  ArrowUp,
} from '../../icons'
import { Modal } from '../../shared'
import { Hemisphere } from './Hemisphere'
import { PointerField } from './PointerField'
import { MenuLayer } from './MenuLayer'
import {
  initial,
  pointers,
  preference,
  skinFor,
  skins,
  timings,
  type AppearanceChoice,
  type Look,
} from './design'
import './appearance.css'
import './theme.css'

const key = 'suitagent.appearance.v1'
function read(): AppearanceChoice {
  try {
    return preference(localStorage.getItem(key))
  } catch {
    return { ...initial }
  }
}
type Value = AppearanceChoice & { reduce: boolean; open: () => void }
const Appearance = createContext<Value>({ ...initial, reduce: true, open: () => {} })
export const useAppearance = () => useContext(Appearance)

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [saved, commit] = useState(read)
  const [pending, preview] = useState<AppearanceChoice>()
  const [temporary, warn] = useState(false)
  const [reduce, setReduce] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const choice = pending ?? saved
  const { look, timing, pointer } = choice
  const skin = skinFor(look)
  const motion = reduce ? 'still' : timing
  const feedback = motion === 'still' ? 'off' : pointer
  function open() {
    preview({ ...saved })
  }
  function close() {
    preview(undefined)
    warn(false)
  }
  function save() {
    if (choice.look === saved.look && choice.timing === saved.timing && choice.pointer === saved.pointer) {
      close()
      return
    }
    try {
      localStorage.setItem(key, JSON.stringify(choice))
      commit(choice)
      warn(false)
      close()
    } catch {
      warn(true)
    }
  }
  useEffect(() => {
    const m = matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => setReduce(m.matches)
    m.addEventListener('change', change)
    change()
    return () => m.removeEventListener('change', change)
  }, [])
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.skin = look
    root.dataset.motion = motion
    root.dataset.pointer = feedback
    return () => {
      delete root.dataset.skin
      delete root.dataset.motion
      delete root.dataset.pointer
    }
  }, [look, motion, feedback])
  return (
    <Appearance.Provider value={{ ...choice, reduce, open }}>
      <IconStyle.Provider value={skin.face}>
        {children}
        <PointerField skin={skin} mode={feedback} />
        <MenuLayer />
        {pending && (
          <Modal title={tr('外观与动效')} subtitle={tr('在这里试一试，完成后保存在本机。')} close={close}>
            <div className="sa-modal-body sa-scroll dm-settings">
              <div className="dm-live">
                <Hemisphere skin={skin} active timing={motion} />
                <span>
                  <b>{tr(skin.title)}</b>
                  <small>{tr(skin.caption)}</small>
                  <i className="dm-toolset" key={look} aria-hidden="true">
                    <BriefcaseBusiness size={20} />
                    <CalendarDays size={20} />
                    <FileText size={20} />
                    <Search size={20} />
                    <ArrowUp size={20} />
                  </i>
                </span>
              </div>
              <div className="dm-picks" role="group" aria-label={tr('工作台外观')}>
                {skins.map((l, i) => (
                  <button
                    key={l.id}
                    type="button"
                    data-tone={l.id}
                    aria-pressed={l.id === look}
                    onClick={() => preview({ ...choice, look: l.id })}
                  >
                    <span className="dm-chip" style={{ color: l.accent }}>
                      <IconStyle.Provider value={l.face}>
                        <DotMark size={22} look={l.id} />
                      </IconStyle.Provider>
                    </span>
                    <span>
                      <b>{tr(l.title)}</b>
                      <small>{tr(l.caption)}</small>
                    </span>
                    {l.id === look ? <Check size={14} /> : <i>{String(i + 1).padStart(2, '0')}</i>}
                  </button>
                ))}
              </div>
              <div className="dm-modes">
                <b>
                  <Sparkles size={16} />
                  {tr('界面动效')}
                </b>
                <div role="group" aria-label={tr('界面动效')}>
                  {timings.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={motion === t.id}
                      disabled={reduce}
                      onClick={() => preview({ ...choice, timing: t.id })}
                    >
                      {tr(t.title)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="dm-modes dm-pointer-modes">
                <b>
                  <Pointer size={16} />
                  {tr('鼠标反馈')}
                </b>
                <div role="group" aria-label={tr('鼠标反馈')}>
                  {pointers.filter((t) => t.id !== 'click').map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={feedback === t.id || (feedback === 'click' && t.id === 'off')}
                      disabled={motion === 'still'}
                      onClick={() => preview({ ...choice, pointer: t.id })}
                    >
                      {tr(t.id === 'off' ? '静止反馈' : t.id === 'follow' ? '移动轻拨' : '增强轻拨')}
                    </button>
                  ))}
                </div>
              </div>
              <div className="dm-demo-pad" aria-hidden="true">
                <Grid3X3 size={17} />
                {reduce
                  ? tr('系统已开启减少动态效果，界面保持静止。')
                  : motion === 'still'
                    ? tr('全局静止。任务仍用文字显示进度。')
                    : feedback === 'off' || feedback === 'click'
                      ? tr('已关闭指针装饰，保留焦点与选中状态。')
                      : tr('在这里移动，试一下{effect}轻拨。', {
                          effect: tr(skin.face === 'type' ? '字符' : '点阵'),
                        })}
              </div>
              {temporary && <p role="status">{tr('当前窗口无法保留外观，重新打开后可能还原。')}</p>}
            </div>
            <footer className="sa-actions dm-done">
              <button type="button" className="sa-btn dm-default" onClick={() => preview({ ...initial })}>
                {tr('恢复默认')}
              </button>
              <button type="button" className="sa-btn" onClick={close}>
                {tr('取消')}
              </button>
              <button type="button" className="sa-btn primary" onClick={save}>
                <Check size={15} />
                {tr('完成')}
              </button>
            </footer>
          </Modal>
        )}
      </IconStyle.Provider>
    </Appearance.Provider>
  )
}
export function AppearanceButton() {
  const { look, open } = useAppearance()
  const name = skinFor(look)
  return (
    <button
      type="button"
      className="sa-icon dm-trigger"
      onClick={open}
      aria-label={tr('外观与动效')}
      aria-haspopup="dialog"
      title={tr('外观与动效') + ' · ' + tr(name.title)}
    >
      <Settings2 size={17} />
      <span>{tr(name.short)}</span>
    </button>
  )
}
const sigil = ['00111110', '01111111', '11100000', '01111000', '00011110', '00000111', '11111110', '01111100']
export function DotMark({ size = 30, look }: { size?: number; look?: Look }) {
  const current = useAppearance()
  const skin = skinFor(look ?? current.look)
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className="dm-mark" aria-hidden="true">
      {sigil.map((row, y) =>
        [...row].map((v, x) => {
          if (v !== '1') return null
          const k = x + y * 8
          return skin.face === 'dots' ? (
            <circle
              key={k}
              cx={2 + x * 4}
              cy={2 + y * 4}
              r={x === 0 || x === 7 ? 1.32 : 1.65}
              fill="currentColor"
            />
          ) : skin.face === 'type' ? (
            <text
              key={k}
              x={0.22 + x * 4}
              y={3.5 + y * 4}
              fontFamily="monospace"
              fontSize="5.5"
              fontWeight="800"
              fill="currentColor"
            >
              {(x + y) % 4 === 0 ? '+' : '#'}
            </text>
          ) : (
            <rect
              key={k}
              x={x * 4 + 0.38}
              y={y * 4 + 0.38}
              width={3.2}
              height={3.2}
              rx={skin.id === 'seal' ? 0 : 0.7}
              fill="currentColor"
            />
          )
        }),
      )}
    </svg>
  )
}
export function HomeArt({
  active,
  dragging,
  editing,
  working,
}: {
  active: boolean
  dragging: boolean
  editing: boolean
  working: boolean
}) {
  const { look, timing, reduce } = useAppearance()
  const [covered, setCovered] = useState(false)
  useEffect(() => {
    if (!active || timing !== 'loop' || reduce) return
    const check = () => setCovered(!!document.querySelector('dialog[open]'))
    check()
    const observer = new MutationObserver(check)
    observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['open'] })
    return () => observer.disconnect()
  }, [active, timing, reduce])
  return (
    <div className="dm-sky" aria-hidden="true">
      <Hemisphere
        active={active}
        timing={reduce || editing || covered ? 'still' : timing}
        skin={skinFor(look)}
        signal={dragging || working}
      />
    </div>
  )
}
