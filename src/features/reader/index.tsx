import { t } from '../../i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Clipboard, ZoomIn, ZoomOut } from '../../icons'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import type { FileRef, ReaderProps } from '../../types'
import Library from './library'
import './reader.css'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

type ReadFile = {
  path: string
  name: string
  extension: string
  size: number
  version: string
  kind: 'pdf' | 'image' | 'text' | 'docx' | 'unsupported'
  text: string | null
  base64: string | null
}
const err = (e: unknown) => (e instanceof Error ? e.message : String(e))
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

function PdfPage({
  file,
  page,
  scale,
  width,
  onPages,
  onError,
  onText,
  contentRef,
}: {
  file: ReadFile
  width: number
  page: number
  scale: number
  onPages: (n: number) => void
  onError: (s: string) => void
  onText: (hasText: boolean) => void
  contentRef: React.RefObject<HTMLDivElement | null>
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let cancelled = false
    let rendering: ReturnType<Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>['getPage']> | undefined
    let task: { cancel: () => void; promise: Promise<unknown> } | undefined
    let textLayer: { cancel: () => void; render: () => Promise<void> } | undefined
    if (!file.base64) return
    const loading = pdfjs.getDocument({ data: bytes(file.base64), useSystemFonts: true })
    void (async () => {
      try {
        const document = await loading.promise
        if (cancelled) return
        onPages(document.numPages)
        const n = Math.min(Math.max(1, page), document.numPages)
        rendering = document.getPage(n)
        const pdfPage = await rendering
        if (cancelled || !canvas.current || !layer.current) return
        const base = pdfPage.getViewport({ scale: 1 })
        const effective = scale * Math.min(1, Math.max(0.2, width / base.width))
        const viewport = pdfPage.getViewport({ scale: effective })
        const outputScale = window.devicePixelRatio || 1
        const element = canvas.current
        element.width = Math.floor(viewport.width * outputScale)
        element.height = Math.floor(viewport.height * outputScale)
        element.style.width = `${viewport.width}px`
        element.style.height = `${viewport.height}px`
        const ctx = element.getContext('2d')
        if (!ctx) throw new Error(t('无法显示 PDF 页面'))
        layer.current.replaceChildren()
        layer.current.style.width = `${viewport.width}px`
        layer.current.style.height = `${viewport.height}px`
        layer.current.style.setProperty('--scale-factor', String(effective))
        task = pdfPage.render({
          canvas: element,
          canvasContext: ctx,
          viewport,
          transform: outputScale === 1 ? undefined : [outputScale, 0, 0, outputScale, 0, 0],
        })
        await task.promise
        if (cancelled || !layer.current) return
        const textContent = await pdfPage.getTextContent()
        if (cancelled || !layer.current) return
        onText(textContent.items.some((item) => 'str' in item && !!item.str.trim()))
        textLayer = new pdfjs.TextLayer({
          textContentSource: textContent,
          container: layer.current,
          viewport,
        })
        await textLayer.render()
      } catch (e) {
        if (!cancelled) onError(t('PDF 预览失败：{error}', { error: err(e) }))
      }
    })()
    return () => {
      cancelled = true
      task?.cancel()
      textLayer?.cancel()
      void loading.destroy()
    }
  }, [file, page, scale, width, onPages, onError, onText])
  return (
    <div className="sr-pdf-page" ref={contentRef}>
      <canvas ref={canvas} />
      <div ref={layer} className="sr-text-layer" />
    </div>
  )
}

export default function Reader({
  matter,
  initial,
  execute,
  onEdit,
  onReview,
  notify,
  collapsed,
  onFiles,
  drafts,
  onLabels,
  refreshLabels,
  labelsPending,
  setLabelsPending,
  onAgent,
  lockedDoc,
  onPosition,
  strictVersion,
}: ReaderProps & { onAgent?: (ref: FileRef) => void; lockedDoc?: string }) {
  const [file, setFile] = useState<ReadFile | null>(null)
  const [requested, setRequested] = useState<string>()
  const [page, setPage] = useState(1)
  const [pages, setPages] = useState(0)
  const [pdfHasText, setPdfHasText] = useState<boolean | null>(null)
  const [scale, setScale] = useState(1)
  const [quote, setQuote] = useState('')
  const [changed, setChanged] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const [width, fit] = useState(612)
  useEffect(() => {
    if (!preview.current) return
    const watcher = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w > 120) fit(Math.floor(w) - 2)
    })
    watcher.observe(preview.current)
    return () => watcher.disconnect()
  }, [!!requested, collapsed])
  const [anchor, setAnchor] = useState<string>()
  const match = file?.text && anchor ? file.text.indexOf(anchor) : -1
  const unique = match >= 0 && !!anchor && file?.text?.lastIndexOf(anchor) === match
  useEffect(() => {
    preview.current?.scrollTo({ top: 0, left: 0 })
    if (unique) contentRef.current?.querySelector('mark')?.scrollIntoView({ block: 'center' })
  }, [file, page, unique])
  const positionCallback = useRef(onPosition)
  positionCallback.current = onPosition
  const openSequence = useRef(0)
  const onPages = useCallback((n: number) => setPages(n), [])
  const onPdfError = useCallback((s: string) => setError(s), [])
  const onPdfText = useCallback((hasText: boolean) => setPdfHasText(hasText), [])
  const open = useCallback(
    async (ref: FileRef) => {
      const seq = ++openSequence.current
      positionCallback.current?.(undefined)
      setRequested(ref.path)
      setAnchor(undefined)
      setError('')
      setBusy(true)
      setFile(null)
      setPages(0)
      setPdfHasText(null)
      setQuote('')
      setChanged(false)
      try {
        const result = await execute<ReadFile>('file.read', { id: matter.id, path: ref.path })
        if (seq !== openSequence.current) return
        const different = !!ref.version && ref.version !== result.version
        if (different && strictVersion && ref.path === initial?.path && ref.version === initial?.version) {
          setError(t('原件版本已变化，请从材料列表重新选择并核对。'))
          return
        }
        setFile(result)
        setPage(Math.max(1, ref.page || 1))
        setChanged(different)
        setQuote(different ? '' : ref.quote || '')
        if (!different && ref.version) setAnchor(ref.highlight || ref.quote)
      } catch (e) {
        if (seq === openSequence.current) setError(t('打开文件失败：{error}', { error: err(e) }))
      } finally {
        if (seq === openSequence.current) setBusy(false)
      }
    },
    [execute, matter.id, strictVersion, initial],
  )
  useEffect(() => {
    setFile(null)
    setRequested(undefined)
    setError('')
    ++openSequence.current
  }, [matter.id])
  const initialKey = JSON.stringify(initial ?? null)
  useEffect(() => {
    if (!initialKey || initialKey === 'null') return
    const ref = JSON.parse(initialKey) as FileRef
    void open(ref)
  }, [initialKey, matter.id, open])
  useEffect(() => {
    if (pages && page > pages) {
      setPage(pages)
      setQuote('')
      setError(t('所引页码超出当前文件页数，已显示最后一页，请重新核对。'))
    }
  }, [pages, page])
  useEffect(() => {
    if (file && !changed)
      positionCallback.current?.({
        path: file.path,
        version: file.version,
        page: file.kind === 'pdf' ? page : undefined,
      })
  }, [file, page, changed])
  const selectText = () => {
    const selection = window.getSelection()
    if (
      !selection ||
      selection.isCollapsed ||
      !contentRef.current ||
      !selection.anchorNode ||
      !selection.focusNode
    )
      return
    if (contentRef.current.contains(selection.anchorNode) && contentRef.current.contains(selection.focusNode))
      setQuote(selection.toString().trim().slice(0, 4000))
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(quote)
      notify(t('摘录已复制'), 'success')
    } catch {
      notify(t('复制失败，请检查系统剪贴板权限'), 'error')
    }
  }
  return (
    <section className="sr-reader" aria-label={t('卷宗阅读')}>
      <Library
        matter={matter}
        execute={execute}
        notify={notify}
        onFiles={onFiles}
        drafts={drafts}
        onLabels={onLabels}
        refreshLabels={refreshLabels}
        labelsPending={labelsPending}
        setLabelsPending={setLabelsPending}
        open={open}
        current={requested}
        opened={
          file
            ? {
                path: file.path,
                version: file.version,
                page: file.kind === 'pdf' ? page : undefined,
                quote: quote || undefined,
              }
            : undefined
        }
        collapsed={collapsed}
        lockedDoc={lockedDoc}
      >
        <main className="sr-main">
          <div className="sr-toolbar">
            <div className="sr-title" title={file?.path}>
              {file?.name || requested?.split('/').pop() || t('选择材料')}
              {file && <small>{file.path}</small>}
            </div>
            {file?.kind === 'docx' && onEdit && (
              <button onClick={() => onEdit(file.path)}>{t('打开编辑')}</button>
            )}
          </div>
          {error && (
            <div className="sr-error" role="alert">
              {error}
            </div>
          )}
          {changed && (
            <div className="sr-warning" role="status">
              {t('原件版本已变化，原摘录可能不再适用。请重新核对并选择当前版本的内容。')}
            </div>
          )}
          {file?.kind === 'docx' && file.text && (
            <div className="sr-note">{t('正文预览 · 版式、批注和修订请在 Word 或 WPS 核对')}</div>
          )}
          {file?.text && anchor && !unique && (
            <div className="sr-warning">
              {match < 0 ? t('正文内未找到完整片段，请核对原件。') : t('片段多次出现，请核对上下文。')}
            </div>
          )}
          {file?.kind === 'pdf' && pdfHasText === false && (
            <div className="sr-warning">{t('此页没有可选文字层，可能是扫描件；暂不支持 OCR 摘录。')}</div>
          )}
          {file?.kind === 'pdf' && (
            <div className="sr-controls">
              <button
                aria-label={t('上一页')}
                disabled={page <= 1}
                onClick={() => {
                  setPage(page - 1)
                  setQuote('')
                }}
              >
                <ChevronLeft size={16} />
              </button>
              <span>{t('第 {page} / {pages} 页', { page, pages: pages || '…' })}</span>
              <button
                aria-label={t('下一页')}
                disabled={!pages || page >= pages}
                onClick={() => {
                  setPage(page + 1)
                  setQuote('')
                }}
              >
                <ChevronRight size={16} />
              </button>
              <span className="sr-spacer" />
              <button
                aria-label={t('缩小')}
                disabled={scale <= 0.5}
                onClick={() => setScale(Math.max(0.5, scale - 0.1))}
              >
                <ZoomOut size={16} />
              </button>
              <button onClick={() => setScale(1)} title={t('适合宽度')}>
                {scale === 1 ? t('适宽') : Math.round(scale * 100) + '%'}
              </button>
              <button
                aria-label={t('放大')}
                disabled={scale >= 2}
                onClick={() => setScale(Math.min(2, scale + 0.1))}
              >
                <ZoomIn size={16} />
              </button>
            </div>
          )}
          <div className="sr-preview" ref={preview} onMouseUp={selectText} onKeyUp={selectText}>
            {busy && !file && <p className="sr-empty">{t('正在读取…')}</p>}
            {!busy && !file && !error && <p className="sr-empty">{t('从左侧选择文件，查看原件和摘录。')}</p>}
            {file?.kind === 'pdf' && (
              <PdfPage
                file={file}
                page={page}
                scale={scale}
                width={width}
                onPages={onPages}
                onError={onPdfError}
                onText={onPdfText}
                contentRef={contentRef}
              />
            )}
            {(file?.kind === 'text' || (file?.kind === 'docx' && file.text)) && (
              <div className="sr-text" ref={contentRef}>
                {unique && file.text && anchor ? (
                  <>
                    {file.text.slice(0, match)}
                    <mark>{anchor}</mark>
                    {file.text.slice(match + anchor.length)}
                  </>
                ) : (
                  file.text
                )}
              </div>
            )}
            {file?.kind === 'image' && file.base64 && (
              <img
                className="sr-image"
                alt={file.name}
                src={`data:image/${file.extension === 'jpg' ? 'jpeg' : file.extension};base64,${file.base64}`}
              />
            )}
            {file?.kind === 'docx' && !file.text && (
              <p className="sr-empty">
                {onEdit
                  ? t('可在案内打开 Word 工作稿。')
                  : t('请从案卷目录打开 Word 文档，可在此处检索正文。')}
              </p>
            )}
            {file?.kind === 'unsupported' && <p className="sr-empty">{t('暂不支持预览此格式。')}</p>}
          </div>
          {file && (
            <div className="sr-excerpt" hidden={collapsed}>
              <div>
                <strong>{t('摘录')}</strong>
                <span>{quote ? t('已选择原文') : t('在原文中选择文字，或直接关联文件')}</span>
              </div>
              {quote && <p>{quote}</p>}
              <div className="sr-actions">
                {onAgent && (
                  <button
                    disabled={!matter.writable || !!error || (file.kind === 'pdf' && !pages)}
                    onClick={() =>
                      onAgent({
                        path: file.path,
                        version: file.version,
                        page: file.kind === 'pdf' ? page : undefined,
                        quote: quote || undefined,
                      })
                    }
                  >
                    {t('交给助理')}
                  </button>
                )}
                <button disabled={!quote} onClick={() => void copy()}>
                  <Clipboard size={14} /> {t('复制摘录')}
                </button>
                <button
                  className="sr-primary"
                  disabled={!matter.writable || (file.kind === 'pdf' && !pages)}
                  onClick={() =>
                    onReview({
                      path: file.path,
                      ...(file.kind === 'pdf' ? { page: Math.min(page, pages || page) } : {}),
                      ...(quote ? { quote } : {}),
                      version: file.version,
                    })
                  }
                >
                  {t('摘录或复核')}
                </button>
              </div>
            </div>
          )}
        </main>
      </Library>
    </section>
  )
}
