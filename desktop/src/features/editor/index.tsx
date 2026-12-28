import { useEffect, useRef, useState } from 'react'
import {
  DocxEditor,
  LocaleProvider,
  useChromeTranslate,
  type Editor as EngineEditor,
} from '@docx-editor.dev/react'
import zhCN from '@docx-editor.dev/i18n/zh-CN'
import en from '@docx-editor.dev/i18n/en'
import ja from '@docx-editor.dev/i18n/ja'
import { t, locale } from '../../i18n'
import '@docx-editor.dev/core/styles/editor.css'
import { Document, Packer, Paragraph } from 'docx'
import { unzipSync, strFromU8 } from 'fflate'
import {
  FilePlus2,
  FolderOpen,
  GitCompareArrows,
  History,
  RefreshCw,
  Save,
  ShieldCheck,
  MessageSquareText,
  BookOpen,
} from '../../icons'
import type { EditorProps, Matter } from '../../types'
import { Modal } from '../../shared'
import './editor.css'

type FileInfo = { path: string; sha256: string; size: number }
type ReadResult = FileInfo & { base64: string; fileId: string }
type StatResult = FileInfo & { fileId: string }
type Version = FileInfo & { final: boolean; internal?: boolean }
type Inspection = {
  path: string
  sha256: string
  fileId: string
  status: 'ready' | 'cleanup' | 'internal'
  risks: string[]
  warnings?: string[]
  scope: string
}
const riskLabels: Record<string, string> = {
  comments: '内部批注',
  revisions: '修订或删除内容',
  hidden: '正文或其他文档部件中的隐藏设置',
  hidden_style: '样式定义含隐藏设置，是否应用及继承关系需在 Word / WPS 中核查',
  docvars: '文档设置中的文档变量可能含内部信息',
  external: '外部链接或引用',
  complex: '复杂结构、对象或其他内容',
  unverified: '部分结构或格式无法安全检查',
}
type Draft = {
  draftId: string
  revision: number
  path: string
  savedAt: string
  baseSha256: string
  baseFileId: string
}
type DraftFile = Draft & { base64: string; externalChanged: boolean }
type Recovery = { id: string; rev: number; closed: boolean; timer?: number; writing?: Promise<void> }
function newRecovery(draft?: Draft): Recovery {
  return { id: draft?.draftId ?? crypto.randomUUID(), rev: draft?.revision ?? 0, closed: false }
}
type Session = {
  locate?: string
  recovery: Recovery
  matter: Matter
  path: string
  sha256: string
  fileId: string
  bytes: Uint8Array
  key: number
}
type Difference = { path: string; left: string[]; right: string[] }
const NO_FONTS: readonly [] = []
const decode = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
function encode(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
function displayEditorError(value: string) {
  const prefix = '空白文书已创建于 '
  const suffix = '；加载期间当前文书有新修改，未切换。'
  if (value.startsWith(prefix) && value.endsWith(suffix))
    return t('空白文书已创建于 {path}；加载期间当前文书有新修改，未切换。', {
      path: value.slice(prefix.length, -suffix.length),
    })
  return t(value)
}
function paragraphs(bytes: Uint8Array): string[] {
  const zip = unzipSync(bytes, {
    filter: (file) => {
      if (file.name !== 'word/document.xml') return false
      if (file.originalSize > 16 * 1024 * 1024) throw new Error('正文过大，无法进行文本对照')
      return true
    },
  })
  if (!zip['word/document.xml']) throw new Error('文书缺少正文')
  const xml = new DOMParser().parseFromString(strFromU8(zip['word/document.xml']), 'application/xml')
  if (xml.querySelector('parsererror')) throw new Error('正文无法解析')
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  return Array.from(xml.getElementsByTagNameNS(ns, 'p')).map((p) =>
    Array.from(p.getElementsByTagNameNS(ns, 't'))
      .filter((t) => !t.closest('del, w\\:del'))
      .map((t) => t.textContent ?? '')
      .join(''),
  )
}
function Toolbar({ save }: { save: () => void }) {
  const chromeT = useChromeTranslate()
  return (
    <DocxEditor.Toolbar t={chromeT} onSave={save}>
      <DocxEditor.Toolbar.Comments hidden />
      <DocxEditor.Toolbar.EditingMode hidden />
    </DocxEditor.Toolbar>
  )
}

export default function Editor(
  props: EditorProps & { onAgentCorrection?: (file: import('../../types').FileRef) => void },
) {
  const { execute, onDirty, onPath, onReview, onRead, notify } = props
  const [session, setSession] = useState<Session | null>(null)
  const sessionRef = useRef<Session | null>(null)
  const [files, setFiles] = useState<{ path: string }[]>([])
  const [versions, setVersions] = useState<Version[] | null>(null)
  const [difference, setDifference] = useState<Difference | null>(null)
  const [inspection, setInspection] = useState<Inspection | null>(null)
  const [dirty, setDirtyState] = useState(false)
  const dirtyRef = useRef(false)
  const revision = useRef(0)
  const engine = useRef<EngineEditor | null>(null)
  const ready = useRef(false)
  const host = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [located, setLocated] = useState<number>()
  // During first layout WebKit can collapse a selection made by selectMatch.
  // Only an untouched navigation target may be reselected. A caret move,
  // another document or any edit permanently releases that target.
  const untouched = useRef<Session | null>(null)
  function releaseTarget() {
    if (!untouched.current) return
    untouched.current = null
    setLocated(undefined)
  }
  function selectTarget(instance: EngineEditor, target: Session) {
    if (!target.locate || target !== sessionRef.current || dirtyRef.current) return ''
    try {
      const hits = instance.findMatches(target.locate, { matchCase: true })
      if (hits.length !== 1) return ''
      instance.scrollToBlock(hits[0].blockId)
      instance.selectMatch(hits[0])
      const actual = instance.query({ type: 'selectedText' })
      return actual === target.locate ? actual : ''
    } catch {
      return ''
    }
  }
  const [external, setExternal] = useState(false)
  const [confirmAction, setConfirmAction] = useState<'discard' | 'copy'>()
  const [copyRequired, setCopyRequired] = useState(false)
  const [newPath, setNewPath] = useState('')
  const [listOpen, setListOpen] = useState(false)
  const request = useRef(0)
  const nextKey = useRef(0)
  const lastInput = useRef('')

  const [drafts, setDrafts] = useState<Draft[]>([])
  const [localNote, setLocalNote] = useState('')
  const [draftFailure, setDraftFailure] = useState('')
  const [removal, setRemoval] = useState<Draft>()
  async function listDrafts(m: Matter) {
    if (!m.writable) return
    try {
      const result = await execute<{ drafts: Draft[] }>('draft.list', { id: m.id })
      setDrafts(result.drafts)
    } catch {
      setDraftFailure('本机恢复库暂时无法读取。请先核对本地存储。')
    }
  }

  // Keep exactly one recovery writer per editing session. Sustained typing
  // does not postpone the first checkpoint indefinitely.
  function checkpoint(s: Session | null) {
    if (!s || !dirtyRef.current || s.recovery.closed || s.recovery.timer !== undefined) return
    const slot = s.recovery
    setLocalNote('正在暂存')
    slot.timer = window.setTimeout(() => {
      slot.timer = undefined
      if (slot.closed || sessionRef.current?.recovery !== slot || !dirtyRef.current) return
      if (slot.writing) {
        checkpoint(s)
        return
      }
      const started = revision.current
      const instance = engine.current
      if (!instance || !ready.current) {
        setDraftFailure('暂存尚未就绪，请先保存。')
        return
      }
      slot.writing = (async () => {
        try {
          const data = new Uint8Array(await instance.save())
          if (slot.closed || sessionRef.current?.recovery !== slot) return
          const row = await execute<Draft>('draft.put', {
            id: s.matter.id,
            path: s.path,
            draftId: slot.id,
            revision: slot.rev,
            baseSha256: s.sha256,
            baseFileId: s.fileId,
            base64: encode(data),
          })
          slot.rev = row.revision
          if (slot.closed || sessionRef.current?.recovery !== slot) return
          setDraftFailure('')
          if (revision.current === started) setLocalNote('已暂存到本机')
          else checkpoint(s)
        } catch (e) {
          if (!slot.closed) {
            setLocalNote('')
            setDraftFailure('本机暂存失败，请及时保存或另存。' + errorText(e))
          }
        }
      })().finally(() => {
        slot.writing = undefined
      })
    }, 1250)
  }
  async function retire(s: Session) {
    const slot = s.recovery
    slot.closed = true
    window.clearTimeout(slot.timer)
    await slot.writing
    if (!slot.rev) return
    try {
      await execute('draft.drop', { id: s.matter.id, draftId: slot.id, revision: slot.rev })
      setDrafts((rows) => rows.filter((v) => v.draftId !== slot.id))
    } catch {
      setDraftFailure('先前的本机恢复副本未清理，请在文书列表中核对。')
      await listDrafts(s.matter)
    }
  }
  async function removeRecovery(draft: Draft) {
    setRemoval(undefined)
    try {
      await execute('draft.drop', { id: props.matter.id, draftId: draft.draftId, revision: draft.revision })
    } catch (e) {
      fail(e)
    }
    await listDrafts(props.matter)
  }
  async function recover(draft: Draft) {
    if (!props.matter.writable || busy || !permitChange()) return
    const seq = ++request.current
    const started = revision.current
    setBusy(true)
    setError('')
    try {
      const data = await execute<DraftFile>('draft.read', {
        id: props.matter.id,
        draftId: draft.draftId,
        revision: draft.revision,
      })
      if (seq !== request.current || revision.current !== started) return
      ready.current = false
      engine.current = null
      setCurrent({
        matter: props.matter,
        path: data.path,
        sha256: data.baseSha256,
        fileId: data.baseFileId,
        recovery: newRecovery(data),
        bytes: decode(data.base64),
        key: ++nextKey.current,
      })
      revision.current++
      setDirty(true)
      setLocalNote('已恢复本机暂存')
      setExternal(data.externalChanged)
      setVersions(null)
      setDifference(null)
      setCopyRequired(false)
      setListOpen(false)
      onPath(data.path)
    } catch (e) {
      fail(e)
    } finally {
      if (seq === request.current) setBusy(false)
    }
  }

  function setDirty(value: boolean) {
    if (value) {
      releaseTarget()
      setInspection(null)
    }
    dirtyRef.current = value
    setDirtyState(value)
    onDirty(value)
  }
  function setCurrent(value: Session | null) {
    releaseTarget()
    setInspection(null)
    sessionRef.current = value
    setSession(value)
  }
  function fail(e: unknown) {
    setError(errorText(e))
  }
  function permitChange() {
    if (dirtyRef.current) setError('请先保存当前稿件或放弃修改，再打开另一份文书。')
    return !dirtyRef.current
  }
  async function list(matter: Matter) {
    void listDrafts(matter)
    try {
      const result = await execute<{ files: { path: string }[] }>('doc.list', { id: matter.id })
      setFiles(result.files)
    } catch (e) {
      fail(e)
    }
  }
  async function open(matter: Matter, path: string, force = false, anchor?: EditorProps['initial']) {
    if (!force && !permitChange()) return
    const started = revision.current
    const seq = ++request.current
    setBusy(true)
    setError('')
    try {
      const data = await execute<ReadResult>('doc.read', { id: matter.id, path })
      if (seq !== request.current) return
      if (revision.current !== started) {
        setError('加载期间文书又有修改，已保留当前内容；请保存后再切换。')
        return
      }
      if (anchor?.version && 'sha256:' + data.sha256 !== anchor.version) {
        setError('工作稿已换版，未使用原任务的选段。请核对当前稿件或从助理任务核定已保存的改稿。')
        if (sessionRef.current?.path === path) setExternal(true)
        return
      }
      ready.current = false
      engine.current = null
      const prior = sessionRef.current
      setDraftFailure('')
      setLocalNote('')
      setCurrent({
        matter,
        locate: anchor?.version ? anchor.quote : undefined,
        recovery: newRecovery(),
        path: data.path,
        sha256: data.sha256,
        fileId: data.fileId,
        bytes: decode(data.base64),
        key: ++nextKey.current,
      })
      setDirty(false)
      setExternal(false)
      setCopyRequired(false)
      setVersions(null)
      setDifference(null)
      setListOpen(false)
      onPath(data.path)
      if (prior) await retire(prior)
    } catch (e) {
      if (seq === request.current) fail(e)
    } finally {
      if (seq === request.current) setBusy(false)
    }
  }
  useEffect(() => {
    const input = JSON.stringify([
      props.matter.id,
      props.initial?.path,
      props.initial?.version,
      props.initial?.quote,
    ])
    if (lastInput.current === input) return
    lastInput.current = input
    const current = sessionRef.current
    if (
      !props.initial?.quote &&
      current &&
      current.matter.id === props.matter.id &&
      current.path === props.initial?.path
    )
      return
    if (current && !permitChange()) {
      setError('仍保留原文书的未保存修改。请先保存，再切换案件或文书。')
      return
    }
    void list(props.matter)
    if (props.initial?.path) void open(props.matter, props.initial.path, true, props.initial)
    else {
      request.current++
      setCurrent(null)
      setDirty(false)
      setVersions(null)
      setDifference(null)
      setExternal(false)
      onPath('')
    }
    // The host controls the requested matter and initial path; callbacks need not trigger reopening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.matter.id, props.initial?.path, props.initial?.version, props.initial?.quote])
  useEffect(() => {
    const before = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', before)
    return () => window.removeEventListener('beforeunload', before)
  }, [])
  useEffect(() => {
    if (!session) return
    let cancelled = false
    const check = async () => {
      try {
        const value = await execute<StatResult>('doc.stat', { id: session.matter.id, path: session.path })
        if (!cancelled) setExternal(value.sha256 !== session.sha256 || value.fileId !== session.fileId)
      } catch {
        if (!cancelled) setExternal(true)
      }
    }
    const timer = window.setInterval(() => void check(), 5000)
    const focus = () => void check()
    window.addEventListener('focus', focus)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', focus)
    }
  }, [session?.matter.id, session?.path, session?.sha256, session?.fileId, execute])

  async function create() {
    if (!permitChange()) return
    const matter = sessionRef.current?.matter ?? props.matter
    let path = newPath.trim()
    if (!path) {
      setError('请输入案件内的文书相对路径')
      return
    }
    if (!/\.docx$/i.test(path)) path += '.docx'
    const started = revision.current
    setBusy(true)
    setError('')
    try {
      const blob = await Packer.toBlob(new Document({ sections: [{ children: [new Paragraph('')] }] }))
      const data = await execute<FileInfo>('doc.create', {
        id: matter.id,
        path,
        base64: encode(new Uint8Array(await blob.arrayBuffer())),
      })
      setNewPath('')
      await list(matter)
      if (revision.current !== started) {
        setError(`空白文书已创建于 ${data.path}；加载期间当前文书有新修改，未切换。`)
        return
      }
      await open(matter, data.path, true)
      notify(t('已创建空白文书'), 'success')
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }
  async function inspect() {
    const current = sessionRef.current
    if (!current || dirtyRef.current || busy || current.matter.id !== props.matter.id) return
    const started = revision.current
    setBusy(true)
    setError('')
    setInspection(null)
    try {
      const result = await execute<Inspection>('doc.inspect', {
        id: current.matter.id,
        path: current.path,
        expectedSha256: current.sha256,
        expectedFileId: current.fileId,
      })
      if (sessionRef.current?.key !== current.key || revision.current !== started || dirtyRef.current) return
      setInspection(result)
    } catch (e) {
      if (errorText(e).includes('CONFLICT')) setExternal(true)
      fail(e)
    } finally {
      setBusy(false)
    }
  }
  async function save(final = false, saveCopy = false) {
    const current = sessionRef.current
    const instance = engine.current
    if (
      !current ||
      (!instance && !final) ||
      !(current.matter.id === props.matter.id ? props.matter.writable : current.matter.writable) ||
      busy
    )
      return
    const started = revision.current
    setBusy(true)
    setError('')
    try {
      if (!final && !saveCopy && !dirtyRef.current) return
      if (final) {
        if (
          !inspection ||
          dirtyRef.current ||
          current.matter.id !== props.matter.id ||
          inspection.path !== current.path ||
          inspection.sha256 !== current.sha256 ||
          inspection.fileId !== current.fileId
        ) {
          throw new Error('请先检查当前已保存版本。')
        }
        const result = await execute<{ kind: 'final' | 'internal' }>('doc.snapshot', {
          id: current.matter.id,
          path: current.path,
          expectedSha256: current.sha256,
          expectedFileId: current.fileId,
          mode: inspection.status === 'ready' ? 'final' : 'internal',
        })
        if (sessionRef.current?.key !== current.key) return
        setVersions(null)
        setInspection(null)
        await list(current.matter)
        notify(t(result.kind === 'final' ? '已保留定稿快照，未发送' : '已保留内部快照，未发送'), 'success')
        return
      }
      if (!instance) throw new Error('编辑器尚未准备好，请稍后重试。')
      const bytes = new Uint8Array(await instance.save())
      const result = await execute<
        FileInfo & { fileId?: string; externalChanged: boolean; kind: 'saved' | 'copy' | 'final' }
      >('doc.save', {
        id: current.matter.id,
        path: current.path,
        expectedSha256: current.sha256,
        expectedFileId: current.fileId,
        base64: encode(bytes),
        final,
        saveCopy,
      })
      if (sessionRef.current?.key !== current.key) return
      if (!result.fileId) throw new Error('无法确认保存后的文件身份，当前编辑内容仍保留。')
      const next = {
        ...current,
        locate: undefined,
        recovery: newRecovery(),
        path: result.path,
        sha256: result.sha256,
        fileId: result.fileId,
      }
      setCurrent(next)
      if (current.matter.id === props.matter.id) onPath(result.path)
      setExternal(false)
      setCopyRequired(false)
      setVersions(null)
      setLocalNote('')
      setDraftFailure('')
      if (revision.current === started) setDirty(false)
      else checkpoint(next)
      await retire(current)
      await list(current.matter)
      notify(t(result.kind === 'copy' ? '已另存副本' : '已保存原路径，变更前版本已保留'), 'success')
    } catch (e) {
      const message = errorText(e)
      if (message.includes('CONFLICT')) setExternal(true)
      if (message.includes('UNSUPPORTED') || message.includes('PROTECTED')) setCopyRequired(true)
      setError(message)
    } finally {
      setBusy(false)
    }
  }
  async function showVersions() {
    const current = sessionRef.current
    if (!current) return
    if (versions) {
      setVersions(null)
      setDifference(null)
      return
    }
    try {
      const data = await execute<{ versions: Version[] }>('doc.versions', {
        id: current.matter.id,
        path: current.path,
      })
      setVersions(data.versions)
    } catch (e) {
      fail(e)
    }
  }
  async function compare(version: Version) {
    const current = sessionRef.current
    if (!current || !engine.current) return
    setBusy(true)
    setError('')
    try {
      const [old, now] = await Promise.all([
        execute<ReadResult>('doc.read', { id: current.matter.id, path: version.path }),
        engine.current.save(),
      ])
      setDifference({
        path: version.path,
        left: paragraphs(decode(old.base64)),
        right: paragraphs(new Uint8Array(now)),
      })
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }
  async function review(correction = false) {
    const current = sessionRef.current
    if (!current || dirtyRef.current || current.matter.id !== props.matter.id) return
    const selection = window.getSelection()
    // The paginated editor renders glyphs; its model may own the selection
    // even when WebKit exposes no DOM text selection.
    let quote =
      engine.current?.query({ type: 'selectedText' }).trim() ||
      (selection && host.current?.contains(selection.anchorNode) && host.current.contains(selection.focusNode)
        ? selection.toString().trim()
        : '')
    if (correction && !quote && engine.current && !external && untouched.current === current) {
      quote = selectTarget(engine.current, current).trim()
      if (!quote) releaseTarget()
    }
    if (quote.length > 4000) {
      setError('选区过长，请缩小到一段后再交办。')
      return
    }
    const started = revision.current
    setBusy(true)
    setError('')
    try {
      const actual = await execute<StatResult>('doc.stat', { id: current.matter.id, path: current.path })
      if (sessionRef.current?.key !== current.key || revision.current !== started || dirtyRef.current) {
        setError('文书已发生变化，请先保存再送交复核。')
        return
      }
      if (actual.sha256 !== current.sha256 || actual.fileId !== current.fileId) {
        setExternal(true)
        setError('文件已在外部变化，请先重载或另存后再复核。')
        return
      }
      if (correction && !quote) {
        setError('请先选择工作稿中的一段文字。')
        return
      }
      const ref = { path: current.path, version: 'sha256:' + current.sha256, ...(quote ? { quote } : {}) }
      if (correction) props.onAgentCorrection?.(ref)
      else onReview(ref)
    } catch (e) {
      setExternal(true)
      fail(e)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    const saveKeys = (e: KeyboardEvent) => {
      if (
        !(e.ctrlKey || e.metaKey) ||
        e.key.toLowerCase() !== 's' ||
        !host.current?.getClientRects().length ||
        document.querySelector('dialog[open],.sa-cal-overlay')
      )
        return
      e.preventDefault()
      e.stopPropagation()
      if (!busy && dirtyRef.current) void save()
    }
    document.addEventListener('keydown', saveKeys, true)
    return () => document.removeEventListener('keydown', saveKeys, true)
  })
  const matter = session?.matter.id === props.matter.id ? props.matter : (session?.matter ?? props.matter)
  const caseMismatch = !!session && session.matter.id !== props.matter.id
  return (
    <section className="sa-editor" aria-label={t('案内文书编辑器')}>
      {removal && (
        <Modal title={t('移除本机恢复副本')} close={() => setRemoval(undefined)}>
          <div className="sa-modal-body">
            <p>{t('移除后将无法恢复这份未保存的修改。案卷原件保持不变。')}</p>
            <p className="sa-path">{removal.path}</p>
          </div>
          <footer className="sa-actions">
            <button data-focus onClick={() => setRemoval(undefined)}>
              {t('取消')}
            </button>
            <button onClick={() => void removeRecovery(removal)}>{t('确认移除')}</button>
          </footer>
        </Modal>
      )}
      {confirmAction && session && (
        <Modal
          title={confirmAction === 'copy' ? t('另存编辑副本') : t('放弃未保存的修改')}
          close={() => setConfirmAction(undefined)}
        >
          <div className="sa-modal-body">
            <p>
              {confirmAction === 'copy'
                ? t('原件将保留。副本可能丢失批注、修订或复杂排版。')
                : t('将重新读取案卷中现有的工作稿。尚未保存的文字会丢失。')}
            </p>
            <p className="sa-path">{session.path}</p>
          </div>
          <footer className="sa-actions">
            <button data-focus onClick={() => setConfirmAction(undefined)}>
              {t('取消')}
            </button>
            <button
              onClick={() => {
                setConfirmAction(undefined)
                if (confirmAction === 'copy') void save(false, true)
                else void open(matter, session.path, true)
              }}
            >
              {confirmAction === 'copy' ? t('仍然另存') : t('确认放弃')}
            </button>
          </footer>
        </Modal>
      )}
      <div className="sa-editor-bar">
        <div className="sa-editor-title">
          <strong>{t('案内文书')}</strong>
          <span>{matter.name}</span>
        </div>
        <div className="sa-editor-actions">
          <button
            onClick={() => {
              setListOpen(!listOpen)
              void list(matter)
            }}
            disabled={busy}
          >
            <FolderOpen size={15} />
            {t('文书')}
          </button>
          <button onClick={() => void save()} disabled={!session || !dirty || busy || !matter.writable}>
            <Save size={15} />
            {t('保存')}
          </button>
          <button onClick={() => void inspect()} disabled={!session || dirty || busy || caseMismatch}>
            <ShieldCheck size={15} />
            {t('定稿前检查')}
          </button>
          <button onClick={() => void showVersions()} disabled={!session || busy}>
            <History size={15} />
            {t('历史')}
          </button>
          <button
            title={t('发送已保存版本及选中文本至复核面板；不会生成 Word 修订')}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void review()}
            disabled={!session || dirty || busy || caseMismatch}
          >
            <MessageSquareText size={15} />
            {t('送交复核')}
          </button>
          {props.onAgentCorrection && (
            <button
              title={t('把已保存稿件中的一处选段和 PDF 原页交给研究助理')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void review(true)}
              disabled={!session || dirty || busy || caseMismatch}
            >
              <MessageSquareText size={15} />
              {t('交助理核对选段')}
            </button>
          )}
          <button
            disabled={caseMismatch}
            onClick={() =>
              onRead(session ? { path: session.path, version: 'sha256:' + session.sha256 } : undefined)
            }
          >
            <BookOpen size={15} />
            {t('阅读')}
          </button>
        </div>
      </div>
      <div className="sa-editor-meta">
        <span className="sa-editor-path" title={session?.path}>
          {session?.path ?? t('请选择或新建 DOCX 文书')}
        </span>
        {dirty && (
          <button disabled={busy} onClick={() => setConfirmAction('discard')}>
            {t('放弃修改')}
          </button>
        )}
        <span>
          {session?.locate && located === session.key && !dirty && !external && (
            <small className="sa-editor-located">{t('已定位任务选段 · ')}</small>
          )}
          {dirty && localNote && <small>{t(localNote)} · </small>}
          {dirty ? t('未保存') : session ? t('已保存') : ''}
          {!matter.writable ? t(' · 只读') : ''}
        </span>
      </div>
      {inspection && session && !dirty && !caseMismatch && (
        <div className="sa-editor-panel" role="status">
          <div className="sa-editor-panel-head">
            <strong>
              {inspection.status === 'ready'
                ? t('可定稿：未发现阻止留版的已检查风险')
                : inspection.status === 'cleanup'
                  ? t('待清理')
                  : t('只作内部留版')}
            </strong>
            <button onClick={() => setInspection(null)}>{t('关闭')}</button>
          </div>
          <p>
            {t('检查版本：{path} · {version}。{scope}', {
              path: inspection.path,
              version: inspection.sha256.slice(0, 12),
              scope:
                inspection.scope ===
                '仅检查支持的 DOCX 包结构；不证明内容、排版或收件对象正确，也不代表已发送。'
                  ? t('仅检查支持的 DOCX 包结构；不证明内容、排版或收件对象正确，也不代表已发送。')
                  : inspection.scope,
            })}
          </p>
          {inspection.risks.length > 0 && (
            <p>
              {t('发现：{risks}。请在 Word / WPS 原稿中处理后保存，重载并重新检查。', {
                risks: inspection.risks
                  .map((risk) => t(riskLabels[risk] ?? '其他待核内容'))
                  .join(locale() === 'en-US' ? ', ' : '、'),
              })}
            </p>
          )}
          {inspection.warnings?.includes('metadata') && (
            <p>
              {t('文档属性中含作者、公司或最后修改者等信息，请在 Word / WPS 的文档属性中核查是否适合交付。')}
            </p>
          )}
          <p>{t('留版是当前已保存文件的同字节快照，不会清除内容或发送。')}</p>
          <button onClick={() => void inspect()} disabled={busy}>
            {t('重新检查')}
          </button>{' '}
          <button onClick={() => void save(true)} disabled={busy || !matter.writable || external}>
            {inspection.status === 'ready' ? t('保留定稿快照') : t('仅保留内部快照')}
          </button>
        </div>
      )}
      {draftFailure && (
        <div className="sa-editor-message sa-editor-error" role="alert">
          {draftFailure.startsWith('本机暂存失败，请及时保存或另存。')
            ? t('本机暂存失败，请及时保存或另存。{error}', {
                error: draftFailure.slice('本机暂存失败，请及时保存或另存。'.length),
              })
            : t(draftFailure)}
        </div>
      )}
      {matter.writable && drafts.some((d) => d.draftId !== session?.recovery.id) && (
        <div className="sa-editor-salvage">
          {drafts
            .filter((d) => d.draftId !== session?.recovery.id)
            .map((d) => (
              <div className="sa-editor-message sa-editor-warning" key={d.draftId}>
                <span title={d.path}>
                  {t('本机恢复副本 · {path} · {date}', {
                    path: d.path,
                    date: new Date(d.savedAt).toLocaleString(locale()),
                  })}
                </span>
                <button onClick={() => void recover(d)} disabled={busy || dirty}>
                  {t('恢复编辑')}
                </button>
                <button onClick={() => setRemoval(d)} disabled={busy}>
                  {t('移除')}
                </button>
              </div>
            ))}
        </div>
      )}
      {caseMismatch && (
        <div className="sa-editor-message sa-editor-warning">
          <span>{t('主窗口已切换案件；这里仍保留上一个案件的文书。请先保存，再切换。')}</span>
          <button
            disabled={busy}
            onClick={() => {
              if (!permitChange()) return
              void list(props.matter)
              if (props.initial?.path) void open(props.matter, props.initial.path, true)
              else {
                request.current++
                setCurrent(null)
                setDirty(false)
                setVersions(null)
                setDifference(null)
                setExternal(false)
                onPath('')
              }
            }}
          >
            {t('切换到当前案件')}
          </button>
        </div>
      )}
      {error && (
        <div role="alert" className="sa-editor-message sa-editor-error">
          {displayEditorError(error)}
        </div>
      )}
      {copyRequired && session && (
        <div role="status" className="sa-editor-message sa-editor-warning">
          <span>
            {t(
              '为避免丢失原文内容，不能覆盖。可另存编辑副本，或使用 Finder 中的 Word / WPS 接手原稿；副本可能不保留原有修订或批注。',
            )}
          </span>
          <button disabled={busy || !matter.writable} onClick={() => setConfirmAction('copy')}>
            {t('确认另存副本')}
          </button>
        </div>
      )}
      {external && session && (
        <div role="status" className="sa-editor-message sa-editor-warning">
          <span>{t('文件已在外部变化或无法读取。当前编辑内容仍保留。')}</span>
          <button
            disabled={busy}
            onClick={() => (dirty ? setConfirmAction('discard') : void open(matter, session.path))}
          >
            <RefreshCw size={14} />
            {t('重载外部版本')}
          </button>
          <button
            disabled={busy}
            onClick={() => void compare({ path: session.path, sha256: '', size: 0, final: false })}
          >
            <GitCompareArrows size={14} />
            {t('对照外部稿')}
          </button>
          <button disabled={busy || !matter.writable} onClick={() => setConfirmAction('copy')}>
            {t('另存当前内容')}
          </button>
        </div>
      )}
      {listOpen && (
        <div className="sa-editor-panel">
          <div className="sa-editor-panel-head">
            <strong>{t('案件文书')}</strong>
            <button onClick={() => setListOpen(false)}>{t('关闭')}</button>
          </div>
          {matter.writable && (
            <div className="sa-editor-create">
              <input
                aria-label={t('新建文书相对路径')}
                value={newPath}
                onChange={(e) => setNewPath(e.target.value)}
                placeholder={t('新文书.docx 或已有目录/新文书.docx')}
              />
              <button onClick={() => void create()} disabled={busy}>
                <FilePlus2 size={15} />
                {t('新建空白文书')}
              </button>
            </div>
          )}
          <div className="sa-editor-filelist">
            {files.length ? (
              files.map((f) => (
                <button key={f.path} title={f.path} disabled={busy} onClick={() => void open(matter, f.path)}>
                  {f.path}
                </button>
              ))
            ) : (
              <p>{t('暂无 DOCX 文书。可新建空白文书。')}</p>
            )}
          </div>
        </div>
      )}
      {versions && (
        <div className="sa-editor-panel">
          <div className="sa-editor-panel-head">
            <strong>{t('历史版本')}</strong>
            <button
              onClick={() => {
                setVersions(null)
                setDifference(null)
              }}
            >
              {t('关闭')}
            </button>
          </div>
          <p>
            {t(
              '保存更新工作稿原路径，同时保留变更前版本；定稿仅留存在本案，不会发送。外部程序仍可修改或删除历史文件，请另做备份。',
            )}
          </p>
          <div className="sa-editor-versionlist">
            {versions.map((v) => (
              <div key={v.path}>
                <span title={v.path}>
                  {v.final ? t('定稿 · ') : v.internal ? t('内部留版 · ') : ''}
                  {v.path}
                </span>
                <button disabled={busy} onClick={() => void compare(v)}>
                  <GitCompareArrows size={14} />
                  {t('对照')}
                </button>
                <button disabled={busy} onClick={() => void open(matter, v.path)}>
                  {t('打开')}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
      {difference && (
        <div className="sa-editor-diff">
          <div className="sa-editor-panel-head">
            <strong>{t('文本对照')}</strong>
            <button onClick={() => setDifference(null)}>{t('关闭')}</button>
          </div>
          <p>
            {t(
              '左：{path}　右：当前编辑内容。按段落位置对照；不代表 Word 修订，格式、图片和表格结构差异未显示。',
              { path: difference.path },
            )}
          </p>
          <div className="sa-editor-diff-head">
            <span>{difference.path === session?.path ? t('外部版本') : t('历史版本')}</span>
            <span>{t('当前内容')}</span>
          </div>
          <div className="sa-editor-diff-body">
            {Array.from({ length: Math.max(difference.left.length, difference.right.length) }, (_, i) => (
              <div
                className={difference.left[i] !== difference.right[i] ? 'sa-editor-diff-changed' : ''}
                key={i}
              >
                <span>{difference.left[i] ?? '—'}</span>
                <span>{difference.right[i] ?? '—'}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      <div
        className="sa-editor-workspace"
        ref={host}
        onPointerDownCapture={releaseTarget}
        onKeyDownCapture={releaseTarget}
        onBeforeInputCapture={releaseTarget}
      >
        {session ? (
          <LocaleProvider i18n={locale() === 'en-US' ? en : locale() === 'ja-JP' ? ja : zhCN}>
            <DocxEditor.Root
              key={session.key}
              document={session.bytes}
              fonts={NO_FONTS}
              locale={locale()}
              mode={matter.writable ? 'edit' : 'view'}
              zoomMode="auto"
              onReady={(instance) => {
                engine.current = instance
                ready.current = !instance.snapshot().openFailure
                if (!ready.current) setError('文书无法打开，原文件未更改。')
                if (ready.current && session.locate) {
                  if (selectTarget(instance, session)) {
                    untouched.current = session
                    setLocated(session.key)
                  } else {
                    setError('未能唯一定位交办选段，请回任务核对版本和原文。')
                  }
                }
              }}
              onChange={(change) => {
                if (ready.current && !change.source) {
                  revision.current++
                  setDirty(true)
                  checkpoint(sessionRef.current)
                }
              }}
            >
              <div className="sa-editor-engine">
                <Toolbar save={() => void save()} />
                <DocxEditor.Viewport className="sa-editor-viewport">
                  <DocxEditor.Content />
                </DocxEditor.Viewport>
              </div>
            </DocxEditor.Root>
          </LocaleProvider>
        ) : (
          <div className="sa-editor-empty">
            <strong>{t('打开案内文书')}</strong>
            <p>{t('选择已有 DOCX，或从空白文书开始。')}</p>
            {files.length > 0 && (
              <div className="sa-editor-recent">
                {files
                  .filter((f) => !f.path.includes('__SuitAgent_'))
                  .slice(0, 4)
                  .map((f) => (
                    <button
                      key={f.path}
                      title={f.path}
                      disabled={busy}
                      onClick={() => void open(matter, f.path)}
                    >
                      <BookOpen size={16} />
                      <span>
                        {f.path.split('/').at(-1)}
                        <small>{f.path.split('/').slice(0, -1).join(' / ') || t('案卷目录')}</small>
                      </span>
                    </button>
                  ))}
              </div>
            )}
            <button
              onClick={() => {
                setListOpen(true)
                void list(matter)
              }}
            >
              <FolderOpen size={15} />
              {t('选择或新建')}
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
