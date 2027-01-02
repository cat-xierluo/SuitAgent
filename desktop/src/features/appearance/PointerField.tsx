import { useEffect } from 'react'
import type { PointerMode, Skin } from './design'

type Point = { x: number; y: number; at: number }
type Layer = { el: HTMLCanvasElement; ctx: CanvasRenderingContext2D; point: Point }
const size = 224,
  half = size / 2
const blocked =
  'input, textarea, select, [contenteditable]:not([contenteditable=false]), [data-private],.sa-editor-engine,.sa-editor-viewport,.sr-pdf-page,.sr-text,.sr-text-layer,.sa-editor-diff,.ag-quote,.sb-night'
function layer(kind: string): Layer | null {
  const el = document.createElement('canvas'),
    ctx = el.getContext('2d')
  if (!ctx) return null
  el.className = 'dm-echo'
  el.dataset.kind = kind
  el.setAttribute('aria-hidden', 'true')
  const scale = Math.min(2, devicePixelRatio || 1)
  el.width = el.height = Math.round(size * scale)
  ctx.scale(scale, scale)
  return { el, ctx, point: { at: -1000, x: 0, y: 0 } }
}
function anchor({ el, point }: Layer, target: HTMLElement) {
  if (el.parentNode !== target) target.appendChild(el)
  // A transformed dialog establishes a new containing block; measure only on reparent or a new sample.
  let dx = 0,
    dy = 0
  if (target !== document.body) {
    el.style.transform = 'none'
    const r = el.getBoundingClientRect()
    dx = r.x
    dy = r.y
  }
  el.style.transform =
    'translate3d(' + Math.round(point.x - half - dx) + 'px,' + Math.round(point.y - half - dy) + 'px,0)'
}
function mark(c: CanvasRenderingContext2D, skin: Skin, x: number, y: number, s: number, i: number) {
  if (skin.face === 'type') {
    c.font = (s > 1.65 ? 'bold 12px' : 'bold 10px') + ' Menlo,monospace'
    c.fillText(skin.chars[i % skin.chars.length], x, y)
  } else if (skin.id === 'nebula') {
    c.fillRect(x - s * 1.7, y - 0.65, s * 3.4, 1.3)
    c.fillRect(x - 0.65, y - s * 1.7, 1.3, s * 3.4)
  } else if (skin.id === 'matrix') {
    c.beginPath()
    c.arc(x, y, s, 0, 2 * Math.PI)
    c.fill()
  } else if (skin.id === 'seal') {
    c.save()
    c.translate(x, y)
    c.rotate(Math.PI / 4)
    c.fillRect(-s, -s, 2 * s, 2 * s)
    c.restore()
  } else c.fillRect(x - s, y - s, 2 * s, 2 * s)
}
export function PointerField({ skin, mode }: { skin: Skin; mode: PointerMode }) {
  useEffect(() => {
    if (mode === 'off' || mode === 'click') return
    const vivid = mode === 'vivid',
      text = skin.face === 'type'
    const duration = vivid ? 240 : 180
    const waves: { layer: Layer; host: HTMLElement }[] = []
    let raf = 0
    let pending: { point: Point; host: HTMLElement } | undefined
    let lastPoint: Point | undefined
    function clear() {
      for (const wave of waves) wave.layer.el.remove()
      waves.length = 0
      pending = undefined
      lastPoint = undefined
      cancelAnimationFrame(raf)
      raf = 0
    }
    function paint(now: number) {
      raf = 0
      if (pending) {
        const { point, host } = pending
        pending = undefined
        if (
          !lastPoint ||
          Math.hypot(point.x - lastPoint.x, point.y - lastPoint.y) >= 16 ||
          host !== waves.at(-1)?.host
        ) {
          const next = layer('move')
          if (next) {
            if (waves.length >= 6) waves.shift()?.layer.el.remove()
            next.point = point
            anchor(next, host)
            waves.push({ layer: next, host })
            lastPoint = point
          }
        }
      }
      for (let w = waves.length - 1; w >= 0; w--) {
        const wave = waves[w],
          ts = wave.layer.point,
          age = Math.max(0, now - ts.at)
        if (age >= duration) {
          wave.layer.el.remove()
          waves.splice(w, 1)
          continue
        }
        const c = wave.layer.ctx
        c.clearRect(0, 0, size, size)
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        const spacing = text ? 13 : 8
        const limit = vivid ? 52 : 38
        const u = Math.round(ts.x / spacing) * spacing - ts.x,
          v = Math.round(ts.y / spacing) * spacing - ts.y
        for (let i = -8; i <= 8; i++)
          for (let j = -8; j <= 8; j++) {
            const a = u + i * spacing,
              b = v + j * spacing,
              d = Math.hypot(a, b)
            if (d < 13 || d > limit) continue
            const seed = Math.abs(
              Math.round((ts.x + a) / spacing) * 37 + Math.round((ts.y + b) / spacing) * 13,
            )
            if (seed % 5 > (vivid ? 3 : 2)) continue
            const q = (1 - d / limit) * (1 - age / duration)
            const drift = 2.5 * q
            c.fillStyle = seed % 3 === 0 ? skin.ink : skin.focus
            c.globalAlpha = Math.min(0.32, q * (text ? 0.4 : 0.35))
            mark(c, skin, half + a + (a / d) * drift, half + b + (b / d) * drift, 0.85 + 1.75 * q, seed)
          }
      }
      if (waves.length || pending) raf = requestAnimationFrame(paint)
      else lastPoint = undefined
    }
    const sample = (e: PointerEvent) => {
      if (!e.isPrimary || document.hidden || e.pointerType === 'touch') return
      const el = e.target
      if (
        !(el instanceof Element) ||
        el.closest(blocked) ||
        document.documentElement.dataset.organizing === 'drag'
      ) {
        clear()
        return
      }
      if (e.buttons !== 0) return
      const host = el.closest<HTMLElement>('.dm-menu,dialog[open]') ?? document.body
      const pt = { x: e.clientX, y: e.clientY, at: performance.now() }
      pending = { point: pt, host }
      if (!raf) raf = requestAnimationFrame(paint)
    }
    const leave = (e: PointerEvent) => {
      if (!e.relatedTarget) clear()
    }
    const listen = { capture: true, passive: true }
    document.addEventListener('pointermove', sample, listen)
    document.addEventListener('pointercancel', clear, listen)
    document.addEventListener('pointerout', leave, listen)
    document.addEventListener('visibilitychange', clear)
    window.addEventListener('blur', clear)
    return () => {
      clear()
      document.removeEventListener('pointermove', sample, true)
      document.removeEventListener('pointercancel', clear, true)
      document.removeEventListener('pointerout', leave, true)
      document.removeEventListener('visibilitychange', clear)
      window.removeEventListener('blur', clear)
    }
  }, [mode, skin])
  return null
}
