import test from 'node:test'
import assert from 'node:assert/strict'
import {
  employmentCompensation,
  CompensationError,
  compensationSources,
} from '../desktop/src/features/legal-toolbox/employment-compensation.ts'
import {
  legalTools,
  readPins,
  togglePin,
} from '../desktop/src/features/legal-toolbox/quickToolPreferences.ts'
import { messages } from '../desktop/src/i18n/catalog.ts'
const input = (overrides = {}) => ({
  mode: 'economic',
  years: '0',
  remaining: 'under-six',
  average: '10000',
  minimum: '2500',
  localAverage: '9000',
  ...overrides,
})
const calculate = (overrides = {}) => employmentCompensation(input(overrides), true)
const reject = (overrides, code, confirmed = true) =>
  assert.throws(
    () => employmentCompensation(input(overrides), confirmed),
    (e) => e instanceof CompensationError && e.code === code,
  )

test('N: exact full-year, nonzero under-six-month and at-least-six-month brackets', () => {
  assert.equal(calculate().total, '5000.00')
  assert.equal(calculate({ remaining: 'six-or-more' }).total, '10000.00')
  assert.equal(calculate({ years: '1', remaining: 'none' }).total, '10000.00')
  assert.equal(calculate({ years: '1' }).total, '15000.00')
  assert.equal(calculate({ years: '1', remaining: 'six-or-more' }).total, '20000.00')
  reject({ years: '0', remaining: 'none' }, 'tenure')
})

test('minimum wage floor, no regional default; known zero average is not missing', () => {
  assert.equal(calculate({ average: '0' }).total, '1250.00')
  assert.equal(calculate({ average: '1000' }).minimumApplied, true)
  assert.equal(calculate({ average: '2500' }).minimumApplied, false)
  assert.equal(calculate({ average: '2500' }).base, '2500.00')
  reject({ minimum: '0' }, 'local-values')
  reject({ localAverage: '0' }, 'local-values')
  reject({ minimum: '27000.01' }, 'local-values')
})

test('only strictly above threefold wage triggers wage and year caps; equality is uncapped', () => {
  assert.deepEqual(calculate({ average: '27000.01', years: '13', remaining: 'none' }), {
    mode: 'economic',
    total: '324000.00',
    base: '27000.00',
    threshold: '27000.00',
    tenure: '13',
    payableTenure: '12',
    multiplier: 1,
    highWageCap: true,
    tenureCapped: true,
    minimumApplied: false,
  })
  assert.equal(calculate({ average: '27000', years: '13', remaining: 'none' }).total, '351000.00')
  assert.equal(calculate({ average: '26999.99', years: '15', remaining: 'none' }).total, '404999.85')
  assert.equal(calculate({ average: '27000.01', years: '11', remaining: 'six-or-more' }).tenureCapped, false)
  assert.equal(calculate({ average: '27000.01', years: '12' }).payableTenure, '12')
  assert.equal(calculate({ average: '27000.01', years: '11' }).total, '310500.00')
})

test('2N is an alternative; exact half-cent only rounded at final display', () => {
  assert.equal(
    calculate({ mode: 'unlawful', years: '13', remaining: 'none', average: '27000.01' }).total,
    '648000.00',
  )
  assert.equal(calculate({ mode: 'unlawful', average: '10000.03' }).total, '10000.03')
  assert.equal(calculate({ average: '10000.03' }).total, '5000.02')
  assert.equal(
    calculate({
      mode: 'unlawful',
      years: '99',
      remaining: 'six-or-more',
      average: '9999999999999.99',
      localAverage: '9999999999999.99',
    }).total,
    '1999999999999998.00',
  )
})

test('explicit affirmation and malformed input fail closed, no silent defaults', () => {
  for (const confirmed of [false, null, undefined, 'true', 1])
    reject({}, 'confirmation', confirmed === undefined ? false : confirmed)
  for (const value of ['', '-1', '+1', '1e1', '1.1', '100', ' 1', '1\n', 1]) reject({ years: value }, 'years')
  for (const value of ['', 'invalid', '6', null]) reject({ remaining: value }, 'remaining')
  for (const value of ['', 'N', '2N', 'both', null]) reject({ mode: value }, 'mode')
  for (const field of ['average', 'minimum', 'localAverage']) {
    for (const value of [
      '',
      '-1',
      '+1',
      '1e2',
      '1,000',
      '1.234',
      '.01',
      '10000000000000',
      'NaN',
      'Infinity',
      '1\n',
      ' 1',
      1,
    ])
      reject({ [field]: value }, 'amount')
  }
})

test('single shared catalog, unchanged defaults, no saved amounts, official source metadata and translations', () => {
  const id = 'employment-compensation'
  assert.equal(legalTools.filter((x) => x.id === id).length, 1)
  const old = ['period', 'fee', 'interest', 'delay']
  assert.deepEqual(readPins(null), old)
  assert.deepEqual(togglePin(old, id), [...old, id])
  assert.deepEqual(readPins(JSON.stringify([id, { average: '1000' }, id, 'lost-income'])), [
    id,
    'lost-income',
  ])
  assert.equal(compensationSources.scopeFrom, '2008-01-01')
  assert.equal(compensationSources.regulationEffectiveFrom, '2008-09-18')
  assert.match(compensationSources.laborContractLaw, /^https:\/\/www\.samr\.gov\.cn\//)
  assert.match(compensationSources.implementingRegulation, /^https:\/\/rsj\.sh\.gov\.cn\//)
  for (const key of [
    '经济补偿与违法解除赔偿金估算',
    '经济补偿（N）',
    '违法解除或终止赔偿金（2N）',
    '本人已核实的计算口径',
    '请选择剩余期间',
    '计算补偿或赔偿参考',
  ]) {
    assert.equal(messages[key].length, 2)
    assert.ok(messages[key].every((x) => x.length > 0 && x !== key))
  }
})
