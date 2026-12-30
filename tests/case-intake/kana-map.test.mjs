import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Cross-check the complete Rust kana decomposition table against the JS
// engine's canonical decomposition; no native or system UI is opened.
const rust = readFileSync(new URL('../../crates/kernel/src/intake_receipts.rs', import.meta.url), 'utf8')
const table = rust.slice(
  rust.indexOf('let decomposition = match ch {'),
  rust.indexOf('_ => None,', rust.indexOf('let decomposition = match ch {')),
)
const entries = [...table.matchAll(/'([^'])' => Some\(\('([^'])', '\\u\{(3099|309a)\}'\)\),/g)]
const actual = new Map(
  entries.map(([, key, base, hex]) => [key, base + String.fromCodePoint(parseInt(hex, 16))]),
)
const expected = new Map()
for (const [start, end] of [
  [0x3041, 0x3096],
  [0x30a1, 0x30fa],
]) {
  for (let cp = start; cp <= end; cp++) {
    const ch = String.fromCodePoint(cp),
      decomposed = ch.normalize('NFD')
    if (decomposed !== ch) expected.set(ch, decomposed)
  }
}
assert.equal(expected.size, 56)
assert.deepEqual([...actual], [...expected])
console.log('PASS all 56 kana canonical mappings match JavaScript NFD')
