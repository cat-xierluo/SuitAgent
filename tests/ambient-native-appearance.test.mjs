// Runs only the appearance fragment of the native fixture against a synthetic DOM.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const source = fs.readFileSync(new URL('./native.js', import.meta.url), 'utf8')
const start = source.indexOf('    const initialLook = document.documentElement.dataset.skin')
const end = source.indexOf("    await click('.dt-arrange')", start)
assert.ok(start >= 0 && end > start, 'appearance fragment boundaries')
const fragment = source.slice(start, end)
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor

async function exercise(oldDisplay, reduced = false) {
  const key = 'suitagent.appearance.v1'
  class Storage {
    constructor() { this.data = new Map(); this.writes = [] }
    getItem(k) { return this.data.get(k) ?? null }
    setItem(k, value) { this.writes.push([k, value]); this.data.set(k, String(value)) }
    removeItem(k) { this.data.delete(k) }
  }
  const localStorage = new Storage()
  if (oldDisplay !== null) localStorage.data.set(key, oldDisplay)
  let saved = oldDisplay === null ? { look: 'matrix', timing: 'brief', pointer: 'follow' } : JSON.parse(oldDisplay)
  let pending
  const face = { jade: 'blocks', seal: 'cut', amber: 'type', nebula: 'dots', ascii: 'type', matrix: 'dots' }
  const labels = { '青瓷光栅': 'jade', '朱砂印点': 'seal', '琥珀终端': 'amber', '紫夜星图': 'nebula',
    '墨蓝字符': 'ascii', '蓝色点阵': 'matrix' }
  const document = { documentElement: { dataset: {} } }
  const reflect = choice => {
    document.documentElement.dataset.skin = choice.look
    document.documentElement.dataset.motion = reduced ? 'still' : choice.timing
    document.documentElement.dataset.pointer = reduced || choice.timing === 'still' ? 'off' : choice.pointer
  }
  reflect(saved)
  const draftInput = { value: '青禾案进度怎么样了？' }
  const checks = []
  const checked = (condition, label) => { assert.ok(condition, label); checks.push(label) }
  const all = selector => {
    if (selector === '.dm-picks button') return Array.from({ length: 6 }, () => ({}))
    if (selector === '.dm-picks') return [{ innerText: '' }]
    if (selector === '.sa-nav .sa-glyph') return [{ dataset: { face: face[document.documentElement.dataset.skin] } }]
    return []
  }
  const click = async (selector, text = '') => {
    if (selector === '.dm-trigger') { pending = { ...saved }; reflect(pending); return }
    if (selector === '.dm-picks button') { pending.look = labels[text]; assert.ok(pending.look); reflect(pending); return }
    const target = selector.match(/^\.dm-picks button\[data-tone="(.*?)"\]$/)
    if (target) { pending.look = target[1]; reflect(pending); return }
    if (selector === '.dm-modes button') { pending.timing = text === '静止' ? 'still' : 'brief'; reflect(pending); return }
    if (selector === '.dm-pointer-modes button') {
      assert.ok(['增强', '移动轻拨'].includes(text), 'fixture must use an existing option')
      pending.pointer = text === '增强' ? 'vivid' : 'follow'; reflect(pending); return
    }
    if (selector === '.sa-modal .sa-actions button') {
      if (text === '完成' && JSON.stringify(pending) !== JSON.stringify(saved)) {
        localStorage.setItem(key, JSON.stringify(pending)); saved = { ...pending }
      }
      pending = undefined; reflect(saved); return
    }
    throw Error('unexpected click ' + selector)
  }
  const find = async selector => {
    if (selector === '.ah-compose textarea') return draftInput
    if (selector === '.dm-sky canvas') return { getContext: () => ({ getImageData: () => ({ data: [1] }) }) }
    throw Error('unexpected find ' + selector)
  }
  const wait = async (predicate, message) => assert.ok(await predicate(), message)
  const run = new AsyncFunction('document', 'localStorage', 'displayKey', 'oldDisplay', 'draftInput',
    'click', 'all', 'find', 'wait', 'checked', 'matchMedia', fragment)
  const originalMethod = Object.getPrototypeOf(localStorage).setItem
  const originalRemove = Object.getPrototypeOf(localStorage).removeItem
  await run(document, localStorage, key, oldDisplay, draftInput, click, all, find, wait, checked, () => ({ matches: reduced }))
  assert.equal(localStorage.getItem(key), oldDisplay, 'original storage restored')
  assert.equal(Object.getPrototypeOf(localStorage).setItem, originalMethod, 'storage method restored')
  assert.equal(Object.getPrototypeOf(localStorage).removeItem, originalRemove, 'storage removal restored')
  assert.equal(saved.look, oldDisplay === null ? 'matrix' : JSON.parse(oldDisplay).look)
  assert.ok(checks.includes('未修改外观不写入'))
  assert.ok(checks.includes('取消外观预览不写入'))
  assert.ok(checks.includes('明确修改后只保存一次显示偏好'))
  return { checks, writes: localStorage.writes }
}

test('appearance fixture: empty and legacy click preferences are restored', async () => {
  const empty = await exercise(null)
  assert.equal(empty.writes.length, 2, 'one explicit change and one UI restore')
  const legacy = JSON.stringify({ look: 'ascii', timing: 'brief', pointer: 'click' }, null, 2)
  const saved = await exercise(legacy)
  assert.ok(saved.checks.includes('旧点击偏好保持原值'))
  assert.equal(JSON.parse(saved.writes[0][1]).pointer, 'click')
  assert.equal(saved.writes.length, 3, 'explicit change, UI restore and exact byte restoration')
  await exercise(legacy, true)
})
