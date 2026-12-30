/** The tour stores only its own progress in the two existing workspace-mode slots. */
export const guideStorageKey = (demo: boolean) => 'suitagent.agent-guide.v1.' + (demo ? 'demo' : 'personal')
export const lastGuideStep = 4
export type GuideState = { step: number; status: 'active' | 'skipped' | 'complete' }
export type GuideAction = 'next' | 'back' | 'confirm-example' | 'finish' | 'skip' | 'reopen'
export const initialGuide = (): GuideState => ({ step: 0, status: 'active' })

export function readGuide(raw: string | null): GuideState {
  try {
    const value = JSON.parse(raw || 'null')
    if (
      !value ||
      !Number.isInteger(value.step) ||
      value.step < 0 ||
      value.step > lastGuideStep ||
      !['active', 'skipped', 'complete'].includes(value.status) ||
      (value.status === 'complete' && value.step !== lastGuideStep)
    )
      return initialGuide()
    // Do not retain arbitrary fields or text.
    return { step: value.step, status: value.status }
  } catch {
    return initialGuide()
  }
}

export function guideTransition(state: GuideState, action: GuideAction): GuideState {
  if (action === 'reopen') {
    if (state.status === 'complete') return initialGuide()
    return { ...state, status: 'active' }
  }
  if (state.status !== 'active') return state
  if (action === 'skip') return { ...state, status: 'skipped' }
  if (action === 'back' && state.step > 0) return { ...state, step: state.step - 1 }
  if (action === 'next' && state.step < 3) return { ...state, step: state.step + 1 }
  if (action === 'confirm-example' && state.step === 3) return { ...state, step: lastGuideStep }
  if (action === 'finish' && state.step === lastGuideStep) return { ...state, status: 'complete' }
  return state
}

// Like local desk layout, a storage failure preserves only this window's UI state.
const temporary = new Map<string, GuideState>()
export function loadGuide(key: string): GuideState {
  const memory = temporary.get(key)
  if (memory) return memory
  try {
    return readGuide(window.localStorage.getItem(key))
  } catch {
    return initialGuide()
  }
}

export function saveGuide(key: string, state: GuideState): void {
  const progress = { step: state.step, status: state.status }
  try {
    window.localStorage.setItem(key, JSON.stringify(progress))
    temporary.delete(key)
  } catch {
    temporary.set(key, progress)
  }
}
