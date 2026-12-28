/** Shared desktop / CLI business protocol. Dates and minutes use local wall time. */
export type Branch = {
  id: string
  name: string
  stage: string
  blocker: string
  next: string
  owner: string
  reviewAt: string
  due: string
  done: boolean
}
export type RecordEntry = {
  id: string
  branchId: string
  note: string
  minutes: number
  createdAt: string
  actor: string
  requestId: string
  reference?: FileRef
  review?: Review
}
export type Matter = {
  id: string
  name: string
  client: string
  kind: '诉讼' | '非诉'
  status: 'active' | 'watching' | 'archived'
  accepted: boolean
  engagement: { contract: string; payment: string; firm: string }
  path: string
  revision: number
  writable: boolean
  error?: string
  updatedAt: string
  branches: Branch[]
  records: RecordEntry[]
  events?: CalendarEntry[]
}
export type CalendarEntry = {
  id: string
  title: string
  kind: '庭审' | '期限' | '咨询' | '写作' | '所务' | '其他'
  matterId: string
  branchId: string
  start: string
  end: string
  notes: string
  remindAt: string
  revision: number
  reminderState?: string
  reminderError?: string
}
export type Review = {
  action: '提交' | '退回' | '通过' | '摘录'
  subject: string
  next?: string
  parentId?: string
  owner?: string
  reviewAt?: string
}
export type LabelDraft = {
  tags: string
  groups: string
  note: string
  favorite: boolean
  revision: number
  version: string | null
}
export type LabelEditor = {
  drafts: Map<string, LabelDraft>
  onLabels: (first?: string) => void
  labelsPending: boolean
  setLabelsPending: (value: boolean) => void
  refreshLabels: { current: (() => Promise<void>) | undefined }
}
export type FileRef = {
  path: string
  highlight?: string
  page?: number
  quote?: string
  version?: string
  paragraph?: string
}
export type Execute = <T = unknown>(op: string, params?: Record<string, unknown>) => Promise<T>
export interface Features {
  execute: Execute
  refresh: () => Promise<void>
  notify: (message: string, type?: 'success' | 'error' | 'info') => void
}
export type CalendarProps = Features & {
  matters: Matter[]
  events: CalendarEntry[]
  initialDate?: string
  eventId?: string
  onOpen: (matterId: string, branchId?: string) => void
  onSelectDate?: (day: string) => void
  onOpenEvent?: (matterId: string, branchId: string, event?: CalendarEntry) => void
}
export type ReaderProps = Features &
  LabelEditor & {
    matter: Matter
    branchId: string
    initial?: FileRef
    onPosition?: (ref?: FileRef) => void
    strictVersion?: boolean
    onEdit?: (path: string) => void
    collapsed?: boolean
    lockedDoc?: string
    onFiles?: () => void
    onReview: (file: FileRef) => void
  }
export type EditorProps = Features & {
  matter: Matter
  branchId: string
  initial?: FileRef
  onRead: (file?: FileRef) => void
  onReview: (file: FileRef) => void
  onDirty: (dirty: boolean) => void
  onPath: (path: string) => void
}
export type PortfolioProps = Pick<Features, 'execute' | 'notify'> & {
  onProject: (ids?: string[], client?: string, kind?: '' | '诉讼' | '非诉') => void
  matters: Matter[]
  onPeek: (id: string) => void
  onOpen: (id: string, branchId?: string) => void
  onLog: (id: string, branchId?: string) => void
  onNew: () => void
  onConnect: () => void
  onDate: (value: string, id?: string) => void
  initialFilter?: string
  onFilter?: (filter: string) => void
}
