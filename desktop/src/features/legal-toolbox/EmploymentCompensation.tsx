import { useState, type FormEvent } from 'react'
import { t } from '../../i18n'
import {
  employmentCompensation,
  CompensationError,
  compensationSources,
  type CompensationErrorCode,
  type CompensationMode,
  type CompensationResult,
  type RemainingTenure,
} from './employment-compensation'

const errors: Record<CompensationErrorCode, string> = {
  confirmation: '请先核实并确认经济补偿或赔偿金的适用范围及计算口径。',
  mode: '请选择本人已核实的经济补偿或赔偿金口径。',
  years: '请输入0至99的完整工作年数（整数）。',
  remaining: '请选择不足一年的剩余工作期间。',
  tenure: '工作期间为零，无实际工作期间；请核实完整年数及剩余期间。',
  amount: '请输入非负人民币金额，整数部分最多13位、小数最多2位。',
  'local-values': '当地最低月工资和上年度职工月平均工资必须大于零；最低工资超过三倍平均工资时请另核。',
}

const modeLabels = {
  economic: '经济补偿（N）',
  unlawful: '违法解除或终止赔偿金（2N）',
} as const
const remainingLabels = {
  none: '无剩余工作期间',
  'under-six': '不足六个月（有剩余）',
  'six-or-more': '满六个月但不足一年',
} as const
const emptyFields = { years: '', average: '', minimum: '', localAverage: '' }
type Field = keyof typeof emptyFields

export function EmploymentCompensation() {
  const [mode, setMode] = useState<CompensationMode | ''>('')
  const [remaining, setRemaining] = useState<RemainingTenure | ''>('')
  const [fields, setFields] = useState(emptyFields)
  const [confirmed, setConfirmed] = useState(false)
  const [result, setResult] = useState<CompensationResult>()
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
      setResult(
        employmentCompensation(
          { ...fields, mode: mode as CompensationMode, remaining: remaining as RemainingTenure },
          confirmed,
        ),
      )
    } catch (e) {
      setError(e instanceof CompensationError ? errors[e.code] : '计算未完成，请检查输入。')
    }
  }
  return (
    <section className="lt-card">
      <h2>{t('经济补偿与违法解除赔偿金估算')}</h2>
      <p>
        {t(
          '仅用于中国大陆普通劳动关系：开始于2008年1月1日及以后，解除或终止发生于2008年9月18日及以后（两项法源均已施行），且履行地与用人单位注册地一致。本人核实N或2N适用条件；工具不推算日期或判断解除是否合法、劳动关系、请求权或是否继续履行。',
        )}
      </p>
      <p>
        {t(
          '不适用2008年前用工、2008年9月18日前解除或终止、履行地与注册地不同、跨单位年限合并、已支付补偿扣除、代通知金（N+1）、欠薪或其他待遇；2N与N择一，不叠加。',
        )}
      </p>
      <form onSubmit={calculate} noValidate>
        <label>
          {t('本人已核实的计算口径')}
          <select
            aria-label={t('本人已核实的计算口径')}
            value={mode}
            onChange={(e) => {
              setMode(e.target.value as CompensationMode | '')
              setFields(emptyFields)
              setRemaining('')
              changed()
            }}
          >
            <option value="">{t('请选择计算口径')}</option>
            {Object.entries(modeLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
        {field('years', '在本单位完整工作年数', 'numeric')}
        <label>
          {t('不足一年的剩余工作期间')}
          <select
            aria-label={t('不足一年的剩余工作期间')}
            value={remaining}
            onChange={(e) => {
              setRemaining(e.target.value as RemainingTenure | '')
              changed()
            }}
          >
            <option value="">{t('请选择剩余期间')}</option>
            {Object.entries(remainingLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
        <p className="lt-lpr-note">
          {t(
            '满一年折算一个月工资；剩余满六个月按一年，不满六个月按半年。请本人核对在本单位工作期间，不按日期推算。',
          )}
        </p>
        {field('average', '解除或终止前本人应得平均月工资（人民币元）')}
        <p className="lt-lpr-note">
          {t(
            '以解除或终止前12个月应得工资的平均值填写，工作未满12个月使用实际工作月数；包括计时或计件工资、奖金、津贴及补贴等货币收入，不是仅实发工资。',
          )}
        </p>
        {field('minimum', '本人核实的当地最低月工资（人民币元）')}
        {field('localAverage', '本人核实的用人单位所在市上年度公布职工月平均工资（人民币元）')}
        <p className="lt-lpr-note">
          {t(
            '按适用的当地最低工资及用人单位所在直辖市、设区的市公布的上年度职工月平均工资核实；不内置地区、年份或工资。月工资高于三倍地方平均工资时才按三倍及最高12年计算；等于三倍时不适用这一上限。',
          )}
        </p>
        <label className="lt-check">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={!mode}
            onChange={(e) => {
              setConfirmed(e.target.checked)
              clear()
            }}
          />
          {t(
            mode === 'unlawful'
              ? '我已核实普通劳动关系于2008年1月1日及以后开始、2008年9月18日及以后解除或终止、履行地与注册地一致，及2N条件（不要求或不能继续履行）、工作年限、应得平均工资及两项地方工资标准。'
              : '我已核实普通劳动关系于2008年1月1日及以后开始、2008年9月18日及以后解除或终止、履行地与注册地一致，及N条件、工作年限、应得平均工资及两项地方工资标准。',
          )}
        </label>
        <button type="submit" className="sa-btn primary" disabled={!confirmed}>
          {t('计算补偿或赔偿参考')}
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
            <span>{t('补偿或赔偿参考金额（人民币元）')}</span>
            <strong>{result.total}</strong>
          </div>
          <p>{t(modeLabels[result.mode])}</p>
          <p>
            {t('月工资基数 {base} 元 × 折算年限 {payableTenure} × {multiplier}。', {
              base: result.base,
              payableTenure: result.payableTenure,
              multiplier: result.multiplier,
            })}
          </p>
          <p>
            {t('三倍当地平均工资为 {threshold} 元；原折算年限 {tenure}。', {
              threshold: result.threshold,
              tenure: result.tenure,
            })}
          </p>
          {result.minimumApplied && <p>{t('本人平均工资低于最低工资，已按最低工资计算。')}</p>}
          {result.highWageCap && <p>{t('高于三倍当地平均工资，适用三倍工资及最高12年上限。')}</p>}
          {result.tenureCapped && <p>{t('折算年限已限制为12年。')}</p>}
          <p>{t('计算过程中不提前舍入，最终金额四舍五入至分，仅为本工具展示口径。')}</p>
        </div>
      )}
      <p className="lt-source">
        <strong>
          {t(
            '依据：《中华人民共和国劳动合同法》第46–48、87、97、98条（2008年1月1日起施行）；法源核对日：{checked}。',
            { checked: compensationSources.checkedOn },
          )}
        </strong>
        <br />
        <code>{compensationSources.laborContractLaw}</code>
        <br />
        <strong>
          {t(
            '依据：国务院令535号《中华人民共和国劳动合同法实施条例》第14、25、27、38条（{effective}起施行）。',
            { effective: compensationSources.regulationEffectiveFrom },
          )}
        </strong>
        <br />
        <code>{compensationSources.implementingRegulation}</code>
      </p>
    </section>
  )
}
