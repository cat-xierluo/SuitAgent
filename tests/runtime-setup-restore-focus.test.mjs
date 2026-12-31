import { test } from 'node:test'
import assert from 'node:assert/strict'
import { restoreFocus } from '../desktop/src/features/connections/restoreFocus.ts'

function element({ connected = true, disabled = false, inert = false } = {}) {
  return {
    isConnected: connected,
    matches: () => disabled,
    closest: () => inert,
    focused: false,
    focus() {
      this.focused = true
    },
  }
}
test('returns focus to live enabled trigger, otherwise to connected fallback', () => {
  const trigger = element(),
    fallback = element()
  restoreFocus(trigger, fallback)
  assert.equal(trigger.focused, true)
  assert.equal(fallback.focused, false)
  for (const props of [{ connected: false }, { disabled: true }, { inert: true }]) {
    const old = element(props),
      next = element()
    restoreFocus(old, next)
    assert.equal(old.focused, false)
    assert.equal(next.focused, true)
  }
  assert.doesNotThrow(() => restoreFocus(null, null))
})
