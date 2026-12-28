import { t } from './i18n'
import { useEffect, useRef, useState } from 'react'
import type { Attention } from './model'
import { errorText, lastEffectiveAction } from './model'
import { displayStamp } from './shared'
import { attentionDraft, attentionObserve, attentionKeepMine, type AttentionDraft } from './attentionDraft'
import type { Branch, Features, Matter } from './types'

export function AttentionPanel({
  m,
  b,
  value,
  unavailable,
  execute,
  refresh,
  notify,
  onDirty,
  focusSeq,
}: Features & {
  m: Matter
  b: Branch
  value?: Attention
  unavailable: boolean
  onDirty: (dirty: boolean) => void
  focusSeq?: number
}) {
  const [draft, setDraft] = useState(() => attentionDraft(value))
  const current = useRef(draft)
  const details = useRef<HTMLDetailsElement>(null)
  const [message, setMessage] = useState<{ key: string; values?: Record<string, string | number> }>()
  const [checking, setChecking] = useState(false)
  function apply(next: AttentionDraft) {
    current.current = next
    setDraft(next)
    onDirty(next.dirty || next.busy)
  }
  useEffect(() => {
    const next = attentionObserve(current.current, value)
    if (next !== current.current) apply(next)
  }, [value?.days, value?.decision, value?.revision])
  useEffect(() => {
    if (focusSeq && details.current) {
      details.current.open = true
      details.current.scrollIntoView({ block: 'nearest' })
      details.current.querySelector('summary')?.focus()
    }
  }, [focusSeq])
  function edit(field: 'days' | 'decision', text: string) {
    apply({ ...current.current, [field]: text, dirty: true })
  }
  async function readLatest() {
    setChecking(true)
    try {
      const all = await execute<Attention[]>('attention.list')
      const latest = all.find((x) => x.id === m.id && x.branchId === b.id) || {
        id: m.id,
        branchId: b.id,
        revision: 0,
        days: null,
        decision: '',
      }
      apply({ ...current.current, conflict: true, latest })
      setMessage({ key: '已读取新版。请比较内容后选择如何处理。' })
    } catch (e) {
      setMessage({ key: '读取新版失败：{error}', values: { error: errorText(e) } })
    } finally {
      setChecking(false)
    }
  }
  async function save(nextDecision = draft.decision) {
    if (current.current.conflict || current.current.busy) return
    const count = draft.days === '' ? null : Number(draft.days)
    if (count !== null && (!Number.isInteger(count) || count < 1 || count > 3650))
      return notify(t('请输入 1 至 3650 天，或留空关闭。'), 'error')
    apply({ ...current.current, busy: true })
    try {
      const result = await execute<Attention>('attention.put', {
        id: m.id,
        branchId: b.id,
        revision: draft.revision,
        days: count,
        decision: nextDecision,
      })
      // Preserve the committed version while the snapshot refresh is in flight.
      apply({ ...attentionDraft(result), busy: true })
      await refresh()
      apply(attentionDraft(result))
      setMessage(undefined)
      notify(t('个人关注已保存'))
    } catch (e) {
      apply({ ...current.current, busy: false, dirty: true, conflict: true, latest: undefined })
      setMessage({
        key: '保存未完成：{error}。本地内容已保留，请先读取新版。',
        values: { error: errorText(e) },
      })
    }
  }
  const last = lastEffectiveAction(m, b.id)
  const disabled = draft.busy || unavailable || !!m.error || m.status === 'archived' || b.done
  return (
    <details className="sa-attention" ref={details}>
      <summary>
        {t('个人关注')}
        {value?.decision ? t(' · 待我决定') : value?.days ? t(' · 已设置') : ''}
        {draft.dirty ? t(' · 未保存') : ''}
      </summary>
      <p className="sa-muted">
        {b.name} ·{' '}
        {last
          ? t('上次有效动作：{date}', { date: displayStamp(last) })
          : m.records.some((r) => r.branchId === b.id)
            ? t('没有有效工作记录或日期无法确认')
            : t('没有工作记录')}
      </p>
      {m.error && (
        <p className="sa-error">{t('原卷读取异常：{error}，请先核对原卷。', { error: m.error })}</p>
      )}
      {unavailable && <p className="sa-error">{t('个人关注读取失败，请稍后重试。')}</p>}
      {(m.status === 'archived' || b.done) && (
        <p className="sa-muted">{t('案卷或程序已结束，个人关注暂不可修改。')}</p>
      )}
      <label>
        {t('久未跟进天数（留空关闭）')}{' '}
        <input
          type="number"
          min="1"
          max="3650"
          step="1"
          value={draft.days}
          disabled={disabled}
          onChange={(e) => edit('days', e.target.value)}
        />
      </label>
      <label>
        {t('待我决定')}{' '}
        <textarea
          value={draft.decision}
          maxLength={1000}
          disabled={disabled}
          onChange={(e) => edit('decision', e.target.value)}
          placeholder={t('填写需要本人决定的内容')}
        />
      </label>
      {message && (
        <p className="sa-error" role="status">
          {t(message.key, message.values)}
        </p>
      )}
      {draft.conflict && (
        <div className="sa-attention-conflict">
          <p>{t('关注内容已变化或保存未完成。当前输入保留在上方，查看新版后再决定。')}</p>
          <button className="sa-btn" disabled={checking || draft.busy} onClick={() => void readLatest()}>
            {t('读取新版')}
          </button>
          {draft.latest && (
            <>
              <p>
                {t('新版（版本 {revision}）：久未跟进 {days}；待我决定：{decision}', {
                  revision: draft.latest.revision,
                  days: draft.latest.days ? t('{n} 天', { n: draft.latest.days }) : t('关闭'),
                  decision: draft.latest.decision || t('无'),
                })}
              </p>
              <div className="sa-flex">
                <button
                  className="sa-btn"
                  disabled={disabled}
                  onClick={() => {
                    apply(attentionKeepMine(current.current))
                    setMessage({ key: '已保留本地内容，请核对后再保存。' })
                  }}
                >
                  {t('以新版为基础保留我的内容')}
                </button>
                <button
                  className="sa-btn"
                  disabled={draft.busy}
                  onClick={() => {
                    apply(attentionDraft(current.current.latest))
                    setMessage({ key: '已放弃本地修改，显示新版。' })
                  }}
                >
                  {t('放弃本地修改并使用新版')}
                </button>
              </div>
            </>
          )}
        </div>
      )}
      <div className="sa-flex">
        <button
          className="sa-btn"
          disabled={disabled || !draft.dirty || draft.conflict}
          onClick={() => void save()}
        >
          {t('保存个人关注')}
        </button>
        {value?.decision && (
          <button
            className="sa-btn"
            disabled={disabled || draft.dirty || draft.conflict}
            onClick={() => void save('')}
          >
            {t('标记决定已处理')}
          </button>
        )}
        {draft.dirty && (
          <button
            className="sa-btn"
            disabled={draft.busy}
            onClick={() => {
              apply(attentionDraft(current.current.latest || value))
              setMessage({
                key:
                  draft.conflict && !draft.latest
                    ? '已放弃本次修改，显示上次读取的内容；请刷新核对。'
                    : '已放弃本次修改。',
              })
            }}
          >
            {t('放弃本次修改')}
          </button>
        )}
      </div>
      {draft.dirty && <small>{t('尚未保存；收起或切页会保留本次输入。')}</small>}
    </details>
  )
}
