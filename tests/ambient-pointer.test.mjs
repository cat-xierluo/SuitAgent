// Offline component probe: fake DOM, canvas, effect lifecycle and animation clock.
// Run with Node 22: node --test tests/ambient-pointer.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { stripTypeScriptTypes } from 'node:module'

test('pointer field: input protection, bounded movement and lifecycle', () => {
  const source = fs.readFileSync('desktop/src/features/appearance/PointerField.tsx', 'utf8')
  const js = stripTypeScriptTypes(source, { mode: 'strip' })
    .replace("import { useEffect } from 'react'", '')
    .replace('export function PointerField', 'function PointerField') + '\nthis.PointerField = PointerField'
  let clock = 1000, id = 0, frames = new Map(), draws = 0, cleanup, canvases = [], traces = []
  class Element {
    constructor(kind = 'body', parent = null) {
      this.kind = kind; this.parent = parent; this.parentNode = null
      this.style = {}; this.dataset = {}; this.isConnected = false
    }
    closest(selector) {
      if (selector.includes('[data-private]')) {
        for (let p = this; p; p = p.parent) {
          const token = { input: 'input', textarea: 'textarea', select: 'select', editable: '[contenteditable]',
            editor: '.sa-editor-engine', private: '[data-private]' }[p.kind]
          if (token && selector.includes(token)) return p
        }
      }
      return null
    }
    appendChild(el) { el.parentNode = this; el.isConnected = true }
    remove() { this.parentNode = null; this.isConnected = false }
    setAttribute() {}
    getBoundingClientRect() { return { x: 0, y: 0 } }
  }
  const events = () => ({
    map: new Map(),
    addEventListener(k, fn) { if (!this.map.has(k)) this.map.set(k, new Set()); this.map.get(k).add(fn) },
    removeEventListener(k, fn) { this.map.get(k)?.delete(fn) },
    emit(k, event = {}) { for (const fn of this.map.get(k) || []) fn({ type: k, ...event }) },
  })
  const document = Object.assign(events(), {
    body: new Element(), hidden: false, documentElement: { dataset: {} },
    createElement() {
      const el = new Element('canvas')
      el.getContext = () => new Proxy({}, {
        get: (obj, key) => obj[key] ?? (() => {
          if (['fill', 'fillRect', 'fillText'].includes(key)) {
            draws++
            traces.push({ at: clock, transform: el.style.transform, alpha: obj.globalAlpha, layer: el })
          }
        }),
        set: (obj, key, value) => (obj[key] = value, true),
      })
      canvases.push(el); return el
    },
  })
  const window = events()
  const context = {
    document, window, Element, devicePixelRatio: 1, performance: { now: () => clock }, Math,
    requestAnimationFrame: fn => { const n = ++id; frames.set(n, fn); return n },
    cancelAnimationFrame: n => frames.delete(n),
    useEffect: fn => { cleanup = fn() },
  }
  vm.runInNewContext(js, context)
  const skin = { face: 'dots', id: 'matrix', focus: '#111', ink: '#222', accent: '#333', chars: '.' }
  const mount = mode => context.PointerField({ skin, mode })
  const event = (type, target, extra = {}) => document.emit(type, {
    target, isPrimary: true, pointerType: 'mouse', button: 0, buttons: 0, clientX: 120, clientY: 100, ...extra,
  })
  const advance = ms => { clock += ms; const work = [...frames.values()]; frames.clear(); work.forEach(fn => fn(clock)) }
  const settle = () => { let n = 0; while (frames.size && n < 100) { advance(16); n++ } return n }
  const connected = () => canvases.filter(c => c.isConnected)

  mount('follow')
  assert.equal(frames.size, 0)
  const before = draws
  event('pointermove', new Element())
  assert.equal(draws, before, 'events are merged until the animation frame')
  advance(16)
  assert.ok(draws > before)
  assert.equal(frames.size, 1)
  const initialTransform = connected()[0].style.transform
  const beforeBurst = draws
  for (let n = 0; n < 200; n++) event('pointermove', new Element(), { clientX: 300 + n })
  assert.equal(draws, beforeBurst, 'a burst performs no extra drawing before the frame')
  assert.equal(frames.size, 1, 'event bursts cannot multiply frames')
  advance(16)
  assert.equal(connected().length, 2, 'burst creates only one new wave')
  assert.ok(connected().some(el => el.style.transform === initialTransform), 'old wave stays in place')
  assert.ok(connected().some(el => el.style.transform === 'translate3d(387px,-12px,0)'), 'latest position is painted')
  assert.ok(settle() <= 14)
  assert.equal(frames.size, 0)
  const idle = draws; advance(1000); assert.equal(draws, idle)

  for (const kind of ['input', 'textarea', 'select', 'editable', 'editor', 'private']) {
    event('pointermove', new Element())
    advance(16)
    event('pointermove', new Element('child', new Element(kind)))
    assert.equal(frames.size, 0, kind)
    assert.equal(connected().length, 0, kind)
    const count = draws
    event('pointermove', new Element(kind)); event('pointerdown', new Element(kind))
    assert.equal(draws, count, kind)
  }
  let count = draws
  event('pointerdown', new Element()); event('pointerup', new Element())
  event('pointermove', new Element(), { buttons: 1 }); event('pointermove', new Element(), { pointerType: 'touch' })
  assert.equal(draws, count)
  assert.equal(frames.size, 0)
  event('pointermove', new Element()); document.hidden = true; document.emit('visibilitychange')
  assert.equal(frames.size, 0); assert.equal(connected().length, 0); document.hidden = false
  event('pointermove', new Element()); window.emit('blur')
  assert.equal(frames.size, 0); assert.equal(connected().length, 0)
  event('pointermove', new Element()); document.emit('pointercancel')
  assert.equal(frames.size, 0); assert.equal(connected().length, 0)
  event('pointermove', new Element()); document.emit('pointerout', { relatedTarget: null })
  assert.equal(frames.size, 0); assert.equal(connected().length, 0)
  event('pointermove', new Element()); cleanup()
  assert.equal(frames.size, 0); assert.equal(connected().length, 0)
  assert.equal([...document.map.values()].reduce((n, s) => n + s.size, 0), 0)
  assert.equal([...window.map.values()].reduce((n, s) => n + s.size, 0), 0)
  for (const mode of ['off', 'click']) {
    mount(mode); count = draws; event('pointermove', new Element()); event('pointerdown', new Element())
    assert.equal(draws, count, mode); assert.equal(frames.size, 0, mode)
  }
  mount('vivid'); count = draws; event('pointermove', new Element()); advance(16); assert.ok(draws > count)
  assert.ok(settle() <= 18); cleanup()
  mount('follow'); count = draws; event('pointermove', new Element()); advance(16); assert.ok(draws > count); cleanup()

  for (const mode of ['follow', 'vivid']) {
    for (const path of [[100, 180, 260, 340, 420], [120, 128, 136, 144, 152, 160, 168, 176, 184, 192, 200], [100, 180, 260, 180, 100]]) {
      mount(mode); traces = []
      for (const x of path) {
        event('pointermove', new Element(), { clientX: x })
        const beforeFrame = draws
        advance(path.length === 11 ? 16 : 32)
        assert.ok(draws - beforeFrame <= 6 * 289, 'drawing per frame is bounded')
        assert.ok(connected().length <= 6, 'at most six waves')
        assert.ok(frames.size <= 1, 'at most one scheduled frame')
      }
      const painted = new Set(traces.map(t => t.transform))
      const expected = path.length === 11 ? path.filter((_, i) => i % 2 === 0) : path
      for (const x of new Set(expected)) assert.ok(painted.has(`translate3d(${x - 112}px,-12px,0)`), `${mode}: ${x}`)
      if (path[0] === path.at(-1)) {
        for (const x of [100, 180]) {
          const atPosition = traces.filter(t => t.transform === `translate3d(${x - 112}px,-12px,0)`)
          assert.ok(new Set(atPosition.map(t => t.layer)).size >= 2, `return to ${x} starts a new wave`)
        }
      }
      const first = `translate3d(${path[0] - 112}px,-12px,0)`
      const firstFrames = traces.filter(t => t.transform === first)
      const times = [...new Set(firstFrames.map(t => t.at))]
      if (times.length > 1 && path[0] !== path.at(-1)) {
        const maxAlpha = time => Math.max(...firstFrames.filter(t => t.at === time).map(t => t.alpha))
        assert.ok(maxAlpha(times.at(-1)) < maxAlpha(times[0]), 'old wave fades without following')
      }
      assert.ok(settle() <= 18)
      assert.equal(connected().length, 0)
      const idleDraws = draws; advance(1000); assert.equal(draws, idleDraws)
      cleanup()
    }
  }
  mount('follow')
  for (const x of [100, 180, 260]) { event('pointermove', new Element(), { clientX: x }); advance(16) }
  assert.equal(connected().length, 3)
  event('pointermove', new Element(), { clientX: 340 })
  event('pointermove', new Element('input'))
  assert.equal(connected().length, 0); assert.equal(frames.size, 0)
  count = draws; advance(300); assert.equal(draws, count, 'input clears every wave and pending sample')
  cleanup()
})
