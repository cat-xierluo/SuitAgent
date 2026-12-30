import { t } from '../../i18n'
import { useId, useState } from 'react'
import type { Profile } from './types'
import { retiredModels } from './modelCatalogReceipt'

/** Select only models already saved for this service; reading a directory is a separate action. */
export function ModelPicker({
  profile,
  value,
  onChange,
  label,
  disabled = false,
}: {
  profile: Profile
  value: string
  onChange: (value: string) => void
  label?: string
  disabled?: boolean
}) {
  const [filter, setFilter] = useState('')
  const id = useId()
  const retired = retiredModels(profile)
  const models = Array.from(
    new Set([profile.model, ...profile.models].filter((model) => model && !retired.has(model))),
  )
  const visible = models.filter((model) => model.toLowerCase().includes(filter.toLowerCase()))
  return (
    <div className="cn-model-picker">
      <label htmlFor={id}>
        {t('搜索已读取的模型')}
        <input
          id={id}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          disabled={disabled}
          placeholder={t('搜索型号')}
        />
      </label>
      <label>
        {label ?? t('选择型号')}
        <select
          value={value}
          disabled={disabled}
          onChange={(e) => {
            if (!retired.has(e.target.value)) onChange(e.target.value)
          }}
        >
          <option value="" disabled>
            {t('请选择型号')}
          </option>
          {value && !visible.includes(value) && (
            <option value={value} disabled={retired.has(value)}>
              {value}
              {retired.has(value) ? t(' · 已退役（历史选择）') : ''}
            </option>
          )}
          {visible.map((model) => (
            <option key={model} value={model}>
              {model}
              {model === profile.model ? t(' · 服务默认') : ''}
            </option>
          ))}
        </select>
      </label>
      {!visible.length && <small>{t('没有匹配型号。可在服务设置中手填默认模型或读取目录。')}</small>}
    </div>
  )
}
