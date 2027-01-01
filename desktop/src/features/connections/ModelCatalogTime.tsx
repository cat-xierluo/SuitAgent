import { t } from '../../i18n'
import { allModelsRetired, validModelsReadAt } from './modelCatalogReceipt'
import type { Profile } from './types'

/** Historical local collection, independent of trial results or current availability. */
export function ModelCatalogTime({ profile }: { profile: Profile }) {
  const hasDirectory = profile.models.length > 0 || allModelsRetired(profile)
  const time = hasDirectory && validModelsReadAt(profile.modelsReadAt) ? profile.modelsReadAt : undefined
  return (
    <div className="cn-meta cn-catalog-time">
      {time
        ? t('上次完整读取：{time}（UTC）', { time })
        : hasDirectory
          ? t('目录读取时间未知（历史记录）')
          : t('暂无完整目录读取记录')}
      {' · '}
      {t('仅是历史目录，不代表当前可用性或试答结果。')}
    </div>
  )
}
