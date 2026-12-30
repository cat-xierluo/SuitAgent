import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const {
  connectionLabel,
  connectionLabelConflict,
  connectionMarker,
  connectionSnapshot,
  safeConnectionName,
  snapshotLabel,
  setLanguage,
} = await import(pathToFileURL(process.env.RUNTIME_LABEL_BUNDLE).href)

const a = { id: 'aaaa3333-0000-4000-8000-123456789abc', name: '同名' }
const b = { id: 'bbbb3333-0000-4000-8000-123456789abc', name: '同名' }
const c = { id: 'cccc3333-0000-4000-8000-123456789abc', name: '同名' }

test('markers remain bound to each ID after membership, order, rename and status change', () => {
  setLanguage('zh-CN')
  const all = [a, b, c]
  const original = connectionLabel(b, all)
  assert.equal(connectionLabel(b, [c, b]), original)
  assert.equal(connectionLabel(b, [{ id: 'earlier', name: '同名' }, c, b, a]), original)
  const renamed = { ...b, name: '另一名称', status: 'disabled' }
  assert(connectionLabel(renamed, [a, c, renamed]).endsWith(connectionMarker(b.id)))
  assert.equal(connectionLabel(b, all), original)
  assert.notEqual(connectionLabel(c, [a, c]), original)
  assert(!original.includes(b.id))
})

test('other IDs, prefixed key-like names and paths use safe fallback in three languages', () => {
  setLanguage('zh-CN')
  for (const name of [
    `普通前缀 ${a.id} 后缀`,
    '虚构 sk-example-only-12',
    'prefix pk-fictional-only',
    '普通前缀 XYZabcdefghijklmnopqrst',
    'https://lab.invalid/secret?x=dummy',
    '/fictional/private/path',
    '192.168.10.20',
    'internal.example',
  ]) {
    assert.equal(safeConnectionName(name, b.id, [a, b, c]), '已保存接入')
  }
  const saved = connectionSnapshot({ ...b, name: `普通前缀 ${a.id}` }, [a, b, c])
  for (const [locale, fallback] of [
    ['zh-CN', '已保存接入'],
    ['en-US', 'Saved connection'],
    ['ja-JP', '保存済みの接続'],
  ]) {
    setLanguage(locale)
    const label = snapshotLabel(saved)
    assert(label.includes(fallback), label)
    assert(label.includes(connectionMarker(b.id)), label)
    assert(!label.includes(a.id) && !label.includes(b.id))
  }
  setLanguage('zh-CN')
})

test('historical snapshot remains the original after renaming and a new selection', () => {
  const original = connectionSnapshot(b, [a, b, c])
  const initial = snapshotLabel(original)
  assert.equal(snapshotLabel(original), initial)
  assert.notEqual(snapshotLabel(original), connectionLabel(c, [a, c]))
  assert.equal(snapshotLabel(original), initial)
})

test('duplicate display markers are classified as conflict rather than selected', () => {
  assert.equal(connectionLabelConflict(a, [a, b]), false)
  assert.equal(connectionLabelConflict(a, [a, { ...a, name: '模拟冲突' }]), true)
  assert.equal(
    connectionLabelConflict(a, [a, b], () => '模拟相同标记'),
    true,
  )
})
