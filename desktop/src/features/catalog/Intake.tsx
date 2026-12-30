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
type Result = { saved: { path: string; created: boolean }[]; rejected: { name: string; reason: string }[] }
// An uncertain reply remains attached to its original workspace and case for this app session.
type Pending = { name: string; source: string; settled: boolean }
const uncertain = new Map<string, Pending>()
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
    '退出应用后此提示不会保留。文件可能已收到或仍会写入；请在本页重新扫描并进入原案，按文件名打开文件，与来源核对内容版本。未查到不代表旧请求未执行，请勿直接重新收取。',
    'This notice will not be retained after quitting the app. The file may already have been received or may still be written. Rescan here, open the original case and compare the file name and content version with the source. Not finding it does not prove the earlier request was not executed; do not receive it again without checking.',
    'アプリを終了すると、この通知は残りません。ファイルは既に受領済み、または後から書き込まれる可能性があります。この画面で再スキャンして元の案件を開き、ファイル名と内容の版を出所と照合してください。見つからなくても前の要求が未実行とは限りません。確認せずに再受領しないでください。',
  ],
  waiting: [
    '原请求仍在等待返回。',
    'The original request is still awaiting a response.',
    '元の要求はまだ応答を待っています。',
  ],
  closePending: [
    '已核对原案，结束本次待核',
    'I checked the original case; end this review',
    '元の案件を確認し、今回の保留を終了',
  ],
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
  const [, redrawPending] = useState(0)
  const busyRef = useRef<object | null>(null)
  const generation = useRef(0)
  const live = useRef({ active, id, scope, matters })
  live.current = { active, id, scope, matters }
  const selected = matters.find((m) => m.id === id)
  const key = scope && id ? JSON.stringify([scope.key, id]) : ''
  const pending = key ? uncertain.get(key) : undefined
  const valid = !!scope && active && !!selected && selected.writable && selected.status === 'active'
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
  }, [scope?.identity, id, selected?.revision, active])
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
    if (!scope || !selected || !valid || pending || busyRef.current) return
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
    if (
      !scope ||
      !selected ||
      !currentPreview ||
      currentPreview.status !== 'new' ||
      currentPreview.generation !== generation.current ||
      !current(generation.current, scope, selected) ||
      uncertain.has(JSON.stringify([scope.key, selected.id])) ||
      pending ||
      busyRef.current
    )
      return
    const s = scope
    const m = selected
    const p = currentPreview
    const n = generation.current
    const isCurrent = () => current(n, s, m)
    const operationKey = JSON.stringify([s.key, m.id])
    const marker: Pending = { name: m.name, source: p.item.source, settled: false }
    const busyToken = beginBusy()
    try {
      const result = await s.executeTracked<Result>(
        'file.import',
        { id: m.id, revision: m.revision, sources: [p.item.source], expected: [p.item] },
        () => {
          uncertain.set(operationKey, marker)
          notifyPending()
          endBusy(busyToken)
        },
        isCurrent,
      )
      if (uncertain.get(operationKey) === marker) {
        uncertain.delete(operationKey)
        notifyPending()
      }
      if (!isCurrent()) return
      invalidate()
      if (result.rejected.length || result.saved.length !== 1)
        setMessage(
          tr('rejected') + ' ' + result.rejected.map((item) => `${item.name} · ${item.reason}`).join('；'),
        )
      else setMessage(result.saved[0].created ? tr('received') : tr('kept'))
    } catch (e) {
      if (notIssued(e) && uncertain.get(operationKey) === marker) {
        uncertain.delete(operationKey)
        notifyPending()
      }
      if (isCurrent()) {
        invalidate()
        setMessage(notIssued(e) ? tr('unavailable') : tr('uncertain'))
      }
    } finally {
      marker.settled = true
      if (uncertain.get(operationKey) === marker) notifyPending()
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
      uncertain.delete(operationKey)
      invalidate()
      setMessage(tr('closedPending'))
      notifyPending()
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
      <button className="sa-btn" disabled={!valid || !!pending || busy} onClick={() => void selectFile()}>
        {busy ? tr('busy') : tr('file')}
      </button>
      {pending && (
        <div role="alert">
          <p>
            {tr('uncertain')} {pending.name} · {pending.source}
          </p>
          <p>{tr('pendingGuidance')}</p>
          {!pending.settled && <p>{tr('waiting')}</p>}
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
            <button className="sa-btn primary" disabled={busy || !!pending} onClick={() => void confirm()}>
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
