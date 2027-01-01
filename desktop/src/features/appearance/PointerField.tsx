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
    if (mode === 'off') return
    const move = layer('move'),
      hit = layer('click')
    if (!move || !hit) return
    const trail = move,
      pulse = hit
    const vivid = mode === 'vivid',
      text = skin.face === 'type'
    const dots: Point[] = []
    let raf = 0,
      last = -100,
      pressed = false
    let parent: HTMLElement = document.body
    function erase(l: Layer) {
      l.el.remove()
      l.point.at = -1000
    }
    function clear() {
      erase(trail)
      erase(pulse)
      dots.length = 0
      cancelAnimationFrame(raf)
      raf = 0
      last = -100
      pressed = false
    }
    function paint(now: number) {
      raf = 0
      if (now - last < 23) {
        raf = requestAnimationFrame(paint)
        return
      }
      last = now
      const ts = trail.point,
        ms = vivid ? 470 : 310,
        age = Math.max(0, now - ts.at)
      if (age >= 0 && age < ms && dots.length) {
        anchor(trail, parent)
        const c = trail.ctx
        c.clearRect(0, 0, size, size)
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        const spacing = text ? 13 : 8
        const limit = vivid ? 67 : 47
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
            const q = (1 - d / limit) * (1 - age / ms)
            const drift = 6 * q + 1.9 * Math.sin(d * 0.28 - age * 0.012) * q
            c.fillStyle = seed % 3 === 0 ? skin.ink : skin.focus
            c.globalAlpha = Math.min(0.84, q * (text ? 1.15 : 1.06))
            mark(c, skin, half + a + (a / d) * drift, half + b + (b / d) * drift, 0.85 + 1.75 * q, seed)
          }
        for (let i = 1; i < dots.length; i++) {
          const p = dots[i],
            t = 1 - (now - p.at) / ms
          const x = p.x - ts.x,
            y = p.y - ts.y
          if (t <= 0 || Math.hypot(x, y) < 18) continue
          c.fillStyle = skin.accent
          c.globalAlpha = 0.48 * t
          mark(c, skin, half + x, half + y, 1.5 * t, i * 3)
        }
      } else if (trail.el.isConnected) erase(trail)
      const t = Math.max(0, now - pulse.point.at) / (vivid ? 590 : 435)
      if (t >= 0 && t < 1 && pulse.el.isConnected) {
        const c = pulse.ctx
        c.clearRect(0, 0, size, size)
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        const count = text ? 10 : vivid ? 30 : 22
        for (let i = 0; i < count; i++) {
          const a = (i / count) * 2 * Math.PI,
            radius = 11 + (vivid ? 78 : 51) * (1 - (1 - t) ** 3) * (0.78 + (0.22 * (i % 3)) / 2)
          c.globalAlpha = (1 - t) ** 1.28
          c.fillStyle = i % 3 ? skin.focus : skin.accent
          mark(c, skin, half + Math.cos(a) * radius, half + Math.sin(a) * radius, 0.95 + 1.6 * (1 - t), i)
        }
      } else if (pulse.el.isConnected) erase(pulse)
      if (trail.el.isConnected || pulse.el.isConnected) raf = requestAnimationFrame(paint)
    }
    const sample = (e: PointerEvent) => {
      if (!e.isPrimary || document.hidden || (e.pointerType === 'touch' && e.type === 'pointermove')) return
      const el = e.target
      if (
        !(el instanceof Element) ||
        el.closest(blocked) ||
        document.documentElement.dataset.organizing === 'drag'
      ) {
        clear()
        return
      }
      const down = e.type === 'pointerdown'
      if (down && e.button !== 0) return
      if (!down && (mode === 'click' || pressed || e.buttons !== 0)) return
      const host = el.closest<HTMLElement>('.dm-menu,dialog[open]') ?? document.body
      const pt = { x: e.clientX, y: e.clientY, at: performance.now() }
      if (down) {
        pressed = true
        erase(trail)
        dots.length = 0
        pulse.point = pt
        anchor(pulse, host)
        // A frame timestamp can precede an input event on a busy screen.
        // Present the first ring now and advance it on the next frame.
        cancelAnimationFrame(raf)
        last = -100
        paint(pt.at)
        return
      } else {
        if (parent !== host) dots.length = 0
        parent = host
        const last = dots[0]
        if (!last || Math.hypot(last.x - pt.x, last.y - pt.y) >= 5) {
          dots.unshift(pt)
          dots.length = Math.min(dots.length, 9)
        }
        trail.point = pt
      }
      if (!raf) {
        last = -100
        paint(pt.at)
      }
    }
    const release = () => {
      pressed = false
    }
    const leave = (e: PointerEvent) => {
      if (!e.relatedTarget) clear()
    }
    const listen = { capture: true, passive: true }
    document.addEventListener('pointermove', sample, listen)
    document.addEventListener('pointerdown', sample, listen)
    document.addEventListener('pointerup', release, listen)
    document.addEventListener('pointercancel', clear, listen)
    document.addEventListener('pointerout', leave, listen)
    document.addEventListener('visibilitychange', clear)
    window.addEventListener('blur', clear)
    return () => {
      clear()
      document.removeEventListener('pointermove', sample, true)
      document.removeEventListener('pointerdown', sample, true)
      document.removeEventListener('pointerup', release, true)
      document.removeEventListener('pointercancel', clear, true)
      document.removeEventListener('pointerout', leave, true)
      document.removeEventListener('visibilitychange', clear)
      window.removeEventListener('blur', clear)
    }
  }, [mode, skin])
  return null
}
