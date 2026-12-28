import { t as tr } from '../../i18n'
import type { Execute, Matter, FileRef } from '../../types'
import type { Task } from '../agents'
import { makeId, errorText } from '../../model'
import { readable, type Job, type Mode, type Source, type Added } from './intent'
export type Result = {
  tasks: Task[]
  copied: number
  kept: number
  issues: string[]
  saved: FileRef[]
  pending: string[]
  retry: boolean
}
export type RequestBook = Map<string, { id: string; revision?: number }>
function claim(book: RequestBook, args: object, revision?: number) {
  const key = JSON.stringify(args)
  if (!book.has(key)) book.set(key, { id: makeId(), revision })
  return book.get(key)!
}
export function unique(book: RequestBook, args: object) {
  return claim(book, args).id
}
export async function startWork(
  execute: Execute,
  m: Matter,
  branchId: string,
  input: { sources: Source[]; role: Job; mode: Mode; prompt: string; parent?: Task; page: number },
  book: RequestBook,
  progress: (s: string) => void,
) {
  const { sources, role, mode, prompt, parent, page } = input
  const result: Result = { tasks: [], copied: 0, kept: 0, issues: [], saved: [], pending: [], retry: false }
  if (!m.branches.some((b) => b.id === branchId && !b.done)) throw Error(tr('请先选择要办理的程序。'))
  if (parent && (parent.id !== m.id || parent.branchId !== branchId))
    throw Error(tr('接续任务与目标不一致，请重新选择。'))
  const refs: FileRef[] = []
  if (sources.length) {
    progress(tr('核对原件，复制到「00 收件」'))
    const { saved, rejected } = await execute<Added>('file.import', {
      id: m.id,
      revision: m.revision,
      sources: sources.map((x) => x.source),
      expected: sources,
    })
    for (const f of saved) {
      if (f.created) result.copied++
      else result.kept++
      const source = sources.find((x) => x.version === f.version && x.name === f.path.split('/').pop())
      const ref = { path: f.path, version: f.version, page: /\.pdf$/i.test(f.path) ? page : undefined }
      result.saved.push(ref)
      if (source && readable(source)) refs.push(ref)
      else result.issues.push(tr('{path} 已收件，未提取正文。请在阅卷页查看。', { path: f.path }))
    }
    result.pending.push(...rejected.map((r) => r.name))
    result.issues.push(...rejected.map((r) => r.name + ' · ' + r.reason))
    if (!saved.length || (!refs.length && role !== 'manager')) return result
  }
  const targets: (FileRef | undefined)[] = refs.length ? refs : [undefined]
  for (const [index, ref] of targets.entries()) {
    const op = {
      id: m.id,
      branchId,
      roleId: role,
      prompt,
      ...(ref ? { reference: ref } : {}),
      ...(parent ? { parentId: parent.taskId } : {}),
    }
    const receipt = claim(book, op, m.revision)
    const requestId = receipt.id
    const work = targets.length > 1 ? ' (' + (index + 1) + '/' + targets.length + ')' : ''
    progress((mode === 'run' ? tr('核对案卷并整理结果') : tr('登记待办任务')) + work)
    let t: Task
    try {
      t = await execute<Task>('agent.assign', { ...op, expectedMatterRevision: receipt.revision, requestId })
    } catch (e) {
      // An interrupted response can follow a successful commit. Look up the
      // original receipt before allowing a retry, preserving its first revision.
      let prior: Task | undefined
      try {
        const rows = await execute<{ tasks: Task[] }>('agent.list', { id: m.id })
        prior = rows.tasks.find(
          (row) =>
            row.requestId === requestId &&
            row.id === m.id &&
            row.branchId === branchId &&
            row.roleId === role &&
            row.prompt === prompt,
        )
        if (!prior && errorText(e).includes('案卷已变化')) book.delete(JSON.stringify(op))
      } catch {
        /* keep the original request and snapshot */
      }
      if (!prior) {
        if (ref) result.pending.push(ref.path.split('/').pop()!)
        result.retry = true
        result.issues.push(tr('{name} · 未能确认交办。', { name: ref?.path || m.name }) + errorText(e))
        continue
      }
      t = prior
    }
    if (mode === 'run' && t.status === 'queued') {
      try {
        t = await execute<Task>('agent.run', { id: m.id, taskId: t.taskId, revision: t.revision })
      } catch (e) {
        result.issues.push(
          tr('{name} · 已登记，执行状态请到任务页核对。', { name: ref?.path || m.name }) + errorText(e),
        )
      }
    }
    result.tasks.push(t)
  }
  return result
}
