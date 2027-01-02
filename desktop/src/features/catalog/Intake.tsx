import { useEffect, useRef, useState } from 'react'
import { open } from '@tauri-apps/plugin-dialog'
import { locale } from '../../i18n'
import type { Matter } from '../../types'
import { useWorkspaceScope } from '../connections/WorkspaceScope'
import { notIssued } from '../connections/scopedInvoke'

type Source = { source: string; name: string; size: number; version: string }
type Entry = { name: string; path: string; isDir: boolean }
type Listing = {
  entries: Entry[]
  total: number
  offset: number
  limit: number
  skipped: number
  truncated: boolean
}

async function listDirectory(
  scope: NonNullable<ReturnType<typeof useWorkspaceScope>>,
  id: string,
  path: string,
  isCurrent: () => boolean,
) {
  const limit = 200
  const entries: Entry[] = []
  const paths = new Set<string>()
  let total: number | undefined
  for (let offset = 0; ; offset += limit) {
    const page = await scope.executeTracked<Listing>(
      'file.list',
      { id, path, offset, limit },
      () => {},
      isCurrent,
    )
    if (!isCurrent()) return
    total ??= page.total
    if (
      page.skipped !== 0 ||
      page.truncated !== false ||
      page.offset !== offset ||
      page.limit !== limit ||
      !Number.isSafeInteger(total) ||
      total < 0 ||
      page.total !== total ||
      !Array.isArray(page.entries) ||
      page.entries.length !== Math.min(limit, total - offset)
    )
      throw new Error('Incomplete directory listing')

    for (const entry of page.entries) {
      if (
        typeof entry.path !== 'string' ||
        !entry.path ||
        typeof entry.name !== 'string' ||
        !entry.name ||
        typeof entry.isDir !== 'boolean' ||
        paths.has(entry.path)
      )
        throw new Error('Invalid or overlapping directory entries')
      paths.add(entry.path)
      entries.push(entry)
    }
    if (entries.length === total) return entries
  }
}

type Preview = {
  item: Source
  id: string
  revision: number
  name: string
  scope: object
  generation: number
  status: 'new' | 'same' | 'conflict'
}
type Result = {
  saved: { path: string; created: boolean; size: number; version: string }[]
  rejected: { name: string; reason: string }[]
}
type HistoryEntry = {
  requestId: string
  state: 'pending' | 'completed'
  intent: { workspace: string; id: string; revision: number; sources: string[]; expected: Source[] }
  result: Result | null
}
function validResult(result: Result, item: Source): boolean {
  if (
    !result ||
    !Array.isArray(result.saved) ||
    !Array.isArray(result.rejected) ||
    result.saved.length + result.rejected.length !== 1
  )
    return false
  if (result.saved.length) {
    const saved = result.saved[0]
    return (
      saved.path === '00 收件/' + item.name &&
      saved.version === item.version &&
      saved.size === item.size &&
      typeof saved.created === 'boolean'
    )
  }
  const rejected = result.rejected[0]
  return rejected.name === item.name && typeof rejected.reason === 'string' && !!rejected.reason
}
// The confirmation snapshot is saved before dispatch, including across app restarts.
type Pending = {
  name: string
  source: string
  settled: boolean
  requestId: string
  workspace: string
  id: string
  revision: number
  item: Source
  reviewed?: boolean
}
type Receipt = {
  intakeProtocol?: number
  state?: string
  requestId?: string
  intent?: { workspace?: string; id?: string; revision?: number; sources?: string[]; expected?: Source[] }
  result?: Result
}
function matchesReceipt(reply: Receipt, marker: Pending, workspace: string): boolean {
  const item = reply.intent?.expected?.[0]
  return (
    reply.intakeProtocol === 1 &&
    reply.state === 'completed' &&
    reply.requestId === marker.requestId &&
    reply.intent?.workspace === workspace &&
    reply.intent?.id === marker.id &&
    reply.intent?.revision === marker.revision &&
    reply.intent?.sources?.length === 1 &&
    reply.intent.sources[0] === marker.source &&
    reply.intent?.expected?.length === 1 &&
    item?.source === marker.item.source &&
    item?.name === marker.item.name &&
    item?.size === marker.item.size &&
    item?.version === marker.item.version &&
    !!reply.result &&
    validResult(reply.result, marker.item)
  )
}
const uncertain = new Map<string, Pending>()
const storagePrefix = 'suitagent.intake.pending.v1:'
function storageKey(key: string, requestId: string) {
  return storagePrefix + encodeURIComponent(key) + ':' + requestId
}
function parsePending(key: string, raw: string): Pending {
  const p = JSON.parse(raw) as Pending
  if (
    !p ||
    typeof p.name !== 'string' ||
    typeof p.source !== 'string' ||
    typeof p.requestId !== 'string' ||
    !p.requestId.startsWith('intake-') ||
    typeof p.workspace !== 'string' ||
    typeof p.id !== 'string' ||
    !Number.isInteger(p.revision) ||
    !p.item ||
    p.item.source !== p.source ||
    typeof p.item.version !== 'string' ||
    typeof p.item.size !== 'number' ||
    typeof p.item.name !== 'string' ||
    (p.reviewed !== undefined && typeof p.reviewed !== 'boolean') ||
    JSON.stringify([p.workspace, p.id]) !== key
  )
    throw Error('invalid intake state')
  return { ...p, settled: true }
}
function readAllPending(key: string): Pending[] {
  const prefix = storagePrefix + encodeURIComponent(key) + ':'
  const keys: string[] = []
  for (let i = 0; i < window.localStorage.length; i++) {
    const name = window.localStorage.key(i)
    if (name?.startsWith(prefix)) keys.push(name)
  }
  keys.sort()
  return keys.map((name) => {
    const raw = window.localStorage.getItem(name)
    if (raw === null) throw Error('intake state changed')
    const pending = parsePending(key, raw)
    if (name !== storageKey(key, pending.requestId)) throw Error('invalid intake state key')
    return pending
  })
}
function readPending(key: string): Pending | undefined {
  const all = readAllPending(key)
  return all.find((entry) => !entry.reviewed) ?? all[0]
}
function writePending(key: string, p: Pending) {
  const raw = JSON.stringify(p)
  const name = storageKey(key, p.requestId)
  if (window.localStorage.getItem(name) !== null) throw Error('intake request already exists')
  window.localStorage.setItem(name, raw)
  if (window.localStorage.getItem(name) !== raw) throw Error('intake state not saved')
}
function removePending(key: string, p: Pending) {
  const name = storageKey(key, p.requestId)
  const raw = window.localStorage.getItem(name)
  if (raw === null || parsePending(key, raw).requestId !== p.requestId) throw Error('intake state changed')
  window.localStorage.removeItem(name)
  if (window.localStorage.getItem(name) !== null) throw Error('intake state not removed')
}
function updatePending(key: string, p: Pending) {
  const name = storageKey(key, p.requestId)
  const old = window.localStorage.getItem(name)
  if (old === null || parsePending(key, old).requestId !== p.requestId) throw Error('intake state changed')
  const raw = JSON.stringify(p)
  window.localStorage.setItem(name, raw)
  if (window.localStorage.getItem(name) !== raw) throw Error('intake state not saved')
}
function mayOverlap(a: Source, b: Source): boolean {
  const key = (name: string): string | undefined => {
    const lower = name.toLowerCase()
    if (!/^[\x00-\x7f\u3041-\u3096\u3099-\u309a\u30a1-\u30fa\u4e00-\u9fff]*$/u.test(lower)) return undefined
    return lower.normalize('NFD')
  }
  const aKey = key(a.name)
  const bKey = key(b.name)
  return (
    a.source === b.source ||
    aKey === undefined ||
    bKey === undefined ||
    aKey === bKey ||
    a.version === b.version
  )
}
function finishPending(key: string, p: Pending) {
  removePending(key, p)
  if (uncertain.get(key) === p) {
    const next = readPending(key)
    if (next) uncertain.set(key, next)
    else uncertain.delete(key)
  }
  notifyPending()
}
const pendingListeners = new Set<() => void>()
function notifyPending() {
  for (const listener of pendingListeners) listener()
}
const words = {
  title: ['收取本地文件', 'Receive a local file', 'ローカルファイルを受領'],
  choose: ['选择案件', 'Choose a case', '案件を選択'],
  file: ['选择并预览一个文件', 'Choose and preview one file', 'ファイルを1件選択して確認'],
  cancel: ['取消预览', 'Cancel preview', 'プレビューを取り消す'],
  confirm: ['确认收到本案', 'Confirm receipt into this case', 'この案件への受領を確認'],
  scope: [
    '仅收到本案，程序未指定；复制后不能在此撤回。',
    'Received into this case only; no proceeding is assigned. Copies cannot be undone here.',
    'この案件への受領のみで、手続は未指定です。コピーはここでは取り消せません。',
  ],
  source: ['来源', 'Source', '出所'],
  target: ['目标案件', 'Target case', '対象案件'],
  fresh: [
    '未发现同名文件；确认时仍将重新核对。',
    'No same-name file found; the import will check again.',
    '同名ファイルは見つかりませんでした。受領時に再確認します。',
  ],
  same: [
    '本案已有同名同版文件，本次仅核对，未复制。若要重新收取，请重新选件并预览。',
    'The same name and version already exists in this case. This check made no copy. Choose and preview again to receive a file.',
    'この案件に同名・同一版があります。今回は確認のみでコピーしていません。受領するには再選択して確認してください。',
  ],
  conflict: [
    '同名内容不同，不能覆盖。',
    'Same name, different content; it cannot be overwritten.',
    '同名ですが内容が異なるため上書きできません。',
  ],
  unknown: [
    '无法完整核对同名文件或版本，尚未核实，请检查原案后再试。',
    'The destination or its version could not be checked fully. Check the case before trying again.',
    '同名ファイルまたは版を確認できません。案件を確認してください。',
  ],
  failed: [
    '未能完成预览，请重新选择。',
    'Preview failed; choose again.',
    'プレビューできません。再選択してください。',
  ],
  busy: ['正在核对…', 'Checking…', '確認中…'],
  received: [
    '已收到本案，程序未指定。',
    'Received into this case; no proceeding assigned.',
    'この案件で受領しました。手続は未指定です。',
  ],
  kept: [
    '本案已有同版文件，未重复复制。',
    'The same version already exists in this case; no duplicate was copied.',
    '同一版が既にあるため、重複コピーしませんでした。',
  ],
  rejected: [
    '有文件未能收取，请核对来源及原案。',
    'Some files were not received; check the source and case.',
    '受領できなかったファイルがあります。出所と案件を確認してください。',
  ],
  uncertain: [
    '结果待核：请回到原案核对，未自动重发。',
    'Result unconfirmed: check the original case. Nothing was automatically resent.',
    '結果は未確認です。元の案件を確認してください。自動再送はしていません。',
  ],
  pendingGuidance: [
    '本机保留了本次确认信息。重开后选择同一工作区和原案，查询本次回执；查不到不代表未写，文件可能仍会写入，请勿自动重收。',
    'This confirmation is stored locally. After reopening, select the same workspace and case and check this receipt. Missing records do not prove no write; the file may still be written. Do not resend automatically.',
    '今回の確認情報はこの端末に保存されています。再起動後に同じワークスペースと案件を選び、今回の記録を確認してください。記録がなくても未書込とは限らず、後から書き込まれる可能性があります。自動再送しないでください。',
  ],
  storageProblem: [
    '无法安全读取或保存本机待核信息，不能收件。',
    'Local pending information is unavailable; receipt is disabled.',
    '端末の確認待ち情報を安全に読み書きできないため、受領できません。',
  ],
  checkReceipt: ['查询本次回执', 'Check this receipt', '今回の記録を確認'],
  history: ['查询本案收件记录', 'Check this case’s receipts', 'この案件の受領記録を確認'],
  historyEmpty: [
    '没有可见收件记录；这不证明没有仍在途的请求。',
    'No receipt is visible; this does not prove that no request is in flight.',
    '受領記録は表示されません。処理中の要求がないことを意味しません。',
  ],
  historyTruncated: [
    '仅显示最近 100 条，请勿据此推断更早记录不存在。',
    'Only the latest 100 are shown; earlier records may exist.',
    '直近100件のみ表示しています。以前の記録がないとは限りません。',
  ],
  historyPending: ['原请求结果未明', 'Original request unconfirmed', '元の要求の結果は未確認'],
  selectPending: ['选择待核记录', 'Select a receipt to check', '確認する受領記録を選択'],
  priorPending: [
    '本案有相同来源或可能相同目标的未明收件，请先查询原请求；本次未发送。',
    'This case has an unconfirmed receipt for the same source or a potentially identical destination. Check the original request; this attempt was not sent.',
    'この案件には同じ出所または同じ可能性のある保存先の未確認の受領があります。元の要求を確認してください。今回は送信していません。',
  ],
  priorRejected: [
    '本案有相关拒绝回执；请查询本案收件记录并人工核对收件目录（可能有未完成文件）。本次未发送，请勿重发。',
    'This case has a related rejected receipt. Check the case receipts and manually inspect the intake folder for possible incomplete files. This attempt was not sent; do not resend.',
    'この案件には関連する拒否記録があります。案件の受領記録と受領フォルダ（未完了ファイルが残る可能性）を手動で確認してください。今回は送信していません。再送しないでください。',
  ],
  priorDuplicate: [
    '本案有相同版本的收件记录，请先核对历史和当前文件；本次未发送。',
    'This case has a receipt for the same version. Check its history and current file; this attempt was not sent.',
    'この案件には同じ版の受領記録があります。履歴と現在のファイルを確認してください。今回は送信していません。',
  ],
  reviewedUnknown: [
    '已核对原案，但原请求仍未明；相同来源或可能相同目标不可重发，其他材料可重新选择。',
    'The case was checked, but the original request is still unconfirmed. The same source or potentially identical destination cannot be resent; other files may be selected.',
    '案件を確認しましたが元の要求は未確認です。同じ出所や同じ可能性のある保存先には再送できません。他のファイルは選択できます。',
  ],
  historyUnavailable: [
    '无法完整核对本案收件记录，本次未发送。',
    'This case’s receipt history could not be checked fully; this attempt was not sent.',
    'この案件の受領記録を完全に確認できないため、今回は送信していません。',
  ],
  historyCompleted: [
    '已记录当时结果，当前文件须另核',
    'Historical result recorded; check the current file separately',
    '当時の結果を記録済みです。現在のファイルは別途確認',
  ],
  historyRejected: [
    '已记录拒绝，当前文件状态须人工另核（可能有未完成文件）',
    'Rejection recorded; manually check the current file for possible incomplete data',
    '拒否結果を記録済みです。未完了ファイルの可能性があるため、現状を手動で確認してください',
  ],
  receiptPending: [
    '本次结果仍未明，请核对原案，不要重发。',
    'This result is still unconfirmed. Check the original case; do not resend.',
    '今回の結果は未確認です。元の案件を確認し、再送しないでください。',
  ],
  receiptDone: [
    '已查到本次回执，以下是当时结果，当前文件状态须另行核对。',
    'This receipt records the result at that time. Check the current file separately.',
    '今回の記録は当時の結果です。現在のファイル状態は別途確認してください。',
  ],
  receiptRejected: [
    '已记录收件拒绝。请人工核对原案收件目录，可能留有未完成文件。请勿重发。',
    'Intake rejection recorded. Manually check the original case’s intake folder for possible incomplete files. Do not resend.',
    '受領の拒否が記録されています。未完了のファイルが残っている可能性があるため、元の案件の受領フォルダーを手動で確認してください。再送しないでください。',
  ],
  receiptCreated: ['回执记载当时创建', 'Receipt records creation', '記録上は作成'],
  receiptKept: ['回执记载当时未复制', 'Receipt records no copy', '記録上はコピーなし'],
  waiting: [
    '原请求仍在等待返回。',
    'The original request is still awaiting a response.',
    '元の要求はまだ応答を待っています。',
  ],
  closePending: ['已核对原案，继续处理', 'I checked the original case; continue', '元の案件を確認して続行'],
  closedPending: [
    '已结束本次待核，结果未作判断；旧请求仍可能稍后写入原案。请先重新扫描并进入原案，按文件名与内容版本核对来源，勿直接重收；需要继续时重新选择并预览。',
    'Review ended without deciding the result; the earlier request may still write to the original case. First rescan and open that case, compare the file name and content version with the source, and do not receive it again without checking. Choose and preview again only if you need to continue.',
    '結果を判断せず確認を終了しました。前の要求が後から元の案件に書き込む可能性があります。先に再スキャンして元の案件を開き、ファイル名と内容の版を出所と照合し、確認せずに再受領しないでください。続ける場合は再選択して確認してください。',
  ],
  closePreview: ['结束核对', 'End check', '確認を終了'],
  unavailable: [
    '工作区守卫不可用，不能收件。',
    'Workspace protection is unavailable; receipt is disabled.',
    'ワークスペース保護を利用できないため、受領できません。',
  ],
} as const
type Word = keyof typeof words
function tr(key: Word) {
  const l = locale()
  return words[key][l === 'en-US' ? 1 : l === 'ja-JP' ? 2 : 0]
}

export default function Intake({ matters, active }: { matters: Matter[]; active: boolean }) {
  const scope = useWorkspaceScope()
  const [id, setId] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [storageState, setStorageState] = useState({ key: '', ok: false })
  const [history, setHistory] = useState<{ rows: HistoryEntry[]; truncated: boolean }>()
  const [knownRejection, setKnownRejection] = useState<{ marker: Pending; reason: string }>()
  const [, redrawPending] = useState(0)
  const busyRef = useRef<object | null>(null)
  const generation = useRef(0)
  const live = useRef({ active, id, scope, matters })
  live.current = { active, id, scope, matters }
  const selected = matters.find((m) => m.id === id)
  const key = scope && id ? JSON.stringify([scope.key, id]) : ''
  const pending = key ? uncertain.get(key) : undefined
  const rejection = knownRejection?.marker === pending ? knownRejection : undefined
  let pendingChoices: Pending[] = []
  try {
    if (key) pendingChoices = readAllPending(key)
  } catch {
    // The existing storage error state prevents operations if the list is unreadable.
  }
  const valid =
    !!scope &&
    active &&
    !!selected &&
    selected.writable &&
    selected.status === 'active' &&
    storageState.key === key &&
    storageState.ok
  const currentPreview =
    preview &&
    valid &&
    preview.scope === scope?.identity &&
    preview.id === id &&
    preview.revision === selected?.revision
      ? preview
      : undefined
  useEffect(() => {
    generation.current++
    setPreview(undefined)
    setMessage('')
    setHistory(undefined)
  }, [scope?.identity, id, selected?.revision, active])
  useEffect(() => {
    if (!key) {
      setStorageState({ key: '', ok: false })
      return
    }
    try {
      const saved = readPending(key)
      if (saved && !uncertain.has(key)) uncertain.set(key, saved)
      if (!saved && uncertain.has(key)) throw Error('intake state missing')
      setStorageState({ key, ok: true })
      notifyPending()
    } catch {
      setStorageState({ key, ok: false })
    }
  }, [key])
  useEffect(() => {
    const listener = () => redrawPending((v) => v + 1)
    pendingListeners.add(listener)
    return () => {
      pendingListeners.delete(listener)
    }
  }, [])
  useEffect(
    () => () => {
      generation.current++
    },
    [],
  )
  function invalidate() {
    generation.current++
    setPreview(undefined)
    setMessage('')
  }
  function beginBusy() {
    const token = {}
    busyRef.current = token
    setBusy(true)
    return token
  }
  function endBusy(token: object) {
    if (busyRef.current === token) {
      busyRef.current = null
      setBusy(false)
    }
  }
  function current(n: number, s: NonNullable<typeof scope>, m: Matter) {
    const now = live.current
    const item = now.matters.find((x) => x.id === m.id)
    return (
      n === generation.current &&
      now.active &&
      now.scope?.identity === s.identity &&
      s.isCurrent() &&
      now.id === m.id &&
      item?.revision === m.revision &&
      item.writable &&
      item.status === 'active'
    )
  }
  async function selectFile() {
    if (!scope || !selected || !valid || (pending && !pending.reviewed) || busyRef.current) return
    invalidate()
    const n = generation.current
    const s = scope
    const m = selected
    const busyToken = beginBusy()
    const isCurrent = () => current(n, s, m)
    try {
      const path = await open({ multiple: false, title: tr('file') })
      if (!isCurrent() || typeof path !== 'string') return
      const result = await s.executeTracked<{
        items: Source[]
        rejected: { name: string; reason: string }[]
      }>('file.intake', { sources: [path] }, () => {}, isCurrent)
      if (!isCurrent()) return
      if (result.rejected.length || result.items.length !== 1 || result.items[0].source !== path) {
        setMessage(tr('failed'))
        return
      }
      const item = result.items[0]
      const root = await listDirectory(s, m.id, '', isCurrent)
      if (!root || !isCurrent()) return
      const folder = root.find((x) => x.name === '00 收件')
      let status: Preview['status'] = 'new'
      if (folder) {
        if (!folder.isDir) {
          setMessage(tr('unknown'))
          return
        }
        const list = await listDirectory(s, m.id, folder.path, isCurrent)
        if (!list || !isCurrent()) return
        const matches = list.filter(
          (x) => x.name.normalize('NFC').toLowerCase() === item.name.normalize('NFC').toLowerCase(),
        )
        if (matches.length > 1 || matches.some((x) => x.isDir || x.name !== item.name)) {
          setMessage(tr('unknown'))
          return
        }
        if (matches.length) {
          const found = await s.executeTracked<{ version?: string }>(
            'file.read',
            { id: m.id, path: matches[0].path },
            () => {},
            isCurrent,
          )
          if (!isCurrent()) return
          if (!found.version) {
            setMessage(tr('unknown'))
            return
          }
          status = found.version === item.version ? 'same' : 'conflict'
        }
      }
      setPreview({
        item,
        id: m.id,
        revision: m.revision,
        name: m.name,
        scope: s.identity,
        generation: n,
        status,
      })
    } catch {
      if (isCurrent()) setMessage(tr('unknown'))
    } finally {
      endBusy(busyToken)
    }
  }
  async function confirm() {
    const livePending =
      scope && selected ? uncertain.get(JSON.stringify([scope.key, selected.id])) : undefined
    if (
      !scope ||
      !selected ||
      !currentPreview ||
      currentPreview.status !== 'new' ||
      currentPreview.generation !== generation.current ||
      !current(generation.current, scope, selected) ||
      (livePending && !livePending.reviewed) ||
      (pending && !pending.reviewed) ||
      busyRef.current
    )
      return
    const s = scope
    const m = selected
    const p = currentPreview
    const n = generation.current
    const isCurrent = () => current(n, s, m)
    const operationKey = JSON.stringify([s.key, m.id])
    const marker: Pending = {
      name: m.name,
      source: p.item.source,
      settled: false,
      requestId: 'intake-' + crypto.randomUUID(),
      workspace: s.key,
      id: m.id,
      revision: m.revision,
      item: p.item,
    }
    const busyToken = beginBusy()
    let sent = false
    let persisted = false
    let blockedPrior = false
    let blockedDuplicate = false
    let blockedRejected = false
    let checkingHistory = false
    try {
      // Do not issue any file write unless the exact user-confirmed snapshot survives reread.
      const previous = readAllPending(operationKey)
      if (previous.some((entry) => !entry.reviewed || mayOverlap(entry.item, p.item))) {
        blockedPrior = true
        throw Error('pending intake exists')
      }
      writePending(operationKey, marker)
      persisted = true
      uncertain.set(operationKey, marker)
      notifyPending()
      const support = await s.executeTracked<{ intakeProtocol?: number; state?: string }>(
        'receipt.get',
        { requestId: marker.requestId, intakeMatterId: m.id },
        () => {},
        isCurrent,
      )
      if (support.intakeProtocol !== 1 || support.state !== 'unknown')
        throw Error('receipt support unavailable')
      checkingHistory = true
      const prior = await s.executeTracked<{
        intakeProtocol?: number
        state?: string
        blocked?: boolean
        reason?: string | null
      }>(
        'receipt.get',
        { requestId: 'intake-check', intakeMatterId: m.id, intakeCandidate: p.item },
        () => {},
        isCurrent,
      )
      if (
        prior.intakeProtocol !== 1 ||
        prior.state !== 'check' ||
        typeof prior.blocked !== 'boolean' ||
        (prior.blocked && !['pending', 'rejected', 'duplicate'].includes(prior.reason ?? '')) ||
        (!prior.blocked && prior.reason != null)
      )
        throw Error('receipt history unavailable')
      if (prior.blocked) {
        blockedPrior = prior.reason === 'pending'
        blockedDuplicate = prior.reason === 'duplicate'
        blockedRejected = prior.reason === 'rejected'
        throw Error('prior intake requires review')
      }
      checkingHistory = false
      const result = await s.executeTracked<Result>(
        'file.import',
        {
          id: m.id,
          revision: m.revision,
          sources: [p.item.source],
          expected: [p.item],
          requestId: marker.requestId,
        },
        () => {
          sent = true
          uncertain.set(operationKey, marker)
          notifyPending()
          endBusy(busyToken)
        },
        isCurrent,
      )
      if (!validResult(result, p.item)) throw Error('intake result cannot be verified')
      if (uncertain.get(operationKey) === marker) {
        finishPending(operationKey, marker)
      }
      if (!isCurrent()) return
      invalidate()
      if (result.rejected.length || result.saved.length !== 1)
        setMessage(
          tr('rejected') + ' ' + result.rejected.map((item) => `${item.name} · ${item.reason}`).join('；'),
        )
      else setMessage(result.saved[0].created ? tr('received') : tr('kept'))
    } catch (e) {
      if (!persisted && !blockedPrior) setStorageState({ key: operationKey, ok: false })
      if ((!sent || notIssued(e)) && uncertain.get(operationKey) === marker) {
        try {
          finishPending(operationKey, marker)
        } catch {
          /* keep pending */
        }
      }
      if (isCurrent()) {
        invalidate()
        setMessage(
          blockedPrior
            ? tr('priorPending')
            : blockedRejected
              ? tr('priorRejected')
              : blockedDuplicate
                ? tr('priorDuplicate')
                : checkingHistory
                  ? tr('historyUnavailable')
                  : !sent || notIssued(e)
                    ? tr('unavailable')
                    : tr('uncertain'),
        )
      }
    } finally {
      marker.settled = true
      if (uncertain.get(operationKey) === marker) notifyPending()
      endBusy(busyToken)
    }
  }
  async function checkReceipt() {
    if (!scope || !selected || !valid || !scope.isCurrent() || busyRef.current || !pending) return
    const s = scope,
      m = selected,
      marker = pending,
      operationKey = key,
      n = generation.current
    const isCurrent = () => current(n, s, m) && uncertain.get(operationKey) === marker
    const busyToken = beginBusy()
    try {
      const reply = await s.executeTracked<Receipt>(
        'receipt.get',
        { requestId: marker.requestId, intakeMatterId: m.id },
        () => {},
        isCurrent,
      )
      if (!isCurrent()) return
      setKnownRejection(undefined)
      if (reply.intakeProtocol !== 1 || reply.state === 'unknown') {
        setMessage(tr('receiptPending'))
        return
      }
      const expectedWorkspace = JSON.parse(s.key)[0]
      if (!matchesReceipt(reply, marker, expectedWorkspace) || !reply.result) {
        setMessage(tr('receiptPending'))
        return
      }
      const r = reply.result
      if (r.rejected.length) {
        setKnownRejection({ marker, reason: r.rejected[0].reason })
        setMessage('')
        return
      }
      setMessage(
        tr('receiptDone') +
          ' ' +
          r.saved.map((x) => x.path + ' · ' + tr(x.created ? 'receiptCreated' : 'receiptKept')).join('；'),
      )
    } catch {
      if (isCurrent()) {
        setKnownRejection(undefined)
        setMessage(tr('receiptPending'))
      }
    } finally {
      endBusy(busyToken)
    }
  }
  async function checkHistory() {
    if (!scope || !selected || !valid || !scope.isCurrent() || busyRef.current) return
    const s = scope,
      m = selected,
      n = generation.current
    const isCurrent = () => current(n, s, m)
    const busyToken = beginBusy()
    try {
      const reply = await s.executeTracked<{
        intakeProtocol?: number
        state?: string
        records?: HistoryEntry[]
        truncated?: boolean
      }>('receipt.get', { requestId: 'intake-list', intakeMatterId: m.id }, () => {}, isCurrent)
      if (!isCurrent()) return
      const workspace = JSON.parse(s.key)[0]
      if (
        reply.intakeProtocol !== 1 ||
        reply.state !== 'list' ||
        !Array.isArray(reply.records) ||
        typeof reply.truncated !== 'boolean' ||
        reply.records.some(
          (r) =>
            !r ||
            typeof r.requestId !== 'string' ||
            r.intent?.workspace !== workspace ||
            r.intent?.id !== m.id ||
            !Array.isArray(r.intent?.sources) ||
            r.intent.sources.length !== 1 ||
            !Array.isArray(r.intent?.expected) ||
            r.intent.expected.length !== 1 ||
            r.intent.expected[0].source !== r.intent.sources[0] ||
            (r.state === 'completed'
              ? !r.result || !validResult(r.result, r.intent.expected[0])
              : r.state !== 'pending' || r.result !== null),
        )
      )
        throw Error('invalid intake history')
      setHistory({ rows: reply.records, truncated: reply.truncated })
    } catch {
      if (isCurrent()) {
        setHistory(undefined)
        setMessage(tr('unknown'))
      }
    } finally {
      endBusy(busyToken)
    }
  }
  async function endPending() {
    if (!scope || !selected || !valid || !scope.isCurrent() || busyRef.current || !pending) return
    const s = scope
    const m = selected
    const marker = pending
    const operationKey = key
    const n = generation.current
    const isCurrent = () => current(n, s, m) && uncertain.get(operationKey) === marker
    const busyToken = beginBusy()
    try {
      const fresh = await s.executeTracked<Matter>('matter.get', { id: m.id }, () => {}, isCurrent)
      if (!isCurrent()) return
      if (
        fresh.id !== m.id ||
        fresh.revision !== m.revision ||
        !fresh.writable ||
        fresh.status !== 'active'
      ) {
        setMessage(tr('unknown'))
        return
      }
      const receipt = await s.executeTracked<Receipt>(
        'receipt.get',
        { requestId: marker.requestId, intakeMatterId: m.id },
        () => {},
        isCurrent,
      )
      if (!isCurrent()) return
      const workspace = JSON.parse(s.key)[0]
      const result = matchesReceipt(receipt, marker, workspace) ? receipt.result : undefined
      const knownComplete = result?.saved.length === 1
      if (knownComplete) finishPending(operationKey, marker)
      else {
        const reviewed = { ...marker, reviewed: true }
        updatePending(operationKey, reviewed)
        if (uncertain.get(operationKey) === marker) {
          const next = readPending(operationKey) ?? reviewed
          uncertain.set(operationKey, next)
          if (result?.rejected.length && matchesReceipt(receipt, next, workspace)) {
            setKnownRejection({ marker: next, reason: result.rejected[0].reason })
          }
        }
        notifyPending()
      }
      invalidate()
      setMessage(knownComplete ? tr('closedPending') : '')
    } catch {
      if (isCurrent()) setMessage(tr('unknown'))
    } finally {
      endBusy(busyToken)
    }
  }
  return (
    <section aria-label={tr('title')} style={{ padding: '0 24px 12px' }}>
      <h2>{tr('title')}</h2>
      <p>{tr('scope')}</p>
      {!scope && <p role="alert">{tr('unavailable')}</p>}
      {key && storageState.key === key && !storageState.ok && <p role="alert">{tr('storageProblem')}</p>}
      <label>
        {tr('choose')}{' '}
        <select
          value={id}
          disabled={busy}
          onChange={(e) => {
            invalidate()
            setId(e.currentTarget.value)
          }}
        >
          <option value="">{tr('choose')}</option>
          {matters.map((m) => (
            <option key={m.id} value={m.id} disabled={!m.writable || m.status !== 'active'}>
              {m.name} · {m.client} · {m.id}
            </option>
          ))}
        </select>
      </label>{' '}
      <button
        className="sa-btn"
        disabled={!valid || (!!pending && !pending.reviewed) || busy}
        onClick={() => void selectFile()}
      >
        {busy ? tr('busy') : tr('file')}
      </button>
      <button className="sa-btn" disabled={!valid || busy} onClick={() => void checkHistory()}>
        {tr('history')}
      </button>
      {history && (
        <div>
          {!history.rows.length && <p>{tr('historyEmpty')}</p>}
          {history.truncated && <p>{tr('historyTruncated')}</p>}
          {history.rows.map((r) => (
            <p key={r.requestId}>
              {r.intent.expected[0].source} · {r.intent.expected[0].version} · {r.requestId} ·{' '}
              {tr(
                r.state === 'completed'
                  ? r.result?.rejected.length
                    ? 'historyRejected'
                    : 'historyCompleted'
                  : 'historyPending',
              )}{' '}
              {r.result?.saved
                .map((x) => x.path + ' · ' + tr(x.created ? 'receiptCreated' : 'receiptKept'))
                .join('；')}{' '}
              {r.result?.rejected.map((x) => x.name + ' · ' + x.reason).join('；')}
            </p>
          ))}
        </div>
      )}
      {pending && (
        <div role="alert">
          {pendingChoices.length > 1 && (
            <div>
              <p>{tr('selectPending')}</p>
              {pendingChoices.map((choice) => (
                <button
                  key={choice.requestId}
                  className="sa-btn"
                  disabled={!valid || busy || choice.requestId === pending.requestId}
                  onClick={() => {
                    if (uncertain.get(key)?.requestId !== choice.requestId) {
                      uncertain.set(key, choice)
                      invalidate()
                      notifyPending()
                    }
                  }}
                >
                  {choice.source} · {choice.item.version} · {choice.requestId}
                </button>
              ))}
            </div>
          )}
          <p>
            {tr(rejection ? 'receiptRejected' : 'uncertain')} {pending.name} · {pending.source}
          </p>
          {rejection ? (
            <p>{rejection.reason}</p>
          ) : (
            <>
              <p>{tr('pendingGuidance')}</p>
              {pending.reviewed && <p>{tr('reviewedUnknown')}</p>}
            </>
          )}
          <button
            className="sa-btn"
            disabled={!valid || !scope?.isCurrent() || busy}
            onClick={() => void checkReceipt()}
          >
            {tr('checkReceipt')}
          </button>{' '}
          {!rejection && !pending.settled && <p>{tr('waiting')}</p>}
          <button
            className="sa-btn"
            disabled={!valid || !scope?.isCurrent() || busy}
            onClick={() => void endPending()}
          >
            {tr('closePending')}
          </button>
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {currentPreview && (
        <div>
          <p>
            {tr('target')}: {currentPreview.name} · {currentPreview.id}
          </p>
          <p>
            {tr('source')}: {currentPreview.item.source}
          </p>
          <p>{tr(currentPreview.status === 'new' ? 'fresh' : currentPreview.status)}</p>
          {currentPreview.status === 'new' && (
            <button
              className="sa-btn primary"
              disabled={busy || (!!pending && !pending.reviewed)}
              onClick={() => void confirm()}
            >
              {tr('confirm')}
            </button>
          )}{' '}
          <button className="sa-btn" disabled={busy} onClick={invalidate}>
            {tr(currentPreview.status === 'same' ? 'closePreview' : 'cancel')}
          </button>
        </div>
      )}
    </section>
  )
}
