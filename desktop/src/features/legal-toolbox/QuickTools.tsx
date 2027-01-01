import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowUp, FileSpreadsheet, Pin, PinOff, X } from '../../icons'
import { t } from '../../i18n'
import { LegalTool } from './index'
import {
  legalTools,
  loadPins,
  movePin,
  pinsKey,
  reorderPin,
  savePins,
  togglePin,
  type LegalToolId,
} from './quickToolPreferences'
import './quick-tools.css'

export function QuickTools({ demo }: { demo: boolean }) {
  return <QuickToolsMode key={pinsKey(demo)} demo={demo} />
}

function QuickToolsMode({ demo }: { demo: boolean }) {
  const key = pinsKey(demo)
  const [pins, setPins] = useState(() => loadPins(key))
  const [open, setOpen] = useState(false)
  const [selected, select] = useState<LegalToolId | null>(null)
  const [editing, edit] = useState(false)
  const dragging = useRef<LegalToolId | null>(null)
  const pendingFocus = useRef<LegalToolId | null>(null)
  const panelRef = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const titleId = useId()
  useEffect(() => {
    if (open) closeButton.current?.focus({ preventScroll: true })
  }, [open])
  useEffect(() => {
    const id = pendingFocus.current
    pendingFocus.current = null
    if (id)
      panelRef.current
        ?.querySelector<HTMLButtonElement>(`[data-tool-id="${id}"] .qt-tool`)
        ?.focus({ preventScroll: true })
  }, [pins])
  const save = (next: LegalToolId[], focus?: LegalToolId) => {
    pendingFocus.current = focus ?? null
    setPins(next)
    savePins(key, next)
  }
  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  function show() {
    select(pins[0] ?? null)
    edit(!pins.length)
    setOpen(true)
  }
  const pinned = pins.map((id) => legalTools.find((tool) => tool.id === id)!)
  const unpinned = legalTools.filter((tool) => !pins.includes(tool.id))
  const labelFor = (id: LegalToolId) => t(legalTools.find((tool) => tool.id === id)!.label)
  return (
    <>
      <button
        type="button"
        className={'sa-icon qt-trigger' + (open ? ' active' : '')}
        ref={trigger}
        title={t('快捷工具')}
        aria-label={t('快捷工具')}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={open ? close : show}
      >
        <FileSpreadsheet size={16} />
      </button>
      {open &&
        createPortal(
          <aside
            className="qt-panel"
            ref={panelRef}
            id={panelId}
            aria-labelledby={titleId}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                close()
              }
            }}
          >
            <header className="qt-header">
              <h2 id={titleId}>{t('快捷工具')}</h2>
              <button
                type="button"
                className="qt-manage"
                aria-pressed={editing}
                onClick={() => {
                  if (editing && selected && !pins.includes(selected)) select(pins[0] ?? null)
                  edit(!editing)
                }}
              >
                {t('管理固定')}
              </button>
              <button
                type="button"
                className="sa-icon"
                ref={closeButton}
                aria-label={t('收起快捷工具')}
                onClick={close}
              >
                <X size={18} />
              </button>
            </header>
            <div className="qt-scroll sa-scroll">
              <p className="qt-note">
                {t('固定常用工具，收起后可随时重新打开。只保存固定顺序，不保存计算输入。')}
              </p>
              <div className="qt-section" aria-label={t('已固定工具')}>
                <h3>{t('已固定工具')}</h3>
                {!pinned.length && <p className="qt-note">{t('尚未固定工具，请打开管理固定。')}</p>}
                {pinned.map(({ id }, index) => (
                  <div
                    className="qt-row"
                    key={id}
                    data-tool-id={id}
                    draggable={editing}
                    onDragStart={(event) => {
                      if (!editing) return
                      dragging.current = id
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('application/x-suitagent-quick-tool', id)
                    }}
                    onDragEnd={() => {
                      dragging.current = null
                    }}
                    onDragOver={(event) => {
                      if (editing && dragging.current) event.preventDefault()
                    }}
                    onDrop={(event) => {
                      if (!editing || !dragging.current) return
                      event.preventDefault()
                      const source = dragging.current
                      dragging.current = null
                      save(reorderPin(pins, source, id), source)
                    }}
                  >
                    <button
                      type="button"
                      className="qt-tool"
                      aria-pressed={selected === id}
                      onClick={() => select(id)}
                    >
                      {labelFor(id)}
                    </button>
                    {editing && (
                      <>
                        <button
                          type="button"
                          className="sa-icon"
                          disabled={index === 0}
                          aria-label={t('上移工具 {name}', { name: labelFor(id) })}
                          onClick={() => save(movePin(pins, id, -1), id)}
                        >
                          <ArrowUp size={14} />
                        </button>
                        <button
                          type="button"
                          className="sa-icon"
                          disabled={index === pinned.length - 1}
                          aria-label={t('下移工具 {name}', { name: labelFor(id) })}
                          onClick={() => save(movePin(pins, id, 1), id)}
                        >
                          <ArrowDown size={14} />
                        </button>
                        <button
                          type="button"
                          className="sa-icon"
                          aria-label={t('取消固定 {name}', { name: labelFor(id) })}
                          onClick={() => save(togglePin(pins, id), id)}
                        >
                          <PinOff size={15} />
                        </button>
                      </>
                    )}
                  </div>
                ))}
              </div>
              {editing && !!unpinned.length && (
                <div className="qt-section" aria-label={t('其他工具')}>
                  <h3>{t('其他工具')}</h3>
                  {unpinned.map(({ id }) => (
                    <div className="qt-row" data-tool-id={id} key={id}>
                      <button
                        type="button"
                        className="qt-tool"
                        aria-pressed={selected === id}
                        onClick={() => select(id)}
                      >
                        {labelFor(id)}
                      </button>
                      <button
                        type="button"
                        className="sa-icon"
                        aria-label={t('固定工具 {name}', { name: labelFor(id) })}
                        onClick={() => save(togglePin(pins, id), id)}
                      >
                        <Pin size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {selected && (
                <div className="qt-calculator">
                  <LegalTool key={selected} tool={selected} />
                </div>
              )}
            </div>
          </aside>,
          document.body,
        )}
    </>
  )
}
