import { t } from './i18n'
import { useState } from 'react'
import { FolderSearch, ArrowDown, ShieldCheck, CircleAlert } from './icons'
import { open as choose } from '@tauri-apps/plugin-dialog'
import type { Features, Matter } from './types'
import { Modal } from './shared'
import { makeId, errorText } from './model'

type Check = {
  id: string
  name: string
  revision: number
  previousPath: string
  path: string
  hash: string
  identityStatus: 'matched' | 'unknown' | 'legacy'
  targetIdentity: string | null
}
export default function Reconnect({
  matter,
  mode,
  execute,
  notify,
  refresh,
  onDone,
}: { matter: Matter; mode: 'relocate' | 'original'; onDone: () => void } & Features) {
  const [plan, stage] = useState<Check>()
  const [busy, setBusy] = useState(false)
  const [accepted, accept] = useState(false)
  const [error, fail] = useState('')
  const [key, change] = useState('')
  const [confirmedName, setConfirmedName] = useState('')
  async function browse(original = false) {
    if (busy) return
    setBusy(true)
    fail('')
    try {
      const path = await choose({
        directory: true,
        multiple: false,
        title: t(original ? '请选择已登记的原案卷目录' : '选择移位后的原案卷目录'),
      })
      if (original && path && path !== matter.path) throw Error(t('请选择与已登记位置完全相同的目录。'))
      if (!path) return
      const next = await execute<Check>('matter.rebind.preview', {
        id: matter.id,
        revision: matter.revision,
        path,
      })
      if (next.id !== matter.id || next.previousPath !== matter.path || next.revision !== matter.revision)
        throw Error(t('案卷位置或修订已变化，请刷新后重新选择。'))
      accept(false)
      setConfirmedName('')
      change(makeId())
      stage(next)
    } catch (e) {
      notify(errorText(e), 'error')
    } finally {
      setBusy(false)
    }
  }
  async function apply() {
    if (
      !plan ||
      busy ||
      (plan.identityStatus !== 'matched' && !accepted) ||
      (plan.identityStatus === 'legacy' && confirmedName !== plan.name)
    )
      return
    setBusy(true)
    fail('')
    try {
      await execute('matter.rebind', {
        ...plan,
        requestId: key,
        acceptUnverified: accepted,
        ...(plan.identityStatus === 'legacy' ? { confirmOriginalId: plan.id } : {}),
      })
      stage(undefined)
      onDone()
      await refresh()
      notify(t('已重新连接原案卷，原台账和历史记录保留。'))
    } catch (e) {
      fail(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {mode === 'relocate' ? (
        <button
          data-testid="reconnect-relocate"
          type="button"
          className="sa-link sa-reconnect"
          onClick={() => browse()}
          disabled={busy}
        >
          <FolderSearch size={15} />
          {busy && !plan ? t('正在核对…') : t('重新定位案卷')}
        </button>
      ) : (
        <button
          data-testid="reconnect-original"
          type="button"
          className="sa-link sa-reconnect"
          onClick={() => browse(true)}
          disabled={busy}
        >
          <FolderSearch size={15} />
          {t('核对原位置并恢复')}
        </button>
      )}
      {plan && (
        <Modal
          title={t('重新连接原案卷')}
          subtitle={plan.name + t(' · 台账第 {n} 版', { n: plan.revision })}
          close={() => stage(undefined)}
          blocked={busy}
        >
          <div className="sa-modal-body sa-stack">
            <div>
              <small className="sa-muted">{t('原位置')}</small>
              <p className="sa-path">{plan.previousPath}</p>
            </div>
            <ArrowDown size={16} className="sa-muted" />
            <div>
              <small className="sa-muted">{t('准备连接')}</small>
              <p className="sa-path">{plan.path}</p>
            </div>
            <p className="sa-flex">
              <ShieldCheck size={17} />
              {t('案件标识、修订与台账内容一致')}
            </p>
            {plan.identityStatus === 'matched' ? (
              <p className="sa-note">
                {t('目录身份已核对。本次只更新工作区的位置记录，案卷内的文件保持原样。')}
              </p>
            ) : (
              <>
                <p className="sa-error">
                  <CircleAlert size={16} />{' '}
                  {plan.identityStatus === 'legacy'
                    ? t('缺少历史持久身份，无法确认是否原件。请核对所选目录是本案今后唯一的工作目录。')
                    : plan.path === plan.previousPath
                      ? t('设备号已变化。请确认这是唯一原件；相同台账也可能来自副本。确认后只更新本机绑定。')
                      : t(
                          '没有足够的目录身份信息。同一份台账也可能来自备份，需自行确认这是原案今后唯一的工作目录。',
                        )}
                </p>
                <label className="sa-checkbox">
                  <input type="checkbox" checked={accepted} onChange={(e) => accept(e.target.checked)} />
                  {t('我已核对原件，确认选择此目录继续办理')}
                </label>
                {plan.identityStatus === 'legacy' && (
                  <label>
                    {t('请输入上方案名，确认已亲自核对原件')}
                    <input
                      data-testid="reconnect-confirm-name"
                      value={confirmedName}
                      onChange={(e) => setConfirmedName(e.target.value)}
                    />
                  </label>
                )}
              </>
            )}
            {error && (
              <p className="sa-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <footer className="sa-actions">
            <button className="sa-btn" disabled={busy} onClick={() => stage(undefined)}>
              {t('取消')}
            </button>
            <button
              className="sa-btn primary"
              data-testid="reconnect-confirm"
              disabled={
                busy ||
                (plan.identityStatus !== 'matched' && !accepted) ||
                (plan.identityStatus === 'legacy' && confirmedName !== plan.name)
              }
              onClick={apply}
            >
              {t('确认重新连接')}
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}
