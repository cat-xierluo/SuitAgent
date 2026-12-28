import type { Matter } from '../../types'
import type { Role } from '../agents'
export type Job = Role['roleId']
export type Mode = 'run' | 'queue' | 'model' | 'external'
export type Source = { source: string; name: string; size: number; version: string }
export type Intake = { items: Source[]; rejected: { name: string; reason: string }[] }
export type Added = {
  saved: { path: string; version: string; size: number; created: boolean }[]
  rejected: Intake['rejected']
}

// Read-only shortcuts in other UI languages are recognized even if a case,
// role or file is already selected. Never substitute this text into a task.
export function readIntent(
  text: string,
): 'tasks' | 'cases' | 'calendar' | 'today' | 'projects' | 'case' | 'clarify' | undefined {
  const q = text
    .trim()
    .toLowerCase()
    .replace(/[?？.!。！]+$/u, '')
    .trim()
  if (!q) return
  if (
    /^(?:show |view |list |open |check |what are )?(?:my |all |the )?(?:assistant tasks|task status|pending reviews|tasks for review)$/.test(
      q,
    ) ||
    /^(?:自分の|私の|全ての|すべての)?(?:アシスタントの?タスク|依頼済みタスク|タスク一覧|レビュー待ち)(?:を(?:表示|確認|見せて))?$/.test(
      q,
    )
  )
    return 'tasks'
  if (
    /^(?:show |view |list |open |check )?(?:all |my |the )?(?:cases|matters|case list)$/.test(q) ||
    /^(?:全|すべての|私の)?案件一覧(?:を(?:表示|確認|見せて))?$/.test(q)
  )
    return 'cases'
  if (
    /^(?:show |view |open |check )?(?:my |the )?(?:calendar|schedule|today['’]s (?:schedule|calendar)|schedule for today)$/.test(
      q,
    ) ||
    /^(?:今日の?|業務)?(?:カレンダー|予定|日程)(?:を(?:表示|確認|見せて)|は)?$/.test(q)
  )
    return 'calendar'
  if (
    /^(?:show |view |open |check )?(?:my )?(?:today|tasks for today|to-do list|to-dos|today['’]s tasks|overdue cases)$/.test(
      q,
    ) ||
    /^(?:今日の業務|今日のタスク|今日やること|期限超過の案件)(?:を(?:表示|確認|見せて))?$/.test(q)
  )
    return 'today'
  if (
    /^(?:show |open |view )?(?:my |all )?(?:projects|project list|batch cases)$/.test(q) ||
    /^(?:プロジェクト|プロジェクト一覧|一括管理)(?:を(?:表示|確認|見せて))?$/.test(q)
  )
    return 'projects'
  // Explicit assignments with status as an input must not be mistaken for a lookup.
  if (
    /^(?:(?:could you |can you |please )+)?(?:draft|write|prepare|create|research|analy[sz]e|organize|assign|compare|summari[sz]e)\b/.test(
      q,
    ) ||
    /(?:作成|起案|整理|調査|分析|比較|執筆|依頼)(?:して|を|してください|する|せよ|しよう|$)/.test(q)
  )
    return
  if (
    /\b(?:case status|case progress|progress of|status of|next steps?|deadlines?|due dates?|hearing date|how is .+ going|when is .+ due)\b/.test(
      q,
    ) ||
    /^(?:check |show |view )?(?:the )?(?:current )?(?:progress|status)$/.test(q) ||
    /(?:進捗|進み具合|次の対応|次の手順|対応状況|期日は|期限は|いつまで|進行状況|案件の状況)/.test(q)
  )
    return 'case'
  if (
    /^(?:when|what|who|which|where|why|how|is |are |did |does |can |could |would |should )\b/.test(q) ||
    /(?:どうですか|ですか|でしょうか|教えて|できますか|だれ|どこ|何ですか)$/.test(q)
  )
    return 'clarify'
  return undefined
}

export function defaultJob(message: string, attached = false): Job {
  if (
    /起草|文书|拟一|写一|答辩|诉状|草稿|函件|提纲|写稿|拟稿|\b(?:write|draft|outline|pleading)\b|起案|草案|文書の構成/i.test(
      message,
    )
  )
    return 'writer'
  if (
    /研究|证据|争点|查明|证明|核实|比对|检索|摘|对照|分析|研读|审查|签收|\b(?:research|evidence|verify|compare|analy[sz]e|extract|investigate)\b|資料|調査|根拠|検討|争点/i.test(
      message,
    )
  )
    return 'research'
  return attached ? 'research' : 'manager'
}
export function canWork(m: Matter) {
  return m.writable && !m.error && m.status !== 'archived' && m.branches.some((b) => !b.done)
}
export function branchFor(m: Matter, text: string) {
  const active = m.branches.filter((b) => !b.done)
  if (active.length === 1) return active[0].id
  const hits = active.filter((b) => b.name && text.includes(b.name))
  return hits.length === 1 ? hits[0].id : ''
}
export function matches(m: Matter, query: string) {
  return [m.name, m.client, m.kind, ...m.branches.map((b) => b.name)]
    .join(' ')
    .toLowerCase()
    .includes(query.trim().toLowerCase())
}
// Name fragments are only hints. Only the user's explicit target is used for a write.
export function mentioned(matters: Matter[], input: string) {
  const text = input.toLocaleLowerCase()
  // Retain exact matches and any *other* name fragments outside those names.
  // A client may have multiple cases. Never infer permission to write from it.
  const hits = matters.filter((m) => m.name.length >= 2 && text.includes(m.name.toLowerCase()))
  const rest = hits.reduce((s, m) => s.replaceAll(m.name.toLowerCase(), ' '), text)
  return matters.filter(
    (m) =>
      hits.includes(m) ||
      [m.name, m.client].some((t) => t.length >= 2 && rest.includes(t.toLowerCase().slice(0, 2))),
  )
}
export function isLookup(text: string) {
  // Explicit deliverables take priority. A follow-up status question is never
  // an instruction to resume work, even if a job, role or file is selected.
  // “之前安排的研究做到哪了” asks for status, even with an active role.
  if (
    /(?:安排|交给|交办|准备|起草|研究|整理|任务|助理).*(?:到哪了|到哪一步|进度如何|做完了吗|进展怎么样|完成了吗)|(?:有什么|有何|什么|哪些)安排|安排(?:如何|在哪|怎么样|得怎么样|是什么|呢|了吗|到哪|在几号|在什么时候|在何时)/.test(
      text,
    )
  )
    return true
  if (
    /请.*(?:写|核对|整理)|出一份|交给|安排|起草|提纲|清单|列出|撰写|生成|梳理|建档|帮我(?:写|分析|研究|复核|准备)|(?:整理|撰写|准备|生成).*报告/.test(
      text,
    )
  )
    return false
  const status =
    /跟进到哪|(?:进度|进展|期限|开庭|截止|到期|时间|哪一步|办理到哪|做到哪|办到哪|现在怎样|最新情况|什么情况|下一步).*(?:怎么|在哪|到哪|哪天|什么时候|几号|如何|[？?]|吗|呢|了$)|(?:查|看|问|了解|打开).*(?:进度|进展|期限|现状|跟进情况)/.test(
      text,
    )
  if (status) return true
  return (
    /[看查找搜问]|怎么样|到哪|进度|期限|什么情况|进展|下一步|最近|何时|几号|如何|打开|进入/.test(text) &&
    !/分析|报告|研究|复核|准备|核对|整理|跟进|提取|比对/.test(text)
  )
}
export const sizeOf = (bytes: number) =>
  bytes > 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB'
export const readable = (source: Source) =>
  /\.(pdf|txt|md|docx)$/i.test(source.name) && source.size <= 8 * 1024 * 1024
