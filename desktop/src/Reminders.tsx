import { t, locale } from './i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Bell, BellOff, RefreshCw } from './icons'
import { errorText, type Snapshot } from './model'
import type { Execute } from './types'
import './reminders.css'

type Report = {
  enabled: boolean
  problem: boolean
  message: string
  scheduled: number
  pending: number
  events: Record<string, { remindAt: string; reminderState?: string; reminderError?: string }>
}
type Action = 'sync' | 'enable' | 'disable'

export function useReminders(raw: Snapshot | null, demo: boolean, execute: Execute) {
  const [report, setReport] = useState<Report>()
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const repeat = useRef(false)
  const request = useCallback(
    async (action: Action = 'sync') => {
      if (demo) return
      if (running.current) {
        if (action === 'sync') repeat.current = true
        return
      }
      running.current = true
      setBusy(true)
      try {
        do {
          repeat.current = false
          const next = await execute<Report>('reminders.' + action)
          setReport(next)
          setProblem('')
          action = 'sync'
        } while (repeat.current)
      } catch (error) {
        setProblem(errorText(error))
      } finally {
        running.current = false
        setBusy(false)
      }
    },
    [demo, execute],
  )

  useEffect(() => {
    if (raw && !demo) void request()
  }, [request, raw, demo])
  useEffect(() => {
    if (demo || (!report?.enabled && !report?.pending && !problem)) return
    const sync = () => void request()
    const timer = window.setInterval(sync, 5 * 60 * 1000)
    window.addEventListener('focus', sync)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', sync)
    }
  }, [demo, report?.enabled, report?.pending, problem, request])

  const data = useMemo(() => {
    if (!raw) return null
    const now = new Date()
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    return {
      ...raw,
      events: raw.events.map((e) => {
        if (!e.remindAt) return e
        const last = report?.events[e.id]
        const state = !problem && last?.remindAt === e.remindAt ? last : undefined
        const message = demo
          ? t('演示区不发送通知')
          : e.remindAt <= local
            ? t('时间已过，送达未知')
            : problem
              ? t('提醒状态待核')
              : busy
                ? t('系统核对中')
                : !report?.enabled
                  ? t('系统提醒未启用')
                  : state?.reminderState === 'scheduled'
                    ? t('已排入系统，尚未核实送达')
                    : t('待核对')
        return {
          ...e,
          reminderState: message,
          reminderError: problem || (!busy ? state?.reminderError : undefined),
        }
      }),
    }
  }, [demo, raw, report, problem, busy, locale()])
  return { data, report, problem, busy, request, demo }
}

type Props = { state: ReturnType<typeof useReminders> }
export function ReminderButton({ state, open }: { open: () => void } & Props) {
  const { report, problem, demo } = state
  const warn = !!problem || report?.problem
  const label = demo
    ? t('演示区不发送系统通知')
    : warn
      ? t('系统提醒待核')
      : report?.enabled
        ? t('系统提醒已开启')
        : t('设置系统提醒')
  return (
    <button
      className={'sa-icon sa-bell' + (warn ? ' needs-check' : '')}
      title={label}
      aria-label={label}
      onClick={open}
    >
      {report?.enabled ? <Bell size={16} /> : <BellOff size={16} />}
    </button>
  )
}
export function ReminderSettings({ state }: { state: Props['state'] }) {
  const { report, problem, busy, request, demo } = state
  const enabled = !!report?.enabled
  return (
    <section className="sa-reminders" aria-label={t('系统提醒')}>
      <div className="sa-between">
        <h3 className="sa-flex">
          <Bell size={15} />
          {t('系统提醒')}
        </h3>
        <strong>
          {demo
            ? t('演示已隔离')
            : busy
              ? t('核对中')
              : enabled
                ? t('已启用')
                : problem
                  ? t('状态待核')
                  : t('未启用')}
        </strong>
      </div>
      {demo ? (
        <p>{t('演示区只显示排期。切换到个人工作区后，可以让系统在应用退出后继续提醒。')}</p>
      ) : (
        <>
          <p>
            {t(
              '按日程指定的提醒时间，以及在办程序的到期日、回看日早上 9 点安排。通知隐藏案名与客户。退出后仅已排入系统的提醒有效，外部变更需要重新打开桌面核对。',
            )}
          </p>
          {report && !busy && !problem && (enabled || report.pending > 0) && (
            <p>
              {t('已排入 {scheduled} 项　待核 {pending} 项', {
                scheduled: report.scheduled,
                pending: report.pending,
              })}
            </p>
          )}
          {(problem || report?.message) && (
            <p role="status" className={problem || report?.problem ? 'sa-alertline' : ''}>
              {problem || report?.message}
            </p>
          )}
          <div className="sa-flex">
            <button
              className={'sa-btn' + (enabled ? '' : ' primary')}
              disabled={busy || !report}
              onClick={() => void request(enabled ? 'disable' : 'enable')}
            >
              {enabled ? t('关闭并撤销提醒') : t('启用系统提醒')}
            </button>
            <button className="sa-link" disabled={busy} onClick={() => void request()}>
              <RefreshCw size={14} />
              {t('重新核对')}
            </button>
          </div>
        </>
      )}
    </section>
  )
}
