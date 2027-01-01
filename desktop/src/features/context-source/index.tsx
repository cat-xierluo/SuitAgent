import { useEffect, useRef, useState } from 'react'
import { t } from '../../i18n'
import { Copy, FileText, X } from '../../icons'
import { ContextPreviewError, contextExcerpt, readContextFile, type ContextPreview } from './preview'
import './context-source.css'

const errors = {
  type: '仅支持 UTF-8 的 TXT 或 Markdown 文本文件；不解析邮件容器、附件、音频或其他格式。',
  size: '请选择非空且不超过 512 KiB 的文本文件。',
  encoding: '文件不是有效的 UTF-8 文本，请先在原应用另存为 UTF-8。',
  content: '文件内容为空或包含不支持的控制字符。',
  read: '未能完整读取此文本文件，请重新选择。',
} as const

/** Temporary, read-only local source review. Mount only for the active page/workspace. */
export default function ContextSource() {
  const [preview, setPreview] = useState<ContextPreview>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selection, setSelection] = useState({ from: 0, to: 0 })
  const selectionRef = useRef(selection)
  const [copyState, setCopyState] = useState<'copied' | 'failed'>()
  const [copying, setCopying] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const text = useRef<HTMLTextAreaElement>(null)
  const generation = useRef(0)
  const copyGeneration = useRef(0)
  const copyBusy = useRef(false)
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      generation.current++
      copyGeneration.current++
    }
  }, [])
  function reset() {
    generation.current++
    copyGeneration.current++
    setPreview(undefined)
    selectionRef.current = { from: 0, to: 0 }
    setSelection(selectionRef.current)
    setError('')
    setLoading(false)
    setCopyState(undefined)
    if (input.current) input.current.value = ''
  }
  async function choose(file?: File) {
    if (!file) return
    reset()
    const id = generation.current
    setLoading(true)
    try {
      const result = await readContextFile(file)
      if (id === generation.current) setPreview(result)
    } catch (e) {
      if (id === generation.current) setError(e instanceof ContextPreviewError ? errors[e.code] : errors.read)
    } finally {
      if (id === generation.current) setLoading(false)
    }
  }
  function select(from: number, to: number) {
    if (selectionRef.current.from === from && selectionRef.current.to === to) return
    selectionRef.current = { from, to }
    copyGeneration.current++
    setSelection(selectionRef.current)
    setCopyState(undefined)
  }
  useEffect(() => {
    const el = text.current
    if (!el) return
    // Native textarea select events also cover read-only selection paths in WebViews.
    const sync = () => {
      if (text.current === el) select(el.selectionStart, el.selectionEnd)
    }
    el.addEventListener('select', sync)
    return () => el.removeEventListener('select', sync)
  }, [preview])
  const count = selection.to - selection.from
  const excerpt = preview && contextExcerpt(preview.text, selection.from, selection.to)
  async function copy() {
    const el = text.current
    if (!preview || !el || el.value !== preview.text || copyBusy.current) return
    const chosen = contextExcerpt(preview.text, el.selectionStart, el.selectionEnd)
    if (!chosen) return
    // Clipboard access is an explicit user action. Never copy on file read, selection or navigation.
    const id = ++copyGeneration.current
    copyBusy.current = true
    setCopyState(undefined)
    setCopying(true)
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(chosen)
      if (id === copyGeneration.current) setCopyState('copied')
    } catch {
      if (id === copyGeneration.current) setCopyState('failed')
    } finally {
      copyBusy.current = false
      if (alive.current) setCopying(false)
    }
  }
  return (
    <section className="ctx-source" aria-label={t('本机上下文材料')}>
      <header>
        <div>
          <h1>{t('本机上下文材料')}</h1>
          <p>{t('先核对已导出的转写、听记、邮件正文或笔记文本，再自行决定用于哪项工作。')}</p>
        </div>
      </header>
      <div className="ctx-source-card">
        <p className="ctx-source-scope">
          {t(
            '仅在本页读取手动选择的文件，不接入外部账户，不关联案件，不保存、不自动发送或交办。离开本页或切换工作区即清除预览。',
          )}
        </p>
        <div className="ctx-source-controls">
          <label className="ctx-source-pick">
            <span>
              <FileText size={15} /> {t('选择导出的文本')}
            </span>
            <input
              ref={input}
              aria-label={t('选择导出的文本')}
              type="file"
              accept=".txt,.md,.markdown,text/plain,text/markdown"
              onChange={(event) => void choose(event.currentTarget.files?.[0])}
            />
          </label>
          <button type="button" className="sa-btn" disabled={!preview && !loading && !error} onClick={reset}>
            <X size={15} /> {t('清除本页预览')}
          </button>
        </div>
        <p>
          {t(
            '支持 UTF-8 TXT / Markdown，单份最多 512 KiB。Markdown 仅按纯文本显示，换行统一为 LF；原件不变。',
          )}
        </p>
        {loading && <p role="status">{t('正在读取本机文本…')}</p>}
        {error && (
          <p role="alert" className="ctx-source-error">
            {t(error)}
          </p>
        )}
        {preview && (
          <>
            <div className="ctx-source-name">
              <strong>{preview.name}</strong>
              <span>{t('{n} 字节', { n: preview.size })}</span>
            </div>
            <label htmlFor="ctx-source-text">{t('只读文本预览（请选中文段）')}</label>
            <textarea
              id="ctx-source-text"
              ref={text}
              readOnly
              spellCheck={false}
              value={preview.text}
              aria-label={t('只读文本预览（请选中文段）')}
              onSelect={(e) => {
                select(e.currentTarget.selectionStart, e.currentTarget.selectionEnd)
              }}
            />
            <div className="ctx-source-selection">
              <span aria-live="polite">{t('已选择 {n} / 2000 个 UTF-16 单位', { n: count })}</span>
              <button
                type="button"
                className="sa-btn"
                onClick={() => {
                  text.current?.focus()
                  text.current?.setSelectionRange(0, preview.text.length)
                  select(0, preview.text.length)
                }}
              >
                {t('选择全文')}
              </button>
              <button
                type="button"
                className="sa-btn primary"
                disabled={!excerpt || copying}
                onClick={() => void copy()}
              >
                <Copy size={15} /> {t('复制选中的文本')}
              </button>
            </div>
            {count > 2000 && (
              <p role="alert">{t('选中文段超过 2000 个 UTF-16 单位，请缩小选择范围。不会自动截断。')}</p>
            )}
            <p>
              {t(
                '本应用仅在点击复制时主动写入系统剪贴板；其他应用可能读取或同步剪贴板。请自行在需要的草稿中粘贴并核对，不会自动填入 Agent。',
              )}
            </p>
            {copyState === 'copied' && (
              <p role="status">{t('已复制所选原文，请自行粘贴。当前草稿未修改。')}</p>
            )}
            {copyState === 'failed' && (
              <p role="alert" className="ctx-source-error">
                {t('无法访问剪贴板，请手动选择正文复制。')}
              </p>
            )}
          </>
        )}
      </div>
    </section>
  )
}
