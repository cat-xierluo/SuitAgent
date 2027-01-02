import test from 'node:test'
import assert from 'node:assert/strict'
import {
  legalTools,
  loadPins,
  movePin,
  pinsKey,
  readPins,
  reorderPin,
  savePins,
  togglePin,
} from '../desktop/src/features/legal-toolbox/quickToolPreferences.ts'

test('快捷工具只保存已知 ID、保持无固定状态及顺序', () => {
  assert.deepEqual(readPins(null), ['period', 'fee', 'interest', 'delay'])
  assert.deepEqual(readPins('[]'), [])
  assert.deepEqual(readPins('["fee","unknown","period","fee",{"case":"example"},"delay"]'), [
    'fee',
    'period',
    'delay',
  ])
  assert.deepEqual(readPins('{"unknown":"value"}'), readPins(null))
  assert.deepEqual(readPins('invalid'), readPins(null))
  assert.equal(new Set(legalTools.map((x) => x.id)).size, legalTools.length)
  assert.deepEqual(togglePin(['fee'], 'period'), ['fee', 'period'])
  assert.deepEqual(togglePin(['fee', 'period'], 'fee'), ['period'])
  assert.deepEqual(togglePin(['fee'], 'unknown'), ['fee'])
  assert.deepEqual(movePin(['fee', 'period', 'delay'], 'period', -1), ['period', 'fee', 'delay'])
  assert.deepEqual(movePin(['fee', 'period', 'delay'], 'period', 1), ['fee', 'delay', 'period'])
  assert.deepEqual(movePin(['fee', 'period'], 'fee', -1), ['fee', 'period'])
  assert.deepEqual(movePin(['fee', 'period'], 'period', 1), ['fee', 'period'])
  assert.deepEqual(reorderPin(['fee', 'period', 'delay'], 'delay', 'fee'), ['delay', 'fee', 'period'])
  assert.deepEqual(reorderPin(['fee', 'period', 'delay'], 'fee', 'delay'), ['period', 'delay', 'fee'])
  assert.deepEqual(reorderPin(['fee', 'period'], 'unknown', 'fee'), ['fee', 'period'])
})

test('个人和演示固定项分离，写入失败仍可在当前窗口使用', () => {
  const prior = globalThis.window
  const storage = new Map()
  let fail = false
  const persona = pinsKey(false),
    demo = pinsKey(true)
  globalThis.window = {
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem(key, value) {
        if (fail) throw Error('fixture unavailable')
        storage.set(key, value)
      },
    },
  }
  try {
    savePins(persona, ['fee', 'period'])
    savePins(demo, [])
    assert.equal(storage.get(persona), '["fee","period"]')
    assert.equal(storage.get(demo), '[]')
    assert.deepEqual(loadPins(persona), ['fee', 'period'])
    assert.deepEqual(loadPins(demo), [])
    fail = true
    savePins(persona, ['delay'])
    assert.deepEqual(loadPins(persona), ['delay'])
    assert.deepEqual(loadPins(demo), [])
    assert.equal(storage.get(persona), '["fee","period"]')
    fail = false
    savePins(persona, ['interest'])
    assert.deepEqual(loadPins(persona), ['interest'])
    assert.equal(storage.get(persona), '["interest"]')
  } finally {
    globalThis.window = prior
  }
})

test('LPR 历史查询新增但不改变旧固定项，显式固定后仅保存 ID', () => {
  const old = ['delay', 'fee', 'period', 'interest']
  assert.equal(legalTools.find(({ id }) => id === 'lpr')?.label, 'LPR 历史查询')
  assert.deepEqual(readPins(null), ['period', 'fee', 'interest', 'delay'])
  assert.deepEqual(readPins(JSON.stringify(old)), old)
  assert.deepEqual(readPins('[]'), [])
  assert.deepEqual(togglePin(old, 'lpr'), [...old, 'lpr'])
  assert.deepEqual(togglePin([...old, 'lpr'], 'lpr'), old)
  assert.deepEqual(readPins('["delay","lpr", "lpr", {"date":"2026-12-31"}]'), ['delay', 'lpr'])
})

test('国家赔偿工具可显式固定，保持既有默认和 LPR 固定偏好', () => {
  const old = ['delay', 'fee', 'lpr']
  assert.deepEqual(readPins(null), ['period', 'fee', 'interest', 'delay'])
  assert.deepEqual(readPins(JSON.stringify(old)), old)
  assert.equal(legalTools.find(({ id }) => id === 'liberty-compensation')?.label, '国家赔偿人身自由估算')
  assert.deepEqual(togglePin(old, 'liberty-compensation'), [...old, 'liberty-compensation'])
  assert.deepEqual(readPins('["liberty-compensation","lpr","liberty-compensation",{"date":"2026-12-31"}]'), [
    'liberty-compensation',
    'lpr',
  ])
})

test('民事伤残与死亡基础金额可显式固定，既有默认和独立工具不变', () => {
  const old = ['delay', 'fee', 'lost-income', 'employment-compensation']
  assert.equal(
    legalTools.find(({ id }) => id === 'civil-compensation')?.label,
    '民事人身损害伤残与死亡赔偿基础估算',
  )
  assert.deepEqual(readPins(null), ['period', 'fee', 'interest', 'delay'])
  assert.deepEqual(readPins(JSON.stringify(old)), old)
  assert.deepEqual(togglePin(old, 'civil-compensation'), [...old, 'civil-compensation'])
  assert.deepEqual(togglePin([...old, 'civil-compensation'], 'civil-compensation'), old)
  assert.deepEqual(readPins('["civil-compensation", {"annual":"50000"}, "civil-compensation"]'), [
    'civil-compensation',
  ])
})

test('标准工时加班工资工具显式固定且默认不变', () => {
  const old = ['delay', 'civil-compensation', 'employment-compensation']
  assert.equal(legalTools.find(({ id }) => id === 'overtime-pay')?.label, '标准工时加班工资估算')
  assert.deepEqual(readPins(null), ['period', 'fee', 'interest', 'delay'])
  assert.deepEqual(readPins(JSON.stringify(old)), old)
  assert.deepEqual(togglePin(old, 'overtime-pay'), [...old, 'overtime-pay'])
  assert.deepEqual(togglePin([...old, 'overtime-pay'], 'overtime-pay'), old)
  assert.deepEqual(readPins('["overtime-pay",{"salary":"17400"},"overtime-pay"]'), ['overtime-pay'])
})
