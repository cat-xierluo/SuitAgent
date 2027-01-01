import { useLayoutEffect, useRef, useState } from 'react'
import { t } from '../../i18n'
import { errorText } from '../../model'
import type { Execute } from '../../types'

import { checkPreview, itemName, itemSummary, type Catalog, type Item, type Content } from '../extensions'

type Preview = { catalog: Catalog; item: Item; content: Content; draftIntent: number }

export default function SkillPicker({
  execute,
  active,
  demo,
  disabled,
  prompt,
  draftIntent,
  isCurrentDraftIntent,
  append,
}: {
  execute: Execute
  active: boolean
  demo: boolean
  disabled: boolean
  prompt: string
  draftIntent: number
  isCurrentDraftIntent: (intent: number) => boolean
  append: (text: string) => boolean
}) {
  const [open, setOpen] = useState(false)
  const [catalog, setCatalog] = useState<Catalog>()
  const [preview, setPreview] = useState<Preview>()
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState('')
  const generation = useRef(0)
  const current = (seq: number) => generation.current === seq && isCurrentDraftIntent(draftIntent)

  // Invalidate before asynchronous continuations can act on an unmounted picker.
  useLayoutEffect(() => {
    generation.current++
    setOpen(false)
    setPreview(undefined)
    setCatalog(undefined)
    setMessage('')
    setLoading(false)
    return () => {
      generation.current++
    }
  }, [active, demo, execute, draftIntent])

  async function list() {
    const seq = ++generation.current
    setLoading(true)
    setMessage('')
    setPreview(undefined)
    try {
      const result = await execute<Catalog>('extensions.list', {})
      if (current(seq)) setCatalog(result)
    } catch (e) {
      if (current(seq)) {
        setCatalog(undefined)
        setMessage(t('无法读取技能列表：{error}', { error: errorText(e) }))
      }
    } finally {
      if (current(seq)) setLoading(false)
    }
  }
  async function read(item: Item) {
    const seq = ++generation.current
    setLoading(true)
    setPreview(undefined)
    setMessage('')
    try {
      const fresh = await execute<Catalog>('extensions.list', {})
      if (!current(seq)) return
      const selected = fresh.items.find(
        (x) => x.id === item.id && x.kind === 'skill' && x.enabled && (demo || !x.example),
      )
      if (!selected || !selected.installed) throw new Error(t('技能已停用或版本已变化，请重新选择。'))
      const content = await execute<Content>('extensions.use', { id: selected.id })
      if (content.id !== selected.id || content.version !== selected.installed)
        throw new Error(t('技能已停用或版本已变化，请重新选择。'))
      if (current(seq)) {
        setCatalog(fresh)
        setPreview({ catalog: fresh, item: selected, content, draftIntent })
      }
    } catch (e) {
      if (current(seq)) setMessage(t('无法读取技能：{error}', { error: errorText(e) }))
    } finally {
      if (current(seq)) setLoading(false)
    }
  }
  const format = (p: Preview) =>
    `${t('技能指引')}：${itemName(p.item)} (${p.content.id})\n${t('版本')}：${p.content.version}\n${t('来源')}：${p.catalog.source} · ${t(p.catalog.origin === 'cached' ? '本机缓存' : '内置目录')} · #${p.catalog.serial} · ${t('来源摘要')}：${p.catalog.commit}\nSHA-256: ${p.content.sha256}\n\n${p.content.content}`
  async function usePreview(action: 'append' | 'copy') {
    if (!preview || preview.draftIntent !== draftIntent || !isCurrentDraftIntent(draftIntent)) return
    const seq = ++generation.current
    setLoading(true)
    setMessage('')
    try {
      try {
        // A late catalog read must not start another read in a new scope.
        const verify: Execute = (op, params) => {
          if (!current(seq)) return Promise.reject(new Error('stale skill preview'))
          return execute(op, params)
        }
        await checkPreview(verify, demo, preview)
      } catch (error) {
        if (current(seq)) setPreview(undefined)
        throw error
      }
      if (!current(seq)) return
      const text = format(preview)
      if (action === 'append') {
        if (!append(text)) throw new Error(t('带入后超过 2000 字，请复制完整指引另行使用。'))
        setMessage(t('已带入输入框，原有输入已保留；请自行核对。'))
      } else {
        if (!navigator.clipboard?.writeText) throw new Error(t('无法访问剪贴板，请手动选择正文复制。'))
        await navigator.clipboard.writeText(text)
        if (current(seq)) setMessage(t('已复制完整指引及来源。'))
      }
    } catch (e) {
      if (current(seq)) {
        setMessage(t('未带入或复制：{error}', { error: errorText(e) }))
      }
    } finally {
      if (current(seq)) setLoading(false)
    }
  }
  const text = preview ? format(preview) : ''
  const fits = (prompt + (prompt ? '\n\n' : '') + text).trim().length <= 2000
  return (
    <div className="ah-skills" data-skill-picker>
      <button
        type="button"
        data-skill-toggle
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (open) {
            generation.current++
            setOpen(false)
            setPreview(undefined)
            setLoading(false)
            setMessage('')
          } else {
            setOpen(true)
            void list()
          }
        }}
      >
        {t('技能指引')}
      </button>
      {open && (
        <section className="ah-skill-panel" aria-label={t('已启用的技能')}>
          <div className="ah-skill-heading">
            <strong>{t('已启用的技能')}</strong>
            <button type="button" data-skill-reload disabled={loading} onClick={() => void list()}>
              {t('重新核对')}
            </button>
          </div>
          <p>{t('仅供本人阅读、带入或复制；不会自动运行或发送。')}</p>
          {loading && <p role="status">{t('正在核对技能…')}</p>}
          {message && (
            <p role="status" data-skill-message>
              {message}
            </p>
          )}
          {catalog && (
            <>
              <p className="ah-skill-source">
                {t('来源')}：{catalog.source} · {t(catalog.origin === 'cached' ? '本机缓存' : '内置目录')} · #
                {catalog.serial}
                {catalog.expired ? ` · ${t('目录已过期，请核对')}` : ''}
              </p>
              <div className="ah-skill-list">
                {catalog.items
                  .filter((item) => item.kind === 'skill' && item.enabled && (demo || !item.example))
                  .map((item) => (
                    <button
                      type="button"
                      data-skill-item={item.id}
                      key={item.id}
                      disabled={loading || disabled}
                      onClick={() => void read(item)}
                    >
                      <strong>{itemName(item)}</strong>
                      <span>{itemSummary(item)}</span>
                      <small>
                        {item.installed || '—'} · {item.maintainer} · {item.license}
                      </small>
                    </button>
                  ))}
              </div>
              {!catalog.items.some(
                (item) => item.kind === 'skill' && item.enabled && (demo || !item.example),
              ) && (
                <>
                  <p data-skill-empty>{t('当前没有已启用的技能。')}</p>
                  {!demo &&
                    catalog.items.some(
                      (item) => item.kind === 'skill' && item.example && item.reason === '仅在演示工作区提供',
                    ) && <p>{t('目录中的演示技能仅在演示工作区提供。')}</p>}
                </>
              )}
            </>
          )}
          {preview && (
            <div data-skill-preview>
              <h3>
                {itemName(preview.item)} · {preview.content.version}
              </h3>
              <p>
                {preview.item.maintainer} · {preview.item.license}
              </p>
              <p className="ah-skill-source">SHA-256: {preview.content.sha256}</p>
              <pre tabIndex={0}>{preview.content.content}</pre>
              {!fits && <p>{t('带入后超过 2000 字，请复制完整指引另行使用。')}</p>}
              <div className="ah-skill-actions">
                <button
                  type="button"
                  data-skill-insert
                  disabled={loading || disabled || !fits}
                  onClick={() => void usePreview('append')}
                >
                  {t('带入输入框')}
                </button>
                <button
                  type="button"
                  data-skill-copy
                  disabled={loading || disabled}
                  onClick={() => void usePreview('copy')}
                >
                  {t('复制完整指引')}
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
