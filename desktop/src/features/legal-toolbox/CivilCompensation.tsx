import { useState, type FormEvent } from 'react'
import { t } from '../../i18n'
import {
  civilCompensation,
  CivilError,
  civilCompensationSources,
  type CivilMode,
  type RateBasis,
  type CivilResult,
  type CivilErrorCode,
} from './civil-compensation'

const labels = { disability: '残疾赔偿金基础金额', death: '死亡赔偿金基础金额' } as const
const errors: Record<CivilErrorCode, string> = {
  confirmation: '请先核对并确认本次基础金额估算口径。',
  mode: '请选择赔偿金类别。',
  basis: '请选择已核实的统计标准适用依据。',
  age: '请输入本人核实的0至150整数周岁（本工具输入范围）。',
  year: '请输入2022年起且不晚于当前中国大陆年份的一审辩论终结年份及其上一统计年度（须相差一年）。',
  region: '请输入已核实的统计地区（不超过80字）。',
  source: '请输入公开统计资料名称（不超过240字）。',
  amount: '请输入大于零且最多两位小数的人民币金额（整数部分最多13位）。',
  higher: '住所地或经常居住地须为不同统计地区，且年标准严格高于受诉法院所在地。',
  coefficient: '请输入本人核实的大于0且不超过100的赔偿系数百分比（最多4位小数）。',
}
const empty = {
  age: '',
  debateYear: '',
  statisticalYear: '',
  courtRegion: '',
  courtAnnual: '',
  courtSource: '',
  higherRegion: '',
  higherAnnual: '',
  higherSource: '',
  coefficient: '',
}
type Field = keyof typeof empty
export function CivilCompensation() {
  const [mode, setMode] = useState<CivilMode | ''>('')
  const [basis, setBasis] = useState<RateBasis | ''>('')
  const [fields, setFields] = useState(empty)
  const [confirmed, setConfirmed] = useState(false)
  const [result, setResult] = useState<CivilResult>()
  const [error, setError] = useState<string>()
  function clear() {
    setResult(undefined)
    setError(undefined)
  }
  function changed() {
    clear()
    setConfirmed(false)
  }
  function field(key: Field, label: string, inputMode?: 'numeric' | 'decimal', maxLength?: number) {
    return (
      <label>
        {t(label)}
        <input
          type="text"
          inputMode={inputMode}
          maxLength={maxLength}
          value={fields[key]}
          onChange={(e) => {
            setFields((old) => ({ ...old, [key]: e.target.value }))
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
        civilCompensation(
          {
            mode: mode as CivilMode,
            basis: basis as RateBasis,
            age: fields.age,
            debateYear: fields.debateYear,
            statisticalYear: fields.statisticalYear,
            court: { region: fields.courtRegion, annual: fields.courtAnnual, source: fields.courtSource },
            ...(basis === 'verified-higher'
              ? {
                  higher: {
                    region: fields.higherRegion,
                    annual: fields.higherAnnual,
                    source: fields.higherSource,
                  },
                }
              : {}),
            ...(mode === 'disability' ? { coefficient: fields.coefficient } : {}),
          },
          confirmed,
        ),
      )
    } catch (e) {
      setError(e instanceof CivilError ? errors[e.code] : '计算未完成，请检查输入。')
    }
  }
  return (
    <section className="lt-card">
      <h2>{t('民事人身损害伤残与死亡赔偿基础估算')}</h2>
      <p>
        {t(
          '仅限中国大陆自2022年5月1日起发生侵权行为的普通民事人身损害；本工具只估算赔偿金基础部分，不判断请求权、侵权责任、证据采信或最终赔偿。',
        )}
      </p>
      <p>
        {t(
          '不计算依法计入赔偿金的被扶养人生活费、其他损害项目或责任比例；不处理工伤、国家赔偿、行业特别规则、残疾赔偿金特殊调整、继续给付或定期金，以及同一侵权造成多人死亡时相同数额的裁量规则。',
        )}
      </p>
      <form onSubmit={calculate} noValidate>
        <label>
          {t('赔偿金类别')}
          <select
            aria-label={t('赔偿金类别')}
            value={mode}
            onChange={(e) => {
              setMode(e.target.value as CivilMode)
              setFields(empty)
              setBasis('')
              changed()
            }}
          >
            <option value="">{t('请选择赔偿金类别。')}</option>
            {Object.entries(labels).map(([value, label]) => (
              <option value={value} key={value}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
        {mode && (
          <>
            {field(
              'age',
              mode === 'disability' ? '本人核实的定残时周岁' : '本人核实的死亡时周岁',
              'numeric',
              3,
            )}
            <p className="lt-lpr-note">
              {t(
                '基础年限：60周岁及以下为20年，61至74周岁每增加一周岁减一年，75周岁及以上为5年。残疾赔偿金自定残日起计算；周岁由本人核实，不从生日推算。',
              )}
            </p>
            {field('debateYear', '一审法庭辩论终结年份', 'numeric', 4)}
            {field('statisticalYear', '本人核实的上一统计年度', 'numeric', 4)}
            <p className="lt-lpr-note">
              {t(
                '上一年度以一审法庭辩论终结为基准，按上一统计年度省、自治区、直辖市及经济特区、计划单列市的政府统计部门公布数据核实。工具只排除未来终结年份，不默认统计年度。未终结或相关数据未公布时请勿填入猜测值。',
              )}
            </p>
            <label>
              {t('已核实的统计标准适用依据')}
              <select
                aria-label={t('已核实的统计标准适用依据')}
                value={basis}
                onChange={(e) => {
                  setBasis(e.target.value as RateBasis)
                  setFields((old) => ({ ...old, higherRegion: '', higherAnnual: '', higherSource: '' }))
                  changed()
                }}
              >
                <option value="">{t('请选择已核实的统计标准适用依据。')}</option>
                <option value="court">{t('受诉法院所在地标准')}</option>
                <option value="verified-higher">{t('经举证核实可适用的更高住所地或经常居住地标准')}</option>
              </select>
            </label>
            {basis && (
              <>
                <p className="lt-lpr-note">
                  {t(
                    '仅填写统计地区及公开资料名称，不输入当事人身份、住址或案情。工具不内置或联网查询地区数据。',
                  )}
                </p>
                {field('courtRegion', '受诉法院所在地统计地区', undefined, 80)}
                {field('courtAnnual', '受诉法院所在地城镇居民人均可支配年收入（人民币元）', 'decimal', 16)}
                {field('courtSource', '受诉法院所在地公开统计资料名称', undefined, 240)}
                {basis === 'verified-higher' && (
                  <>
                    <p className="lt-lpr-note">
                      {t(
                        '只有已举证核实住所地或经常居住地标准高于受诉法院所在地且可适用时，才选择此项。两地必须使用同一已核实统计年度；工具只核对数值高低，不判断证据或应适用地区。',
                      )}
                    </p>
                    {field('higherRegion', '经本人核实的更高标准统计地区', undefined, 80)}
                    {field('higherAnnual', '更高地区城镇居民人均可支配年收入（人民币元）', 'decimal', 16)}
                    {field('higherSource', '更高地区公开统计资料名称', undefined, 240)}
                  </>
                )}
              </>
            )}
            {mode === 'disability' && (
              <>
                {field('coefficient', '本人核实的残疾赔偿系数（百分比）', 'decimal', 8)}
                <p className="lt-lpr-note">
                  {t(
                    '赔偿系数须根据丧失劳动能力程度或伤残等级及适用口径由本人核实（例如百分之三十请输入30）；工具不将伤残等级转换为系数，也不合并多处伤残或处理特别调整。',
                  )}
                </p>
              </>
            )}
          </>
        )}
        <label className="lt-check">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={!mode || !basis}
            onChange={(e) => {
              setConfirmed(e.target.checked)
              clear()
            }}
          />
          {t(
            '我已核实适用范围、侵权发生时间、周岁、辩论终结时间、统计年度、地区、公开统计资料与数值，以及所选类别和适用依据；残疾时已核实赔偿系数，更高地区时已核实举证及适用条件。本次仅计算基础部分。',
          )}
        </label>
        <button className="sa-btn primary" type="submit" disabled={!confirmed}>
          {t('计算赔偿金基础参考')}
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
            <span>{t('赔偿金基础参考金额（人民币元）')}</span>
            <strong>{result.total}</strong>
          </div>
          <p>
            {t(labels[result.mode])} ·{' '}
            {t(
              result.basis === 'court'
                ? '受诉法院所在地标准'
                : '经举证核实可适用的更高住所地或经常居住地标准',
            )}
          </p>
          <p>{t('本人核实的周岁：{age}；基础年限：{years} 年。', result)}</p>
          <p>
            {t('辩论终结年份：{debateYear}；统计年度：{statisticalYear}；所用统计地区：{region}。', result)}
          </p>
          <p>{t('本人填写的公开统计资料：{source}。', result)}</p>
          {result.basis === 'verified-higher' && (
            <p>
              {t('受诉法院所在地 {courtRegion} 年标准：{courtAnnual} 元；公开资料：{courtSource}。', result)}
            </p>
          )}
          <p>
            {result.mode === 'death'
              ? t('{annual} 元 × {years} 年。', result)
              : t('{annual} 元 × {years} 年 × {coefficient}%。', result)}
          </p>
          <p>{t('计算过程中不提前舍入，最终金额四舍五入至分，仅为本工具展示口径。')}</p>
          <p>{t('基础金额不是法定完整赔偿金：被扶养人生活费等依法计入或另行核对的项目尚未计算。')}</p>
        </div>
      )}
      <p className="lt-source">
        <strong>
          {t(
            '依据：《中华人民共和国民法典》第1179、1180条；最高人民法院人身损害赔偿司法解释（2022年修正）第12、15、16、17、18、19、20、21、22、24条。',
          )}
        </strong>
        <br />
        <code>{civilCompensationSources.civilCode}</code>
        <br />
        <code>{civilCompensationSources.interpretation}</code>
        <br />
        {t('适用起日：{start}；法源核对日期：{checked}。', {
          start: civilCompensationSources.effectiveFrom,
          checked: civilCompensationSources.checkedOn,
        })}
      </p>
    </section>
  )
}
