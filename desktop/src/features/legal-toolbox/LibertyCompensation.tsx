import { useState, type FormEvent } from 'react'
import { t } from '../../i18n'
import {
  libertyCompensationEstimate,
  libertyCompensationSource,
  type LibertyCompensationUnavailable,
} from './state-compensation.ts'

const errorKeys: Record<LibertyCompensationUnavailable['reason'], string> = {
  confirmation: '请先确认赔偿机关、决定日期及可赔偿日数。',
  'invalid-date': '请输入有效的公历日期（年-月-日）。',
  'out-of-coverage': '决定日期超出已核对的标准范围，不提供外推估算。',
  'invalid-days': '请输入0至9999999的整数可赔偿日数。',
}

export function LibertyCompensation() {
  const [date, setDate] = useState('')
  const [days, setDays] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [result, setResult] = useState<ReturnType<typeof libertyCompensationEstimate>>()
  const clear = () => {
    setConfirmed(false)
    setResult(undefined)
  }
  function calculate(event: FormEvent) {
    event.preventDefault()
    setResult(libertyCompensationEstimate(date, days, confirmed))
  }
  return (
    <section className="lt-card">
      <h2>{t('国家赔偿人身自由估算')}</h2>
      <p>
        {t(
          '仅参考中国大陆检察院自身为赔偿义务机关的侵犯人身自由国家赔偿。适用范围为国家赔偿法第33条，不适用于法院或其他机关的标准。',
        )}
      </p>
      <p>
        {t('离线数据覆盖：{start} 至 {end}（均含）；核对日：{checked}。', {
          start: libertyCompensationSource.coverageStart,
          end: libertyCompensationSource.coverageEnd,
          checked: libertyCompensationSource.checkedOn,
        })}
      </p>
      <p>
        {t(
          '应按赔偿决定日期而非被限制人身自由的日期核对标准；复议机关或法院赔偿委员会改变原决定时，须按新作出决定时另行核对。上一年度工资未公布时，按最近已公布年度工资核对。本工具不计算复议、赔偿委员会或其他机关的决定。',
        )}
      </p>
      <form onSubmit={calculate} noValidate>
        <label>
          {t('检察院作出赔偿决定的日期')}
          <input
            type="date"
            value={date}
            onChange={(e) => {
              setDate(e.target.value)
              clear()
            }}
          />
        </label>
        <label>
          {t('人工核实的可赔偿日数')}
          <input
            type="text"
            inputMode="numeric"
            value={days}
            onChange={(e) => {
              setDays(e.target.value)
              clear()
            }}
          />
        </label>
        <label className="lt-check">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => {
              setConfirmed(e.target.checked)
              setResult(undefined)
            }}
          />
          {t('本人确认检察院自身为赔偿义务机关，已核实决定日期及依法可赔偿的日数。')}
        </label>
        <button type="submit" className="sa-btn primary">
          {t('估算人身自由赔偿金')}
        </button>
      </form>
      {result?.kind === 'unavailable' && (
        <p role="alert" className="lt-error">
          {t(errorKeys[result.reason])}
        </p>
      )}
      {result?.kind === 'available' && (
        <div className="lt-result" aria-live="polite">
          <div className="lt-total">
            <span>{t('人身自由赔偿金参考（人民币元）')}</span>
            <strong>{result.amount}</strong>
          </div>
          <p>
            {t('决定日期：{date}；标准起算日：{start}。', {
              date: result.decisionDate,
              start: result.effectiveFrom,
            })}
          </p>
          <p>
            {t('参考金额：{daily} 元/日 × {days} 日。', { daily: result.dailyAmount, days: result.days })}
          </p>
          <p className="lt-source">
            <strong>{t('本次采用的最高人民检察院通知')}</strong>
            <br />
            <code>{result.source}</code>
          </p>
        </div>
      )}
      <p>
        {t(
          '本工具仅作乘法估算，不自动认定赔偿资格、可赔偿期间或日数，不包含生命健康、精神损害、财产损害、误工费等项目，也不确定实际赔偿金额。',
        )}
      </p>
      <p className="lt-source">
        <strong>{t('依据：国家赔偿法第33条；两高刑事赔偿司法解释第21条。')}</strong>
        <br />
        <code>{libertyCompensationSource.law}</code>
        <br />
        <code>{libertyCompensationSource.interpretation}</code>
        <br />
        <strong>{t('最高人民检察院2025年、2026年标准通知')}</strong>
        <br />
        <code>{libertyCompensationSource.notice2025}</code>
        <br />
        <code>{libertyCompensationSource.notice2026}</code>
      </p>
    </section>
  )
}
