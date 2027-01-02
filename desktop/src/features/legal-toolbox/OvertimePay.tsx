import { useState, type FormEvent } from 'react'
import { t } from '../../i18n'
import {
  overtimePay,
  OvertimeError,
  overtimeSources,
  monthlyPaidDays,
  monthlyWorkDays,
  monthlyPaidHours,
  dailyHours,
  type OvertimeResult,
  type OvertimeErrorCode,
  type OvertimeCategory,
} from './overtime-pay'
const labels: Record<OvertimeCategory, string> = {
  weekday: '工作日延长工作时间（150%）',
  restDay: '休息日工作且不能安排补休（200%）',
  statutoryHoliday: '法定休假日工作（300%）',
}
const errors: Record<OvertimeErrorCode, string> = {
  confirmation: '请先核实并确认加班工资参考口径。',
  amount: '请输入大于零且最多两位小数的人民币金额（整数部分最多13位）。',
  duration:
    '请输入三类经核实的非负时长，格式为数字小时（整数最多7位、小数最多4位）或小时:分钟（小时整数最多7位、分钟00至59）；没有的类别填0。',
  rest: '休息日时数非零时，请先核实并确认不能安排补休的部分。',
}
const empty = { monthlyBase: '', weekday: '', restDay: '', statutoryHoliday: '' }
export function OvertimePay() {
  const [fields, setFields] = useState(empty),
    [confirmed, setConfirmed] = useState(false),
    [restConfirmed, setRestConfirmed] = useState(false),
    [result, setResult] = useState<OvertimeResult>(),
    [error, setError] = useState<string>()
  const clear = () => {
    setResult(undefined)
    setError(undefined)
  }
  function change(key: keyof typeof fields, value: string) {
    setFields((old) => ({ ...old, [key]: value }))
    setConfirmed(false)
    setRestConfirmed(false)
    clear()
  }
  function calculate(event: FormEvent) {
    event.preventDefault()
    clear()
    try {
      setResult(overtimePay({ ...fields, restCannotCompensate: restConfirmed }, confirmed))
    } catch (e) {
      setError(e instanceof OvertimeError ? errors[e.code] : '计算未完成，请检查输入。')
    }
  }
  return (
    <section className="lt-card">
      <h2>{t('标准工时加班工资估算')}</h2>
      <p>
        {t(
          '仅核对中国大陆普通劳动关系中2025年1月1日起实行标准工时、月薪制、同一计薪基数期间的加班工资最低倍率参考。排除计件工资、不定时工时、综合计算工时以及其他特别工时规则。',
        )}
      </p>
      <p>
        {t(
          '普通标准工时为每日8小时、每周40小时；休息日不能仅按周末推定，调休安排与法定休假日也不同。本人根据当地规则、约定及证据核实正常工作时间月工资计薪基数、用人单位安排的实际加班时长及三类日期；工具不判断加班事实、排班、补休资格、最低工资、请求权或最终裁判金额。',
        )}
      </p>
      <p>
        {t(
          '月平均制度工作日为 {workDays} 天；月计薪天数为 {paidDays} 天，日工时 {dailyHours} 小时。这里以月工资基数 ÷ {paidHours} 小时计算小时工资，不使用制度工作日折算计薪。',
          {
            workDays: monthlyWorkDays,
            paidDays: monthlyPaidDays,
            dailyHours,
            paidHours: monthlyPaidHours.toString(),
          },
        )}
      </p>
      <form onSubmit={calculate} noValidate>
        <label>
          {t('本人核实的加班计薪月工资基数（人民币元）')}
          <input
            type="text"
            inputMode="decimal"
            maxLength={16}
            value={fields.monthlyBase}
            onChange={(e) => change('monthlyBase', e.target.value)}
          />
        </label>
        <p className="lt-lpr-note">
          {t(
            '三个类别各填同一已核实基数期间的加班时长，没有的类别填0，不重复计数。时长可用数字小时或小时:分钟，例如2.5与2:30均表示2小时30分。基数不同的期间请分别核对。',
          )}
        </p>
        {(Object.keys(labels) as OvertimeCategory[]).map((key) => (
          <label key={key}>
            {t(labels[key])}
            <input
              type="text"
              maxLength={12}
              value={fields[key]}
              onChange={(e) => change(key, e.target.value)}
            />
          </label>
        ))}
        <label className="lt-check">
          <input
            type="checkbox"
            checked={restConfirmed}
            onChange={(e) => {
              setRestConfirmed(e.target.checked)
              setConfirmed(false)
              clear()
            }}
          />
          {t('休息日时数非零时，我已核实该部分不能安排补休；已补休或尚未核实的时数不计入本次200%参考。')}
        </label>
        <p className="lt-lpr-note">
          {t(
            '法定休假日加班不能以补休替代依法支付的加班工资。300%是额外加班工资参考，不包含依法支付的法定带薪休假日正常工资。',
          )}
        </p>
        <label className="lt-check">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => {
              setConfirmed(e.target.checked)
              clear()
            }}
          />
          {t(
            '我已核实适用范围、标准工时制度、月薪制、计薪基数、工作发生期间及三类实际加班时长，时长不重叠；仅核对本次额外加班工资最低倍率参考，不含正常工资、已付加班费抵扣或其他请求。',
          )}
        </label>
        <button type="submit" className="sa-btn primary" disabled={!confirmed}>
          {t('计算加班工资参考')}
        </button>
      </form>
      {error && (
        <p role="alert" className="lt-error">
          {t(error)}
        </p>
      )}
      {result && (
        <div className="lt-result" aria-live="polite">
          <div className="lt-total">
            <span>{t('额外加班工资最低倍率参考金额（人民币元）')}</span>
            <strong>{result.total}</strong>
          </div>
          <p>
            {t('已核实的月基数 {base} 元 ÷ 174 小时；小时工资显示参考 {hourlyDisplay} 元，不用于中间舍入。', {
              base: result.base,
              hourlyDisplay: result.hourlyDisplay,
            })}
          </p>
          <div className="lt-table-wrap" tabIndex={0} role="region" aria-label={t('加班工资参考分项')}>
            <table aria-label={t('加班工资参考分项')}>
              <thead>
                <tr>
                  <th scope="col">{t('加班类别')}</th>
                  <th scope="col">{t('已填时长')}</th>
                  <th scope="col">{t('参考金额（人民币元）')}</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row) => (
                  <tr key={row.category}>
                    <td>{t(labels[row.category])}</td>
                    <td>{row.hours}</td>
                    <td>{row.amount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            {t(
              '分项和合计分别以未舍入的精确值计算后四舍五入至分；显示分项相加可能与合计有分差。本工具不抵扣已经支付金额，不计算应发或实发工资。',
            )}
          </p>
        </div>
      )}
      <p className="lt-source">
        <strong>
          {t(
            '依据：《中华人民共和国劳动法》第44、51条，《国务院关于职工工作时间的规定》第3、5条，《工资支付暂行规定》第13条、劳部发〔1995〕226号第二条第1项、人社部发〔2025〕2号及国务院令第795号。',
          )}
        </strong>
        <br />
        <code>{overtimeSources.laborLaw}</code>
        <br />
        <code>{overtimeSources.standardHours}</code>
        <br />
        <code>{overtimeSources.wagePayment}</code>
        <br />
        <span>{t('劳部发〔1995〕226号：官方公报转载的国家文件部分。')}</span>{' '}
        <code>{overtimeSources.wageSupplement}</code>
        <br />
        <code>{overtimeSources.holidayRule}</code>
        <br />
        <code>{overtimeSources.holidayExplanation}</code>
        <br />
        <code>{overtimeSources.wageConversion}</code>
        <br />
        {t('适用起日：{start}；法源核对日期：{checked}。', {
          start: overtimeSources.scopeFrom,
          checked: overtimeSources.checkedOn,
        })}
      </p>
    </section>
  )
}
