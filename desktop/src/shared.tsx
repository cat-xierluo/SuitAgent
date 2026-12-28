import { t, locale } from './i18n'
import { useEffect, useRef, type ReactNode, type KeyboardEventHandler } from 'react'
import {
  X,
  FolderOpen,
  CalendarClock,
  Clock3,
  FileText,
  ChevronRight,
  ArrowUpRight,
  NotebookPen,
  FilePlus2,
} from './icons'
import { dateTime as originalDateTime, stamp as originalStamp, statusNames } from './model'
import type { Branch, FileRef, Matter, CalendarEntry, RecordEntry } from './types'

// These formatters affect presentation only; stored dates and timestamps stay unchanged.
export function displayDateTime(value: string) {
  if (locale() === 'zh-CN' || !value) return originalDateTime(value)
  const date = new Date(value.length === 10 ? value + 'T00:00:00' : value)
  if (Number.isNaN(date.getTime())) return originalDateTime(value)
  return new Intl.DateTimeFormat(locale(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    ...(value.length > 10 ? ({ hour: '2-digit', minute: '2-digit' } as const) : {}),
  }).format(date)
}
export function displayStamp(value: string) {
  if (locale() === 'zh-CN') return originalStamp(value)
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? ''
    : new Intl.DateTimeFormat(locale(), {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }).format(date)
}

export type CaseActions = {
  agents: (id: string, branchId?: string, ref?: FileRef, taskId?: string) => void
  open: (id: string, branchId?: string, review?: RecordEntry) => void
  onDate: (day: string, id?: string) => void
  openEvent: (id: string, bid: string, event?: CalendarEntry) => void
  peek: (id: string) => void
  log: (m: Matter, b?: Branch, ref?: FileRef) => void
  branch: (m: Matter, b?: Branch) => void
  edit: (m: Matter) => void
  reveal: (id?: string) => void
  accept: (m: Matter) => void
}
export function Modal({
  title,
  subtitle,
  close,
  blocked,
  onKeyDown,
  children,
  wide = false,
  side = false,
}: {
  title: string
  subtitle?: string
  close: () => void
  blocked?: boolean
  onKeyDown?: KeyboardEventHandler<HTMLDialogElement>
  children: ReactNode
  wide?: boolean
  side?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!,
      previous = document.activeElement
    el.showModal()
    const target = el.querySelector<HTMLElement>('[data-focus]')
    target?.focus()
    return () => {
      el.close()
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog
      className={'sa-modal' + (wide ? ' wide' : '') + (side ? ' drawer' : '')}
      ref={ref}
      aria-label={title}
      onKeyDown={onKeyDown}
      onCancel={(e) => {
        e.preventDefault()
        if (!blocked) close()
      }}
      onClick={(e) => {
        if (e.target === ref.current && !blocked && !ref.current?.querySelector('form')) close()
      }}
    >
      <div className="sa-dialog-inner">
        <header>
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button type="button" className="sa-icon" aria-label={t('关闭')} onClick={close} disabled={blocked}>
            <X size={18} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  )
}

export function Pill({ children, tone = '' }: { children: ReactNode; tone?: string }) {
  return <span className={'sa-pill ' + tone}>{children}</span>
}
export function Source({ m, reveal }: { m: Matter; reveal: CaseActions['reveal'] }) {
  return (
    <button className="sa-btn" title={m.path} onClick={() => reveal(m.id)}>
      <FolderOpen size={15} />
      {t('案卷目录')}
    </button>
  )
}

export function Records({
  m,
  branch,
  limit,
  reference,
}: {
  m: Matter
  branch?: string
  limit?: number
  reference?: (ref: FileRef, bid: string, decision?: string) => void
}) {
  const all = m.records.filter((r) => !branch || r.branchId === branch)
  if (!all.length) return <div className="sa-empty small">{t('还没有工作记录')}</div>
  return (
    <ol className="sa-timeline">
      {all.slice(0, limit).map((r) => (
        <li key={r.id}>
          <div className="sa-flex sa-muted">
            <span>{displayStamp(r.createdAt)}</span>
            <span>{m.branches.find((b) => b.id === r.branchId)?.name}</span>
            <span>{r.actor}</span>
            {!!r.minutes && (
              <span className="sa-flex">
                <Clock3 size={12} />
                {t('{n} 分钟', { n: r.minutes })}
              </span>
            )}
          </div>
          <p>{r.note}</p>
          {r.reference && (
            <button
              className="sa-link sa-cut"
              disabled={!reference}
              onClick={() => reference?.(r.reference!, r.branchId, r.review ? r.id : undefined)}
            >
              <FileText size={13} />
              {r.reference.path}
              {r.reference.page ? t(' · 第 {n} 页', { n: r.reference.page }) : ''}
              <ArrowUpRight size={13} />
            </button>
          )}
        </li>
      ))}
    </ol>
  )
}

export function BranchPanel({
  m,
  b,
  a,
  compact,
  focus,
  choose,
}: {
  m: Matter
  b: Branch
  a: CaseActions
  compact?: boolean
  focus?: boolean
  choose?: () => void
}) {
  return (
    <article className={'sa-branch' + (focus ? ' picked' : '') + (b.done ? ' done' : '')}>
      <header className="sa-between">
        <div className="sa-flex">
          <button className="sa-titlelink" onClick={choose ?? (() => a.open(m.id, b.id))}>
            {b.name}
            <ChevronRight size={14} />
          </button>
          <Pill tone={b.done ? '' : 'green'}>{b.done ? t('已结束') : b.stage || t('待跟进')}</Pill>
        </div>
        <span className="sa-muted">{b.owner || t('未分派')}</span>
      </header>
      <p>{b.next || t('待补充下一步')}</p>
      {!!b.blocker && <div className="sa-alertline">{t('卡点 · {text}', { text: b.blocker })}</div>}
      <footer className="sa-between">
        <span className="sa-flex sa-muted">
          {(b.reviewAt || b.due) && <CalendarClock size={14} />}
          {b.reviewAt ? t('回看 {date}', { date: displayDateTime(b.reviewAt) }) : ''}
          {b.due ? t(' 期限 {date}', { date: displayDateTime(b.due) }) : ''}
        </span>
        {m.writable && (
          <div className="sa-flex">
            {!compact && (
              <button className="sa-link" onClick={() => a.branch(m, b)}>
                {t('改进度')}
              </button>
            )}
            <button className="sa-link" onClick={() => a.log(m, b)}>
              <NotebookPen size={13} />
              {t('记工作')}
            </button>
          </div>
        )}
      </footer>
    </article>
  )
}

export function Peek({ m, a, close }: { m: Matter; a: CaseActions; close: () => void }) {
  return (
    <Modal
      title={m.name}
      subtitle={[m.client || t('客户待补'), t(m.kind), t(statusNames[m.status])].join(' · ')}
      close={close}
      side
    >
      <div className="sa-modal-body sa-scroll">
        {m.error && <div className="sa-error">{m.error}</div>}
        <div className="sa-subhead">
          <h3>{t('进展与下一步')}</h3>
        </div>
        <div className="sa-stack">
          {m.branches.map((b) => (
            <BranchPanel key={b.id} m={m} b={b} a={a} compact />
          ))}
        </div>
        <div className="sa-subhead">
          <h3>{t('最近记录')}</h3>
        </div>
        <Records m={m} limit={4} />
      </div>
      <footer className="sa-actions">
        <Source m={m} reveal={a.reveal} />
        {m.writable && m.status !== 'archived' && (
          <button className="sa-btn" onClick={() => a.agents(m.id)}>
            {t('交给助理')}
          </button>
        )}
        <button className="sa-btn primary" onClick={() => a.open(m.id)}>
          {t('打开全案')}
          <ArrowUpRight size={15} />
        </button>
      </footer>
    </Modal>
  )
}
export function EmptyStart({
  create,
  connect,
  demo,
}: {
  create: () => void
  connect: () => void
  demo: () => void
}) {
  return (
    <div className="sa-start">
      <img src="/mark.svg" width={52} height={52} />
      <h1>{t('从第一份案卷开始')}</h1>
      <p>{t('文件留在本机。每宗案卷可以独立打开，案件进展在这里汇总。')}</p>
      <div className="sa-start-options">
        <button onClick={connect}>
          <FolderOpen size={23} />
          <div>
            <h3>{t('连接已有案卷')}</h3>
            <p>{t('选一个案件文件夹，先看材料和已有台账。')}</p>
          </div>
          <ChevronRight size={19} />
        </button>
        <button onClick={create}>
          <FilePlus2 size={23} />
          <div>
            <h3>{t('从一次接谈开始')}</h3>
            <p>{t('为诉讼或非诉事项新建目录，受托状态单独确认。')}</p>
          </div>
          <ChevronRight size={19} />
        </button>
        <button onClick={demo}>
          <NotebookPen size={23} />
          <div>
            <h3>{t('用虚构案卷体验')}</h3>
            <p>{t('试办四宗事项，和个人工作区分开保存。')}</p>
          </div>
          <ChevronRight size={19} />
        </button>
      </div>
    </div>
  )
}
