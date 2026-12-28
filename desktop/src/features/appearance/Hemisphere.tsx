import { useEffect, useRef } from 'react'

import { type Skin } from './design'
type Props = {
  active: boolean
  timing: 'still' | 'brief' | 'loop'
  skin: Skin
  signal?: boolean
}
const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
const glyphs = ' .:+=*xX#@'
const rad = Math.PI / 180
const w = 640,
  h = 184,
  cx = 320,
  cy = 281,
  radius = 248
const routes = [
  [155, 112, 302, 70, -12],
  [302, 70, 446, 103, 1],
  [222, 120, 374, 55, -4],
]
const mix = (a: number, b: number, t: number) => a + (b - a) * t
function orbit([x, y, ex, ey, bend]: number[], t: number) {
  return [mix(x, ex, t), mix(y, ey, t) - 4 * t * (1 - t) * (Math.abs(x - ex) * 0.32 + bend)]
}
// Procedural brand marks. Only style and elapsed time are inputs.
function landscape(ctx: CanvasRenderingContext2D, skin: Skin, spin: number, progress: number) {
  const terminal = skin.id === 'amber',
    seal = skin.id === 'seal'
  const stride = terminal ? 7 : 4,
    rows = terminal ? 16 : 26
  const cx = 320,
    seed = (i: number) => {
      const a = Math.sin(i * 177.27 + 22) * 759.33
      return a - Math.floor(a)
    }
  ctx.save()
  ctx.clearRect(0, 0, w, h)
  ctx.textAlign = 'center'
  ctx.font = '700 9px Menlo,monospace'
  for (let row = 0; row < rows; row++) {
    const v = row / (rows - 1)
    for (let col = -Math.floor(280 / stride); col <= Math.floor(280 / stride); col++) {
      const u = (col * stride) / 280,
        x = cx + u * (243 + 50 * v)
      const wave1 = Math.sin(u * 5 + v * 4 + spin) * Math.cos(u * 2.8 + v * 2 - spin * 0.7)
      const mountain = Math.exp(-((u - 0.25) ** 2) * 11) * 68 + Math.exp(-((u + 0.46) ** 2) * 16) * 41
      const y = terminal
        ? 105 + v * 55 - (Math.sin(9 * u + v * 3 + spin * 2) * 0.22 + 0.8) * Math.exp(-u * u * 4.2) * 74
        : seal
          ? 102 + v * 53 + (wave1 - 1) * 10 - mountain * (1 - v * 0.78)
          : 90 + v * 71 + wave1 * 42 - 30 * Math.cos(u * 3 + v * 2)
      const a = Math.min(1, Math.max(0, (progress - Math.abs(u) * 0.55 - v * 0.28) * 6))
      ctx.globalAlpha = Math.min(1, Math.max(0, 1 - Math.pow(Math.abs(u), 2)) * (0.88 - v * 0.54) * a)
      ctx.fillStyle = row % 6 === 0 ? skin.focus : skin.ink
      if (terminal) {
        ctx.fillText(
          skin.chars[Math.floor(seed((col + 120) * 37 + row + Math.floor(spin * 1.7)) * skin.chars.length)],
          x,
          y,
        )
      } else if (seal) {
        ctx.fillRect(x, y, 1.5, 1.7)
      } else {
        ctx.fillRect(x, y, row % 6 ? 1.55 : 2.4, row % 6 ? 1.55 : 2.4)
      }
    }
  }
  ctx.globalAlpha = progress
  ctx.fillStyle = skin.accent
  ctx.strokeStyle = skin.accent
  ctx.lineWidth = 1.5
  if (seal) {
    for (let y = -24; y <= 24; y += 3.5)
      for (let x = -24; x <= 24; x += 3.5)
        if (x * x + y * y <= 24 * 24) ctx.fillRect(276 + x, 42 + y, 2.8, 2.8)
    ctx.strokeRect(461, 27, 27, 54)
    ctx.font = 'bold 20px Songti SC,serif'
    ctx.fillText('卷', 474, 48)
    ctx.fillText('宗', 474, 72)
  } else if (terminal) {
    ctx.textAlign = 'left'
    ctx.font = 'bold 15px Menlo,monospace'
    ctx.fillText('$ _', 78, 52)
    ctx.textAlign = 'right'
    ctx.fillText('[ OK ]', 562, 52)
  } else {
    for (const [x, y] of [
      [184, 54],
      [323, 32],
      [454, 78],
    ]) {
      ctx.beginPath()
      ctx.moveTo(x, 155)
      ctx.lineTo(x, y)
      ctx.globalAlpha = progress * 0.36
      ctx.stroke()
      ctx.globalAlpha = progress
      ctx.fillRect(x - 4, y - 4, 8, 8)
      ctx.fillStyle = 'white'
      ctx.fillRect(x - 1.5, y - 1.5, 3, 3)
      ctx.fillStyle = skin.accent
    }
  }
  ctx.restore()
}
function constellation(ctx: CanvasRenderingContext2D, spin: number, progress: number) {
  ctx.save()
  ctx.clearRect(0, 0, w, h)
  const turn = spin * 0.24
  for (let i = 0; i < 1700; i++) {
    const u = (i * 117.41) % 1,
      q = (i * 137.508 + turn * 40) * rad
    const arm = (i % 3) * 2.095 + u * 4.5,
      r = 25 + 217 * u,
      dx = (14 + u * 32) * Math.cos(q)
    const t = arm + 0.025 * spin + dx / 70,
      x = cx + (r + dx) * Math.cos(t),
      y = 90 + (r + dx) * 0.25 * Math.sin(t) - 0.12 * (x - cx) + 7 * Math.sin(q)
    const k = Math.max(0, Math.min(1, (progress - u * 0.7) * 4))
    ctx.globalAlpha = k * (0.25 + 0.5 * Math.abs(Math.sin(q))) * (1 - u * 0.7)
    ctx.fillStyle = i % 3 === 0 ? '#825cf4' : '#333366'
    const sz = i % 71 === 0 ? 3.5 : i % 9 === 0 ? 2 : 1.3
    ctx.fillRect(x, y, sz, sz)
  }
  const stars = [
    [123, 103],
    [175, 65],
    [256, 78],
    [315, 42],
    [389, 57],
    [424, 107],
    [489, 87],
  ]
  ctx.beginPath()
  ctx.globalAlpha = progress * 0.68
  ctx.strokeStyle = '#7654c6'
  ctx.lineWidth = 1.4
  for (const [x, y] of stars) ctx.lineTo(x, y)
  ctx.stroke()
  ctx.globalAlpha = progress
  for (const [x, y] of stars) {
    ctx.fillStyle = '#5b3ed1'
    ctx.fillRect(x - 1.5, y - 6, 3, 13)
    ctx.fillRect(x - 6, y - 1.5, 13, 3)
  }
  ctx.restore()
}
function draw(ctx: CanvasRenderingContext2D, skin: Skin, signal: boolean, spin: number, progress: number) {
  if (skin.id === 'nebula') return constellation(ctx, spin, progress)
  if (skin.id === 'jade' || skin.id === 'seal' || skin.id === 'amber')
    return landscape(ctx, skin, spin, progress)
  const ascii = skin.id === 'ascii'
  const ink = skin.ink
  const blue = ascii ? '#96711a' : '#235bff'
  const cell = ascii ? 5.6 : 3.15
  const line = ascii ? 7 : 3.15
  const n = Math.ceil(radius / cell)
  ctx.clearRect(0, 0, w, h)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = '600 8px "SFMono-Regular",Menlo,Consolas,monospace'
  // Project a synthetic relief field onto a sphere. Only the grid and the clock
  // enter the calculation. No text, coordinates or file data from the workspace.
  ctx.fillStyle = ink
  const turn = spin * 0.3 + 0.17
  for (let j = 0; j * line < h; j++) {
    const y = j * line
    const dy = (cy - y) / radius
    const fade = Math.min(1, (h - y) / 70)
    for (let i = -n; i <= n; i++) {
      const dx = (i * cell) / radius
      const z2 = 1 - dx * dx - dy * dy
      if (z2 <= 0) continue
      const z = Math.sqrt(z2)
      const lat = Math.asin(dy * 0.76 - z * 0.65)
      const lon = Math.atan2(dx, dy * 0.65 + z * 0.76) + turn
      const island =
        Math.sin(lon * 6 + lat * 4) +
        0.55 * Math.cos(lon * 13 - lat * 9) +
        0.44 * Math.sin(lon * 17 + lat * 17) +
        0.28 * Math.sin(lon * 34 - lat * 20) +
        0.14 * Math.cos(lon * 62 + lat * 46)
      const light = Math.max(0, 0.4 - dx * 0.57 + z * 0.56 - (dy - 0.5) * 0.32)
      const d = (0.22 + 0.46 * light + (island > 0.2 ? 0.35 : 0)) * fade
      const test = (bayer[(j & 3) * 4 + (i & 3)] + 0.5) / 16
      const amount = Math.max(0, Math.min(1, d - 0.32 * test))
      const entry = Math.min(1, Math.max(0, progress * 2.3 - y / h - 0.25 * test))
      if (entry < 0.03 || amount < 0.055) continue
      ctx.globalAlpha = (0.25 + amount * 0.73) * entry * fade
      if (ascii) ctx.fillText(glyphs[Math.max(1, Math.round(amount * 9))], cx + i * cell, y)
      else {
        const q = Math.max(0.45, 1.57 * Math.sqrt(amount) * entry)
        ctx.beginPath()
        ctx.arc(cx + i * cell, y, q, 0, 2 * Math.PI)
        ctx.fill()
      }
    }
  }
  ctx.save()
  const mask = ctx.createLinearGradient(0, 35, 0, h)
  mask.addColorStop(0, '#2c538099')
  mask.addColorStop(1, '#2c538000')
  ctx.strokeStyle = mask
  ctx.globalAlpha = 0.8 * progress
  ctx.lineWidth = 0.8
  // Curved meridians and parallels share one oblique orthographic projection.
  for (const meridian of [true, false]) {
    for (let v = meridian ? -180 : -60; v < (meridian ? 180 : 90); v += meridian ? 20 : 15) {
      let started = false
      ctx.beginPath()
      for (let u = -180; u <= 180; u += 2) {
        const lat = (meridian ? u / 2 : v) * rad,
          lon = (meridian ? v : u) * rad - turn
        const x = Math.sin(lon) * Math.cos(lat),
          z = Math.cos(lon) * Math.cos(lat),
          y = Math.sin(lat)
        if (0.76 * z - 0.65 * y < 0) {
          started = false
          continue
        }
        const px = cx + radius * x,
          py = cy - radius * (0.76 * y + 0.65 * z)
        if (started) ctx.lineTo(px, py)
        else ctx.moveTo(px, py)
        started = true
      }
      ctx.stroke()
    }
  }
  ctx.restore()
  ctx.lineCap = 'round'
  routes.forEach((path, i) => {
    const t = Math.min(1, Math.max(0, progress * 1.8 - 0.38 - i * 0.16))
    if (!t) return
    ctx.beginPath()
    for (let j = 0; j <= 60; j++) {
      const [x, y] = orbit(path, (j / 60) * t)
      if (j) ctx.lineTo(x, y)
      else ctx.moveTo(x, y)
    }
    ctx.globalAlpha = 0.97
    ctx.strokeStyle = '#ffffffc2'
    ctx.lineWidth = 3
    ctx.stroke()
    ctx.strokeStyle = blue
    ctx.lineWidth = signal ? 2 : 1.35
    ctx.stroke()
    const moving = spin ? (spin * 1.35 + i * 0.33) % 1 : t
    for (const u of [0, t, moving]) {
      const [x, y] = orbit(path, u)
      ctx.beginPath()
      ctx.fillStyle = blue
      ctx.arc(x, y, u === moving ? 2.6 : 3.7, 0, Math.PI * 2)
      ctx.strokeStyle = 'white'
      ctx.lineWidth = 1.75
      ctx.stroke()
      ctx.fill()
    }
  })
  ctx.globalAlpha = 1
  ctx.fillStyle = ink
  ctx.font = '10px Menlo,Consolas,monospace'
  for (let side = 0; side < 2; side++) {
    const x = side ? w - 72 : 72
    for (let j = 0; j < 7; j++) {
      ctx.globalAlpha = (0.27 + 0.3 * Number(j === 3)) * progress
      ctx.fillText(j === 3 ? '+' : '·', x, 48 + j * 12)
    }
  }
  ctx.globalAlpha = 1
}

export function Hemisphere({ active, skin, timing, signal = false }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current,
      ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || !active) return
    const scale = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(w * scale)
    canvas.height = Math.round(h * scale)
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    let frame = 0,
      last = -100,
      start = 0,
      shown = true
    function tick(time: number) {
      if (!ctx) return
      if (!start) start = time
      const elapsed = time - start
      const end = timing === 'brief' && elapsed >= 960
      if (time - last >= 50 || end) {
        last = time
        draw(
          ctx,
          skin,
          signal,
          timing === 'loop' ? elapsed / 3200 : 0,
          timing === 'brief' ? 1 - 0.44 * (1 - Math.min(1, elapsed / 960)) ** 3 : 1,
        )
      }
      if (!end) frame = requestAnimationFrame(tick)
    }
    function reset() {
      cancelAnimationFrame(frame)
      if (document.hidden || !shown) return
      if (timing === 'still') draw(ctx!, skin, signal, 0, 1)
      else frame = requestAnimationFrame(tick)
    }
    const observer = new IntersectionObserver(([entry]) => {
      shown = entry.isIntersecting
      reset()
    })
    // A visible pane should have a legible first frame even when IO is delayed.
    if (!document.hidden && canvas.getClientRects().length)
      draw(ctx, skin, signal, 0, timing === 'brief' ? 0.56 : 1)
    observer.observe(canvas)
    document.addEventListener('visibilitychange', reset)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      document.removeEventListener('visibilitychange', reset)
    }
  }, [active, skin, timing, signal])
  return <canvas className="dm-hemisphere" ref={ref} width={w} height={h} aria-hidden="true" />
}
