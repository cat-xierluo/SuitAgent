// The kernel deadline remains authoritative. A local monotonic deadline can
// only shorten that window, including if the wall clock moves backwards.
export type PreviewDeadline = { wall: number; monotonic: number }

// Once a particular preview has been observed as expired, a clock correction
// must not revive it. Weak identity storage is local to the in-memory ticket.
const expiredPreviews = new WeakSet<PreviewDeadline>()

export function previewDeadline(
  expiresAt: unknown,
  wallNow = Date.now(),
  monoNow = performance.now(),
): PreviewDeadline | undefined {
  if (
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= 0 ||
    expiresAt > 8_640_000_000_000
  )
    return undefined
  const wall = expiresAt * 1000
  return { wall, monotonic: monoNow + Math.max(0, Math.min(600_000, wall - wallNow)) }
}

export function remainingPreview(
  deadline: PreviewDeadline,
  wallNow = Date.now(),
  monoNow = performance.now(),
) {
  const remaining = Math.min(deadline.wall - wallNow, deadline.monotonic - monoNow)
  if (remaining <= 0 || !Number.isFinite(remaining)) expiredPreviews.add(deadline)
  if (!Number.isFinite(remaining)) return 0
  return expiredPreviews.has(deadline) ? Math.min(remaining, 0) : remaining
}
