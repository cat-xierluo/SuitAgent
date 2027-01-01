import { useState, type FormEvent } from 'react'
import { t } from '../../i18n'
import {
  lostIncome,
  LostIncomeError,
  lostIncomeSources,
  type LostIncomeInput,
  type LostIncomeResult,
  type LostIncomeErrorCode,
} from './lost-income'

const errors: Record<LostIncomeErrorCode, string> = {
  confirmation: '请先核实并确认误工费的适用范围、证据及计算口径。',
  mode: '请选择误工费收入依据。',
  amount: '请输入非负人民币金额，整数部分最多13位、小数最多2位。',
  'negative-loss': '实际收入高于无误工时收入，不能据此计算正的收入损失，请另核。',
  days: '请输入0至9999999的整数误工日数。',
  divisor: '请输入经本人核实的1至366的整数年天数。',
}

const modeLabels = {
  fixed: '有固定收入：实际减少额',
  'three-years': '无固定收入：最近三年平均收入可举证',
  industry: '无固定收入：不能证明三年平均收入，行业工资参考',
} as const

type Mode = LostIncomeInput['mode']
type Field = 'expected' | 'received' | 'year1' | 'year2' | 'year3' | 'wage' | 'days' | 'divisor'
const emptyFields: Record<Field, string> = {
  expected: '',
  received: '',
  year1: '',
  year2: '',
  year3: '',
  wage: '',
  days: '',
  divisor: '',
}

export function LostIncome() {
  const [mode, setMode] = useState<Mode>('fixed')
  const [fields, setFields] = useState(emptyFields)
  const [confirmed, setConfirmed] = useState(false)
  const [result, setResult] = useState<LostIncomeResult>()
  const [error, setError] = useState<string>()
  function clear() {
    setResult(undefined)
    setError(undefined)
  }
  function changed() {
    clear()
    setConfirmed(false)
  }
  function field(key: Field, label: string, inputMode: 'decimal' | 'numeric' = 'decimal') {
    return (
      <label>
        {t(label)}
        <input
          type="text"
          inputMode={inputMode}
          value={fields[key]}
          onChange={(e) => {
            setFields((previous) => ({ ...previous, [key]: e.target.value }))
            changed()
          }}
        />
      </label>
    )
  }
  function calculate(event: FormEvent) {
    event.preventDefault()
    clear()
    try {
      const input: LostIncomeInput =
        mode === 'fixed'
          ? { mode, expected: fields.expected, received: fields.received }
          : mode === 'three-years'
            ? {
                mode,
                annual: [fields.year1, fields.year2, fields.year3],
                days: fields.days,
                divisor: fields.divisor,
              }
            : { mode, wage: fields.wage, days: fields.days, divisor: fields.divisor }
      setResult(lostIncome(input, confirmed))
    } catch (e) {
      setError(e instanceof LostIncomeError ? errors[e.code] : '计算未完成，请检查输入。')
    }
  }
  return (
    <section className="lt-card">
      <h2>{t('民事人身损害误工费估算')}</h2>
      <p>
        {t(
          '仅供中国大陆普通民事侵权人身损害的收入损失核对，适用2022年5月1日起发生侵权行为的解释口径；不用于工伤待遇、国家赔偿或其他特殊规则。',
        )}
      </p>
      <p>
        {t(
          '误工期间应以医疗机构证明核实；因伤致残持续误工时可计至定残前一日。工具不判断误工事实、期间、证据是否采信、责任比例或最终可赔金额。',
        )}
      </p>
      <form onSubmit={calculate} noValidate>
        <label>
          {t('误工费收入依据')}
          <select
            aria-label={t('误工费收入依据')}
            value={mode}
            onChange={(e) => {
              setMode(e.target.value as Mode)
              setFields(emptyFields)
              changed()
            }}
          >
            {Object.entries(modeLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
        {mode === 'fixed' && (
          <>
            <p className="lt-lpr-note">
              {t(
                '只比较同一已核实误工期间无误工时本应取得的收入与实际取得收入，不用标准工资或天数强行推算。',
              )}
            </p>
            {field('expected', '同一误工期间本应取得收入（人民币元）')}
            {field('received', '同一误工期间实际取得收入（人民币元）')}
          </>
        )}
        {mode === 'three-years' && (
          <>
            <p className="lt-lpr-note">
              {t(
                '仅在没有固定收入且可以举证最近完整三年的收入状况时使用；三个完整年度均须输入，零收入也应有依据。',
              )}
            </p>
            {field('year1', '最近三年：第一年收入（人民币元）')}
            {field('year2', '最近三年：第二年收入（人民币元）')}
            {field('year3', '最近三年：第三年收入（人民币元）')}
          </>
        )}
        {mode === 'industry' && (
          <>
            <p className="lt-lpr-note">
              {t(
                '仅在没有固定收入且无法举证最近三年平均收入时，才可考虑受诉法院所在地相同或相近行业的上一年度职工平均工资。“上一年度”指一审法庭辩论终结时的上一统计年度；须核对政府统计部门公开数据，工具不选地区、行业或统计年度，不内置工资。',
              )}
            </p>
            {field('wage', '本人核实的该行业上一统计年度职工平均年工资（人民币元）')}
          </>
        )}
        {mode !== 'fixed' && (
          <>
            {field('days', '本人核实的误工日数', 'numeric')}
            {field('divisor', '本人核实的年天数换算口径', 'numeric')}
            <p className="lt-lpr-note">
              {t(
                '司法解释未统一规定年收入换算日收入的天数。请核对适用的计算口径，确保误工日数与年天数口径一致；工具不默认365天或任何其他基数。',
              )}
            </p>
          </>
        )}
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
            mode === 'fixed'
              ? '我已核实本案适用范围、固定收入状况、误工期间及同一期间实际收入减少的证据与因果关系。'
              : mode === 'three-years'
                ? '我已核实本案适用范围、无固定收入、最近三年收入证据、误工日数和年天数换算口径。'
                : '我已核实本案适用范围、无固定收入且不能证明最近三年平均收入、受诉法院所在地与相同或相近行业、上一统计年度政府公开工资数据、误工日数和年天数换算口径。',
          )}
        </label>
        <button type="submit" className="sa-btn primary" disabled={!confirmed}>
          {t('计算误工费参考')}
        </button>
      </form>
      {error && (
        <p className="lt-error" role="alert">
          {t(error)}
        </p>
      )}
      {result && (
        <div className="lt-result" aria-live="polite">
          <div className="lt-total">
            <span>{t('误工费参考金额（人民币元）')}</span>
            <strong>{result.total}</strong>
          </div>
          <p>{t(modeLabels[result.mode])}</p>
          <p>
            {result.mode === 'fixed'
              ? t('同一期间：{expected} 元 − {received} 元。', result)
              : result.mode === 'three-years'
                ? t('三年合计 {annualSum} 元 ÷ 3 ÷ {divisor} × {days} 日。', result)
                : t('行业年工资 {wage} 元 ÷ {divisor} × {days} 日。', result)}
          </p>
          <p>{t('计算过程中不提前舍入，最终金额四舍五入至分，仅为本工具展示口径。')}</p>
        </div>
      )}
      <p className="lt-source">
        <strong>{t('依据：《中华人民共和国民法典》第1179条。')}</strong>
        <br />
        <code>{lostIncomeSources.civilCode}</code>
        <br />
        <strong>
          {t(
            '依据：最高人民法院人身损害赔偿司法解释（2022年修正）第7、22、24条；适用起日：{start}；法源核对日：{checked}。',
            { start: lostIncomeSources.effectiveFrom, checked: lostIncomeSources.checkedOn },
          )}
        </strong>
        <br />
        <code>{lostIncomeSources.interpretation}</code>
      </p>
    </section>
  )
}
