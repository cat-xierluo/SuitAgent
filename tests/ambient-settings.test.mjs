// Exercises the production provider with simulated hooks, storage and media queries.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'

const ts = createRequire(import.meta.url)('typescript')
const translations = JSON.parse(fs.readFileSync('desktop/src/i18n/catalog/home.json', 'utf8'))
let globals = {}
function compile(path, requireFn) {
  const source = fs.readFileSync(path, 'utf8')
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const module = { exports: {} }
  vm.runInNewContext(js, { module, exports: module.exports, require: requireFn, ...globals }, { filename: path })
  return module.exports
}
const design = compile('desktop/src/features/appearance/design.ts', () => { throw Error('unexpected import') })

function setup(raw, reduced = false, locale = 0) {
  let stored = raw, writes = 0, states = [], cursor = 0, effectRuns = 0, change, failures = 0
  const media = { matches: reduced, addEventListener: (_, fn) => { change = fn }, removeEventListener() {} }
  globals = {
    localStorage: { getItem: () => stored, setItem: (_, value) => {
      writes++
      if (failures > 0) { failures--; throw Error('synthetic storage failure') }
      stored = value
    } },
    matchMedia: () => media,
  }
  const tr = (key, params = {}) => {
    const text = locale ? translations[key]?.[locale - 1] || key : key
    return text.replace(/\{(\w+)\}/g, (_, name) => params[name] ?? '')
  }
  const jsx = (type, props) => ({ type, props: props || {} })
  const react = {
    createContext: () => ({ Provider: 'provider' }), useContext: () => ({}),
    useState(init) {
      const n = cursor++
      if (!(n in states)) states[n] = typeof init === 'function' ? init() : init
      return [states[n], value => { states[n] = typeof value === 'function' ? value(states[n]) : value }]
    },
    useEffect(fn) { if (effectRuns++ === 0) fn() }, useLayoutEffect() {},
  }
  const mod = compile('desktop/src/features/appearance/index.tsx', name => {
    if (name === 'react') return react
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx }
    if (name === './design') return design
    if (name === '../../i18n') return { t: tr }
    if (name === '../../icons') return new Proxy({ IconStyle: { Provider: 'icons' } }, { get: (o, k) => o[k] || String(k) })
    if (name === '../../shared') return { Modal: 'modal' }
    if (name === './Hemisphere') return { Hemisphere: 'hemisphere' }
    if (name === './PointerField') return { PointerField: 'pointer' }
    if (name === './MenuLayer') return { MenuLayer: 'menu' }
    if (name.endsWith('.css')) return {}
    throw Error('unexpected import ' + name)
  })
  const nodes = root => {
    const out = []
    const visit = x => {
      if (Array.isArray(x)) return x.forEach(visit)
      if (!x || typeof x !== 'object') return
      out.push(x); visit(x.props?.children)
    }
    visit(root); return out
  }
  const render = () => { cursor = 0; return mod.AppearanceProvider({ children: 'child' }) }
  let root = render()
  const refresh = () => { root = render() }
  const group = name => nodes(root).find(x => x.props?.role === 'group' && x.props['aria-label'] === tr(name))
  const buttons = name => nodes(group(name)).filter(x => x.type === 'button')
  const footer = label => nodes(root).find(x => x.type === 'button' &&
    (x.props.children === tr(label) || Array.isArray(x.props.children) && x.props.children.includes(tr(label))))
  return {
    get writes() { return writes }, get stored() { return stored },
    get pointer() { return nodes(root).find(x => x.type === 'pointer').props.mode },
    get warning() { return nodes(root).some(x => x.props?.role === 'status') },
    labels: () => buttons('鼠标反馈').map(x => x.props.children),
    selected: () => buttons('鼠标反馈').filter(x => x.props['aria-pressed']).map(x => x.props.children),
    disabled: () => buttons('鼠标反馈').every(x => x.props.disabled),
    open() { root.props.value.open(); refresh() },
    choose(groupName, label) {
      const button = buttons(groupName).find(x => x.props.children === tr(label))
      assert.ok(button); assert.equal(button.props.disabled, false)
      button.props.onClick(); refresh()
    },
    media(on) { media.matches = on; change(); refresh() },
    failNextWrite() { failures++ },
    done() { footer('完成').props.onClick(); refresh() },
    cancel() { footer('取消').props.onClick(); refresh() },
    t: tr,
  }
}

test('failed save remains visible and can be retried or cancelled', () => {
  const old = JSON.stringify({ look: 'matrix', timing: 'brief', pointer: 'click' })
  const ui = setup(old)
  ui.open(); ui.choose('鼠标反馈', '移动轻拨'); ui.failNextWrite(); ui.done()
  assert.equal(ui.writes, 1); assert.equal(ui.stored, old)
  assert.equal(ui.pointer, 'follow'); assert.equal(ui.warning, true)
  ui.done()
  assert.equal(ui.writes, 2); assert.equal(JSON.parse(ui.stored).pointer, 'follow')
  ui.open(); assert.equal(ui.pointer, 'follow'); assert.equal(ui.warning, false); ui.cancel()
  const reopened = setup(ui.stored); reopened.open(); assert.equal(reopened.pointer, 'follow')

  const cancel = setup(old)
  cancel.open(); cancel.choose('鼠标反馈', '移动轻拨'); cancel.failNextWrite(); cancel.done()
  assert.equal(cancel.warning, true); cancel.cancel(); cancel.open()
  assert.equal(cancel.pointer, 'click'); assert.equal(cancel.stored, old)
  assert.equal(cancel.warning, false); assert.equal(cancel.writes, 1)
  cancel.choose('鼠标反馈', '移动轻拨'); cancel.done()
  assert.equal(cancel.writes, 2); assert.equal(JSON.parse(cancel.stored).pointer, 'follow')
})

test('old click remains stored and appears still until an explicit saved change', () => {
  const old = JSON.stringify({ look: 'matrix', timing: 'brief', pointer: 'click' })
  const ui = setup(old)
  ui.open()
  assert.deepEqual(ui.labels(), ['静止反馈', '移动轻拨', '增强轻拨'])
  assert.deepEqual(ui.selected(), ['静止反馈'])
  assert.equal(ui.pointer, 'click')
  ui.cancel(); ui.open(); assert.equal(ui.writes, 0); assert.equal(ui.stored, old)
  ui.done(); assert.equal(ui.writes, 0); assert.equal(ui.stored, old)
  ui.open(); ui.choose('鼠标反馈', '移动轻拨')
  assert.equal(ui.pointer, 'follow'); assert.equal(ui.writes, 0)
  ui.cancel(); ui.open(); assert.equal(ui.pointer, 'click'); assert.equal(ui.stored, old)
  ui.choose('鼠标反馈', '移动轻拨'); ui.done()
  assert.equal(ui.writes, 1); assert.equal(JSON.parse(ui.stored).pointer, 'follow')
  ui.open(); assert.deepEqual(ui.selected(), ['移动轻拨']); ui.done(); assert.equal(ui.writes, 1)
  ui.open(); ui.choose('鼠标反馈', '增强轻拨'); ui.done()
  assert.equal(JSON.parse(ui.stored).pointer, 'vivid'); assert.equal(ui.writes, 2)
})

test('system and manual still mask feedback without changing stored preference', () => {
  const raw = JSON.stringify({ look: 'matrix', timing: 'brief', pointer: 'follow' })
  const ui = setup(raw)
  ui.open(); ui.media(true)
  assert.equal(ui.pointer, 'off'); assert.equal(ui.disabled(), true); assert.equal(ui.writes, 0)
  ui.media(false); assert.equal(ui.pointer, 'follow'); assert.equal(ui.writes, 0)
  ui.choose('界面动效', '静止')
  assert.equal(ui.pointer, 'off'); assert.equal(ui.disabled(), true)
  ui.choose('界面动效', '短动效'); assert.equal(ui.pointer, 'follow')
  ui.done(); assert.equal(ui.writes, 0); assert.equal(ui.stored, raw)
  ui.open(); ui.choose('界面动效', '静止'); ui.done()
  assert.equal(ui.writes, 1); assert.equal(JSON.parse(ui.stored).timing, 'still')
  assert.equal(JSON.parse(ui.stored).pointer, 'follow')
  ui.open(); ui.choose('界面动效', '短动效'); assert.equal(ui.pointer, 'follow')
  ui.cancel(); assert.equal(JSON.parse(ui.stored).timing, 'still'); assert.equal(ui.writes, 1)
})

test('three languages expose only the new movement choices', () => {
  const keys = ['静止反馈', '移动轻拨', '增强轻拨', '在这里移动，试一下{effect}轻拨。']
  for (const key of keys) {
    const owners = fs.readdirSync('desktop/src/i18n/catalog').filter(file => file.endsWith('.json'))
      .filter(file => Object.hasOwn(JSON.parse(fs.readFileSync('desktop/src/i18n/catalog/' + file, 'utf8')), key))
    assert.deepEqual(owners, ['home.json'], key)
  }
  for (const locale of [0, 1, 2]) {
    const ui = setup(JSON.stringify({ look: 'matrix', timing: 'brief', pointer: 'click' }), false, locale)
    ui.open()
    assert.deepEqual(ui.labels(), [ui.t('静止反馈'), ui.t('移动轻拨'), ui.t('增强轻拨')])
    assert.deepEqual(ui.selected(), [ui.t('静止反馈')])
    for (const key of keys) {
      if (locale) assert.ok(translations[key]?.[locale - 1], key)
    }
    assert.equal(ui.writes, 0)
  }
  for (const translated of translations['在这里移动，试一下{effect}轻拨。']) assert.match(translated, /\{effect\}/)
})
