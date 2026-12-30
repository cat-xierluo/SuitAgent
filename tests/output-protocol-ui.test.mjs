import assert from 'node:assert/strict'
import test from 'node:test'
import {
  advertisedOutputProtocol,
  previewMatchesOutput,
} from '../desktop/src/features/connections/outputProtocol.ts'

test('只有匹配的单一内核能力才可选；旧内核、未知或模糊字段不能推断', () => {
  for (const [id, protocol] of [
    ['codex', 'codex-jsonl'],
    ['claude', 'claude-json'],
  ]) {
    const profile = { kind: 'harness', harnessId: id }
    assert.equal(advertisedOutputProtocol(profile), undefined)
    assert.equal(advertisedOutputProtocol({ ...profile, outputProtocols: [protocol] }), protocol)
    for (const value of [null, protocol, [], [protocol, protocol], [protocol, 'unknown'], ['unknown']])
      assert.equal(advertisedOutputProtocol({ ...profile, outputProtocols: value }), undefined)
    assert.equal(
      advertisedOutputProtocol({ ...profile, kind: 'api', outputProtocols: [protocol] }),
      undefined,
    )
  }
  assert.equal(
    advertisedOutputProtocol({ kind: 'harness', harnessId: 'dsh', outputProtocols: ['codex-jsonl'] }),
    undefined,
  )
})

test('预览格式必须和本人选择完全一致，旧文本缺省仍有效', () => {
  assert.equal(previewMatchesOutput(undefined, { kind: 'api' }), true)
  assert.equal(previewMatchesOutput(undefined, { kind: 'harness' }), true)
  for (const value of [null, 'text', 'codex-jsonl', 'unknown'])
    assert.equal(previewMatchesOutput(undefined, { kind: 'harness', outputProtocol: value }), false)
  assert.equal(previewMatchesOutput('codex-jsonl', { kind: 'harness', outputProtocol: 'codex-jsonl' }), true)
  assert.equal(previewMatchesOutput('codex-jsonl', { kind: 'api', outputProtocol: 'codex-jsonl' }), false)
  assert.equal(previewMatchesOutput('codex-jsonl', { kind: 'harness' }), false)
  assert.equal(previewMatchesOutput('codex-jsonl', { kind: 'harness', outputProtocol: 'claude-json' }), false)
})
