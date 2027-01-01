import { useState, type FormEvent } from 'react'
import { t } from '../../i18n'
import { lprSource } from './lpr-history.ts'
import {
  latestPublishedLpr,
  publishedLprAt,
  publishedLprPeriods,
  type LprTenor,
  type LprUnavailable,
} from './lpr.ts'

const errorKeys: Record<LprUnavailable['reason'], string> = {
  'invalid-date': '请输入有效的公历日期（年-月-日）。',
  'invalid-tenor': '请选择支持的 LPR 期限。',
  'invalid-range': '截止日（不含）必须晚于起始日（含）。',
  'out-of-coverage': '查询超出已核对的数据范围，不能提供部分结果或外推利率。',
  'history-incomplete': '历史数据不完整，无法可靠查询。',
}

type Result =
  | { mode: 'date'; value: ReturnType<typeof publishedLprAt> }
  | { mode: 'period'; value: ReturnType<typeof publishedLprPeriods> }

export function LprReference() {
  const [mode, setMode] = useState<'date' | 'period'>('date')
  const [tenor, setTenor] = useState<LprTenor>('1Y')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [result, setResult] = useState<Result>()
  const latest = latestPublishedLpr()
  const clear = () => setResult(undefined)
  function lookup(event: FormEvent) {
    event.preventDefault()
    setResult(
      mode === 'date'
        ? { mode, value: publishedLprAt(start, tenor) }
        : { mode, value: publishedLprPeriods(start, end, tenor) },
    )
  }
  return (
    <section className="lt-card">
      <h2>{t('LPR 历史查询')}</h2>
      <p>{t('中国大陆贷款市场报价利率（LPR）历史参考，仅按公历日取当日或之前最近一次公布值。')}</p>
      <p>
        {t('离线数据覆盖：{start} 至 {end}（均含）；核对日：{checked}。', {
          start: lprSource.coverageStart,
          end: lprSource.coverageEnd,
          checked: lprSource.checkedOn,
        })}
      </p>
      <p>
        {t(
          '公布当日的实际公布时点须另核；参考分段不代表合同调息或法律适用，不确定实际应付利率，也不计算利息。',
        )}
      </p>
      <section className="lt-lpr-latest" aria-label={t('已核对的最近一次公布值')}>
        <h3>{t('已核对的最近一次公布值')}</h3>
        {latest.kind === 'available' ? (
          <>
            <p>{t('实际公布日期：{date}。', { date: latest.publishedOn })}</p>
            <dl className="lt-pair">
              <div>
                <dt>{t('1 年期')}</dt>
                <dd>{latest.oneYearPercent}%</dd>
              </div>
              <div>
                <dt>{t('5 年期以上')}</dt>
                <dd>{latest.fiveYearsPlusPercent}%</dd>
              </div>
            </dl>
            <p>{t('仅展示离线快照末条公布值，不确认今日适用利率，也不扩大历史查询范围。')}</p>
          </>
        ) : (
          <p className="lt-error">{t(errorKeys[latest.reason])}</p>
        )}
      </section>
      <form onSubmit={lookup} noValidate>
        <label>
          {t('LPR 查询方式')}
          <select
            aria-label={t('LPR 查询方式')}
            value={mode}
            onChange={(e) => {
              setMode(e.target.value === 'period' ? 'period' : 'date')
              clear()
            }}
          >
            <option value="date">{t('单日参考')}</option>
            <option value="period">{t('期间参考分段')}</option>
          </select>
        </label>
        <label>
          {t('LPR 期限')}
          <select
            aria-label={t('LPR 期限')}
            value={tenor}
            onChange={(e) => {
              setTenor(e.target.value as LprTenor)
              clear()
            }}
          >
            <option value="1Y">{t('1 年期')}</option>
            <option value="5Y+">{t('5 年期以上')}</option>
          </select>
        </label>
        <div className="lt-pair">
          <label>
            {mode === 'date' ? t('查询日期') : t('起始日（含）')}
            <input
              type="date"
              value={start}
              onChange={(e) => {
                setStart(e.target.value)
                clear()
              }}
            />
          </label>
          {mode === 'period' && (
            <label>
              {t('截止日（不含）')}
              <input
                type="date"
                value={end}
                onChange={(e) => {
                  setEnd(e.target.value)
                  clear()
                }}
              />
            </label>
          )}
        </div>
        {mode === 'period' && (
          <p className="lt-lpr-note">
            {t(
              '分段包含起始日、不包含截止日；若需包含期间最后一日，请填其下一日作为截止日。即便利率不变，也保留每次实际公布的分界。',
            )}
          </p>
        )}
        <button type="submit" className="sa-btn primary">
          {t('查询 LPR 历史参考')}
        </button>
      </form>
      {result?.value.kind === 'unavailable' && (
        <p role="alert" className="lt-error">
          {t(errorKeys[result.value.reason])}
        </p>
      )}
      {result?.mode === 'date' && result.value.kind === 'available' && (
        <div className="lt-result" aria-live="polite">
          <div className="lt-total">
            <span>{t('公布年利率参考')}</span>
            <strong>{result.value.quote.ratePercent}%</strong>
          </div>
          <p>{t('实际公布日期：{date}。', { date: result.value.quote.publishedOn })}</p>
          {result.value.samePublicationDate && <p>{t('查询日与公布日相同，实际公布时点须另核。')}</p>}
        </div>
      )}
      {result?.mode === 'period' && result.value.kind === 'available' && (
        <div className="lt-result" aria-live="polite">
          <div className="lt-total">
            <span>{t('历史参考分段数')}</span>
            <strong>{result.value.segments.length}</strong>
          </div>
          <div className="lt-table-wrap" tabIndex={0} role="region" aria-label={t('LPR 历史参考分段表')}>
            <table aria-label={t('LPR 历史参考分段表')}>
              <thead>
                <tr>
                  <th scope="col">{t('起始日（含）')}</th>
                  <th scope="col">{t('截止日（不含）')}</th>
                  <th scope="col">{t('实际公布日期')}</th>
                  <th scope="col">{t('公布年利率参考')}</th>
                </tr>
              </thead>
              <tbody>
                {result.value.segments.map((segment) => (
                  <tr key={segment.startInclusive}>
                    <td>{segment.startInclusive}</td>
                    <td>{segment.endExclusive}</td>
                    <td>{segment.publishedOn}</td>
                    <td>{segment.ratePercent}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <p className="lt-source">
        <strong>{t('官方来源：中国货币网（全国银行间同业拆借中心）')}</strong>
        <br />
        {t('LPR 历史数据：')} <code>{lprSource.history}</code>
        <br />
        {t('LPR 说明及公告：')} <code>{lprSource.definition}</code>
        <br />
        {t('首条公布记录：')} <code>{lprSource.firstPublication}</code>
        <br />
        {t('末条公布记录：')} <code>{lprSource.lastPublication}</code>
      </p>
    </section>
  )
}
