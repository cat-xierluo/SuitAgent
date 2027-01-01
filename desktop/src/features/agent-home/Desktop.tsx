import { t as tr, locale } from '../../i18n'
import { useEffect, useRef, useState, type PointerEvent as Mouse, type ReactNode } from 'react'
import { Modal } from '../../shared'
import { dashboardDates } from '../calendar/projection'
import { dayKey, type Snapshot, type Action } from '../../model'
import type { FileRef } from '../../types'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BriefcaseBusiness,
  CalendarClock,
  CalendarDays,
  Check,
  ChevronRight,
  Clock3,
  Corner,
  Expand,
  FileText,
  FolderOpen,
  Grip,
  Layers3,
  Minimize,
  PanelsTopLeft,
  Plus,
  Rows3,
  Sparkles,
  ClipboardList,
  Table2,
  Undo2,
  X,
  History,
} from '../../icons'
import {
  layouts,
  persistLayout,
  place,
  windowLayout,
  removeTile,
  resize,
  shiftTile,
  storageKey,
  tiles,
  type Tile,
  type TileId,
} from './layout'
import { AgentOnboarding } from './AgentOnboarding'
import './desk.css'

type Props = {
  data: Snapshot
  actions: Action[]
  children: ReactNode
  compact: boolean
  arranging: boolean
  close: () => void
  onOpen: (id: string, bid?: string) => void
  onFiles: (id: string, ref?: FileRef, bid?: string) => void
  onTasks: (target?: { id: string; branchId: string; taskId: string }) => void
  onCases: () => void
  onAttention: (id: string, branch: string) => void
  onToday: () => void
  onCalendar: () => void
  onProject: () => void
  onLibrary: () => void
  onConnect: () => void
  onDemo: () => void
  create: () => void
}
const library = {
  agent: [Sparkles, 'Agent 交办', '保留输入框，可收起图景'],
  focus: [Clock3, '需要关注', '临期与优先办理的事项'],
  review: [Layers3, '助理待复核', '打开待确认的交办成果'],
  agenda: [CalendarDays, '近七日安排', '从今天起七天内的安排'],
  hearing: [CalendarClock, '庭期与期限', '未来开庭和正式期限'],
  recent: [BriefcaseBusiness, '最近案件', '按案卷更新时间排列'],
  sources: [FolderOpen, '最近引用', '从工作记录回到原页'],
  records: [History, '办理记录', '回看已登记的工作'],
  brief: [Table2, '工作概览', '办理中、待复核和近期待办'],
  quick: [PanelsTopLeft, '常用入口', '日历、文件、专项与案管'],
} as const
const presets = [
  ['default', '简洁'],
  ['hearing', '庭前准备'],
  ['writing', '审阅写作'],
  ['overview', '案管优先'],
] as const
type Entry = { title: string; note: string; tag?: string; urgent?: boolean; open: () => void }
const dateTag = (d: string) => {
  const original = d.slice(5, 10).replace('-', '/')
  if (locale() === 'zh-CN' || !/^\d{4}-\d{2}-\d{2}/.test(d)) return original
  const date = new Date(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)), 12)
  return new Intl.DateTimeFormat(locale(), { month: 'numeric', day: 'numeric' }).format(date)
}
const first = (t: string) => t.trim().split('\n')[0]
function Cards({ item, props: p }: { item: Tile; props: Props }) {
  const { id, wide, tall } = item
  const { data, onOpen, onFiles, onTasks } = p
  const [Icon, title] = library[id]
  const review = (data.agentInbox ?? []).filter((t) => t.status === 'review')
  const matters = data.matters
  const byId = new Map(matters.map((m) => [m.id, m]))
  const focused = p.actions.filter((a) => a.priority < 5)
  const today = dayKey(),
    end = new Date()
  end.setDate(end.getDate() + 7)
  const then = dayKey(end)
  const { week, deadlines } =
    id === 'hearing' || id === 'agenda' || id === 'brief'
      ? dashboardDates(matters, data.events, today, then)
      : { week: [], deadlines: [] }
  const lineCount = tall ? 4 : 2
  let list: Entry[] = [],
    action = p.onToday,
    cta = '今日工作',
    empty = '目前没有需优先处理的事项'
  if (id === 'focus')
    list = focused.map(({ m, b, reasons }) => ({
      title: m.name,
      note:
        data.attention?.find((v) => v.id === m.id && v.branchId === b?.id)?.decision ||
        b?.next ||
        b?.name ||
        m.error ||
        tr('核对原卷'),
      tag: reasons.includes('待我决定') ? tr('待我决定') : tr(reasons[0] || '跟进'),
      urgent: reasons.includes('已逾期'),
      open: () => (b && reasons.includes('待我决定') ? p.onAttention(m.id, b.id) : onOpen(m.id, b?.id)),
    }))
  if (id === 'focus' && data.attentionProblem) empty = '个人关注读取异常，请回今日工作核对'
  if (id === 'review') {
    cta = '助理任务'
    action = () => onTasks()
    empty = data.agentProblem ? '任务读取异常，请核对工作区' : '还没有等待复核的成果'
    list = review.map((t) => ({
      title: first(t.prompt) || tr('查看交办'),
      note: [byId.get(t.id)?.name, t.roleName].filter(Boolean).join(' · '),
      open: () => onTasks(t),
    }))
  }
  if (id === 'agenda' || id === 'hearing') {
    cta = '工作日历'
    action = p.onCalendar
    empty = data.calendarError
      ? '日程读取异常，请回到日历核对'
      : id === 'hearing'
        ? '暂无即将到来的庭审或期限'
        : '近七日暂无安排'
    list = (id === 'hearing' ? deadlines : week).map((e) => ({
      title: e.title,
      note: [
        byId.get(e.matterId)?.name,
        e.title.endsWith(' · ' + e.kind) ? '' : e.kind,
        e.start.slice(0, 10) < today ? tr('进行中') : e.start.slice(11, 16),
      ]
        .filter(Boolean)
        .join(' · '),
      tag: e.start.slice(0, 10) < today ? tr('跨日') : dateTag(e.start),
      open: () => (byId.has(e.matterId) ? onOpen(e.matterId, e.branchId || undefined) : p.onCalendar()),
    }))
  }
  if (id === 'recent') {
    cta = '案件总表'
    action = p.onCases
    empty = '还未建立案卷'
    list = [...matters]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((m) => ({
        title: m.name,
        note:
          m.branches
            .filter((b) => !b.done)
            .map((b) => b.name)
            .join(' · ') ||
          m.client ||
          m.kind,
        tag: dateTag(m.updatedAt),
        open: () => onOpen(m.id),
      }))
  }
  if (id === 'records' || id === 'sources') {
    cta = id === 'sources' ? '案卷文件' : '案件总表'
    action = id === 'sources' ? p.onLibrary : p.onCases
    empty = id === 'sources' ? '还没有登记过原页引用' : '还没有工作记录'
    list = matters
      .flatMap((m) => m.records.filter((r) => id === 'records' || r.reference).map((r) => ({ m, r })))
      .sort((a, b) => b.r.createdAt.localeCompare(a.r.createdAt))
      .map(({ m, r }) => ({
        title:
          id === 'sources'
            ? r.reference!.path.split('/').pop() || tr('打开原件')
            : first(r.note) || tr('工作记录'),
        note: m.name,
        tag:
          id === 'sources' && r.reference?.page
            ? tr('第 {n} 页', { n: r.reference.page })
            : dateTag(r.createdAt),
        open: () => (id === 'sources' ? onFiles(m.id, r.reference, r.branchId) : onOpen(m.id, r.branchId)),
      }))
  }
  const problem =
    (id === 'focus' && data.attentionProblem) ||
    (id === 'review' && data.agentProblem) ||
    ((id === 'hearing' || id === 'agenda') && data.calendarError)
  const metrics = [
    ['办理中', matters.filter((m) => m.status === 'active').length, p.onCases],
    ['需关注', data.attentionProblem ? '—' : focused.length, p.onToday],
    ['待复核', data.agentProblem ? '—' : review.length, () => onTasks()],
    ['近七日', data.calendarError ? '—' : week.length, p.onCalendar],
  ] as const
  const links = [
    [FolderOpen, '案卷文件', p.onLibrary],
    [CalendarDays, '工作日历', p.onCalendar],
    [Table2, '专项管理台', p.onProject],
    [BriefcaseBusiness, '案件总表', p.onCases],
    [ClipboardList, '今日工作', p.onToday],
    [Layers3, '助理任务', () => onTasks()],
  ] as const
  return (
    <section className={'dt-card' + (wide ? ' dt-wide' : '')} data-module={id} aria-label={tr(title)}>
      <div className="dt-heading">
        <span>
          <Icon size={17} />
          {tr(title)}
        </span>
        {id !== 'quick' && id !== 'brief' && (
          <button type="button" onClick={action}>
            {tr(cta)}
            <ChevronRight size={12} />
          </button>
        )}
      </div>
      {id === 'brief' ? (
        <div className="dt-metrics">
          {metrics.map(([label, value, fn]) => (
            <button type="button" key={label} onClick={fn}>
              <strong>{value}</strong>
              <small>{tr(label)}</small>
            </button>
          ))}
        </div>
      ) : id === 'quick' ? (
        <div className="dt-shortcuts">
          {links.slice(0, tall ? 6 : 4).map(([Glyph, label, fn]) => (
            <button type="button" key={label} onClick={fn}>
              <Glyph size={16} />
              {tr(label)}
            </button>
          ))}
        </div>
      ) : (
        <div className={'dt-list' + (wide ? ' dt-many' : '')}>
          {problem && list.length > 0 && (
            <button className="dt-incomplete" type="button" onClick={action}>
              {id === 'focus'
                ? tr('个人关注可能不全，请回今日工作核对')
                : id === 'review'
                  ? tr('待复核清单可能不全，请核对助理任务')
                  : tr('日程可能不全，请回日历核对')}
              <ChevronRight size={14} />
            </button>
          )}
          {list.slice(0, lineCount * (wide ? 2 : 1)).map((it, i) => (
            <button
              type="button"
              className="dt-row"
              key={i}
              onClick={it.open}
              title={it.title + ' · ' + it.note}
            >
              <i data-urgent={it.urgent || undefined} />
              <span>
                <b>{it.title}</b>
                <small>{it.note}</small>
              </span>
              {it.tag ? <em data-urgent={it.urgent || undefined}>{it.tag}</em> : <ArrowUpRight size={13} />}
            </button>
          ))}
          {!list.length && (
            <button type="button" className="dt-empty" onClick={action}>
              {tr(empty)}
              <ChevronRight size={14} />
            </button>
          )}
        </div>
      )}
    </section>
  )
}
export default function Desktop(p: Props) {
  const key = storageKey(p.data.demo)
  const [value, set] = useState(() => windowLayout(key))
  const { tiles: current, temporary: temp } = value.key === key ? value : windowLayout(key)
  function save(next: Tile[]) {
    set(persistLayout(key, next))
    p.close()
  }
  const empty = !p.data.matters.length && !p.data.demo
  return (
    <>
      <AgentOnboarding key={key} demo={p.data.demo} hidden={p.compact || p.arranging || !p.data.workspace} />
      <div className={'dt-grid' + (p.compact ? ' dt-focus' : '')} data-testid="my-desk">
        {current.map((t) =>
          t.id === 'agent' ? (
            <div
              key={t.id}
              data-module="agent"
              className={'dt-agent dt-wide' + (t.tall ? '' : ' dt-compact')}
            >
              {p.children}
            </div>
          ) : !p.compact &&
            (!empty ||
              t.id === 'quick' ||
              t.id === 'agenda' ||
              t.id === 'brief' ||
              t.id === 'hearing' ||
              (t.id === 'review' && p.data.agentProblem)) ? (
            <Cards key={t.id} item={t} props={p} />
          ) : null,
        )}
        {!p.compact && empty && (
          <div className="ah-follow dt-wide">
            <div className="ah-welcome">
              <button onClick={p.create}>
                <FileText size={17} />
                <span>{tr('从新业务开始')}</span>
              </button>
              <button onClick={p.onConnect}>
                <FolderOpen size={17} />
                <span>{tr('连接已有案卷')}</span>
              </button>
              <button onClick={p.onDemo}>
                <Sparkles size={17} />
                <span>{tr('用虚构案卷体验')}</span>
              </button>
            </div>
          </div>
        )}
      </div>
      {temp && (
        <div className="dt-temporary" role="status">
          {tr('布局只在当前窗口生效，本机存储不可用。')}
        </div>
      )}
      {p.arranging && <Organizer key={key} initial={current} close={p.close} save={save} />}
    </>
  )
}
type Drag = {
  id: TileId
  x: number
  y: number
  slot: number
  size: boolean
  pointer: number
  active: boolean
  wide: boolean
  tall: boolean
}
function Organizer({
  initial,
  close,
  save,
}: {
  initial: Tile[]
  close: () => void
  save: (v: Tile[]) => void
}) {
  const [stack, history] = useState<Tile[][]>([initial])
  const next = stack[stack.length - 1]
  const [tip, message] = useState<{ key: string; name?: string }>({
    key: '把模块拖入左侧，也可以点加号。右下角可拖动调整大小。',
  })
  const [ghost, preview] = useState<Drag>()
  const dragging = useRef<Drag | undefined>(undefined)
  const canvas = useRef<HTMLDivElement>(null)
  const ignoreClick = useRef(false)
  function stop() {
    dragging.current = undefined
    preview(undefined)
    delete document.documentElement.dataset.organizing
  }
  useEffect(() => {
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('blur', stop)
      delete document.documentElement.dataset.organizing
    }
  }, [])
  function apply(list: Tile[], key: string, name?: string) {
    if (JSON.stringify(list) === JSON.stringify(next)) return
    history((old) => [...old.slice(-24), list])
    message({ key, name })
  }
  function start(e: Mouse<HTMLButtonElement>, id: TileId, size = false) {
    if (!e.isPrimary || e.button !== 0) return
    ignoreClick.current = false
    const item = next.find((t) => t.id === id)
    dragging.current = {
      id,
      x: e.clientX,
      y: e.clientY,
      slot: -1,
      pointer: e.pointerId,
      size,
      active: false,
      wide: item?.wide ?? false,
      tall: item?.tall ?? false,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function drag(e: Mouse<HTMLDivElement>) {
    const d = dragging.current,
      c = canvas.current
    if (!d || d.pointer !== e.pointerId || !c) return
    if (!d.active && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return
    e.preventDefault()
    d.active = true
    ignoreClick.current = true
    document.documentElement.dataset.organizing = 'drag'
    const hit = document.elementFromPoint(e.clientX, e.clientY)
    const tile = hit?.closest<HTMLElement>('[data-slot]')
    const b = c.getBoundingClientRect()
    const inDesk =
      e.clientX >= b.left - 5 &&
      e.clientX <= b.right + 5 &&
      e.clientY >= b.top - 6 &&
      e.clientY <= b.bottom + 8
    if (inDesk && c.scrollHeight > c.clientHeight) {
      if (e.clientY > b.bottom - 32) c.scrollTop += 13
      else if (e.clientY < b.top + 32) c.scrollTop -= 13
    }
    if (d.size) {
      const dx = e.clientX - d.x,
        dy = e.clientY - d.y
      if (d.id !== 'agent' && Math.abs(dx) > 22) d.wide = dx > 0
      if (d.id !== 'brief' && Math.abs(dy) > 17) d.tall = dy > 0
      d.slot = next.findIndex((t) => t.id === d.id)
    } else if (inDesk && tile && c.contains(tile)) {
      const rect = tile.getBoundingClientRect(),
        idx = Number(tile.dataset.slot)
      d.slot =
        idx +
        Number(
          next[idx]?.wide
            ? e.clientY > rect.top + rect.height * 0.5
            : e.clientX > rect.left + rect.width * 0.5,
        )
    } else d.slot = inDesk ? next.length : -1
    const wrap = c.closest<HTMLElement>('.dt-manager')!.getBoundingClientRect()
    preview({ ...d, x: e.clientX - wrap.left, y: e.clientY - wrap.top })
  }
  function finish(e: Mouse<HTMLDivElement>) {
    const d = dragging.current
    if (!d || d.pointer !== e.pointerId) return
    if (d.active && d.slot >= 0) {
      apply(
        d.size ? resize(next, d.id, { wide: d.wide, tall: d.tall }) : place(next, d.id, d.slot),
        d.size ? '{name}的尺寸已调整' : '{name}已放入新位置',
        library[d.id][1],
      )
    }
    stop()
  }
  function undo() {
    if (stack.length > 1) {
      history((s) => s.slice(0, -1))
      message({ key: '已撤销上一次布局更改' })
    }
  }
  return (
    <Modal
      title={tr('布置首页')}
      subtitle={tr('把常用的事摆在手边。只改变这个工作区在本机的布局。')}
      wide
      close={close}
    >
      <div
        className="dt-manager"
        onPointerMove={drag}
        onPointerUp={finish}
        onPointerCancel={stop}
        onLostPointerCapture={(e) => {
          if (e.pointerId === dragging.current?.pointer) stop()
        }}
        onClickCapture={(e) => {
          if (ignoreClick.current && e.detail > 0) {
            ignoreClick.current = false
            e.preventDefault()
            e.stopPropagation()
          }
        }}
        onPointerDownCapture={() => {
          ignoreClick.current = false
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && dragging.current) {
            e.preventDefault()
            e.stopPropagation()
            stop()
          }
        }}
      >
        <div className="dt-presets">
          <b>{tr('布局')}</b>
          {presets.map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={JSON.stringify(next) === JSON.stringify(layouts[id])}
              onClick={() => apply(layouts[id], '正在预览「{name}」', label)}
            >
              {tr(label)}
            </button>
          ))}
          <button type="button" className="dt-undo" disabled={stack.length < 2} onClick={undo}>
            <Undo2 size={15} />
            {tr('撤销')}
          </button>
        </div>
        <div className="dt-stage">
          <div className="dt-board sa-scroll" ref={canvas} data-over={!!ghost && ghost.slot >= 0}>
            <div className="dt-map">
              {next.map((it, i) => {
                const [Icon, label] = library[it.id],
                  moving = ghost?.id === it.id,
                  wide = it.wide
                const help =
                  it.id === 'agent'
                    ? it.tall
                      ? '收起首页图景'
                      : '展开首页图景'
                    : it.tall
                      ? '只看两行'
                      : '多看两行'
                return (
                  <div
                    key={it.id}
                    className={'dt-spec' + (wide ? ' dt-wide' : '')}
                    data-slot={i}
                    data-widget={it.id}
                    data-insert={!!ghost && !ghost.size && i === ghost.slot}
                    data-held={moving}
                    data-next={!!ghost && !ghost.size && i + 1 === ghost.slot}
                    data-tall={it.tall}
                    data-span={wide ? 'wide' : 'half'}
                  >
                    <div className="dt-spec-head">
                      <button
                        type="button"
                        data-focus={i === 0 ? '' : undefined}
                        className="dt-handle"
                        aria-label={tr('拖动{name}', { name: tr(label) })}
                        title={tr('拖动，或按方向键移动')}
                        onPointerDown={(e) => start(e, it.id)}
                        onKeyDown={(e) => {
                          if (['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'].includes(e.key)) {
                            e.preventDefault()
                            apply(
                              shiftTile(next, it.id, ['ArrowUp', 'ArrowLeft'].includes(e.key) ? -1 : 1),
                              '{name}已移动',
                              label,
                            )
                          }
                        }}
                      >
                        <Grip size={16} />
                        <Icon size={15} />
                        <span>{tr(label)}</span>
                      </button>
                      {it.id !== 'agent' && (
                        <button
                          type="button"
                          className="dt-tool"
                          aria-label={tr('移除{name}', { name: tr(label) })}
                          title={tr('从首页移除')}
                          onClick={() =>
                            apply(removeTile(next, it.id), '{name}已移出首页，原始数据保留', label)
                          }
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>
                    <div className="dt-wire" aria-hidden="true">
                      <i />
                      <i />
                      {it.tall && (
                        <>
                          <i />
                          <i />
                        </>
                      )}
                    </div>
                    <div className="dt-controls">
                      <button
                        type="button"
                        className="dt-tool"
                        aria-label={tr('前移{name}', { name: tr(label) })}
                        title={tr('前移')}
                        disabled={i === 0}
                        onClick={() => apply(shiftTile(next, it.id, -1), '{name}已前移', label)}
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="dt-tool"
                        aria-label={tr('后移{name}', { name: tr(label) })}
                        title={tr('后移')}
                        disabled={i === next.length - 1}
                        onClick={() => apply(shiftTile(next, it.id, 1), '{name}已后移', label)}
                      >
                        <ArrowDown size={14} />
                      </button>
                      {it.id !== 'agent' && (
                        <button
                          type="button"
                          className="dt-tool"
                          aria-label={tr(label) + (it.wide ? tr('改为半宽') : tr('改为全宽'))}
                          title={it.wide ? tr('改为半宽') : tr('改为全宽')}
                          onClick={() =>
                            apply(resize(next, it.id, { wide: !it.wide }), '{name}宽度已调整', label)
                          }
                        >
                          {wide ? <Minimize size={14} /> : <Expand size={14} />}
                          <span>{wide ? tr('改半宽') : tr('改全宽')}</span>
                        </button>
                      )}
                      {it.id !== 'brief' && (
                        <button
                          className="dt-tool"
                          type="button"
                          aria-label={tr(label) + tr(help)}
                          title={tr(help)}
                          onClick={() =>
                            apply(resize(next, it.id, { tall: !it.tall }), '{name}内容高度已调整', label)
                          }
                        >
                          <Rows3 size={14} />
                          <span>{it.tall ? tr('收起') : tr('展开')}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        tabIndex={-1}
                        title={tr('拖动改变尺寸')}
                        className="dt-corner"
                        aria-label={tr('调整{name}尺寸', { name: tr(label) })}
                        onPointerDown={(e) => start(e, it.id, true)}
                        onClick={(e) => {
                          if (!ignoreClick.current || e.detail === 0)
                            apply(
                              resize(
                                next,
                                it.id,
                                it.id === 'agent' ? { tall: !it.tall } : { wide: !it.wide },
                              ),
                              '{name}尺寸已调整',
                              label,
                            )
                        }}
                      >
                        <Corner size={16} />
                      </button>
                    </div>
                  </div>
                )
              })}
              <div
                className="dt-drop dt-wide"
                data-insert={ghost && !ghost.size && ghost.slot === next.length}
              >
                <Plus size={15} /> {tr('拖到这里，放在最后')}
              </div>
            </div>
          </div>
          <div className="dt-catalog sa-scroll">
            <div className="dt-label">
              {tr('添加模块')}{' '}
              <small>
                {next.length} / {tiles.length}
              </small>
            </div>
            {tiles
              .filter((id) => id !== 'agent')
              .map((id) => {
                const [Icon, name, detail] = library[id],
                  added = next.some((t) => t.id === id)
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={added}
                    data-add={id}
                    aria-label={tr(added ? '{name}已在首页' : '添加{name}', { name: tr(name) })}
                    onPointerDown={(e) => start(e, id)}
                    onClick={(e) => {
                      if (!ignoreClick.current || e.detail === 0)
                        apply(place(next, id, next.length), '{name}已添加', name)
                    }}
                  >
                    <Icon size={17} />
                    <span>
                      <b>{tr(name)}</b>
                      <small>{tr(detail)}</small>
                    </span>
                    {added ? <Check size={15} /> : <Plus size={15} />}
                  </button>
                )
              })}
          </div>
        </div>
        <div className="dt-tip" role="status">
          {tr(tip.key, tip.name ? { name: tr(tip.name) } : undefined)}
        </div>
        {ghost && (
          <div className="dt-ghost" style={{ left: ghost.x, top: ghost.y }}>
            {tr(library[ghost.id][1])}
            {ghost.size
              ? ' · ' + tr(ghost.wide ? '全宽' : '半宽') + ' / ' + tr(ghost.tall ? '展开' : '紧凑')
              : ghost.slot >= 0
                ? ghost.slot === next.length
                  ? tr(' · 放在最后')
                  : tr(' · 放在「{name}」前', { name: tr(library[next[ghost.slot].id][1]) })
                : tr(' · 拖到左侧')}
          </div>
        )}
      </div>
      <footer className="sa-actions dm-done">
        <button
          className="sa-btn dm-default"
          type="button"
          onClick={() => apply(layouts.default, '已还原简洁布局，保存后生效')}
        >
          {tr('恢复默认')}
        </button>
        <button type="button" className="sa-btn" onClick={close}>
          {tr('取消')}
        </button>
        <button type="button" className="sa-btn primary" onClick={() => save(next)}>
          <Check size={14} />
          {tr('保存布局')}
        </button>
      </footer>
    </Modal>
  )
}
