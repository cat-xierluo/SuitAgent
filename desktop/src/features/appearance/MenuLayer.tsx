import { t as tr } from '../../i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronRight } from '../../icons'

// Keep the form control, original option values and change event as the single data source.
// Only the single-select popup is replaced. Text editing, touch and high contrast stay native.
const excluded =
  'select[multiple],select[size],.sa-editor-engine select,.sa-editor-viewport select,[data-native] select'
function effectivelyDisabled(control: HTMLSelectElement) {
  if (control.disabled) return true
  for (let parent = control.parentElement; parent; parent = parent.parentElement) {
    if (parent.localName !== 'fieldset' || !parent.hasAttribute('disabled')) continue
    const legend = Array.from(parent.children).find((child) => child.localName === 'legend')
    if (!legend?.contains(control)) return true
  }
  return false
}
function eligible(node: EventTarget | null) {
  return (
    node instanceof HTMLSelectElement &&
    !effectivelyDisabled(node) &&
    node.options.length > 0 &&
    !node.matches(excluded) &&
    !matchMedia('(forced-colors: active), (pointer: coarse)').matches &&
    typeof HTMLElement.prototype.showPopover === 'function'
  )
}
function label(control: HTMLSelectElement) {
  return (
    control.getAttribute('aria-label') ||
    control.title ||
    control.labels?.[0]?.firstChild?.textContent?.trim().slice(0, 24) ||
    tr('选择一项')
  )
}
function List({ source, close }: { source: HTMLSelectElement; close: (restore?: boolean) => boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const changes = useRef<MutationObserver | null>(null)
  const items = Array.from(source.options)
  const snapshot = useRef(
    items.map((option) => ({
      option,
      value: option.value,
      label: option.label,
      group: option.parentElement,
      groupLabel: option.parentElement instanceof HTMLOptGroupElement ? option.parentElement.label : '',
    })),
  ).current
  const enabled = (i: number) =>
    !!items[i] &&
    !items[i].disabled &&
    !items[i].hidden &&
    !(
      items[i].parentElement instanceof HTMLOptGroupElement &&
      (items[i].parentElement.hasAttribute('disabled') || items[i].parentElement.hidden)
    )
  const indexes = items.map((_, i) => i).filter(enabled)
  const [cursor, point] = useState(() =>
    indexes.includes(source.selectedIndex) ? source.selectedIndex : (indexes[0] ?? -1),
  )
  const prefix = useRef({ time: 0, text: '' })
  const selected = source.selectedIndex
  function choose(i: number) {
    const original = snapshot[i]
    const option = source.options[i]
    if (
      !source.isConnected ||
      effectivelyDisabled(source) ||
      !!changes.current?.takeRecords().length ||
      !enabled(i) ||
      !original ||
      option !== original.option ||
      option.value !== original.value ||
      option.label !== original.label ||
      option.parentElement !== original.group ||
      (option.parentElement instanceof HTMLOptGroupElement &&
        option.parentElement.label !== original.groupLabel)
    ) {
      close()
      return
    }
    if (!close(true)) return
    if (source.selectedIndex === i) return
    source.selectedIndex = i
    source.dispatchEvent(new Event('input', { bubbles: true }))
    source.dispatchEvent(new Event('change', { bubbles: true }))
  }
  useLayoutEffect(() => {
    const menu = ref.current!
    const anchor = source.closest('.ah-select') || source
    function place() {
      const b = anchor.getBoundingClientRect()
      if (b.width === 0 || b.bottom < 0 || b.top > innerHeight) {
        close()
        return
      }
      const max = Math.min(
        innerWidth - 24,
        Math.max(235, Math.min(440, Math.max(b.width, ...items.map((o) => o.label.length * 13 + 78)))),
      )
      const below = innerHeight - b.bottom - 14,
        above = b.top - 14
      const flip = below < Math.min(330, 58 + items.length * 36) && above > below
      menu.style.width = max + 'px'
      menu.style.maxHeight = Math.max(75, Math.min(348, flip ? above : below)) + 'px'
      menu.style.left = Math.max(12, Math.min(b.left, innerWidth - max - 12)) + 'px'
      menu.style.top = flip ? 'auto' : Math.max(10, b.bottom + 6) + 'px'
      menu.style.bottom = flip ? Math.max(10, innerHeight - b.top + 6) + 'px' : 'auto'
    }
    const outside = (e: Event) => {
      if (e.target instanceof Node && !menu.contains(e.target)) close()
    }
    const scroll = (e: Event) => {
      if (e.target !== menu && !(e.target instanceof Node && menu.contains(e.target))) close()
    }
    if (!source.isConnected || !menu.isConnected || effectivelyDisabled(source)) {
      close()
      return
    }
    menu.showPopover()
    place()
    menu.focus({ preventScroll: true })
    source.classList.add('dm-menu-open')
    const sizeObserver = new ResizeObserver(place)
    sizeObserver.observe(anchor)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', place)
    const blur = () => close()
    window.addEventListener('blur', blur)
    const observe = new MutationObserver(blur)
    changes.current = observe
    observe.observe(source, {
      attributes: true,
      attributeFilter: ['disabled', 'hidden', 'value', 'label'],
      subtree: true,
      childList: true,
      characterData: true,
    })
    const removalObserver = new MutationObserver(() => {
      if (!source.isConnected) close()
    })
    removalObserver.observe(document, { childList: true, subtree: true })
    return () => {
      removalObserver.disconnect()
      changes.current = null
      observe.disconnect()
      sizeObserver.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', place)
      window.removeEventListener('blur', blur)
      source.classList.remove('dm-menu-open')
      if (menu.matches(':popover-open')) menu.hidePopover()
    }
  }, [source])
  useLayoutEffect(() => {
    const menu = ref.current,
      el = menu?.querySelector<HTMLElement>('[data-current=true]')
    if (menu && el) {
      const y = el.offsetTop
      if (y < menu.scrollTop + 3) menu.scrollTop = y - 4
      else if (y + el.offsetHeight > menu.scrollTop + menu.clientHeight - 4)
        menu.scrollTop = y + el.offsetHeight - menu.clientHeight + 4
    }
  }, [cursor])
  return (
    <div
      ref={ref}
      className="dm-menu sa-scroll"
      tabIndex={-1}
      popover="manual"
      role="listbox"
      aria-label={label(source)}
      aria-activedescendant={cursor >= 0 ? 'dm-opt-' + cursor : undefined}
      onBlur={(e) => {
        if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) close()
      }}
      onKeyDown={(e) => {
        const k = e.key
        e.stopPropagation()
        if (k === 'Tab') {
          close(true)
          return
        }
        if (k === 'Escape') {
          e.preventDefault()
          close(true)
          return
        }
        if (k === 'Enter' || k === ' ') {
          e.preventDefault()
          choose(cursor)
          return
        }
        if (!indexes.length) return
        const ii = indexes.indexOf(cursor)
        if (['Home', 'End', 'ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(k)) {
          e.preventDefault()
          const shift = k === 'ArrowDown' ? 1 : k === 'ArrowUp' ? -1 : k === 'PageDown' ? 6 : -6
          point(
            k === 'Home'
              ? indexes[0]
              : k === 'End'
                ? indexes[indexes.length - 1]
                : indexes[Math.max(0, Math.min(indexes.length - 1, ii + shift))],
          )
        } else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault()
          const now = performance.now()
          const t = (now - prefix.current.time < 680 ? prefix.current.text : '') + k.toLocaleLowerCase()
          prefix.current = { time: now, text: t }
          const hit = indexes.find((i) => items[i].label.toLocaleLowerCase().startsWith(t))
          if (hit !== undefined) point(hit)
        }
      }}
    >
      <div className="dm-menu-head" aria-hidden="true">
        <span>{label(source)}</span>
        <small>{String(items.length).padStart(2, '0')}</small>
      </div>
      {items.map((option, i) => {
        const group = option.parentElement,
          heading =
            group instanceof HTMLOptGroupElement && items[i - 1]?.parentElement !== group ? group.label : ''
        if (option.hidden || (group instanceof HTMLOptGroupElement && group.hidden)) return null
        return (
          <div key={i} role="presentation">
            {heading && <div className="dm-menu-group">{heading}</div>}
            <div
              id={'dm-opt-' + i}
              role="option"
              aria-selected={selected === i}
              aria-disabled={!enabled(i)}
              data-current={cursor === i}
              onPointerMove={() => {
                if (cursor !== i && enabled(i)) point(i)
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(i)}
            >
              <span className="dm-index">{String(i + 1).padStart(2, '0')}</span>
              <span>{option.label}</span>
              {selected === i ? <Check size={16} /> : cursor === i ? <ChevronRight size={14} /> : null}
            </div>
          </div>
        )
      })}
    </div>
  )
}
export function MenuLayer() {
  const [session, open] = useState<{ source: HTMLSelectElement; id: number }>()
  const control = useRef<{ source: HTMLSelectElement; id: number } | undefined>(undefined)
  const nextId = useRef(0)
  function close(id: number, restore = false) {
    if (control.current?.id !== id) return false
    const el = control.current.source
    control.current = undefined
    open(undefined)
    if (restore && el?.isConnected) el.focus({ preventScroll: true })
    return true
  }
  useEffect(() => {
    function show(e: MouseEvent | KeyboardEvent) {
      const el = e.target
      if (!eligible(el) || !(el instanceof HTMLSelectElement) || e.defaultPrevented) return
      if (e instanceof MouseEvent && e.button !== 0) return
      if (
        e instanceof KeyboardEvent &&
        (![' ', 'Enter', 'ArrowUp', 'ArrowDown', 'F4'].includes(e.key) || e.metaKey || e.ctrlKey)
      )
        return
      if (e instanceof KeyboardEvent && e.repeat) return
      e.preventDefault()
      e.stopPropagation()
      el.focus({ preventScroll: true })
      const next = { source: el, id: ++nextId.current }
      control.current = next
      open(next)
    }
    document.addEventListener('mousedown', show, true)
    document.addEventListener('keydown', show, true)
    return () => {
      document.removeEventListener('mousedown', show, true)
      document.removeEventListener('keydown', show, true)
    }
  }, [])
  return session
    ? createPortal(
        <List key={session.id} source={session.source} close={(restore) => close(session.id, restore)} />,
        session.source.closest('dialog[open]') || document.body,
      )
    : null
}
