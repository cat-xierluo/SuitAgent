import { t } from '../../i18n'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Modal } from '../../shared'

type Options = {
  title: string
  description?: ReactNode
  label?: string
  value?: string
  confirm?: string
  directory?: string
  folders?: string[]
}
type Answer = { value: string; directory: string }

export function useLibraryDialog() {
  const [opts, setOpts] = useState<Options>()
  const waiting = useRef<((answer: Answer | null) => void) | null>(null)
  useEffect(
    () => () => {
      waiting.current?.(null)
      waiting.current = null
    },
    [],
  )
  function ask(options: Options) {
    return new Promise<Answer | null>((resolve) => {
      if (waiting.current) {
        resolve(null)
        return
      }
      waiting.current = resolve
      setOpts(options)
    })
  }
  function resolve(answer: Answer | null) {
    waiting.current?.(answer)
    waiting.current = null
    setOpts(undefined)
  }
  const dialog = opts
    ? createPortal(
        <Modal title={opts.title} close={() => resolve(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const form = new FormData(e.currentTarget)
              const value = String(form.get('value') || '').trim()
              const directory = String(form.get('directory') || '')
              if (opts.label && !value) return
              resolve({ value, directory })
            }}
          >
            <div className="sa-stack sa-modal-body sr-prompt">
              {opts.description && <div className="sr-prompt-detail">{opts.description}</div>}
              {opts.folders && (
                <label className="sa-field">
                  {t('目标目录')}
                  <select name="directory" defaultValue={opts.directory} data-focus>
                    <option value="">{t('案卷根目录')}</option>
                    {opts.folders.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {opts.label && (
                <label className="sa-field">
                  {opts.label}
                  <input
                    name="value"
                    defaultValue={opts.value}
                    required
                    pattern=".*\S.*"
                    autoComplete="off"
                    onFocus={(e) => e.currentTarget.select()}
                    {...(opts.folders ? {} : { 'data-focus': true })}
                  />
                </label>
              )}
            </div>
            <footer className="sa-actions">
              <button type="button" className="sa-btn" onClick={() => resolve(null)}>
                {t('取消')}
              </button>
              <button className="sa-btn primary" type="submit">
                {opts.confirm || t('确认')}
              </button>
            </footer>
          </form>
        </Modal>,
        document.body,
      )
    : null
  return { ask, dialog }
}
