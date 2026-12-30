import { t } from '../../i18n'
import { selectedCapabilities } from './modelCapabilities'
import { validModelsReadAt } from './modelCatalogReceipt'
import type { Profile } from './types'

/** Selected model's historical provider declarations, never runtime readiness. */
export function ModelCapabilitySummary({ profile, model }: { profile: Profile; model: string }) {
  if (!validModelsReadAt(profile.modelsReadAt)) return null
  const declaration = selectedCapabilities(profile, model)
  if (!declaration) return null
  const fields = [
    [t('图片输入'), declaration.supportsImageInput],
    [t('视频输入'), declaration.supportsVideoInput],
    [t('推理能力'), declaration.supportsReasoning],
    [t('思考能力'), declaration.supportsThinking],
    [t('PDF 输入'), declaration.supportsPdfInput],
    [t('结构化输出'), declaration.supportsStructuredOutputs],
  ] as const
  return (
    <div className="cn-meta" data-model-capabilities>
      <strong>
        {t('上次目录的型号声明')} · {model}
      </strong>
      <div>{profile.modelsReadAt} (UTC)</div>
      {declaration.contextWindow !== undefined && (
        <div>{t('声明上下文上限：{count} tokens', { count: declaration.contextWindow })}</div>
      )}
      {declaration.inputTokenLimit !== undefined && (
        <div>{t('声明输入上限：{count} tokens', { count: declaration.inputTokenLimit })}</div>
      )}
      {declaration.outputTokenLimit !== undefined && (
        <div>{t('声明输出上限：{count} tokens', { count: declaration.outputTokenLimit })}</div>
      )}
      {declaration.maxOutputTokensParameter !== undefined && (
        <div>
          {t('声明 max_tokens 参数上限：{count} tokens（不保证实际输出）', {
            count: declaration.maxOutputTokensParameter,
          })}
        </div>
      )}
      {declaration.generationMethods !== undefined && (
        <div>
          {t('声明方法：{methods}（不代表本应用支持这些方法）', {
            methods: declaration.generationMethods.join(', '),
          })}
        </div>
      )}
      {fields.map(([label, value]) =>
        value === undefined ? null : (
          <div key={label}>
            {label}：{t(value ? '声明支持' : '声明不支持')}
          </div>
        ),
      )}
      <div>{t('未列出的能力未知；不代表当前可调用、套餐权限或本应用支持。')}</div>
    </div>
  )
}
