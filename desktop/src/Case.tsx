import { t } from './i18n'
import { lazy, Suspense, useState, useEffect, useRef } from 'react'
import { open as pick } from '@tauri-apps/plugin-dialog'
import { ArrowRight, Bot, BookOpen, BookMarked, CalendarPlus, Files } from './icons'
import Reconnect from './Reconnect'
import FilingEntry from './features/filing'
import { Reviews, ReviewDock, activeReviews } from './Review'
const Editor = lazy(() => import('./features/editor'))
const Reader = lazy(() => import('./features/reader'))
import {
  ChartNoAxesGantt,
  ChevronLeft,
  Check,
  ClipboardList,
  NotebookPen,
  PencilLine,
  Plus,
  ScrollText,
} from './icons'
import type { Attention, Tab } from './model'
import { AttentionPanel } from './AttentionPanel'
import { CaseContacts } from './features/case-contacts'
import { errorText, statusNames } from './model'
import { BranchPanel, Records, Source, Pill, displayDateTime, displayStamp, type CaseActions } from './shared'
import type { Matter, Features, CalendarEntry, FileRef, LabelDraft } from './types'
type CaseProps = Features & {
  reviewRefresh: () => Promise<void>
  demo: boolean
  activeCase: boolean
  workspace: string
  caseContactScope?: string | null
  attention: Attention[]
  attentionProblem: boolean
  onAttentionDirty: (branch: string, dirty: boolean) => void
  attentionFocus?: { branch: string; seq: number }
  onDirty: (value: boolean) => void
  onReviewDirty: (value: boolean) => void
  onLabels: (first?: string) => void
  events: CalendarEntry[]
  m: Matter
  tab: Tab
  a: CaseActions
  back: () => void
  setTab: (delta: Partial<Tab>) => void
}
export function CaseView({
  demo,
  activeCase,
  workspace,
  caseContactScope,
  attention,
  attentionProblem,
  onAttentionDirty,
  attentionFocus,
  m,
  tab,
  a,
  back,
  setTab,
  events,
  onDirty,
  onReviewDirty,
  reviewRefresh,
  onLabels,
  execute,
  refresh,
  notify,
}: CaseProps) {
  const labelDrafts = useRef(new Map<string, LabelDraft>())
  // A close guard can return to a different reader while the save is in flight.
  // Retain the operation and its refresh target for the lifetime of this case.
  const refreshLabels = useRef<(() => Promise<void>) | undefined>(undefined)
  const [labelsPending, setLabelsPending] = useState(false)
  const documentDirty = useRef(!!tab.dirty)
  const reviewDirty = useRef(false)
  function markDirty(part: 'document' | 'review', value: boolean) {
    if (part === 'document') documentDirty.current = value
    else {
      reviewDirty.current = value
      onReviewDirty(value)
    }
    onDirty(documentDirty.current || reviewDirty.current)
  }
  const features = { execute, refresh, notify }
  const [writing, setWriting] = useState(tab.section === 'write')
  useEffect(() => {
    if (tab.section === 'write') setWriting(true)
  }, [tab.section])
  function write(path: string) {
    if (tab.dirty && tab.doc?.path !== path) {
      setTab({ section: 'write' })
      return notify(t('请先保存正在编辑的文书，再打开另一份。'), 'error')
    }
    setTab({ section: 'write', doc: { path } })
  }
  const [seen, markSeen] = useState(tab.section === 'read')
  useEffect(() => {
    if (tab.section === 'read') markSeen(true)
  }, [tab.section])
  function read(ref: FileRef, bid?: string, decision?: string) {
    if (reviewDirty.current) return notify(t('复核意见尚未保存，请先处理当前意见。'), 'error')
    setTab({
      section: 'read',
      branchId: bid,
      ref,
      position: undefined,
      strictVersion: false,
      resumeReview: undefined,
      refKey: Date.now(),
      decision,
    })
  }
  function review(ref: FileRef, submit = false) {
    if (reviewDirty.current) return notify(t('复核意见尚未保存，请先处理当前意见。'), 'error')
    if (!m.writable) return notify(t('卷宗只读，请先接管或核对原件'), 'error')
    setTab({
      section: 'read',
      ref,
      position: undefined,
      strictVersion: false,
      resumeReview: undefined,
      decision: submit ? 'submit' : 'new',
      refKey: Date.now(),
    })
  }
  async function importFiles() {
    try {
      const sources = await pick({ multiple: true, title: t('复制材料到本案的 00 收件') })
      if (!sources?.length) return
      const r = await execute<{
        saved: { path: string; created: boolean }[]
        rejected: { name: string; reason: string }[]
      }>('file.import', { id: m.id, revision: m.revision, sources })
      const added = r.saved.filter((f) => f.created).length
      if (r.saved[0]) read({ path: r.saved[0].path }, tab.branchId)
      notify(
        t('已添加 {added} 件', { added }) +
          (r.saved.length > added ? t('，重复 {n} 件', { n: r.saved.length - added }) : '') +
          (r.rejected.length
            ? t('，{n} 件未复制。{name} · {reason}', {
                n: r.rejected.length,
                name: r.rejected[0].name,
                reason: r.rejected[0].reason,
              })
            : ''),
        r.rejected.length ? 'error' : 'success',
      )
    } catch (e) {
      notify(errorText(e), 'error')
    }
  }
  const lines = m.branches
  const focus = lines.find((b) => b.id === tab.branchId)
  const [only, filter] = useState(false)
  const minutes = m.records.reduce((n, r) => n + r.minutes, 0)
  const section = tab.section || 'overview'
  const tasks = activeReviews(m).filter(
    (r) => r.review?.action === '提交' && (!focus || r.branchId === focus.id),
  )
  const dock = !!tab.decision && !!tab.ref
  const resumeReview = activeReviews(m).find(
    (r) =>
      r.id === tab.resumeReview &&
      r.reference?.path === tab.position?.path &&
      r.reference?.version === tab.position?.version,
  )
  const tabs = [
    ['overview', '全案概览', ChartNoAxesGantt],
    ['read', m.kind === '诉讼' ? '阅卷与办理' : '来件与条款', BookOpen],
    ['write', '文书写作', PencilLine],
    ['reviews', '成果与复核', BookMarked],
    ['records', '工作记录', ClipboardList],
  ] as const
  function select(id?: string) {
    setTab({ branchId: id })
    filter(!!id)
  }
  return (
    <div className="sa-case">
      <header className="sa-case-head">
        <div className="sa-between">
          <div className="sa-flex">
            <button className="sa-icon" title={t('返回来源')} onClick={back}>
              <ChevronLeft size={18} />
            </button>
            <h1 className="sa-cut" title={m.name}>
              {m.name}
            </h1>
            <Pill tone={m.status === 'active' ? 'green' : ''}>{t(statusNames[m.status])}</Pill>
          </div>
          <div className="sa-flex">
            <Source m={m} reveal={a.reveal} />
            {m.writable && m.status !== 'archived' && (
              <button className="sa-btn" onClick={() => a.agents(m.id, focus?.id)}>
                <Bot size={16} />
                {t('交给助理')}
              </button>
            )}
            {m.writable && (
              <button className="sa-btn primary" onClick={() => a.log(m, focus)}>
                <NotebookPen size={15} />
                {t('记工作')}
              </button>
            )}
            {m.revision === 0 && (
              <button className="sa-btn primary" onClick={() => a.edit(m)}>
                {t('接管原卷')}
              </button>
            )}
          </div>
        </div>
        <div className="sa-meta">
          <span>{m.client || t('客户待补')}</span>
          <i />
          {t(m.kind)}
          <i />
          {m.accepted ? t('已受托') : t('接谈中')}
          {m.updatedAt && (
            <>
              <i />
              {t('更新于 {date}', { date: displayStamp(m.updatedAt) })}
            </>
          )}
        </div>
        <nav className="sa-sectiontabs">
          {tabs.map(([key, label, Icon]) => (
            <button
              key={key}
              className={key === section ? 'on' : ''}
              onClick={() => setTab({ section: key })}
            >
              <Icon size={15} />
              {t(label)}
              {key === 'reviews' && tasks.length > 0 && <span className="sa-count">{tasks.length}</span>}
              {key === 'records' && <span className="sa-count">{m.records.length}</span>}
            </button>
          ))}
          {lines.length > 1 && (
            <select
              disabled={section === 'read' && dock}
              aria-label={t('当前程序')}
              value={focus?.id || ''}
              onChange={(e) => select(e.target.value || undefined)}
            >
              <option value="">{t('全部程序')}</option>
              {lines.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          )}
        </nav>
      </header>
      {m.error && (
        <div className="sa-error">
          {m.error === '案卷目录身份已变化，请核对原件及副本'
            ? t('案卷目录身份已变化，请核对原件及副本')
            : m.error + '。'}{' '}
          {m.revision ? t('下方只展示上次成功读取的进展。') : t('原件保持不动。')}
          {!demo &&
            m.revision > 0 &&
            (m.error.includes('目录不可用') || m.error.includes('目录身份已变化')) &&
            !tab.dirty &&
            !tab.unsavedLabels && (
              <Reconnect
                {...features}
                matter={m}
                mode={m.error.includes('目录不可用') ? 'relocate' : 'original'}
                onDone={() =>
                  setTab({ refKey: Date.now(), section: 'overview', decision: undefined, ref: undefined })
                }
              />
            )}
        </div>
      )}
      <div className="sa-scroll sa-case-scroll" hidden={section !== 'overview'}>
        <div className="sa-day-grid">
          <div className="sa-stack">
            {tasks.map((r) => (
              <button
                className="sa-next-review"
                key={r.id}
                onClick={() => read(r.reference!, r.branchId, r.id)}
              >
                <BookMarked size={17} />
                <span>{r.review?.subject}</span>
                <strong>
                  {t('对照复核')} <ArrowRight size={14} />
                </strong>
              </button>
            ))}
            <section className="sa-sector">
              <header>
                <h2>
                  {t('程序与进展')}
                  <span className="sa-count">{lines.length}</span>
                </h2>
                {m.writable && (
                  <button className="sa-link" onClick={() => a.branch(m)}>
                    <Plus size={15} />
                    {t('新增程序')}
                  </button>
                )}
              </header>
              {lines.map((b) => (
                <div key={b.id}>
                  <BranchPanel
                    key={b.id}
                    m={m}
                    b={b}
                    a={a}
                    choose={() => select(focus?.id === b.id ? undefined : b.id)}
                    focus={focus?.id === b.id}
                  />
                  <AttentionPanel
                    key={m.id + ':' + b.id}
                    m={m}
                    b={b}
                    value={attention.find((x) => x.id === m.id && x.branchId === b.id)}
                    unavailable={attentionProblem}
                    onDirty={(dirty) => onAttentionDirty(b.id, dirty)}
                    focusSeq={attentionFocus?.branch === b.id ? attentionFocus.seq : undefined}
                    {...features}
                  />
                </div>
              ))}
              {!lines.length && <div className="sa-empty">{t('接管后可以登记程序、进度和回看日')}</div>}
            </section>
            {!demo && activeCase && section === 'overview' && lines.length > 0 && (
              <CaseContacts
                key={JSON.stringify([
                  workspace,
                  caseContactScope,
                  m.id,
                  m.path,
                  m.status,
                  m.error,
                  m.writable,
                  lines.map((b) => [b.id, b.done]),
                ])}
                m={m}
                workspace={workspace}
                scope={caseContactScope}
                refresh={refresh}
              />
            )}
            <section className="sa-sector">
              <header>
                <h2>
                  {focus ? focus.name + ' · ' : ''}
                  {t('近期工作')}
                </h2>
                <button
                  className="sa-link"
                  onClick={() => {
                    filter(!!focus)
                    setTab({ section: 'records' })
                  }}
                >
                  {t('全部记录')}
                </button>
              </header>
              <Records m={m} branch={focus?.id} limit={4} reference={read} />
            </section>
          </div>
          <aside className="sa-stack">
            <section className="sa-sector sa-detail">
              <header>
                <h2>
                  <ScrollText size={16} />
                  {t('委托管理')}
                </h2>
                {m.writable && (
                  <button className="sa-link" onClick={() => a.edit(m)}>
                    <PencilLine size={14} />
                    {t('编辑')}
                  </button>
                )}
              </header>
              <dl>
                <div>
                  <dt>{t('委托状态')}</dt>
                  <dd>
                    {m.accepted ? (
                      <Pill tone="green">
                        <Check size={11} />
                        {t('已受托')}
                      </Pill>
                    ) : m.writable ? (
                      <button className="sa-link" onClick={() => a.accept(m)}>
                        {t('确认受托')}
                      </button>
                    ) : (
                      t('待核')
                    )}
                  </dd>
                </div>
                <div>
                  <dt>{t('签约')}</dt>
                  <dd>
                    {['待核', '未完成', '已完成', '不适用'].includes(m.engagement?.contract || '待核')
                      ? t(m.engagement?.contract || '待核')
                      : m.engagement.contract}
                  </dd>
                </div>
                <div>
                  <dt>{t('付款')}</dt>
                  <dd>
                    {['待核', '未完成', '已完成', '不适用'].includes(m.engagement?.payment || '待核')
                      ? t(m.engagement?.payment || '待核')
                      : m.engagement.payment}
                  </dd>
                </div>
                <div>
                  <dt>{t('律所立案')}</dt>
                  <dd>
                    {['待核', '未完成', '已完成', '不适用'].includes(m.engagement?.firm || '待核')
                      ? t(m.engagement?.firm || '待核')
                      : m.engagement.firm}
                  </dd>
                </div>
              </dl>
              {demo && <FilingEntry {...features} m={m} branchId={focus?.id} />}
            </section>
            <section className="sa-sector sa-detail">
              <header>
                <h2>{t('案内日程')}</h2>
                {m.writable && (
                  <button
                    className="sa-link"
                    onClick={() => a.openEvent(m.id, focus?.id || (lines.length === 1 ? lines[0].id : ''))}
                  >
                    <CalendarPlus size={14} />
                    {t('庭期与期限')}
                  </button>
                )}
              </header>
              {events.map((e) => (
                <button
                  className="sa-appointment"
                  key={e.id}
                  onClick={() =>
                    ['庭审', '期限'].includes(e.kind)
                      ? a.openEvent(m.id, e.branchId, e)
                      : a.onDate(e.start, e.id)
                  }
                >
                  <span>
                    {e.title}
                    <small>
                      {t(e.kind)} · {displayDateTime(e.start)}
                    </small>
                    {e.remindAt && (
                      <small className={e.reminderError ? 'sa-alertline' : ''}>
                        {e.reminderError || e.reminderState || t('提醒待安排')}
                      </small>
                    )}
                  </span>
                </button>
              ))}
              {!events.length && <div className="sa-empty small">{t('尚未安排庭期或独立日程')}</div>}
            </section>
            <section className="sa-sector sa-detail">
              <header>
                <h2>{t('本案投入')}</h2>
              </header>
              <dl>
                <div>
                  <dt>{t('已记工时')}</dt>
                  <dd>{t('{n} 分钟', { n: minutes })}</dd>
                </div>
                <div>
                  <dt>{t('工作记录')}</dt>
                  <dd>{t('{n} 条', { n: m.records.length })}</dd>
                </div>
                <div>
                  <dt>{t('台账修订')}</dt>
                  <dd>{m.revision ? t('第 {n} 版', { n: m.revision }) : t('未接管')}</dd>
                </div>
              </dl>
            </section>
          </aside>
        </div>
      </div>
      <div className="sa-case-scroll sa-scroll" hidden={section !== 'reviews'}>
        <Reviews m={m} branch={focus?.id} read={read} execute={execute} visible={section === 'reviews'} />
      </div>
      {section === 'read' && !dock && resumeReview && (
        <div className="sa-resume" role="status">
          <span>{t('上次复核：{subject}', { subject: resumeReview.review?.subject || '' })}</span>
          <button
            className="sa-btn"
            onClick={() =>
              setTab({
                ref: resumeReview.reference,
                decision: resumeReview.id,
                resumeReview: undefined,
                refKey: Date.now(),
              })
            }
          >
            {t('查看复核条目')}
          </button>
        </div>
      )}
      <div className="sa-read" hidden={section !== 'read'}>
        {(seen || section === 'read') && (
          <Suspense fallback={<div className="sa-empty">{t('正在打开阅卷工具…')}</div>}>
            <Reader
              key={tab.refKey || 0}
              {...features}
              matter={m}
              branchId={focus?.id || ''}
              initial={tab.ref}
              onPosition={(position) => setTab({ position })}
              strictVersion={tab.strictVersion}
              onEdit={write}
              onReview={review}
              onFiles={importFiles}
              onAgent={
                m.writable && m.status !== 'archived' ? (ref) => a.agents(m.id, focus?.id, ref) : undefined
              }
              drafts={labelDrafts.current}
              onLabels={onLabels}
              refreshLabels={refreshLabels}
              labelsPending={labelsPending}
              setLabelsPending={setLabelsPending}
              lockedDoc={tab.doc?.path}
              collapsed={dock}
            />
          </Suspense>
        )}
        {dock && tab.ref && (
          <ReviewDock
            {...features}
            refresh={reviewRefresh}
            key={tab.refKey}
            referral={tab.ref}
            m={m}
            branchId={focus?.id}
            submit={tab.decision === 'submit'}
            onDraftDirty={(v) => markDirty('review', v)}
            draftId={tab.decision?.startsWith('draft:') ? tab.decision.split(':')[1] : undefined}
            record={m.records.find(
              (r) =>
                r.id === (tab.decision?.startsWith('draft:') ? tab.decision.split(':')[2] : tab.decision),
            )}
            close={() => setTab({ decision: undefined })}
            finish={(msg) => {
              setTab({ decision: undefined, section: 'reviews' })
              notify(msg)
            }}
          />
        )}
      </div>
      <div className="sa-write" hidden={section !== 'write'}>
        {(writing || section === 'write') && (
          <Suspense fallback={<div className="sa-empty">{t('正在打开文书编辑器…')}</div>}>
            <Editor
              {...features}
              matter={m}
              branchId={focus?.id || ''}
              initial={tab.doc}
              onDirty={(v) => markDirty('document', v)}
              onPath={(path) => setTab({ doc: path ? { path } : undefined })}
              onReview={(ref) => review(ref, true)}
              onAgentCorrection={
                m.writable && m.status !== 'archived' && focus?.id
                  ? (ref) => a.agents(m.id, focus.id, { ...ref, correctionTarget: true } as FileRef)
                  : undefined
              }
              onRead={(ref) =>
                ref
                  ? read(ref, focus?.id)
                  : setTab({ section: 'read', ref: undefined, decision: undefined, refKey: Date.now() })
              }
            />
          </Suspense>
        )}
      </div>
      <div hidden={section !== 'records'} className="sa-case-scroll sa-scroll">
        <section className="sa-sector">
          <header>
            <h2>{t('工作记录')}</h2>
            {focus && (
              <label className="sa-checkbox">
                <input type="checkbox" checked={only} onChange={(e) => filter(e.target.checked)} />
                {t('只看{name}', { name: focus.name })}
              </label>
            )}
          </header>
          <Records m={m} branch={only ? focus?.id : undefined} reference={read} />
        </section>
      </div>
    </div>
  )
}
