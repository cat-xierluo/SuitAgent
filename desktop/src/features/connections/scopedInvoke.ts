import { invoke } from '@tauri-apps/api/core'

type Reply<T> = { workspace?: unknown; demo?: unknown; result?: T; completed?: unknown; rejected?: unknown }
export class ScopedCallError extends Error {
  constructor(
    readonly stage: 'not-issued' | 'issued' | 'rejected',
    message: string,
  ) {
    super(message)
  }
}
export const notIssued = (error: unknown) => error instanceof ScopedCallError && error.stage === 'not-issued'
export const rejected = (error: unknown) => error instanceof ScopedCallError && error.stage === 'rejected'
export async function scopedInvoke<T>(
  workspace: string,
  demo: boolean,
  op: string,
  params: Record<string, unknown>,
  current: () => boolean,
  onIssued?: () => void,
): Promise<T> {
  const args = { workspace, demo }
  if (!workspace || !current()) throw new ScopedCallError('not-issued', '工作区已变化，请重新核对。')
  let proof: Reply<{ protocol?: unknown }>
  try {
    proof = await invoke<Reply<{ protocol?: unknown }>>('connection_scoped', {
      ...args,
      op: 'scope.probe',
      params: {},
    })
  } catch {
    throw new ScopedCallError('not-issued', '工作区来源未能核对，本次操作未发出。')
  }
  if (!current()) throw new ScopedCallError('not-issued', '工作区已变化，本次操作未发出。')
  if (!proof || proof.workspace !== workspace || proof.demo !== demo || proof.result?.protocol !== 1)
    throw new ScopedCallError('not-issued', '工作区守卫无法确认，操作未执行。')
  let reply: Reply<T>
  try {
    onIssued?.()
    reply = await invoke<Reply<T>>('connection_scoped', { ...args, op, params })
  } catch (error) {
    throw new ScopedCallError('issued', error instanceof Error ? error.message : String(error))
  }
  if (!current()) throw new ScopedCallError('issued', '工作区已变化，请核对本次操作结果。')
  if (
    reply &&
    reply.workspace === workspace &&
    reply.demo === demo &&
    reply.completed === true &&
    typeof reply.rejected === 'string' &&
    reply.rejected &&
    !Object.hasOwn(reply, 'result')
  )
    throw new ScopedCallError('rejected', reply.rejected)
  if (!reply || reply.workspace !== workspace || reply.demo !== demo || !Object.hasOwn(reply, 'result'))
    throw new ScopedCallError('issued', '工作区来源无法确认，请核对操作结果。')
  return reply.result as T
}
