import type { Features, Matter } from '../../types'
export type FieldType = 'text' | 'number' | 'money' | 'date' | 'select' | 'node'
export const fieldLabels: Record<FieldType, string> = {
  text: '文本',
  number: '数字',
  money: '金额',
  date: '日期',
  select: '选项',
  node: '办理节点',
}
export type Field = {
  id: string
  name: string
  type: FieldType
  options?: string[]
  required?: boolean
  hidden?: boolean
}
export type Row = {
  id: string
  code: string
  name: string
  matterId: string
  values: Record<string, string>
  closed: boolean
}
export type Project = {
  id: string
  revision: number
  name: string
  client: string
  kind: '' | '诉讼' | '非诉'
  category: string
  fields: Field[]
  rows: Row[]
  updatedAt: string
}
export type Summary = Pick<
  Project,
  'id' | 'name' | 'revision' | 'client' | 'kind' | 'category' | 'updatedAt'
> & { rowCount: number; missingCount: number; closedCount: number }
export type Intake = { fields: Field[]; rows: Row[] }
export type SheetProps = {
  project: Project
  execute: Features['execute']
  close: () => void
  apply: (patch: Intake) => Promise<void>
}
export type ProjectProps = Features & {
  matters: Matter[]
  active: boolean
  refreshSeq: number
  target?: { projectId?: string; client?: string; kind?: '' | '诉讼' | '非诉'; ids?: string[]; seq: number }
  onDirty: (dirty: boolean) => void
  onList: () => void
  onOpen: (id: string) => void
  onPeek: (id: string) => void
  onAgent: (id: string) => void
  onNew: () => void
}
