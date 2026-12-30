import { connectionMarker } from '../connections/displayLabel'

type TaskRef = { id: string; taskId: string }
type MatterRef = { id: string }

/** Display hints only; never use these markers as an action target. */
export function taskIdentity(
  task: TaskRef,
  tasks: readonly TaskRef[],
  matters: readonly MatterRef[],
  marker: (id: string) => string = connectionMarker,
) {
  if (!task.id || !task.taskId || matters.filter((m) => m.id === task.id).length !== 1) return undefined
  const matterMark = marker(task.id)
  const taskMark = marker(task.taskId)
  if (matters.some((m) => m.id !== task.id && marker(m.id) === matterMark)) return undefined
  if (tasks.filter((t) => !!t.taskId && marker(t.taskId) === taskMark).length !== 1) return undefined
  return { matterMark, taskMark }
}
