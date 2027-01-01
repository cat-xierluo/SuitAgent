import { t } from '../../i18n'
import {
  guidanceMatchesInspection,
  matchesInspectedAddress,
  readProviderGuidance,
  type Inspection,
} from './providerGuidanceData'

const names = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  kimi: 'Kimi',
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  zhipu: 'GLM',
  minimax: 'MiniMax',
  ollama: 'Ollama',
  magpie: 'Magpie',
}
const catalog = {
  sameEndpoint: '文档说明此接口提供模型目录。',
  separateDocumentedCatalog: '模型目录另有文档入口；不要自动改地址，可手填模型 ID。',
  manual: '未提供已核验目录入口，请查文档手填模型 ID。',
  unknown: '目录支持情况未确认，可查文档手填模型 ID。',
}
const billing = {
  standardApiEndpoint: '普通 API 地址（实际费用未核）',
  tokenPlanEndpoint: 'Token Plan 地址（套餐资格未核）',
  codingPlanEndpoint: 'Coding Plan 地址（套餐资格未核）',
  sharedEndpointUnknown: '共享地址，不能确定套餐或计费方式',
  operatorControlledGateway: '网关控制，不能确定服务商或计费方式',
}
const runtime = {
  standardApi: '普通 API 文档，不代表账号有调用许可。',
  approvedInteractiveToolsOnly: '仅指定交互工具；不能据此认定可用于通用后端。',
  verifyVendorScope: '需向厂商核实适用的工具与使用范围。',
  verifyOperatorScope: '需向网关管理者核实；本机地址不保证本地计算。',
}

export function ProviderGuidance({
  inspection,
  address,
  protocol,
}: {
  inspection: Inspection
  address: string
  protocol: 'auto' | Inspection['protocol']
}) {
  if (!matchesInspectedAddress(address, protocol, inspection)) return null
  const guidance = readProviderGuidance(inspection.providerGuidance)
  if (!guidance || !guidanceMatchesInspection(inspection, guidance)) return null
  return (
    <aside className="cn-guidance" data-provider-guidance="" aria-label={t('本地文档提示')}>
      <strong>
        {t('本地文档提示')} · {names[guidance.provider]}
      </strong>
      <p>{t('文档核对日期：{date}', { date: guidance.checkedAt })}</p>
      <p>
        {t('模型目录')}：{t(catalog[guidance.catalogMode])}
      </p>
      <p>
        {t('计费范围提示')}：{t(billing[guidance.billingScopeHint])}
      </p>
      <p>
        {t('适用方式')}：{t(runtime[guidance.allowedRuntimeGuidance])}
      </p>
      <p role="status">{t('账号资格、认证与实际费用均未核验；不代表可以调用或免费。')}</p>
      <p>
        {t('文档说明（原文）')}：{guidance.note}
      </p>
      <p>
        {t('文档来源')}：
        <a href={guidance.sourceUrl} target="_blank" rel="noopener noreferrer">
          {guidance.sourceUrl}
        </a>
      </p>
      {guidance.relatedSourceUrl && (
        <p>
          {t('相关文档')}：
          <a href={guidance.relatedSourceUrl} target="_blank" rel="noopener noreferrer">
            {guidance.relatedSourceUrl}
          </a>
        </p>
      )}
    </aside>
  )
}
