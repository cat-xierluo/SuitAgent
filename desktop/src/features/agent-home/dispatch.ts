import { t as tr } from '../../i18n'
import type { Execute, Matter, FileRef } from '../../types'
import type { Task } from '../agents'
import { makeId } from '../../model'
import { canWork, readable, type Job, type Mode, type Source, type Added } from './intent'
import { notIssued, rejected } from '../connections/scopedInvoke'
export type Result = {
  tasks: Task[]
  copied: number
  kept: number
  issues: string[]
  saved: FileRef[]
  pending: string[]
  retry: boolean
}
type Attempt = {
  id: string
  phase: 'probe' | 'issued' | 'not-issued' | 'rejected' | 'unknown' | 'success'
  current: () => boolean
}
export type RequestReceipt = {
  id: string
  revision?: number
  attempts?: Attempt[]
  rebindApproved?: {
    matterId: string
    branchId: string
    roleId: Job
    prompt: string
    sourceSignature: string
  }
}
export type RequestBook = Map<string, RequestReceipt>
export function mayRebind(receipt?: RequestReceipt, excluding?: string) {
  void receipt
  void excluding
  return false
}
export type PendingAssignment = {
  requestId: string
  attemptId: string
  matterId: string
  branchId: string
  roleId: Job
  prompt: string
  reference?: FileRef
  parentId?: string
  kind: 'assignment' | 'creation' | 'import' | 'run'
  stage: 'unknown' | 'not-issued' | 'found' | 'existing' | 'not-found' | 'ready-rebind'
  taskId?: string
  rebindRevision?: number
  sourceSignature?: string
  continuationApproved?: boolean
}
export const sourceSignature = (sources: Source[], page: number, parentId?: string) =>
  JSON.stringify([sources, page, parentId ?? null])
export function matchesAssignment(task: Task, item: PendingAssignment) {
  return (
    task.requestId === item.requestId &&
    task.id === item.matterId &&
    task.branchId === item.branchId &&
    task.roleId === item.roleId &&
    task.prompt === item.prompt &&
    (task.parentId ?? null) === (item.parentId ?? null) &&
    (['path', 'version', 'page', 'quote', 'paragraph', 'highlight'] as const).every(
      (key) => (task.reference?.[key] ?? null) === (item.reference?.[key] ?? null),
    )
  )
}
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
  current: () => boolean = () => true,
  pending?: (item: PendingAssignment) => void,
  resolved?: (id: string, attemptId: string) => void,
  tracked?: <T>(
    op: string,
    params: Record<string, unknown>,
    onIssued: () => void,
    current: () => boolean,
  ) => Promise<T>,
  known?: (id: string) => PendingAssignment | undefined,
) {
  const check = () => {
    if (!current()) throw Error('工作区或操作已变化，请核对原登记。')
  }
  const { sources, role, mode, prompt, parent, page } = input
  const signature = sourceSignature(sources, page, parent?.taskId)
  const result: Result = { tasks: [], copied: 0, kept: 0, issues: [], saved: [], pending: [], retry: false }
  if (!m.branches.some((b) => b.id === branchId && !b.done)) throw Error(tr('请先选择要办理的程序。'))
  if (parent && (parent.id !== m.id || parent.branchId !== branchId))
    throw Error(tr('接续任务与目标不一致，请重新选择。'))
  const refs: FileRef[] = []
  if (sources.length) {
    check()
    progress(tr('核对原件，复制到「00 收件」'))
    const importKey = { operation: 'file.import', id: m.id, revision: m.revision, expected: sources }
    const importId = unique(book, importKey)
    const importPending: PendingAssignment = {
      requestId: importId,
      attemptId: makeId(),
      matterId: m.id,
      branchId,
      roleId: role,
      prompt,
      kind: 'import',
      stage: 'unknown',
    }
    pending?.(importPending)
    let imported: Added
    try {
      imported = await execute<Added>('file.import', {
        id: m.id,
        revision: m.revision,
        sources: sources.map((x) => x.source),
        expected: sources,
      })
    } catch (error) {
      if (notIssued(error)) pending?.({ ...importPending, stage: 'not-issued' })
      throw error
    }
    check()
    resolved?.(importId, importPending.attemptId)
    book.delete(JSON.stringify(importKey))
    const { saved, rejected } = imported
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
    if (rejected.length) {
      result.retry = true
      return result
    }
    if (!saved.length || (!refs.length && role !== 'manager')) return result
  }
  const targets: (FileRef | undefined)[] = refs.length ? refs : [undefined]
  const stopAt = (index: number) => {
    result.retry = true
    for (const ref of targets.slice(index)) {
      const name = ref?.path.split('/').pop()
      if (name && !result.pending.includes(name)) result.pending.push(name)
    }
  }
  for (const [index, ref] of targets.entries()) {
    check()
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
    const existing = known?.(requestId)
    if (receipt.rebindApproved || (receipt.revision !== undefined && receipt.revision !== m.revision)) {
      stopAt(index)
      result.issues.push(tr('请核对原登记，系统不会自动重发。'))
      break
    }
    if (existing && existing.stage !== 'found' && existing.stage !== 'not-issued') {
      stopAt(index)
      result.issues.push(tr('请核对原登记，系统不会自动重发。'))
      break
    }
    if (existing?.kind === 'run' && existing.stage !== 'found') {
      stopAt(index)
      result.issues.push(tr('请核对原登记，系统不会自动重发。'))
      break
    }
    if (
      receipt.attempts?.some((attempt) => ['probe', 'issued', 'unknown', 'rejected'].includes(attempt.phase))
    ) {
      stopAt(index)
      result.issues.push(tr('请核对原登记，系统不会自动重发。'))
      break
    }
    if (receipt.attempts?.some((item) => item.phase === 'success')) {
      try {
        const rows = await execute<{ tasks: Task[] }>('agent.list', { id: m.id })
        check()
        const expected: PendingAssignment = existing ?? {
          requestId,
          attemptId: '',
          matterId: m.id,
          branchId,
          roleId: role,
          prompt,
          reference: ref,
          parentId: parent?.taskId,
          kind: 'assignment',
          stage: 'found',
        }
        const found = rows.tasks.find((task) => matchesAssignment(task, expected))
        if (!found) throw Error('original task not found')
        result.tasks.push(found)
      } catch (error) {
        if (!current()) throw error
        stopAt(index)
        result.issues.push(tr('请核对原登记，系统不会自动重发。'))
        break
      }
      continue
    }
    if (existing && existing.stage !== 'not-issued') {
      stopAt(index)
      result.issues.push(tr('请核对原登记，系统不会自动重发。'))
      break
    }
    const attempt: Attempt = { id: makeId(), phase: 'probe', current }
    ;(receipt.attempts ??= []).push(attempt)
    pending?.({
      requestId,
      attemptId: attempt.id,
      matterId: m.id,
      branchId,
      roleId: role,
      prompt,
      reference: ref,
      parentId: parent?.taskId,
      sourceSignature: signature,
      kind: 'assignment',
      stage: 'unknown',
    })
    const work = targets.length > 1 ? ' (' + (index + 1) + '/' + targets.length + ')' : ''
    progress((mode === 'run' ? tr('核对案卷并整理结果') : tr('登记待办任务')) + work)
    let t: Task
    try {
      const params = { ...op, expectedMatterRevision: receipt.revision, requestId }
      if (tracked)
        t = await tracked<Task>(
          'agent.assign',
          params,
          () => {
            attempt.phase = 'issued'
          },
          current,
        )
      else {
        attempt.phase = 'issued'
        t = await execute<Task>('agent.assign', params)
      }
      attempt.phase = 'success'
      receipt.rebindApproved = undefined
      check()
    } catch (e) {
      attempt.phase =
        attempt.phase === 'probe' || notIssued(e) ? 'not-issued' : rejected(e) ? 'rejected' : 'unknown'
      if (notIssued(e))
        pending?.({
          requestId,
          attemptId: attempt.id,
          matterId: m.id,
          branchId,
          roleId: role,
          prompt,
          reference: ref,
          parentId: parent?.taskId,
          sourceSignature: signature,
          kind: 'assignment',
          stage: 'not-issued',
        })
      if (!current()) throw e
      // An interrupted response can follow a successful commit. Look up the
      // original receipt before allowing a retry, preserving its first revision.
      let prior: Task | undefined
      try {
        const rows = await execute<{ tasks: Task[] }>('agent.list', { id: m.id })
        check()
        const expected: PendingAssignment = {
          requestId,
          attemptId: attempt.id,
          matterId: m.id,
          branchId,
          roleId: role,
          prompt,
          reference: ref,
          parentId: parent?.taskId,
          kind: 'assignment',
          stage: 'unknown',
        }
        prior = rows.tasks.find((row) => row.requestId === expected.requestId)
      } catch {
        /* keep the original request and snapshot */
      }
      check()
      if (prior)
        pending?.({
          requestId,
          attemptId: attempt.id,
          matterId: m.id,
          branchId,
          roleId: role,
          prompt,
          reference: ref,
          parentId: parent?.taskId,
          sourceSignature: signature,
          kind: 'assignment',
          stage: 'existing',
          taskId: prior.taskId,
        })
      stopAt(index)
      result.issues.push(
        tr('{name} · 未能确认交办。', { name: ref?.path || m.name }) +
          tr(notIssued(e) ? '本次登记未发出。' : '请核对原登记，系统不会自动重发。'),
      )
      break
    }
    let runUncertain = false
    let resultAttemptId = attempt.id
    if (mode === 'run' && t.status === 'queued') {
      resultAttemptId = makeId()
      pending?.({
        requestId,
        attemptId: resultAttemptId,
        matterId: m.id,
        branchId,
        roleId: role,
        prompt,
        reference: ref,
        parentId: parent?.taskId,
        sourceSignature: signature,
        kind: 'run',
        stage: 'unknown',
        taskId: t.taskId,
      })
      try {
        const assignedTask = t
        const finished = await execute<Task>('agent.run', {
          id: m.id,
          taskId: assignedTask.taskId,
          revision: assignedTask.revision,
        })
        check()
        if (
          finished.taskId !== assignedTask.taskId ||
          finished.requestId !== assignedTask.requestId ||
          finished.status !== 'review'
        )
          throw Error('本地执行结果尚未确认')
        t = finished
      } catch (e) {
        if (!current()) throw e
        runUncertain = true
        result.issues.push(tr('{name} · 已登记，执行状态请到任务页核对。', { name: ref?.path || m.name }))
      }
    }
    pending?.({
      requestId,
      attemptId: resultAttemptId,
      matterId: m.id,
      branchId,
      roleId: role,
      prompt,
      reference: ref,
      parentId: parent?.taskId,
      sourceSignature: signature,
      kind: runUncertain ? 'run' : 'assignment',
      stage: runUncertain ? 'unknown' : 'found',
      taskId: t.taskId,
    })
    result.tasks.push(t)
    if (runUncertain) {
      stopAt(index)
      break
    }
  }
  return result
}
