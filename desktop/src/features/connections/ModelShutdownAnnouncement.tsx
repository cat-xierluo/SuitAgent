import { t } from '../../i18n'
import { validModelsReadAt } from './modelCatalogReceipt'
import { validShutdownDates } from './modelShutdownDates'
import type { Profile } from './types'

/** Historical directory announcement, separate from model lifecycle and selection. */
export function ModelShutdownAnnouncement({ profile, model }: { profile: Profile; model: string }) {
  const dates = profile.modelShutdownDates
  if (
    !dates ||
    !validModelsReadAt(profile.modelsReadAt) ||
    !validShutdownDates({ ...profile }, dates) ||
    !Object.prototype.hasOwnProperty.call(dates, model)
  )
    return null
  const date = dates[model]
  return (
    <div className="cn-meta" data-model-shutdown>
      <strong>{model}</strong>
      <div>{profile.modelsReadAt} (UTC)</div>
      <div>
        {date === null ? t('上次目录明确未公布停用日期') : t('上次目录公告停用日期：{date}', { date })}
      </div>
      <div>{t('仅为历史公告，不代表当前状态、可用性或权限；不会自动禁用或替换模型。')}</div>
    </div>
  )
}
