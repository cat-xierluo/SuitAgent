import assert from 'node:assert/strict'
import test from 'node:test'
import {
  guideStorageKey,
  guideTransition,
  initialGuide,
  loadGuide,
  readGuide,
  saveGuide,
} from '../desktop/src/features/agent-home/onboarding.ts'

test('引导进度仅存预设状态，个人与演示分开，损坏内容重新引导', () => {
  assert.notEqual(guideStorageKey(true), guideStorageKey(false))
  for (const raw of [
    null,
    '{',
    '{}',
    '[]',
    '{"step":99,"status":"active"}',
    '{"step":1,"status":"complete"}',
    '{"step":"2","status":"active"}',
  ]) {
    assert.deepEqual(readGuide(raw), initialGuide())
  }
  assert.deepEqual(readGuide('{"step":2,"status":"skipped","path":"private","prompt":"private"}'), {
    step: 2,
    status: 'skipped',
  })
})

test('先预览后模拟确认，不能跳到成果、提前完成或跳过确认', () => {
  let state = initialGuide()
  for (const action of ['back', 'finish', 'confirm-example'])
    assert.equal(guideTransition(state, action), state)
  for (let i = 0; i < 3; i++) state = guideTransition(state, 'next')
  assert.equal(state.step, 3)
  assert.equal(guideTransition(state, 'next'), state)
  assert.equal(guideTransition(state, 'finish'), state)
  state = guideTransition(state, 'confirm-example')
  assert.equal(state.step, 4)
  assert.equal(guideTransition(state, 'back').step, 3)
  const complete = guideTransition(state, 'finish')
  assert.equal(complete.status, 'complete')
  assert.deepEqual(guideTransition(complete, 'reopen'), initialGuide())
  const skipped = guideTransition({ step: 2, status: 'active' }, 'skip')
  assert.deepEqual(skipped, { step: 2, status: 'skipped' })
  assert.equal(guideTransition(skipped, 'next'), skipped)
  assert.deepEqual(guideTransition(skipped, 'reopen'), { step: 2, status: 'active' })
})

test('只写引导进度；本机存储不能使用时按模式保留当前窗口状态', () => {
  const personal = guideStorageKey(false),
    demo = guideStorageKey(true)
  const values = new Map()
  globalThis.window = {
    localStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    },
  }
  try {
    saveGuide(personal, { step: 2, status: 'skipped', prompt: 'private fixture' })
    assert.deepEqual([...values], [[personal, '{"step":2,"status":"skipped"}']])
    assert.deepEqual(loadGuide(demo), initialGuide())
    globalThis.window.localStorage.setItem = () => {
      throw Error('storage unavailable')
    }
    saveGuide(demo, { step: 3, status: 'active' })
    assert.deepEqual(loadGuide(demo), { step: 3, status: 'active' })
    assert.deepEqual(loadGuide(personal), { step: 2, status: 'skipped' })
  } finally {
    globalThis.window.localStorage.setItem = (key, value) => values.set(key, value)
    saveGuide(demo, initialGuide())
    delete globalThis.window
  }
})
