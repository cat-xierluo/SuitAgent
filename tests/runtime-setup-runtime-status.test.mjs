import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createScanGate,
  runtimeReady,
  runtimeStatus,
} from '../desktop/src/features/connections/runtimeStatus.ts'

const profile = { id: 'saved', revision: 2, kind: 'harness', harnessId: 'codex', path: '/fictional/codex' }
const match = { profileId: 'saved', revision: 2, state: 'matched' }
test('only fresh matching identity enables a saved harness', () => {
  assert.equal(runtimeReady(profile, false, false, [match]), true)
  assert.equal(runtimeStatus(profile, true, false, [match]), 'checking')
  assert.equal(runtimeStatus(profile, false, true, [match]), 'failed')
  for (const state of ['missing', 'changed', 'unavailable', 'unknown']) {
    assert.equal(runtimeReady(profile, false, false, [{ ...match, state }]), false)
  }
  assert.equal(runtimeReady(profile, false, false, []), false)
  assert.equal(runtimeReady(profile, false, false, [null]), false)
  assert.equal(runtimeReady(profile, false, false, [{ ...match, revision: 1 }]), false)
  assert.equal(runtimeReady({ ...profile, id: 'new' }, false, false, [match]), false)
  assert.equal(runtimeReady({ ...profile, kind: 'api' }, true, true, []), true)
})

test('late scan cannot overwrite a newer scan or a save invalidation', async () => {
  const gate = createScanGate()
  let resolveOld
  const old = new Promise((resolve) => {
    resolveOld = resolve
  })
  let visible = ''
  const oldVersion = gate.begin()
  const pending = old.then((value) => {
    if (gate.current(oldVersion)) visible = value
  })
  const latest = gate.begin()
  if (gate.current(latest)) visible = 'new'
  resolveOld('old')
  await pending
  assert.equal(visible, 'new')
  gate.begin()
  assert.equal(gate.current(latest), false)
})
