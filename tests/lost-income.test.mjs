import test from 'node:test'
import assert from 'node:assert/strict'
import {
  lostIncome,
  LostIncomeError,
  lostIncomeSources,
} from '../desktop/src/features/legal-toolbox/lost-income.ts'
import {
  legalTools,
  readPins,
  togglePin,
} from '../desktop/src/features/legal-toolbox/quickToolPreferences.ts'
import { messages } from '../desktop/src/i18n/catalog.ts'

const fixed = (expected, received) => ({ mode: 'fixed', expected, received })
const three = (annual, days, divisor) => ({ mode: 'three-years', annual, days, divisor })
const industry = (wage, days, divisor) => ({ mode: 'industry', wage, days, divisor })
const reject = (input, code, confirmed = true) =>
  assert.throws(
    () => lostIncome(input, confirmed),
    (e) => e instanceof LostIncomeError && e.code === code,
  )

test('固定收入只算同一期间实际差额，包含零和部分实收', () => {
  assert.deepEqual(lostIncome(fixed('1234.56', '234.55'), true), {
    mode: 'fixed',
    expected: '1234.56',
    received: '234.55',
    total: '1000.01',
  })
  assert.equal(lostIncome(fixed('0', '0'), true).total, '0.00')
  assert.equal(lostIncome(fixed('100.10', '100.1'), true).total, '0.00')
  assert.equal(lostIncome(fixed('9999999999999.99', '0.01'), true).total, '9999999999999.98')
  reject(fixed('10', '11'), 'negative-loss')
})

test('最近三年收入和手工核实的日数口径，整段有理数精确舍入', () => {
  assert.deepEqual(lostIncome(three(['36500', '73000', '109500'], '10', '365'), true), {
    mode: 'three-years',
    annualSum: '219000.00',
    days: 10,
    divisor: 365,
    total: '2000.00',
  })
  assert.equal(lostIncome(three(['1.00', '0', '0'], '3', '365'), true).total, '0.00')
  assert.equal(lostIncome(three(['0.01', '0', '0'], '3', '2'), true).total, '0.01')
  assert.equal(lostIncome(three(['100', '100', '100'], '0', '250'), true).total, '0.00')
  assert.equal(
    lostIncome(three(['9007199254740.99', '9007199254740.99', '9007199254740.99'], '1', '1'), true).total,
    '9007199254740.99',
  )
})

test('行业年工资仅使用显式口径，不内置地区工资或默认365', () => {
  assert.deepEqual(lostIncome(industry('100000', '10', '250'), true), {
    mode: 'industry',
    wage: '100000.00',
    days: 10,
    divisor: 250,
    total: '4000.00',
  })
  assert.equal(lostIncome(industry('0.01', '1', '2'), true).total, '0.01')
  assert.equal(lostIncome(industry('0.01', '1', '3'), true).total, '0.00')
  assert.equal(lostIncome(industry('1000', '9999999', '1'), true).total, '9999999000.00')
  assert.equal(lostIncome(industry('1000', '0', '366'), true).total, '0.00')
})

test('非法金额、无完整三年、缺日数和除数一律拒绝，不回退其他收入依据', () => {
  for (const amount of [
    '',
    '-1',
    '+1',
    '1e4',
    'NaN',
    'Infinity',
    '1,000',
    '.01',
    '1.234',
    '10000000000000',
    ' 10',
    '1\n',
  ])
    reject(fixed(amount, '0'), 'amount')
  for (const annual of [[], ['1', '2'], ['1', '2', '3', '4'], ['1', '', '2'], '123'])
    reject(three(annual, '2', '250'), 'amount')
  for (const days of ['', '-1', '1.2', '1e3', '10000000', '1\n']) reject(industry('1', days, '365'), 'days')
  for (const divisor of ['', '0', '-1', '367', '365.5', '1e2', '2\n'])
    reject(industry('1', '2', divisor), 'divisor')
})

test('每个收入分支均须显式确认，未确认不得提供结果', () => {
  for (const input of [fixed('1', '0'), three(['1', '2', '3'], '1', '365'), industry('1', '1', '365')])
    for (const confirmed of [false, 'true', 1, null, undefined])
      reject(input, 'confirmation', confirmed === undefined ? false : confirmed)
  reject({ mode: 'unsupported' }, 'mode')
})

test('官方法源和工具 ID，现有固定项不变，显式新增且仅保存 ID', () => {
  assert.deepEqual(lostIncomeSources, {
    civilCode: 'https://www.court.gov.cn/zixun/xiangqing/233181.html',
    interpretation: 'https://www.court.gov.cn/fabu/xiangqing/357071.html',
    effectiveFrom: '2022-05-01',
    checkedOn: '2027-01-02',
  })
  assert.equal(legalTools.find((x) => x.id === 'lost-income')?.label, '民事人身损害误工费估算')
  const old = ['period', 'fee', 'interest', 'delay']
  assert.deepEqual(readPins(null), old)
  assert.deepEqual(togglePin(old, 'lost-income'), [...old, 'lost-income'])
  assert.deepEqual(readPins('["lost-income",{"income":"1000"},"lost-income","liberty-compensation"]'), [
    'lost-income',
    'liberty-compensation',
  ])
  assert.deepEqual(messages['民事人身损害误工费估算'], [
    'Civil injury lost-income estimate',
    '民事人身損害の休業損害概算',
  ])
})
