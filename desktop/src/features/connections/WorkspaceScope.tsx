import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Execute } from '../../types'
import type { Profile, RuntimeIdentity } from './types'
import { runtimeStatus } from './runtimeStatus'
import { scopedInvoke } from './scopedInvoke'

type Status = ReturnType<typeof runtimeStatus> | 'recheckRequired'
export type PendingSend = {
  matterId: string
  taskId: string
  requestId: string
  approvalId: string
  attemptId: string
  stage?: 'pending' | 'not-issued' | 'unknown'
}
export type TrialStage = 'pending' | 'not-issued' | 'unknown'
type Trial = { revision: number; attemptId: string; stage: TrialStage }
export type WorkspaceMemory = {
  trials: Map<string, Trial>
  sends: Map<string, PendingSend>
  desk?: unknown
}
type Scope = {
  identity: object
  key: string
  isCurrent: () => boolean
  execute: Execute
  executeTracked: <T>(
    op: string,
    params: Record<string, unknown>,
    onIssued: () => void,
    current: () => boolean,
  ) => Promise<T>
  status: (profile: Profile) => Status
  invalidate: (id: string) => void
  unlock: (ids: Set<string>, states: RuntimeIdentity[]) => void
  publish: (states: RuntimeIdentity[], checking: boolean, failed: boolean, locked: Set<string>) => void
  trialPending: (id: string) => number | undefined
  trialToken: (id: string) => string | undefined
  trialStage: (id: string) => TrialStage | undefined
  beginTrial: (id: string, revision: number, attemptId: string) => boolean
  settleTrial: (id: string, attemptId: string, stage: Exclude<TrialStage, 'pending'>) => void
  acknowledgeTrial: (id: string, attemptId: string) => void
  finishTrial: (id: string, attemptId: string) => void
  sendPending: (id: string) => PendingSend | undefined
  beginSend: (item: PendingSend) => boolean
  settleSend: (id: string, attemptId: string, approvalId: string, stage: 'not-issued' | 'unknown') => void
  acknowledgeSend: (id: string, attemptId: string, approvalId: string) => void
  finishSend: (id: string, attemptId: string, approvalId: string) => void
  getDesk: () => unknown
  putDesk: (state: unknown) => void
}
const Context = createContext<Scope | null>(null)
export const useWorkspaceScope = () => useContext(Context)

export function WorkspaceScope({
  workspace,
  demo,
  locks,
  memories,
  children,
}: {
  workspace: string
  demo: boolean
  locks: Map<string, Set<string>>
  memories?: Map<string, WorkspaceMemory>
  children: ReactNode
}) {
  const current = useRef<{ memory: WorkspaceMemory }>(null)
  const fallback = useRef(new Map<string, WorkspaceMemory>())
  const allMemory = memories ?? fallback.current
  const [, redraw] = useState(0)
  const session = useMemo(() => {
    const key = JSON.stringify([workspace, demo])
    if (!locks.has(key)) locks.set(key, new Set())
    if (!allMemory.has(key)) allMemory.set(key, { trials: new Map(), sends: new Map() })
    return {
      workspace,
      key,
      memory: allMemory.get(key)!,
      demo,
      active: true,
      states: [] as RuntimeIdentity[],
      checking: true,
      failed: false,
      locked: locks.get(key)!,
      serial: 0,
    }
  }, [workspace, demo, locks, allMemory])
  current.current = session
  const value = useMemo<Scope>(() => {
    const live = () => session.active && current.current === session
    const execute: Execute = async (op, params = {}) => {
      return scopedInvoke(workspace, demo, op, params, live)
    }
    return {
      identity: session,
      key: session.key,
      isCurrent: live,
      execute,
      executeTracked: (op, params, onIssued, current) =>
        scopedInvoke(workspace, demo, op, params, () => live() && current(), onIssued),
      trialPending: (id) => session.memory.trials.get(id)?.revision,
      trialToken: (id) => session.memory.trials.get(id)?.attemptId,
      trialStage: (id) => session.memory.trials.get(id)?.stage,
      beginTrial: (id, revision, attemptId) => {
        if (!live() || session.memory.trials.has(id)) return false
        session.memory.trials.set(id, { revision, attemptId, stage: 'pending' })
        if (live()) redraw((n) => n + 1)
        return true
      },
      settleTrial: (id, attemptId, stage) => {
        const item = session.memory.trials.get(id)
        if (item?.attemptId !== attemptId || item.stage !== 'pending') return
        session.memory.trials.set(id, { ...item, stage })
        if (current.current?.memory === session.memory) redraw((n) => n + 1)
      },
      acknowledgeTrial: (id, attemptId) => {
        const item = session.memory.trials.get(id)
        if (!live() || item?.attemptId !== attemptId || item.stage === 'pending') return
        session.memory.trials.delete(id)
        redraw((n) => n + 1)
      },
      finishTrial: (id, attemptId) => {
        const item = session.memory.trials.get(id)
        if (!live() || item?.attemptId !== attemptId || item.stage !== 'pending') return
        session.memory.trials.delete(id)
        redraw((n) => n + 1)
      },
      sendPending: (id) => session.memory.sends.get(id),
      beginSend: (item) => {
        if (!live() || session.memory.sends.has(item.taskId)) return false
        session.memory.sends.set(item.taskId, { ...item, stage: 'pending' })
        if (live()) redraw((n) => n + 1)
        return true
      },
      settleSend: (id, attemptId, approvalId, stage) => {
        const item = session.memory.sends.get(id)
        if (item?.attemptId === attemptId && item.approvalId === approvalId)
          session.memory.sends.set(id, { ...item, stage })
        if (current.current?.memory === session.memory) redraw((n) => n + 1)
      },
      acknowledgeSend: (id, attemptId, approvalId) => {
        const item = session.memory.sends.get(id)
        if (!live() || !item || item.stage === 'pending') return
        if (item.attemptId === attemptId && item.approvalId === approvalId) {
          session.memory.sends.delete(id)
          redraw((n) => n + 1)
        }
      },
      finishSend: (id, attemptId, approvalId) => {
        if (!live()) return
        const item = session.memory.sends.get(id)
        if (item?.attemptId === attemptId && item.approvalId === approvalId) session.memory.sends.delete(id)
        if (live()) redraw((n) => n + 1)
      },
      getDesk: () => session.memory.desk,
      putDesk: (state) => {
        session.memory.desk = state
      },
      status: (p) => {
        const observed = runtimeStatus(p, session.checking, session.failed, session.states)
        const differentRevision = session.states.some(
          (item) => item.profileId === p.id && item.revision !== p.revision,
        )
        if (p.kind === 'harness' && !session.checking && observed !== 'matched' && !differentRevision)
          session.locked.add(p.id)
        return session.locked.has(p.id) ? 'recheckRequired' : observed
      },
      invalidate: (id) => {
        if (live()) {
          session.locked.add(id)
          session.serial++
          redraw((n) => n + 1)
        }
      },
      unlock: (ids, states) => {
        if (live()) {
          session.states = states
          session.checking = false
          session.failed = false
          for (const id of ids) session.locked.delete(id)
          redraw((n) => n + 1)
        }
      },
      publish: (states, checking, failed) => {
        if (live()) {
          session.serial++
          session.states = states
          session.checking = checking
          session.failed = failed
          redraw((n) => n + 1)
        }
      },
    }
  }, [session, workspace, demo])
  useLayoutEffect(() => {
    session.active = true
    current.current = session
    const version = ++session.serial
    void value
      .execute<{ runtime?: RuntimeIdentity[] }>('connection.discover', { includeRuntime: true })
      .then((result) => {
        if (session.active && current.current === session && session.serial === version) {
          session.states = Array.isArray(result.runtime) ? result.runtime : []
          session.checking = false
          redraw((n) => n + 1)
        }
      })
      .catch(() => {
        if (session.active && current.current === session && session.serial === version) {
          session.failed = true
          session.checking = false
          redraw((n) => n + 1)
        }
      })
    return () => {
      session.active = false
      if (current.current === session) current.current = null
      session.serial++
    }
  }, [session])
  return <Context.Provider value={{ ...value }}>{children}</Context.Provider>
}
