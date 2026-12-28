import test from 'node:test'
import assert from 'node:assert/strict'
import {
  storageKey,
  normalize,
  readLayout,
  persistLayout,
  windowLayout,
  layouts,
  tiles,
  place,
  removeTile,
  shiftTile,
  resize,
} from '../desktop/src/features/agent-home/layout.ts'
import { preference, initial, skins } from '../desktop/src/features/appearance/design.ts'
test('桌面布局只存已知模块和尺寸，个人与演示隔离', () => {
  assert.notEqual(storageKey(true), storageKey(false))
  for (const bad of ['{', 'null', '[]', '[{"id":"fake"}]', '[{"id":"review"}]'])
    assert.deepEqual(readLayout(bad), layouts.default)
  const raw = [
    { id: 'agent', prompt: 'private', wide: false },
    { id: 'agent' },
    { id: 'review', path: 'private' },
    { id: 'unknown' },
  ]
  assert.deepEqual(normalize(raw), [
    { id: 'agent', wide: true, tall: false },
    { id: 'review', wide: false, tall: false },
  ])
  assert.deepEqual(removeTile(normalize(raw), 'agent'), normalize(raw))
})
test('桌面拖放和键盘前后移动不会丢模块、重复或修改原布局', () => {
  for (const list of Object.values(layouts)) {
    const before = JSON.stringify(list)
    for (const id of tiles)
      for (let slot = 0; slot <= list.length; slot++) {
        const next = place(list, id, slot)
        assert.deepEqual(new Set(next.map((t) => t.id)), new Set([...list.map((t) => t.id), id]))
        assert.equal(next.length, new Set(next.map((t) => t.id)).size)
        assert.deepEqual(normalize(next), next)
        assert.equal(next[next.findIndex((t) => t.id === id)].id, id)
        const at = list.findIndex((t) => t.id === id)
        assert.equal(
          next.findIndex((t) => t.id === id),
          slot - (at >= 0 && at < slot ? 1 : 0),
        )
      }
    for (let i = 0; i < list.length - 1; i++) {
      const item = list[i]
      const moved = shiftTile(list, item.id, 1)
      assert.equal(moved[i + 1].id, item.id)
      assert.deepEqual(shiftTile(moved, item.id, -1), list)
    }
    assert.equal(JSON.stringify(list), before)
  }
})
test('桌面尺寸与移除相互独立，交办框可压缩但始终占整行', () => {
  const next = resize(layouts.default, 'review', { wide: true, tall: true })
  assert.ok(next[2].wide && next[2].tall)
  assert.equal(removeTile(next, 'review').length, 2)
  assert.equal(resize(next, 'agent', { wide: false, tall: false })[0].wide, true)
  assert.deepEqual(shiftTile(next, 'agent', -1), next)
})
test('原纸面偏好安全回退到点阵，动效和指针设置独立', () => {
  assert.deepEqual(preference(null), initial)
  assert.deepEqual(preference('{'), initial)
  assert.deepEqual(preference('{"look":"paper","timing":"still"}'), { ...initial, timing: 'still' })
  assert.equal(skins.length, 6)
  assert.equal(new Set(skins.map((s) => s.art)).size, 6)
  for (const s of skins) {
    const v = { look: s.id, timing: 'loop', pointer: 'click' }
    assert.deepEqual(preference(JSON.stringify(v)), v)
  }
})

test('无浏览器存储时同窗重进桌面保留布局，另一模式不受影响', () => {
  const key = storageKey(true)
  const other = storageKey(false)
  const next = persistLayout(key, layouts.writing)
  assert.ok(next.temporary)
  assert.deepEqual(windowLayout(key), next)
  assert.deepEqual(windowLayout(other).tiles, layouts.default)
})
