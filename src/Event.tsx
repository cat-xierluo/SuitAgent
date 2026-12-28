import { t } from './i18n'
import { useRef, useState, type FormEvent } from 'react'
import { Modal } from './shared'
import { dayKey, errorText, makeId } from './model'
import type { CalendarEntry, Features, Matter } from './types'
export type EventInput = { m: Matter; bid: string; event?: CalendarEntry }
export function EventForm({
  input,
  close,
  execute,
  refresh,
  notify,
}: { input: EventInput; close: () => void } & Features) {
  const { m, bid, event } = input
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [confirm, setConfirm] = useState(false)
  const intent = useRef({ key: '', id: '' })
  async function apply(evt: FormEvent<HTMLFormElement>) {
    evt.preventDefault()
    if (busy) return
    const form = new FormData(evt.currentTarget)
    const data = Object.fromEntries(form)
    const op = confirm ? 'matter.event.delete' : 'matter.event.save'
    const args = {
      id: m.id,
      revision: m.revision,
      event: { ...(!confirm ? data : {}), id: event?.id || '', revision: event?.revision || 0 },
    }
    const key = JSON.stringify([args, op])
    if (key !== intent.current.key) intent.current = { key, id: makeId() }
    setBusy(true)
    setError('')
    try {
      await execute(op, { ...args, requestId: intent.current.id })
      await refresh()
      notify(t(confirm ? '已移除原案日程' : '正式日程已记入原卷'))
      close()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={event?.id ? t('原案日程') : t('登记庭期或期限')}
      subtitle={m.name}
      close={close}
      blocked={busy}
      wide
    >
      <form onSubmit={apply}>
        <div className="sa-modal-body sa-scroll">
          <div className="sa-grid" hidden={confirm}>
            <label className="sa-field">
              {t('类型')}
              <select name="kind" defaultValue={event?.kind || '庭审'}>
                <option value="庭审">{t('庭审')}</option>
                <option value="期限">{t('期限')}</option>
              </select>
            </label>
            <label className="sa-field">
              {t('归属程序')}
              <select name="branchId" defaultValue={bid} required>
                {!bid && <option value="">{t('选择程序')}</option>}
                {m.branches.map((b) => (
                  <option value={b.id} key={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="sa-field full">
              {t('日程名称')}
              <input
                data-focus
                name="title"
                defaultValue={event?.title || ''}
                maxLength={200}
                placeholder={t('庭审、递交答复…')}
                required={!confirm}
              />
            </label>
            <label className="sa-field">
              {t('开始时间')}
              <input
                name="start"
                type="datetime-local"
                required={!confirm}
                defaultValue={event?.start || dayKey() + 'T09:00'}
              />
            </label>
            <label className="sa-field">
              {t('结束时间')}
              <input
                name="end"
                type="datetime-local"
                required={!confirm}
                defaultValue={event?.end || dayKey() + 'T10:00'}
              />
            </label>
            <label className="sa-field full">
              {t('备注及日期依据')}
              <textarea name="notes" rows={3} maxLength={10000} defaultValue={event?.notes || ''} />
            </label>
            <label className="sa-field full">
              {t('提醒时间（可选）')}
              <input name="remindAt" type="datetime-local" defaultValue={event?.remindAt || ''} />
            </label>
            <p className="sa-note full">
              {t('正式日期随本案保存，工作日历同步显示。')}
              {event?.reminderError || event?.reminderState || t('设置时间后请查看系统提醒状态。')}
            </p>
          </div>
          {confirm && <p>{t('从本案及工作日历中移除「{title}」？', { title: event?.title || '' })}</p>}
          {error && (
            <p className="sa-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="sa-actions">
          {event?.id && !confirm && (
            <button
              className="sa-link sa-remove"
              type="button"
              disabled={busy}
              onClick={() => setConfirm(true)}
            >
              {t('移除日程')}
            </button>
          )}
          <button
            className="sa-btn"
            type="button"
            disabled={busy}
            onClick={() => (confirm ? setConfirm(false) : close())}
          >
            {t('取消')}
          </button>
          <button
            className={'sa-btn ' + (confirm ? 'danger' : 'primary')}
            type="submit"
            disabled={busy || !m.writable}
          >
            {confirm ? t('确认移除') : t('保存到原卷')}
          </button>
        </footer>
      </form>
    </Modal>
  )
}
