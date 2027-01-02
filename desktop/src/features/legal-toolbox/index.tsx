import { useState, type FormEvent } from 'react'
import { t } from '../../i18n'
import {
  CalculationError,
  courtFee,
  periodEnd,
  publishedCalendarCheck,
  simpleInterest,
  delayedPerformanceIncrease,
  type FeeKind,
  type PeriodKind,
  type PeriodUnit,
  type InterestBasis,
} from './calculator.ts'
import { legalTools, type LegalToolId } from './quickToolPreferences'
import { LprReference } from './LprReference'
import { LostIncome } from './LostIncome'
import { OvertimePay } from './OvertimePay'
import { CivilCompensation } from './CivilCompensation'
import { EmploymentCompensation } from './EmploymentCompensation'
import { LibertyCompensation } from './LibertyCompensation'
import './toolbox.css'

const errorKeys = {
  amount: '请输入大于零且最多两位小数的人民币金额（整数部分最多13位）。',
  rate: '请输入非负年利率百分数（整数部分最多4位，小数最多4位）。',
  date: '日期无效或超出支持的公历范围。',
  duration: '请输入正整数期间。',
  order: '结束日期不得早于开始日期。',
  adjustment: '人工核对日期不得早于未调整日期。',
  kind: '请选择本工具支持的计算口径。',
  confirmation: '请先核实并确认本段适用范围及计息日数。',
  chargeableDays: '请输入0至9999999的整数计息日数。',
} as const

function errorText(error: unknown) {
  return error instanceof CalculationError ? t(errorKeys[error.code]) : t('计算未完成，请检查输入。')
}

function Source({ title, address }: { title: string; address: string }) {
  return (
    <p className="lt-source">
      <strong>{title}</strong>
      <br />
      <code>{address}</code>
    </p>
  )
}

function Fee() {
  const [kind, setKind] = useState<FeeKind>('property')
  const [amount, setAmount] = useState('')
  const [noAmount, setNoAmount] = useState(false)
  const [result, setResult] = useState<ReturnType<typeof courtFee>>()
  const [error, setError] = useState<unknown>()
  const clear = () => {
    setResult(undefined)
    setError(undefined)
  }
  function calculate(event: FormEvent) {
    event.preventDefault()
    clear()
    try {
      setResult(courtFee(kind, amount, noAmount))
    } catch (e) {
      setError(e)
    }
  }
  return (
    <section className="lt-card">
      <h2>{t('法院费用估算')}</h2>
      <p>
        {t(
          '中国大陆法院法定收费标准的基础金额估算；不含减半、司法救助、其他申请费、鉴定、公告、保全担保等费用，也不决定实际承担人。以法院通知和裁判为准。',
        )}
      </p>
      <form onSubmit={calculate}>
        <label>
          {t('费用类别')}
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as FeeKind)
              setNoAmount(false)
              clear()
            }}
          >
            <option value="property">{t('财产案件受理费（全额）')}</option>
            <option value="preservation">{t('申请保全费')}</option>
            <option value="execution">{t('有执行金额的申请执行费')}</option>
          </select>
        </label>
        {kind === 'preservation' && (
          <label className="lt-check">
            <input
              type="checkbox"
              checked={noAmount}
              onChange={(e) => {
                setNoAmount(e.target.checked)
                clear()
              }}
            />
            {t('不涉及财产数额的保全')}
          </label>
        )}
        <label>
          {kind === 'property'
            ? t('诉讼请求金额或价额（元）')
            : kind === 'preservation'
              ? t('实际保全财产数额（元）')
              : t('执行金额或价额（元）')}
          <input
            type="text"
            inputMode="decimal"
            value={amount}
            disabled={noAmount}
            onChange={(e) => {
              setAmount(e.target.value)
              clear()
            }}
            placeholder="100000.00"
          />
        </label>
        <button type="submit" className="sa-btn primary">
          {t('计算费用')}
        </button>
      </form>
      {error !== undefined && (
        <p role="alert" className="lt-error">
          {errorText(error)}
        </p>
      )}
      {result && (
        <div className="lt-result" aria-live="polite">
          <div className="lt-total">
            <span>{t('估算合计（人民币元）')}</span>
            <strong>{result.total}</strong>
          </div>
          <div className="lt-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('金额区段（元）')}</th>
                  <th>{t('本段金额（元）')}</th>
                  <th>{t('计费方式')}</th>
                  <th>{t('本段精确费用（元）')}</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r, i) => (
                  <tr key={i}>
                    <td>
                      {r.lower === null
                        ? t('不涉金额')
                        : r.upper === null
                          ? t('超过 {lower}', { lower: r.lower })
                          : r.lower === '0.00'
                            ? t('不超过 {upper}', { upper: r.upper })
                            : t('超过 {lower} 至 {upper}', { lower: r.lower, upper: r.upper })}
                    </td>
                    <td>{r.amount ?? '—'}</td>
                    <td>{r.ratePercent === null ? t('固定金额') : r.ratePercent + '%'}</td>
                    <td>{r.exactFee}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            {t('分段精确合计：{amount} 元。', { amount: result.subtotal })}{' '}
            {result.capped ? t('保全申请费已按5000元上限计算。') : ''}
          </p>
          <p>
            {t('各段不先舍入，合计及适用上限后按四舍五入显示到分；此为工具显示口径，并非法院统一舍入规则。')}
          </p>
        </div>
      )}
      {kind === 'property' && <p>{t('案件受理费通常由原告等依法预交，终局负担须核对裁判。')}</p>}
      {kind === 'preservation' && <p>{t('保全申请费由申请人预交，实际费用负担须另核。')}</p>}
      {kind === 'execution' && (
        <p>{t('无执行金额或价额的情形不在本工具范围；执行申请费不由申请人预交，实际执行后交纳。')}</p>
      )}
      <Source
        title={t(
          '依据：国务院令第481号《诉讼费用交纳办法》第13条第1项、第14条第1、2项及第20条；核对日：2026-12-30。',
        )}
        address="https://www.court.gov.cn/jianshe/xiangqing/5092.html"
      />
    </section>
  )
}

function Period() {
  const [kind, setKind] = useState<PeriodKind>('civil')
  const [start, setStart] = useState('')
  const [duration, setDuration] = useState('')
  const [unit, setUnit] = useState<PeriodUnit>('days')
  const [verified, setVerified] = useState('')
  const [result, setResult] = useState<ReturnType<typeof periodEnd>>()
  const [error, setError] = useState<unknown>()
  const clear = () => {
    setResult(undefined)
    setError(undefined)
  }
  const calendar = result ? publishedCalendarCheck(result.original) : undefined
  function calculate(event: FormEvent) {
    event.preventDefault()
    clear()
    try {
      setResult(periodEnd(kind, start, duration, unit, verified))
    } catch (e) {
      setError(e)
    }
  }
  return (
    <section className="lt-card">
      <h2>{t('期间日期估算')}</h2>
      <p>
        {t(
          '由本人确定起算事实和适用规则。只计算连续公历日或民法普通年月，不自动选择上诉、答辩、诉讼时效等法定期间。',
        )}
      </p>
      <form onSubmit={calculate}>
        <label>
          {t('期间计算口径')}
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as PeriodKind)
              setUnit('days')
              setVerified('')
              clear()
            }}
          >
            <option value="civil">{t('民法普通期间（年、月、日）')}</option>
            <option value="procedure">{t('民事诉讼期间（仅按日）')}</option>
          </select>
        </label>
        <label>
          {t('已核实起算事件日期（起始日不计）')}
          <input
            type="date"
            value={start}
            onChange={(e) => {
              setStart(e.target.value)
              setVerified('')
              clear()
            }}
          />
        </label>
        <div className="lt-pair">
          <label>
            {t('期间数量')}
            <input
              inputMode="numeric"
              value={duration}
              onChange={(e) => {
                setDuration(e.target.value)
                setVerified('')
                clear()
              }}
              placeholder="15"
            />
          </label>
          <label>
            {t('期间单位')}
            <select
              value={unit}
              onChange={(e) => {
                setUnit(e.target.value as PeriodUnit)
                setVerified('')
                clear()
              }}
            >
              <option value="days">{t('日')}</option>
              {kind === 'civil' && (
                <>
                  <option value="months">{t('月')}</option>
                  <option value="years">{t('年')}</option>
                </>
              )}
            </select>
          </label>
        </div>
        <label>
          {t('本人已核实的末日调整（选填）')}
          <input
            type="date"
            value={verified}
            onChange={(e) => {
              setVerified(e.target.value)
              clear()
            }}
          />
        </label>
        <button type="submit" className="sa-btn primary">
          {t('计算期间')}
        </button>
      </form>
      {error !== undefined && (
        <p role="alert" className="lt-error">
          {errorText(error)}
        </p>
      )}
      {result && (
        <div className="lt-result" aria-live="polite">
          <div className="lt-total">
            <span>{t('未核法定休假日的原始届满日期')}</span>
            <strong>{result.original}</strong>
          </div>
          {calendar && (
            <div>
              <p>
                {calendar.candidate
                  ? t('全国放假调休日历核对候选：{date}（不等于法律届满日）', { date: calendar.candidate })
                  : t('该日期超出已收录的年度通知范围，无法给出日历候选。')}
              </p>
              {calendar.sources.map((source) => (
                <Source key={source.year} title={source.notice} address={source.url} />
              ))}
              <p>
                {t(
                  '日历候选仅核对末日及随后的全国休假、周末、调休上班安排，不扣减期间内假期；法院及其他机构实际办公、地方安排与特殊规定仍须另核。',
                )}
              </p>
            </div>
          )}
          {result.supplied && (
            <p>{t('本人输入的调整日期：{date}。工具未核验该日是否依法顺延。', { date: result.supplied })}</p>
          )}
          <p>{t('起始日不计入；按日的期间使用连续公历日。末日休假调整、业务截止时间和特殊规则均须另核。')}</p>
          {kind === 'civil' && <p>{t('民法年月期间按到期月对应日期计算，无对应日期则取月末。')}</p>}
          {kind === 'procedure' && <p>{t('民事诉讼送达、在途交邮及法院准许顺延情形须另行核实。')}</p>}
        </div>
      )}
      <p>
        {t(
          '日历仅收录2026及2027年全国通知；未计算小时、中止、中断、延长等特殊情形。不要直接作为最终法律期限。',
        )}
      </p>
      {kind === 'civil' ? (
        <Source
          title={t('依据：《中华人民共和国民法典》第200–204条；核对日：2026-12-30。')}
          address="https://www.court.gov.cn/zixun/xiangqing/233181.html"
        />
      ) : (
        <Source
          title={t('依据：《中华人民共和国民事诉讼法》（2023年修正）第85–86条；核对日：2026-12-30。')}
          address="https://ipc.court.gov.cn/zh-cn/news/view-6231.html"
        />
      )}
    </section>
  )
}

function Interest() {
  const [principal, setPrincipal] = useState('')
  const [rate, setRate] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [basis, setBasis] = useState<InterestBasis>('365')
  const [result, setResult] = useState<ReturnType<typeof simpleInterest>>()
  const [error, setError] = useState<unknown>()
  const clear = () => {
    setResult(undefined)
    setError(undefined)
  }
  function calculate(event: FormEvent) {
    event.preventDefault()
    clear()
    try {
      setResult(simpleInterest(principal, rate, start, end, basis))
    } catch (e) {
      setError(e)
    }
  }
  return (
    <section className="lt-card">
      <h2>{t('普通单利估算')}</h2>
      <p>
        {t(
          '固定本金和本人输入的固定年利率，按实际自然日计算单利。开始日计入，结束日不计入；非法律期间算法。',
        )}
      </p>
      <form onSubmit={calculate}>
        <label>
          {t('本金（人民币元）')}
          <input
            inputMode="decimal"
            placeholder="100000.00"
            value={principal}
            onChange={(e) => {
              setPrincipal(e.target.value)
              clear()
            }}
          />
        </label>
        <label>
          {t('年利率（%）')}
          <input
            inputMode="decimal"
            placeholder="5.00"
            value={rate}
            onChange={(e) => {
              setRate(e.target.value)
              clear()
            }}
          />
        </label>
        <div className="lt-pair">
          <label>
            {t('计息开始日期')}
            <input
              type="date"
              value={start}
              onChange={(e) => {
                setStart(e.target.value)
                clear()
              }}
            />
          </label>
          <label>
            {t('计息结束日期')}
            <input
              type="date"
              value={end}
              onChange={(e) => {
                setEnd(e.target.value)
                clear()
              }}
            />
          </label>
        </div>
        <label>
          {t('年天数口径')}
          <select
            value={basis}
            onChange={(e) => {
              setBasis(e.target.value as InterestBasis)
              clear()
            }}
          >
            <option value="365">{t('实际日数 / 365')}</option>
            <option value="360">{t('实际日数 / 360')}</option>
            <option value="actual">{t('实际日数 / 各年实际天数（365或366）')}</option>
          </select>
        </label>
        <button type="submit" className="sa-btn primary">
          {t('计算单利')}
        </button>
      </form>
      {error !== undefined && (
        <p role="alert" className="lt-error">
          {errorText(error)}
        </p>
      )}
      {result && (
        <div className="lt-result" aria-live="polite">
          <div className="lt-total">
            <span>{t('利息（人民币元）')}</span>
            <strong>{result.interest}</strong>
          </div>
          <p>
            {t('本息合计：{amount} 元；实际计息日数：{days}。', { amount: result.total, days: result.days })}
          </p>
          {result.segments.length > 0 && (
            <div className="lt-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('计息开始日期')}</th>
                    <th>{t('计息结束日期')}</th>
                    <th>{t('实际日数')}</th>
                    <th>{t('年天数')}</th>
                  </tr>
                </thead>
                <tbody>
                  {result.segments.map((s) => (
                    <tr key={s.start}>
                      <td>{s.start}</td>
                      <td>{s.end}</td>
                      <td>{s.days}</td>
                      <td>{s.denominator}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p>{t('本金 × 年利率百分数 ÷ 100 × 各段实际日数/年天数之和；最终利息四舍五入到分。')}</p>
        </div>
      )}
      <p>
        {t(
          '不自动读取LPR，不计算复利、分期还款、法定利率上限或判决迟延履行利息，不判断利率是否合法或可获支持。',
        )}
      </p>
    </section>
  )
}

function DelayedPerformance() {
  const [balance, setBalance] = useState('')
  const [days, setDays] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [result, setResult] = useState<ReturnType<typeof delayedPerformanceIncrease>>()
  const [error, setError] = useState<unknown>()
  const clear = () => {
    setResult(undefined)
    setError(undefined)
  }
  const changed = () => {
    setConfirmed(false)
    clear()
  }
  function calculate(event: FormEvent) {
    event.preventDefault()
    clear()
    try {
      setResult(delayedPerformanceIncrease(balance, days, confirmed))
    } catch (e) {
      setError(e)
    }
  }
  return (
    <section className="lt-card">
      <h2>{t('迟延履行加倍部分债务利息估算')}</h2>
      <p>{t('仅估算执行阶段固定人民币金额单段的加倍部分，不是普通利息乘二，也不是全部迟延履行利息。')}</p>
      <form onSubmit={calculate}>
        <label>
          {t('尚未清偿的生效法律文书确定的金钱债务（不含一般债务利息，人民币元）')}
          <input
            inputMode="decimal"
            placeholder="100000.00"
            value={balance}
            onChange={(e) => {
              setBalance(e.target.value)
              changed()
            }}
          />
        </label>
        <label>
          {t('本人核实的依法计息日数')}
          <input
            inputMode="numeric"
            placeholder="30"
            value={days}
            onChange={(e) => {
              setDays(e.target.value)
              changed()
            }}
          />
        </label>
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
            '我已核实：本段均在2014年8月1日起的规则适用范围内，人民币计息基数固定，日数已排除依法不计息的期间。',
          )}
        </label>
        <button type="submit" className="sa-btn primary" disabled={!confirmed}>
          {t('计算加倍部分')}
        </button>
      </form>
      {error !== undefined && (
        <p role="alert" className="lt-error">
          {errorText(error)}
        </p>
      )}
      {result && (
        <div className="lt-result" aria-live="polite">
          <div className="lt-total">
            <span>{t('加倍部分债务利息（人民币元）')}</span>
            <strong>{result.increasedInterest}</strong>
          </div>
          <p>
            {t('计算明细：{balance} 元 × 0.000175/日 × {days} 日；最终金额四舍五入到分（展示口径）。', {
              balance: result.balance,
              days: result.days,
            })}
          </p>
        </div>
      )}
      <p>
        {t(
          '起止日期、分期、部分履行、法院划拨或变价、中止或暂缓执行、再审、清偿顺序、2014年8月1日前期间及外币折算均须另核；本工具不自动认定或计算。',
        )}
      </p>
      <p>
        {t(
          '一般债务利息另按生效法律文书确定的方法计算；未确定给付的，不予计算。本工具不计算一般债务利息或全部债务金额。',
        )}
      </p>
      <Source
        title={t('依据：《中华人民共和国民事诉讼法》（2023年修正）第264条；核对日：2026-12-31。')}
        address="https://ipc.court.gov.cn/zh-cn/news/view-6231.html"
      />
      <Source
        title={t('依据：法释〔2014〕8号第1–4、7条；2014年8月1日起施行。')}
        address="https://www.court.gov.cn/fabu/xiangqing/6628.html"
      />
    </section>
  )
}

export function LegalTool({ tool }: { tool: LegalToolId }) {
  return tool === 'fee' ? (
    <Fee />
  ) : tool === 'period' ? (
    <Period />
  ) : tool === 'interest' ? (
    <Interest />
  ) : tool === 'delay' ? (
    <DelayedPerformance />
  ) : tool === 'lpr' ? (
    <LprReference />
  ) : tool === 'liberty-compensation' ? (
    <LibertyCompensation />
  ) : tool === 'lost-income' ? (
    <LostIncome />
  ) : tool === 'employment-compensation' ? (
    <EmploymentCompensation />
  ) : tool === 'civil-compensation' ? (
    <CivilCompensation />
  ) : (
    <OvertimePay />
  )
}

export default function LegalToolbox() {
  const [tool, setTool] = useState<LegalToolId>('fee')
  return (
    <main className="lt-workbench sa-scroll">
      <h1>{t('法律工具箱')}</h1>
      <p className="lt-intro">
        {t('独立本机计算，不读取案件、不保存输入、不登记日历，也不发送数据。结果仅供核对。')}
      </p>
      <nav className="lt-nav" aria-label={t('法律工具箱')}>
        {legalTools.map(({ id, label }) => (
          <button key={id} aria-pressed={tool === id} onClick={() => setTool(id)}>
            {t(label)}
          </button>
        ))}
      </nav>
      <LegalTool key={tool} tool={tool} />
    </main>
  )
}
