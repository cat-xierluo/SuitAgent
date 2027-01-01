import { t } from '../../i18n'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  Bot,
  BriefcaseBusiness,
  CalendarDays,
  FileSpreadsheet,
  FileText,
  ChevronRight,
  Clock3,
  Folders,
  Ellipsis,
  MessageSquareText,
  PanelsTopLeft,
  Pin,
  PinOff,
  RotateCcw,
  SlidersHorizontal,
  SunMedium,
} from '../../icons'
import { errorText, type Snapshot, type SidebarPreferences } from '../../model'
import type { Features } from '../../types'
import './navigation.css'

export const destinations = [
  { key: 'home', label: 'Agent 首页', icon: MessageSquareText },
  { key: 'today', label: '今日工作', icon: SunMedium },
  { key: 'cases', label: '案件总表', icon: BriefcaseBusiness },
  { key: 'projects', label: '专项管理台', icon: PanelsTopLeft },
  { key: 'files', label: '案卷文件', icon: Folders },
  { key: 'calendar', label: '工作日历', icon: CalendarDays },
  { key: 'agents', label: '助理任务', icon: Bot },
  { key: 'legal-tools', label: '法律工具箱', icon: FileSpreadsheet },
] as const

// This local-only entry is deliberately not part of settings.sidebar.update's
// supported persisted page IDs. It does not get a pin control until the kernel
// contract and downgrade path are adopted together.
export const contextDestination = { key: 'context-source', label: '本机上下文材料', icon: FileText } as const
type Item = (typeof destinations)[number]
type Change = Pick<Partial<SidebarPreferences>, 'hidden' | 'showRecent'>

export function useSidebar(
  data: Snapshot | null,
  { execute, notify, refresh }: Features,
  onSaved: (value: SidebarPreferences) => void,
) {
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const pref = data?.sidebar
  const problem = !!data && (!pref || !!data.sidebarProblem)
  const hidden = pref?.hidden ?? []
  const showRecent = pref?.showRecent ?? false
  const save = async (patch: Change) => {
    if (saving.current || !pref || problem) return false
    saving.current = true
    setBusy(true)
    try {
      const value = await execute<SidebarPreferences>('settings.sidebar.update', {
        revision: pref.revision,
        ...patch,
      })
      onSaved(value)
      return true
    } catch (e) {
      notify(t('未能保存侧栏设置。{error}', { error: errorText(e) }), 'error')
      await refresh()
      return false
    } finally {
      saving.current = false
      setBusy(false)
    }
  }
  const toggle = (key: Item['key']) =>
    save({ hidden: hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key] })
  return { hidden, showRecent, busy, problem, save, toggle }
}
type Controller = ReturnType<typeof useSidebar>

type MenuProps = {
  active: string
  sidebar: Controller
  badges: Record<string, number>
  visit: (id: string) => void
  manage: () => void
  notify: Features['notify']
}

export function SideMenu({ active, sidebar, badges, visit, manage, notify }: MenuProps) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const primary = destinations.filter((d) => !sidebar.hidden.includes(d.key))
  const extra = destinations.filter((d) => sidebar.hidden.includes(d.key))
  const current = extra.find((d) => d.key === active)
  const close = useCallback((returnFocus = false) => {
    setOpen(false)
    if (returnFocus) anchor.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => close(), [active, close])
  useLayoutEffect(() => {
    if (!open) return
    const box = panel.current
    const trigger = anchor.current
    if (!box || !trigger) return
    const place = () => {
      const rect = trigger.getBoundingClientRect()
      const top = Math.max(10, Math.min(rect.top - 12, window.innerHeight - box.offsetHeight - 12))
      box.style.top = top + 'px'
      box.style.left = Math.max(8, Math.min(rect.right + 14, window.innerWidth - box.offsetWidth - 8)) + 'px'
    }
    const outside = (e: Event) => {
      if (e.target instanceof Node && !box.contains(e.target) && !trigger.contains(e.target)) close()
    }
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close(true)
      }
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(box)
    observer.observe(trigger)
    window.addEventListener('resize', place)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape, true)
    box
      .querySelector<HTMLButtonElement>('[aria-current=page], .sn-open, .sn-manage')
      ?.focus({ preventScroll: true })
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape, true)
    }
  }, [open, close])

  function move(e: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.sn-open, .sn-manage')]
    const index = rows.indexOf(document.activeElement as HTMLButtonElement)
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? rows.length - 1
          : (index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
    e.preventDefault()
    rows[next].focus()
  }
  async function pin(item: Item, visible: boolean) {
    const hadFocus = document.activeElement
    if (!(await sidebar.toggle(item.key))) return
    if (visible) {
      close(true)
      notify(t('「{name}」已放回侧栏', { name: t(item.label) }))
    } else {
      if (document.activeElement === hadFocus || document.activeElement === document.body)
        anchor.current?.focus({ preventScroll: true })
      notify(t('「{name}」已移入「更多」', { name: t(item.label) }))
    }
  }
  function page(item: Item, inMore = false) {
    const { key, label, icon: Icon } = item
    const action = t(inMore ? '将{name}放回侧栏' : '将{name}移入更多', { name: t(label) })
    return (
      <div className="sn-item" key={key} data-page={key}>
        <button
          className={'sn-open' + (active === key ? ' active' : '')}
          aria-current={active === key ? 'page' : undefined}
          onClick={() => {
            close(inMore)
            visit(key)
          }}
          aria-label={t(label)}
          title={t(label)}
        >
          <span className="dm-nav-mark" aria-hidden="true">
            <Icon size={19} />
          </span>
          <span>{t(label)}</span>
          {!!badges[key] && <small>{badges[key]}</small>}
        </button>
        {!sidebar.problem && (
          <button
            type="button"
            className="sn-pin"
            title={action}
            aria-label={action}
            aria-disabled={sidebar.busy}
            onClick={() => void pin(item, inMore)}
          >
            {inMore ? <Pin size={14} /> : <PinOff size={14} />}
          </button>
        )}
      </div>
    )
  }
  return (
    <div className="sn-container">
      <nav className="sa-nav" aria-label={t('业务导航')}>
        {primary.map((d) => page(d))}
        <div className="sn-item" data-page={contextDestination.key}>
          <button
            type="button"
            className={'sn-open' + (active === contextDestination.key ? ' active' : '')}
            aria-current={active === contextDestination.key ? 'page' : undefined}
            onClick={() => visit(contextDestination.key)}
            aria-label={t(contextDestination.label)}
            title={t(contextDestination.label)}
          >
            <span className="dm-nav-mark" aria-hidden="true">
              <contextDestination.icon size={19} />
            </span>
            <span>{t(contextDestination.label)}</span>
          </button>
        </div>
        <button
          type="button"
          aria-label={t('更多')}
          className={'sn-trigger' + (current ? ' active' : '')}
          title={current ? t('更多 · {name}', { name: t(current.label) }) : t('更多功能与侧栏管理')}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={open ? 'sa-more-panel' : undefined}
          ref={anchor}
          onClick={() => setOpen(!open)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setOpen(true)
            }
          }}
        >
          <span className="dm-nav-mark" aria-hidden="true">
            <Ellipsis size={19} />
          </span>
          <span>{current ? t('更多 · {name}', { name: t(current.label) }) : t('更多')}</span>
          {!current && !!extra.length && <small>{extra.length}</small>}
          {!current && !extra.length && <ChevronRight className="sn-chevron" size={13} />}
        </button>
      </nav>
      {open && (
        <div
          className="sn-more"
          role="dialog"
          aria-label={t('更多功能')}
          id="sa-more-panel"
          ref={panel}
          onKeyDown={move}
        >
          <strong>{t('更多功能')}</strong>
          <div className="sn-list">
            {extra.length ? (
              extra.map((d) => page(d, true))
            ) : (
              <p>{t('所有入口都在侧栏。可以把不常用的移到这里。')}</p>
            )}
          </div>
          <button
            className="sn-manage"
            onClick={() => {
              close(true)
              manage()
            }}
          >
            <SlidersHorizontal size={15} />
            {t('自定义侧栏')}
            <ChevronRight size={14} />
          </button>
        </div>
      )}
    </div>
  )
}

export function SidebarSettings({ sidebar }: { sidebar: Controller }) {
  const { hidden, showRecent, busy, problem } = sidebar
  return (
    <section className="sn-settings" aria-label={t('侧栏与导航')}>
      <div className="sn-heading">
        <div>
          <h2>{t('侧栏与导航')}</h2>
          <p>{t('把常用功能留在侧栏，其余可以从「更多」打开。只对当前工作区生效。')}</p>
        </div>
        <button
          className="sa-btn"
          onClick={() => void sidebar.save({ hidden: [], showRecent: true })}
          disabled={problem || busy || (!hidden.length && showRecent)}
        >
          <RotateCcw size={14} />
          {t('恢复默认')}
        </button>
      </div>
      {problem && (
        <p role="alert" className="sa-alertline">
          {t('无法读取侧栏偏好。已临时显示所有业务入口，原设置未覆盖。请刷新后再试。')}
        </p>
      )}
      <div className="sn-options">
        {destinations.map(({ key, label, icon: Icon }) => {
          const visible = !hidden.includes(key)
          return (
            <button
              key={key}
              type="button"
              role="switch"
              aria-checked={visible}
              aria-label={t(label)}
              disabled={problem}
              aria-disabled={busy || problem}
              onClick={() => void sidebar.toggle(key)}
            >
              <Icon size={17} />
              <span>{t(label)}</span>
              <small>{visible ? t('侧栏') : t('更多')}</small>
              <i aria-hidden="true" />
            </button>
          )
        })}
      </div>
      <div className="sn-options">
        <button
          type="button"
          role="switch"
          aria-checked={showRecent}
          disabled={problem}
          aria-disabled={busy || problem}
          aria-label={t('最近更新')}
          onClick={() => void sidebar.save({ showRecent: !showRecent })}
        >
          <Clock3 size={17} />
          <span>{t('最近更新')}</span>
          <small>{showRecent ? t('侧栏') : t('已隐藏')}</small>
          <i aria-hidden="true" />
        </button>
      </div>
      <p className="sn-hint">{t('本机上下文材料暂为固定入口，不参与侧栏偏好。')}</p>
      <p className="sn-hint">{t('收起入口不影响提醒、权限或助理任务。启动时仍从 Agent 首页开始。')}</p>
    </section>
  )
}
