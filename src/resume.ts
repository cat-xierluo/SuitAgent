import { t } from './i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Execute, Matter } from './types'
import type { Tab } from './model'
import { activeReviews } from './Review'

type Position = { path: string; version: string; page: number | null }
type SavedTab = {
  id: string
  branchId: string | null
  section: string
  position: Position | null
  reviewId: string | null
}
type Session = { revision: number; tabs: SavedTab[]; active: string | null }

// A window that loses a revision race stops writing. It never silently adopts or
// overwrites another window's work. Navigation remains available on failure.
export function useResume(execute: Execute, notify: (message: string, type?: 'error') => void) {
  const [offer, setOffer] = useState<Session | null>(null)
  const [ready, setReady] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const revision = useRef(0)
  const alive = useRef(true)
  const pending = useRef<Omit<Session, 'revision'> | null>(null)
  const lastPlan = useRef('')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const running = useRef(false)
  const failed = useRef(false)
  const flush = useCallback(async () => {
    if (running.current || failed.current || !pending.current) return
    running.current = true
    const value = pending.current
    pending.current = null
    try {
      const result = await execute<Session>('settings.session.update', {
        revision: revision.current,
        ...value,
      })
      revision.current = result.revision
    } catch {
      failed.current = true
      pending.current = null
      if (alive.current) notify(t('上次工作未能保存，可能已在其他窗口更改；当前办案不受影响。'), 'error')
    } finally {
      running.current = false
      if (pending.current && !failed.current) void flush()
    }
  }, [execute, notify])
  useEffect(() => {
    alive.current = true
    void execute<Session>('settings.session.get')
      .then((s) => {
        if (!alive.current) return
        revision.current = s.revision
        if (s.tabs.length) setOffer(s)
        else setEnabled(true)
        setReady(true)
      })
      .catch(() => {
        if (!alive.current) return
        failed.current = true
        setReady(true)
        notify(t('上次工作暂时无法读取，当前办案不受影响。'), 'error')
      })
    return () => {
      alive.current = false
      clearTimeout(timer.current)
      void flush()
    }
  }, [execute, notify, flush])
  const save = useCallback(
    (tabs: Tab[], active: string, immediate = false) => {
      if (!ready || !enabled || failed.current) return
      const retained = tabs.slice(0, 50)
      if (retained.length === 50 && !retained.some((t) => t.id === active)) {
        const focused = tabs.find((t) => t.id === active)
        if (focused) retained[49] = focused
      }
      const saved: SavedTab[] = retained.map((t) => {
        const review = t.decision?.startsWith('draft:')
          ? t.decision.split(':')[2]
          : t.decision || t.resumeReview
        const current = t.section === 'read' ? t.position : undefined
        const valid =
          current &&
          current.path &&
          !/[\\:\x00-\x1f]/.test(current.path) &&
          new TextEncoder().encode(current.path).length <= 1024 &&
          /^sha256:[a-f0-9]{64}$/i.test(current.version || '')
        return {
          id: t.id,
          branchId: t.branchId || null,
          // Open editors and draft routing tokens are never restored as submitted opinions.
          section: t.section === 'write' ? 'overview' : t.section || 'overview',
          reviewId:
            valid && review && !['new', 'submit'].includes(review) && /^[a-zA-Z0-9_-]{1,128}$/.test(review)
              ? review
              : null,
          position: valid
            ? { path: current.path, version: current.version!, page: current.page || null }
            : null,
        }
      })
      const prepared = { tabs: saved, active: saved.some((t) => t.id === active) ? active : null }
      const signature = JSON.stringify(prepared)
      if (lastPlan.current === signature) return
      lastPlan.current = signature
      pending.current = prepared
      clearTimeout(timer.current)
      if (immediate) void flush()
      else timer.current = setTimeout(() => void flush(), 240)
    },
    [ready, enabled, flush],
  )
  const dismiss = useCallback(() => {
    setOffer(null)
    setEnabled(true)
  }, [])
  const restore = useCallback(
    (matters: Matter[]) => {
      if (!offer) return { tabs: [] as Tab[], active: '' }
      const restored: Tab[] = []
      let skipped = 0
      for (const t of offer.tabs) {
        const m = matters.find((m) => m.id === t.id && !m.error)
        if (!m) {
          skipped++
          continue
        }
        const branchId = m.branches.some((b) => b.id === t.branchId) ? t.branchId || undefined : undefined
        if (t.branchId && !branchId) skipped++
        const ref =
          t.position && t.section === 'read'
            ? { path: t.position.path, version: t.position.version, page: t.position.page || undefined }
            : undefined
        const review = activeReviews(m).find(
          (r) =>
            r.id === t.reviewId &&
            r.branchId === branchId &&
            r.reference?.path === ref?.path &&
            r.reference?.version === ref?.version,
        )
        if (t.reviewId && !review) skipped++
        restored.push({
          id: t.id,
          branchId,
          section: t.section as Tab['section'],
          ref,
          position: ref,
          strictVersion: !!ref,
          resumeReview: review?.id,
          refKey: Date.now(),
        })
      }
      if (skipped) notify(t('部分案卷或原件已不可用或换版，已安全退回，请重新核对。'), 'error')
      dismiss()
      return {
        tabs: restored,
        active: restored.find((t) => t.id === offer.active)?.id || restored[0]?.id || '',
      }
    },
    [offer, execute, notify, dismiss],
  )
  return { offer, ready, enabled, save, dismiss, restore }
}
