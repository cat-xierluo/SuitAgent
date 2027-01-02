import { isSelfOwner } from './assignee.ts'
import { locale, t } from './i18n'
import { invoke } from '@tauri-apps/api/core'
import type { Branch, CalendarEntry, Matter, Execute, FileRef } from './types'

export type AgentItem = {
  id: string
  branchId: string
  taskId: string
  roleName: string
  prompt: string
  status: string
  revision: number
}
export type SidebarPreferences = {
  revision: number
  available: string[]
  hidden: string[]
  showRecent: boolean
}
export type Attention = {
  id: string
  branchId: string
  revision: number
  days: number | null
  decision: string
}
export type Snapshot = {
  attention?: Attention[]
  attentionProblem?: boolean
  channelPending?: number
  channelProblem?: boolean
  exchangePending?: number
  exchangeProblem?: boolean
  sidebar?: SidebarPreferences | null
  sidebarProblem?: boolean
  agentInbox?: AgentItem[]
  agentProblem?: boolean
  demo: boolean
  workspace: string
  // Desktop-only opaque freshness receipt; never contact values.
  caseContactScope?: string | null
  matters: Matter[]
  events: CalendarEntry[]
  calendarError?: string
  version: string
}
export type Tab = {
  id: string
  branchId?: string
  section?: 'overview' | 'records' | 'read' | 'reviews' | 'write'
  doc?: FileRef
  dirty?: boolean
  unsavedLabels?: string
  ref?: FileRef
  position?: FileRef
  strictVersion?: boolean
  resumeReview?: string
  refKey?: number
  decision?: string
}
export const statusNames = { active: '办理中', watching: '继续关注', archived: '已归档' }
export type Action = { m: Matter; b?: Branch; reasons: string[]; priority: number; mine: boolean }
export const dayKey = (d = new Date()) =>
  [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
export function dateTime(val: string) {
  if (!val) return t('未定')
  const sameYear = val.startsWith(String(new Date().getFullYear()))
  if (locale() !== 'zh-CN' && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(val)) {
    const date = new Date(val.slice(0, 10) + 'T12:00:00')
    if (Number.isFinite(date.getTime()) && dayKey(date) === val.slice(0, 10))
      return (
        date.toLocaleDateString(locale(), {
          month: 'short',
          day: 'numeric',
          year: sameYear ? undefined : 'numeric',
        }) + (val.length >= 16 ? ' ' + val.slice(11, 16) : '')
      )
  }
  return val
    .slice(sameYear ? 5 : 0, 16)
    .replace('T', ' ')
    .replaceAll('-', '/')
}
export function stamp(iso: string) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? ''
    : dateTime(dayKey(d)) +
        ' ' +
        d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', hour12: false })
}
export const title = (s: string, count = 12) => (s.length > count ? s.slice(0, count) + '…' : s)
export const makeId = () => crypto.randomUUID()
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
export function branchAction(b: Branch, now = new Date()) {
  const today = dayKey(now)
  const current =
    today + 'T' + String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0')
  const reasons: string[] = []
  const mine = isSelfOwner(b.owner)
  if (!b.done) {
    if (b.due && (b.due.length === 10 ? b.due < today : b.due < current)) reasons.push('已逾期')
    else if (b.due?.startsWith(today)) reasons.push('今日到期')
    if (b.reviewAt && b.reviewAt.slice(0, 10) <= today)
      reasons.push(b.reviewAt.slice(0, 10) === today ? '今日回看' : '已到回看日')
    if (!b.owner.trim()) reasons.push('待分派')
    if (b.blocker.trim() && (b.owner || b.blocker !== '尚未分派')) reasons.push('待核实')
    if (!b.next.trim() && !b.reviewAt && !b.due) reasons.push('缺下一步')
  }
  const priority = reasons.includes('已逾期')
    ? 0
    : reasons.includes('今日到期')
      ? 1
      : reasons.some((r) => r.includes('回看'))
        ? 2
        : b.blocker.trim()
          ? 3
          : reasons.length
            ? 4
            : mine
              ? 5
              : 6
  return { mine, reasons, priority }
}
export function lastEffectiveAction(m: Matter, branchId: string): string | undefined {
  return m.records
    .filter((r) => {
      if (r.branchId !== branchId || r.review?.action === '摘录' || !/^\d{4}-\d{2}-\d{2}/.test(r.createdAt))
        return false
      const [year, month, day] = r.createdAt.slice(0, 10).split('-').map(Number)
      const date = new Date(Date.UTC(year, month - 1, day))
      return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day &&
        !Number.isNaN(new Date(r.createdAt).getTime())
      )
    })
    .map((r) => r.createdAt)
    .sort()
    .at(-1)
}
export function actions(matters: Matter[], now = new Date(), attention: Attention[] = []): Action[] {
  const result: Action[] = []
  for (const m of matters) {
    if (m.status === 'archived') continue
    if (m.error) {
      result.push({ m, reasons: [m.revision ? '原卷待核' : '待接管'], priority: 1, mine: false })
      continue
    }
    for (const b of m.branches) {
      if (b.done) continue
      const info = branchAction(b, now)
      const personal = attention.find((item) => item.id === m.id && item.branchId === b.id)
      if (personal?.decision) {
        info.reasons.push('待我决定')
        info.mine = true
        info.priority = Math.min(info.priority, 1)
      }
      const last = lastEffectiveAction(m, b.id)
      if (personal?.days && !last) info.reasons.push('有效动作日期待核')
      if (personal?.days && last) {
        const [year, month, day] = last.slice(0, 10).split('-').map(Number)
        const elapsed = Math.floor(
          (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(year, month - 1, day)) /
            86400000,
        )
        if (elapsed >= personal.days) info.reasons.push('久未跟进')
      }
      if (info.reasons.length) info.priority = Math.min(info.priority, 4)
      if ((!info.mine || m.status === 'watching') && !info.reasons.length) continue
      result.push({ m, b, ...info })
    }
  }
  return result.sort((a, b) => a.priority - b.priority)
}
export function backend(demo: boolean): Execute {
  return <T>(op: string, params: Record<string, unknown> = {}) => invoke<T>('dispatch', { demo, op, params })
}
