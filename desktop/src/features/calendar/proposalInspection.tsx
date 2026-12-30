import { useEffect, useRef, useState } from 'react'
import { t } from '../../i18n'
import type { Execute } from '../../types'
import {
  checkedInspection,
  type Fields,
  type Inspection,
  type InspectionScope,
} from './proposalInspectionContract'

function Evidence({ fields: f }: { fields: Fields }) {
  return (
    <div className="sa-empty small" style={{ textAlign: 'left', overflowWrap: 'anywhere' }}>
      <strong>{f.title}</strong>
      <div>{t('候选开始：{date}', { date: f.start ?? t('未记录，需核对') })}</div>
      <div>{t('候选结束：{date}', { date: f.end ?? t('未记录，需核对') })}</div>
      {f.source.kind === 'manual' ? (
        <div>{t('人工依据')}</div>
      ) : (
        <div>
          {t('原通知存档依据')} · {f.source.path}
        </div>
      )}
    </div>
  )
}

export function ProposalInspection({ scope, execute }: { scope: InspectionScope; execute: Execute }) {
  return <InspectionPanel key={JSON.stringify(scope)} scope={scope} execute={execute} />
}

function InspectionPanel({ scope, execute }: { scope: InspectionScope; execute: Execute }) {
  const [result, setResult] = useState<Inspection>()
  const [message, setMessage] = useState<'error' | 'invalid'>()
  const [loading, setLoading] = useState(false)
  const request = useRef(0)
  const inFlight = useRef(false)
  useEffect(
    () => () => {
      request.current++
    },
    [],
  )
  async function inspect() {
    if (inFlight.current) return
    inFlight.current = true
    const id = ++request.current
    setLoading(true)
    setResult(undefined)
    setMessage(undefined)
    try {
      const raw = await execute<unknown>('calendar.proposal.inspect', { ...scope })
      if (request.current !== id) return
      const value = checkedInspection(raw, scope)
      if (value) setResult(value)
      else setMessage('invalid')
    } catch {
      if (request.current === id) setMessage('error')
    } finally {
      if (request.current === id) {
        inFlight.current = false
        setLoading(false)
      }
    }
  }
  return (
    <section className="sa-sector sa-detail">
      <header>
        <h2>{t('待核庭期（全案）')}</h2>
        <button type="button" className="sa-link" disabled={loading} onClick={() => void inspect()}>
          {loading ? t('正在核对候选') : t('只读核对候选')}
        </button>
      </header>
      <p className="sa-empty small">
        {t('候选及历史不代表正式庭期；仅供核对，不采纳、不登记、不安排提醒。')}
      </p>
      <div aria-live="polite">
        {message && (
          <p role="alert" className="sa-error">
            {message === 'error'
              ? t('候选核对未完成，请刷新当前案卷后重试。')
              : t('候选回执范围或格式不符，未显示结果。')}
          </p>
        )}
        {result && (
          <>
            <p className="sa-empty small">
              {t('本次返回 {count} 项，其中 {pending} 项待核。', {
                count: result.items.length,
                pending: result.pending,
              })}
            </p>
            {result.truncated && (
              <p className="sa-error">{t('结果受条数或大小限制，未显示全部记录；待核数量仅指本次返回。')}</p>
            )}
            {!result.items.length && (
              <p className="sa-empty small">
                {t('未返回候选记录；此入口无法区分库尚未建立或本案没有记录。')}
              </p>
            )}
            {result.items.map((item) => (
              <article key={item.proposalId}>
                <div className="sa-empty small" style={{ textAlign: 'left' }}>
                  <strong>
                    {item.status === 'pending' ? t('仍待核对') : t('已撤回候选')} ·{' '}
                    {t('修订 {revision}', { revision: item.revision })}
                  </strong>
                  <div>
                    {item.sourceStatus === 'manual'
                      ? t('人工依据未独立核验')
                      : item.sourceStatus === 'verified-current-file'
                        ? t('原通知当前版本已核对')
                        : t('原通知当前版本未核验')}
                  </div>
                  {item.matterChanged && <div>{t('案卷或正式庭期已变化，不能作为当前正式安排。')}</div>}
                  {!item.branchAvailable && <div>{t('原程序当前不可用。')}</div>}
                </div>
                <Evidence fields={item.preview} />
                <details>
                  <summary>{t('候选来源历史')}</summary>
                  {!item.historyCoverageComplete && <p>{t('历史覆盖不完整，不推断缺失内容。')}</p>}
                  {item.sourceHistory.map((h) => (
                    <div key={h.revision}>
                      <p>
                        {t('修订 {revision}', { revision: h.revision })} · {t('历史依据未重新核验')}
                      </p>
                      <Evidence fields={h} />
                    </div>
                  ))}
                  {item.previousPreview && (
                    <div>
                      <p>
                        {t('旧预览（历史依据未重新核验）')} ·{' '}
                        {t('修订 {revision}', { revision: item.previousPreview.revision })}
                      </p>
                      <Evidence fields={item.previousPreview} />
                    </div>
                  )}
                </details>
              </article>
            ))}
          </>
        )}
      </div>
    </section>
  )
}
