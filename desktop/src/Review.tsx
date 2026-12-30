import { useState, useRef, useEffect, type FormEvent } from 'react'
import { ArrowUpRight, BookMarked, Check, CornerUpLeft, FileText, SendHorizontal, X } from './icons'
import { dayKey, dateTime, errorText, makeId, stamp } from './model'
import { Pill } from './shared'
import type { Execute, Features, FileRef, Matter, RecordEntry, Review } from './types'
import { t, locale } from './i18n'
import './review-drafts.css'

type ReviewDraft = {
  draftId: string
  id: string
  branchId: string
  recordId: string | null
  reference: FileRef
  action: Review['action']
  fields: Record<string, string>
  revision: number
  state: 'ready' | 'changed' | 'handled' | 'readonly'
}

function displayDate(value: string, withTime = false) {
  if (locale() === 'zh-CN') return withTime ? stamp(value) : dateTime(value)
  if (!value) return t('未定')
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  const date = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString(
    locale(),
    withTime || value.includes('T')
      ? { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
      : { year: 'numeric', month: 'short', day: 'numeric' },
  )
}

function displayProblem(value: string) {
  const prefix = '草稿读取失败：'
  return value.startsWith(prefix)
    ? t('草稿读取失败：{error}', { error: t(value.slice(prefix.length)) })
    : t(value)
}

function sameReference(a: FileRef, b: FileRef) {
  return (['path', 'version', 'page', 'quote', 'paragraph', 'highlight'] as const).every(
    (key) => a[key] === b[key],
  )
}

function samePosition(a: FileRef, b: FileRef) {
  return a.path === b.path && a.version === b.version && a.page === b.page
}

function sameSelection(a: FileRef, b: FileRef) {
  return samePosition(a, b) && a.quote === b.quote
}

// PDF text extraction can split the same words across visual lines.
const excerptText = (text: string) => text.trim().replace(/\s+/gu, ' ')

export function activeReviews(m: Matter) {
  const superseded = new Set(m.records.map((r) => r.review?.parentId).filter(Boolean))
  return m.records.filter((r) => r.review && r.reference && !superseded.has(r.id))
}
export function Reviews({
  m,
  branch,
  read,
  execute,
  visible,
}: {
  execute: Execute
  visible: boolean
  m: Matter
  branch?: string
  read: (ref: FileRef, bid: string, decision?: string) => void
}) {
  const [saved, setSaved] = useState<ReviewDraft[]>([])
  const [draftError, setDraftError] = useState('')
  useEffect(() => {
    if (!visible) return
    let live = true
    execute<ReviewDraft[]>('review.draft.list', { id: m.id })
      .then((v) => {
        if (live) {
          setSaved(v)
          setDraftError('')
        }
      })
      .catch((e) => {
        if (live) setDraftError(errorText(e))
      })
    return () => {
      live = false
    }
  }, [execute, m.id, visible])
  const rows = activeReviews(m).filter((r) => !branch || r.branchId === branch)
  return (
    <section className="sa-sector">
      <header>
        <h2>
          <BookMarked size={16} />
          {t('摘录与复核')}
          <span className="sa-count">{rows.length}</span>
        </h2>
        <span className="sa-muted">{t('意见及历次处理保留在工作记录')}</span>
      </header>
      {draftError && (
        <p className="sa-error" role="alert">
          {t('复核草稿读取失败：{error}', { error: draftError })}
        </p>
      )}
      {saved
        .filter((d) => !branch || d.branchId === branch)
        .map((d) => (
          <article className="sa-review-draft-row" key={d.draftId}>
            <div className="sa-between">
              <strong>{t('未提交的复核草稿 · {action}', { action: t(d.action) })}</strong>
              <button
                className="sa-link"
                onClick={() => read(d.reference, d.branchId, 'draft:' + d.draftId + ':' + (d.recordId || ''))}
              >
                {t('打开原位置')} <ArrowUpRight size={14} />
              </button>
            </div>
            <p>{d.fields.subject || d.reference.path}</p>
            <small>
              {d.reference.path} ·{' '}
              {d.state === 'ready'
                ? t('可继续核对')
                : d.state === 'handled'
                  ? t('原复核已处理，需重核')
                  : d.state === 'readonly'
                    ? t('案卷只读，需重核')
                    : t('原件变化或无法读取，需重核')}
            </small>
          </article>
        ))}
      {!rows.length && !saved.length && (
        <div className="sa-empty">
          <BookMarked size={25} />
          {t('在阅卷时选取文字或关联原页，即可留下摘录、提出复核。')}
        </div>
      )}
      {rows.map((row) => {
        const ref = row.reference!,
          r = row.review!
        return (
          <article key={row.id} className="sa-review-row">
            <div className="sa-between">
              <div className="sa-flex">
                <Pill tone={r.action === '退回' ? 'amber' : r.action === '摘录' ? '' : 'green'}>
                  {r.action === '提交'
                    ? t('待复核')
                    : r.action === '退回'
                      ? t('已退回')
                      : r.action === '通过'
                        ? t('已通过')
                        : t('摘录')}
                </Pill>
                <strong>{r.subject}</strong>
              </div>
              <button className="sa-link" onClick={() => read(ref, row.branchId, row.id)}>
                {r.action === '提交' ? t('对照复核') : t('查看原文')}
                <ArrowUpRight size={14} />
              </button>
            </div>
            <div className="sa-muted">
              {m.branches.find((b) => b.id === row.branchId)?.name} · {displayDate(row.createdAt, true)} ·{' '}
              {row.actor}
            </div>
            <p>{row.note}</p>
            {(ref.paragraph || ref.quote) && <div className="sa-quote">{ref.paragraph || ref.quote}</div>}
            <small className="sa-flex sa-muted">
              <FileText size={13} />
              {ref.path}
              {ref.page ? t(' · 第 {page} 页', { page: ref.page }) : ''}
            </small>
            {r.action === '退回' && (
              <p className="sa-alertline">
                {t('已交给 {owner} · {date} 回看 · 未向外发送', {
                  owner: r.owner || '',
                  date: displayDate(r.reviewAt!),
                })}
              </p>
            )}
          </article>
        )
      })}
    </section>
  )
}

// Compatibility for the existing workspace switch hook; drafts are scoped by the backend.
export function clearReviewDrafts() {}
export function ReviewDock({
  m,
  referral,
  opened,
  branchId,
  record,
  close,
  finish,
  execute,
  refresh,
  notify,
  submit,
  draftId,
  onDraftDirty,
}: {
  onDraftDirty: (dirty: boolean) => void
  draftId?: string
  submit?: boolean
  m: Matter
  referral: FileRef
  opened?: FileRef
  branchId?: string
  record?: RecordEntry
  close: () => void
  finish: (message: string) => void
} & Features) {
  const [base] = useState(m.revision)
  const previous = record?.review
  const historicalReference = record?.reference || referral
  const [replacement, setReplacement] = useState<FileRef>()
  const reference = replacement || referral
  const [changed, setChanged] = useState(false)
  const openedRef = useRef(opened)
  openedRef.current = opened
  const activeMatter = useRef(m.id)
  activeMatter.current = m.id
  const reviewedVersion =
    opened?.version &&
    opened.path === historicalReference.path &&
    opened.version !== historicalReference.version &&
    !sameReference(opened, reference)
      ? opened
      : undefined
  const replacementVisible = !replacement || (!!opened && sameSelection(opened, replacement))
  const [loading, setLoading] = useState(true)
  const [prior, setPrior] = useState<ReviewDraft>()
  const [loaded, setLoaded] = useState(false)
  const [candidates, setCandidates] = useState<ReviewDraft[]>([])
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [draftStatus, setDraftStatus] = useState('尚未保存草稿')
  const revision = useRef(0)
  const boundBranch = useRef(branchId || record?.branchId || '')
  const [branchLocked, setBranchLocked] = useState(!!draftId)
  const draftKey = useRef(draftId || 'review-draft-' + makeId())
  const queue = useRef<Promise<void>>(Promise.resolve())
  const sequence = useRef(0)
  const unsaved = useRef(false)
  const touched = useRef(false)
  const fields = useRef<Record<string, string>>({})
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const operation = useRef(false)
  const mounted = useRef(false)
  const [busy, setBusy] = useState(false)
  const latestAction = useRef<Review['action']>(pendingAction())
  function pendingAction(): Review['action'] {
    return previous?.action === '提交' ? '退回' : previous?.action === '退回' || submit ? '提交' : '摘录'
  }
  const pending = previous?.action === '提交' && !replacement
  const returned = previous?.action === '退回'
  const annotation = previous?.action === '摘录'
  const closed =
    previous?.action === '通过' ||
    annotation ||
    !m.writable ||
    m.status === 'archived' ||
    (!!record && !activeReviews(m).some((x) => x.id === record.id)) ||
    (!!prior && prior.state !== 'ready')
  const [action, choose] = useState<Review['action']>(pending ? '退回' : returned || submit ? '提交' : '摘录')
  const draftEligible = !!record || !!(referral.quote?.trim() || referral.paragraph?.trim())
  const dock = useRef<HTMLElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const [problem, setProblem] = useState('')
  const [readProblem, setReadProblem] = useState('')
  const [separateDraft, setSeparateDraft] = useState(false)
  function adopt(d: ReviewDraft) {
    revision.current = d.revision
    draftKey.current = d.draftId
    boundBranch.current = d.branchId
    fields.current = { ...d.fields }
    setPrior(d)
    if (record?.reference && !sameReference(record.reference, d.reference) && d.action === '提交')
      setReplacement(d.reference)
    setBranchLocked(true)
    latestAction.current = d.action
    choose(d.action)
    setCandidates([])
    setProblem('')
    setDraftStatus('已保存于本机 · 未提交')
    setLoaded(true)
  }
  useEffect(() => {
    let current = true
    setLoaded(false)
    setCandidates([])
    setProblem('')
    execute<ReviewDraft[]>('review.draft.list', { id: m.id })
      .then((all) => {
        if (!current) return
        const matches = all.filter(
          (d) =>
            d.id === m.id &&
            d.branchId === (record?.branchId || branchId) &&
            (d.recordId || undefined) === record?.id &&
            sameReference(d.reference, referral),
        )
        if (draftId) {
          const d = matches.find((x) => x.draftId === draftId)
          if (!d) throw new Error('草稿不存在或来源不匹配，请回到成果与复核重新读取。')
          adopt(d)
          return
        }
        const available = matches.filter((d) => d.state === 'ready' && !!d.reference.version)
        if (available.length === 1) adopt(available[0])
        else if (available.length > 1) setCandidates(available)
        else setLoaded(true)
      })
      .catch((e) => {
        if (current) setProblem('草稿读取失败：' + errorText(e))
      })
    return () => {
      current = false
    }
  }, [draftId, m.id, branchId, record?.id, referral, execute, loadAttempt])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])
  useEffect(() => {
    let current = true
    setLoading(true)
    setReadProblem('')
    setChanged(false)
    execute<{ version: string }>('file.read', { id: m.id, path: reference.path })
      .then((v) => {
        if (current) setChanged(v.version !== reference.version)
      })
      .catch((e) => {
        if (current) setReadProblem(errorText(e))
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [m.id, execute, reference, opened?.version])
  function remember(next: Review['action'] = action) {
    if (!form.current || closed || !loaded || operation.current) return
    touched.current = true
    ++sequence.current
    unsaved.current = true
    onDraftDirty(true)
    const data = Object.fromEntries(new FormData(form.current)) as Record<string, string>
    boundBranch.current =
      record?.branchId || data.branch || boundBranch.current || prior?.branchId || branchId || ''
    setBranchLocked(true)
    delete data.branch
    fields.current = { ...fields.current, ...data }
    latestAction.current = next
    if (timer.current) clearTimeout(timer.current)
    if (!draftEligible) {
      setDraftStatus('未选取精确引文，无法保存可恢复草稿')
      return
    }
    setDraftStatus('等待保存草稿…')
    timer.current = setTimeout(() => {
      void flush().catch(() => {})
    }, 600)
  }
  function flush() {
    if (timer.current) clearTimeout(timer.current)
    timer.current = undefined
    if (!unsaved.current || !draftEligible) return queue.current
    const serial = sequence.current
    const snapshot = { ...fields.current }
    const bid = boundBranch.current
    const selected = latestAction.current
    const key = draftKey.current
    const reference = replacement || referral
    setDraftStatus('正在保存草稿…')
    queue.current = queue.current
      .catch(() => {})
      .then(async () => {
        try {
          const result = await execute<{ revision: number }>('review.draft.put', {
            id: m.id,
            draftId: key,
            revision: revision.current,
            branchId: bid,
            recordId: record?.id || null,
            reference,
            action: selected,
            fields: snapshot,
          })
          revision.current = result.revision
          if (serial === sequence.current) {
            unsaved.current = false
            setSeparateDraft(false)
            if (!operation.current) onDraftDirty(false)
            setDraftStatus('已保存于本机 · 未提交')
            setProblem('')
          }
        } catch (e) {
          setDraftStatus('草稿未保存，请重试、另存或放弃本次输入')
          setProblem(errorText(e))
          throw e
        }
      })
    return queue.current
  }
  function startOperation() {
    if (operation.current) return false
    operation.current = true
    setBusy(true)
    onDraftDirty(true)
    return true
  }
  function endOperation() {
    operation.current = false
    if (!isCurrentCase()) return
    setBusy(false)
    onDraftDirty(unsaved.current)
  }
  function selection(next: Review['action']) {
    remember(next)
    choose(next)
  }
  async function dismiss() {
    if (!startOperation()) return
    try {
      await flush()
      if (unsaved.current) {
        setProblem('意见尚未保存，请重试、另存或放弃本次输入。')
        return
      }
      onDraftDirty(false)
      close()
    } catch {
      /* 保留输入与错误，允许重试或放弃 */
    } finally {
      endOperation()
    }
  }
  async function abandon() {
    if (!startOperation()) return
    if (timer.current) clearTimeout(timer.current)
    timer.current = undefined
    try {
      await queue.current
    } catch {
      /* 不删除或覆盖外部草稿 */
    }
    unsaved.current = false
    onDraftDirty(false)
    close()
    endOperation()
  }
  async function discard() {
    if (!prior || !startOperation()) return
    if (timer.current) clearTimeout(timer.current)
    timer.current = undefined
    try {
      await queue.current
      await execute('review.draft.delete', { id: m.id, draftId: prior.draftId, revision: revision.current })
      unsaved.current = false
      onDraftDirty(false)
      close()
      await refresh()
    } catch (e) {
      setProblem(errorText(e))
    } finally {
      endOperation()
    }
  }
  async function retry() {
    if (!startOperation()) return
    try {
      await flush()
    } catch {
      /* 状态已显示 */
    } finally {
      endOperation()
    }
  }
  async function saveAs() {
    if (!startOperation()) return
    if (timer.current) clearTimeout(timer.current)
    timer.current = undefined
    try {
      await queue.current
    } catch {
      /* 保留旧草稿 */
    }
    draftKey.current = 'review-draft-' + makeId()
    revision.current = 0
    setPrior(undefined)
    try {
      await flush()
    } catch {
      /* 状态已显示 */
    } finally {
      endOperation()
    }
  }
  function isCurrentCase() {
    return mounted.current && activeMatter.current === m.id
  }
  async function verifySource(ref: FileRef, verifyQuote: boolean, openedAtStart?: FileRef) {
    const file = await execute<{ path: string; version: string }>('file.read', { id: m.id, path: ref.path })
    if (!isCurrentCase() || (verifyQuote && !isStillOpen(ref, openedAtStart))) return
    if (!ref.version || file.version !== ref.version || (verifyQuote && file.path !== ref.path))
      throw new Error(t('复核原件已变化，请重新读取并核对。'))
    if (!verifyQuote || !ref.quote) return
    const quote = excerptText(ref.quote)
    if (!ref.page || !Number.isInteger(ref.page) || ref.page < 1 || !quote)
      throw new Error(t('无法在新版所选物理页核对逐字摘录。请重选，或清除选区后留人工待复核。'))
    const excerpt = await execute<{
      path: string
      version: string
      page: number
      kind: string
      text: string
    }>('file.excerpt', { id: m.id, path: ref.path, version: ref.version, page: ref.page })
    if (
      excerpt.kind !== 'pdf' ||
      !samePosition(excerpt, ref) ||
      typeof excerpt.text !== 'string' ||
      !excerptText(excerpt.text).includes(quote)
    )
      throw new Error(t('无法在新版所选物理页核对逐字摘录。请重选，或清除选区后留人工待复核。'))
  }
  function isStillOpen(ref: FileRef, openedAtStart?: FileRef) {
    const current = openedRef.current
    return (
      isCurrentCase() &&
      !dock.current?.closest('.sa-view[hidden],.sa-read[hidden]') &&
      !!current &&
      current === openedAtStart &&
      sameSelection(current, ref)
    )
  }
  async function relink(copyUnsaved = false) {
    if (!reviewedVersion || !loaded || closed || !isStillOpen(reviewedVersion, reviewedVersion)) return
    if (!startOperation()) return
    try {
      if (copyUnsaved) {
        if (timer.current) clearTimeout(timer.current)
        timer.current = undefined
        await navigator.clipboard.writeText(
          JSON.stringify(
            {
              caseId: m.id,
              branchId: boundBranch.current,
              recordId: record?.id,
              reference,
              action: latestAction.current,
              fields: fields.current,
            },
            null,
            2,
          ),
        )
        notify(t('旧版未保存内容已复制，请留存。'))
        await queue.current.catch(() => {})
      } else {
        try {
          await flush()
        } catch {
          if (isCurrentCase()) setSeparateDraft(true)
          return
        }
      }
      if (!isStillOpen(reviewedVersion, reviewedVersion)) return
      await verifySource(reviewedVersion, true, reviewedVersion)
      if (!isStillOpen(reviewedVersion, reviewedVersion)) return
      queue.current = Promise.resolve()
      draftKey.current = 'review-draft-' + makeId()
      revision.current = 0
      fields.current = {}
      unsaved.current = false
      touched.current = false
      setSeparateDraft(false)
      setPrior(undefined)
      setReplacement(reviewedVersion)
      choose('提交')
      latestAction.current = '提交'
      setDraftStatus('已选择新版，请重新核对并编辑后保存')
      setProblem('')
    } catch (e) {
      if (isStillOpen(reviewedVersion, reviewedVersion)) setProblem(errorText(e))
    } finally {
      endOperation()
    }
  }
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || closed || loading || readProblem || changed || !replacementVisible) return
    const openedAtStart = opened
    if (replacement && !isStillOpen(replacement, openedAtStart)) return
    const d = new FormData(e.currentTarget),
      v = (s: string) => String(d.get(s) || '').trim()
    const subject = replacement ? v('subject') : previous?.subject || v('subject')
    const bid = record?.branchId || v('branch') || boundBranch.current || prior?.branchId || branchId || ''
    if (!bid || !subject) return setProblem('请选择原案程序并填写标题')
    const review: Review = { action, subject, ...(record ? { parentId: record.id } : {}) }
    const note =
      v('note') ||
      (action === '通过' ? '已对照原文复核。' : action === '摘录' ? referral.quote || '已关联本案材料。' : '')
    if (!note) return setProblem('请填写具体意见。')
    if (action === '退回' || action === '提交') {
      review.owner = v('owner')
      review.reviewAt = v('reviewAt')
      if (!review.owner || (action === '退回' && !review.reviewAt))
        return setProblem('请填写接手人与回看日。')
    }
    const next = v('next')
    const args = {
      id: m.id,
      branchId: bid,
      revision: base,
      reference,
      review,
      note,
      minutes: 0,
      ...(next ? { next } : {}),
    }
    if (draftEligible) remember()
    setProblem('')
    if (!startOperation()) return
    try {
      await verifySource(reference, !!replacement, openedAtStart)
      if (!isCurrentCase() || (replacement && !isStillOpen(replacement, openedAtStart))) return
      await flush()
      if (!isCurrentCase() || (replacement && !isStillOpen(replacement, openedAtStart))) return
      await execute('work.record', { ...args, requestId: draftKey.current })
      unsaved.current = false
      if (!isCurrentCase()) return
      let refreshFailed = false
      try {
        await refresh()
      } catch {
        refreshFailed = true
      }
      onDraftDirty(false)
      finish(
        refreshFailed
          ? t('已登记，刷新失败，请重新打开案卷核对。')
          : action === '退回'
            ? t('已退回给{owner}，回看已登记。未发送通知。', { owner: review.owner || '' })
            : action === '通过'
              ? t('已通过复核，文稿尚未定稿')
              : action === '提交'
                ? t('已记为待复核')
                : t('摘录已随案卷保存'),
      )
    } catch (e) {
      if (isCurrentCase() && (!replacement || isStillOpen(replacement, openedAtStart)))
        setProblem(errorText(e))
    } finally {
      endOperation()
    }
  }
  return (
    <aside ref={dock} className="sa-review-dock sa-scroll">
      <header className="sa-between">
        <h2>
          {previous
            ? previous.action === '提交'
              ? t('对照复核')
              : returned
                ? t('退回记录')
                : annotation
                  ? t('案内摘录')
                  : t('复核记录')
            : t('引用原文')}
        </h2>
        <button className="sa-icon" aria-label={t('收起复核')} disabled={busy} onClick={dismiss}>
          <X size={16} />
        </button>
      </header>
      <div className="sa-dock-source">
        {previous && <h3>{previous.subject}</h3>}
        {historicalReference.paragraph && (
          <>
            <span className="sa-muted">{t('待核文字')}</span>
            <blockquote>{historicalReference.paragraph}</blockquote>
          </>
        )}
        <span className="sa-muted">
          {t('引用原件')}
          {historicalReference.page ? t(' · 物理第 {page} 页', { page: historicalReference.page }) : ''}
        </span>
        <p>{historicalReference.path}</p>
        {historicalReference.quote && <blockquote>{historicalReference.quote}</blockquote>}
        {historicalReference.version && (
          <small title={historicalReference.version}>
            {t('版本 {version}', {
              version: historicalReference.version.replace('sha256:', '').slice(0, 12),
            })}
          </small>
        )}
        {record && <p>{record.note}</p>}
        {returned && (
          <p className="sa-alertline">
            {t('交给 {owner} · {date} 回看', {
              owner: previous?.owner || '',
              date: displayDate(previous?.reviewAt || ''),
            })}
          </p>
        )}
      </div>
      {closed && unsaved.current && (
        <div className="sa-note" role="alert">
          <strong>{t('案卷状态已变化，以下意见尚未保存，请复制留存后再处理。')}</strong>
          <pre className="sa-review-draft-text">
            {Object.entries(fields.current)
              .map(([k, v]) => `${k}: ${v}`)
              .join('\n')}
          </pre>
          {problem && <p>{displayProblem(problem)}</p>}
          <button type="button" className="sa-link" disabled={busy} onClick={abandon}>
            {t('舍弃未保存意见')}
          </button>
        </div>
      )}
      {prior && prior.state !== 'ready' && (
        <div className="sa-note">
          <strong>
            {t('草稿不能自动套用：')}
            {prior.state === 'handled'
              ? t('原复核已处理')
              : prior.state === 'readonly'
                ? t('案卷只读')
                : t('原件已换版或无法读取')}
            {t('。')}
          </strong>
          <p>{t('请到原位置重新核对。草稿仍保存在本机，意见如下：')}</p>
          <pre className="sa-review-draft-text">
            {Object.entries(prior.fields)
              .map(([k, v]) => `${k}: ${v}`)
              .join('\n')}
          </pre>
          <button type="button" className="sa-link" disabled={busy} onClick={discard}>
            {t('舍弃此草稿')}
          </button>
        </div>
      )}
      {!loaded && !problem && !candidates.length && <p>{t('正在读取草稿…')}</p>}
      {!loaded && !!candidates.length && (
        <div className="sa-note">
          <strong>{t('找到多份同一位置的草稿，请选择一份继续：')}</strong>
          {candidates.map((d) => (
            <button
              key={d.draftId}
              type="button"
              className="sa-link sa-review-draft-choice"
              onClick={() => adopt(d)}
            >
              {t(d.action)} · {d.fields.note || d.fields.subject || t('空意见')} ·{' '}
              {t('版本 {version}', { version: d.revision })} · {d.draftId.slice(-8)}
            </button>
          ))}
        </div>
      )}
      {!loaded && problem && (
        <div className="sa-note" role="alert">
          <p>{displayProblem(problem)}</p>
          <button
            type="button"
            className="sa-link"
            disabled={busy}
            onClick={() => setLoadAttempt((n) => n + 1)}
          >
            {t('重试读取')}
          </button>
          <button type="button" className="sa-link" disabled={busy} onClick={abandon}>
            {t('放弃本次输入并退出')}
          </button>
        </div>
      )}
      {readProblem && (
        <p className="sa-error" role="alert">
          {t('原件读取失败：{error}。请关闭后重试。', { error: readProblem })}
        </p>
      )}
      {!closed && (changed || reviewedVersion || replacement) && (
        <div className="sa-note">
          {replacement && (
            <p title={replacement.version}>
              {t('新版待复核 · {path} · 版本 {version}', {
                path: replacement.path,
                version: replacement.version?.replace('sha256:', '').slice(0, 12) || '',
              })}
              {replacement.page ? t(' · 物理第 {page} 页', { page: replacement.page }) : ''}
            </p>
          )}
          {replacement &&
            (replacement.quote ? (
              <>
                <p>{t('新版逐字摘录')}</p>
                <blockquote>{replacement.quote}</blockquote>
              </>
            ) : (
              <p>{t('未绑定逐字摘录，概述或无文字层内容由本人核对。')}</p>
            ))}
          {replacement && replacementVisible && !changed
            ? t('将按已打开的新版重提。旧摘录仅留在历史记录。')
            : record
              ? t('原件版本待核，旧意见保留。请打开当前版本并核对后，再重新关联。')
              : t('原件已换版，旧意见保留。请重新选取新版原文，再新建复核。')}
          {record && (changed || reviewedVersion || !replacementVisible) && !separateDraft && (
            <button
              className="sa-link"
              type="button"
              disabled={busy || !loaded || !reviewedVersion}
              onClick={() => void relink()}
            >
              {t('重新关联当前版本')}
            </button>
          )}
        </div>
      )}
      {!closed && separateDraft && unsaved.current && (
        <div className="sa-note" role="alert">
          <p>{t('旧版草稿未保存。可重试保存，或先复制旧版未保存内容，再单独创建新版草稿。')}</p>
          <button
            className="sa-link"
            type="button"
            disabled={busy || !reviewedVersion}
            onClick={() => void relink(true)}
          >
            {t('复制旧版未保存内容并继续')}
          </button>
        </div>
      )}
      {!closed && loaded && (
        <form
          key={draftKey.current}
          ref={form}
          className="sa-review-form"
          onChange={() => remember()}
          onSubmit={save}
        >
          <fieldset disabled={busy} className="sa-review-fields">
            {!record && (
              <label className="sa-field">
                {t('归属程序')}
                <select
                  required
                  disabled={branchLocked}
                  name="branch"
                  defaultValue={boundBranch.current || branchId || m.branches[0]?.id}
                >
                  {m.branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(!record || replacement) && (
              <label className="sa-field">
                {t('标题')}
                <input
                  name="subject"
                  required
                  maxLength={200}
                  defaultValue={
                    fields.current.subject ||
                    (replacement
                      ? ''
                      : referral.path.split('/').at(-1) +
                        (referral.page ? ' · 第 ' + referral.page + ' 页' : ''))
                  }
                />
              </label>
            )}
            {!returned && !replacement && (
              <div className="sa-choice">
                {(pending ? (['退回', '通过'] as const) : (['摘录', '提交'] as const)).map((x) => (
                  <button key={x} aria-pressed={action === x} type="button" onClick={() => selection(x)}>
                    {x === '提交'
                      ? t('提请复核')
                      : x === '摘录'
                        ? t('仅存摘录')
                        : x === '退回'
                          ? t('退回补充')
                          : t('复核通过')}
                  </button>
                ))}
              </div>
            )}
            <label className="sa-field">
              {action === '摘录' ? t('证明内容或备注') : t('复核意见')}
              <textarea
                name="note"
                defaultValue={fields.current.note}
                rows={3}
                maxLength={6000}
                placeholder={pending ? t('写下需要补充或收窄的内容…') : t('记录这处材料的意义…')}
              />
            </label>
            {(action === '退回' || action === '提交') && (
              <div className="sa-grid" key={action}>
                <label className="sa-field">
                  {t('接手人')}
                  <input
                    name="owner"
                    required
                    placeholder={t('姓名或岗位')}
                    defaultValue={fields.current.owner ?? (!replacement && action === '提交' ? '我' : '')}
                    maxLength={60}
                  />
                </label>
                <label className="sa-field">
                  {t('回看日')}
                  <input
                    type="date"
                    name="reviewAt"
                    required
                    defaultValue={fields.current.reviewAt ?? (replacement ? '' : dayKey(tomorrow))}
                  />
                </label>
              </div>
            )}
            {action !== '摘录' && (
              <label className="sa-field">
                {t('下一步')}
                <input
                  name="next"
                  defaultValue={fields.current.next}
                  placeholder={action === '通过' ? t('确认后续安排') : t('填入接手人要办的事')}
                  maxLength={500}
                />
              </label>
            )}
          </fieldset>
          {!!problem && (
            <p className="sa-error" role="alert">
              {problem}
            </p>
          )}
          <button
            className="sa-btn primary"
            type="submit"
            disabled={busy || loading || !!readProblem || changed || !replacementVisible}
          >
            {action === '退回' ? (
              <CornerUpLeft size={15} />
            ) : action === '通过' ? (
              <Check size={15} />
            ) : (
              <SendHorizontal size={15} />
            )}
            {{ 退回: t('确认退回'), 通过: t('确认通过'), 提交: t('提交复核'), 摘录: t('保存摘录') }[action]}
          </button>
          <small className="sa-muted" role="status">
            {t('{status}。草稿不是提交，仅保存在本工作区。', { status: t(draftStatus) })}
          </small>
          {unsaved.current && problem && draftEligible && (
            <>
              <button className="sa-link" type="button" disabled={busy} onClick={retry}>
                {t('重试保存草稿')}
              </button>
              <button className="sa-link" type="button" disabled={busy} onClick={saveAs}>
                {t('另存为一份新草稿')}
              </button>
            </>
          )}
          {unsaved.current && (
            <button className="sa-link" type="button" disabled={busy} onClick={abandon}>
              {t('放弃本次输入并退出')}
            </button>
          )}
          {prior && (
            <button className="sa-link" type="button" disabled={busy} onClick={discard}>
              {t('舍弃已保存草稿')}
            </button>
          )}
          <small className="sa-muted">{t('仅在本案登记，不发送文件或消息。')}</small>
        </form>
      )}
    </aside>
  )
}
