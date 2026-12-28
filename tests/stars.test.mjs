import test from 'node:test'
import assert from 'node:assert/strict'
import { charts, choices, advance } from '../desktop/src/features/appearance/stars.ts'

for (const chart of charts) {
  test('小猫摘星 · ' + chart.title + ' 有解，不越线、不重复，退一步能恢复可选项', () => {
    const n = chart.points.length
    assert.equal(n, 7)
    for (const [a, b] of chart.lines) {
      assert.ok(a !== b && chart.points[a] && chart.points[b])
    }
    let wins = 0,
      deadEnds = 0
    function walk(path) {
      const available = choices(chart, path)
      assert.equal(new Set(available).size, available.length)
      if (!available.length) path.length === n ? wins++ : deadEnds++
      for (let i = -1; i <= n; i++) {
        const next = advance(chart, path, i)
        const last = path.at(-1)
        const allowed =
          !path.includes(i) && chart.lines.some((pair) => pair.includes(last) && pair.includes(i))
        if (!allowed) {
          assert.equal(next, path)
          continue
        }
        assert.deepEqual(next, [...path, i])
        assert.deepEqual(choices(chart, next.slice(0, -1)), available)
        walk(next)
      }
    }
    walk([0])
    assert.ok(wins > 0 && deadEnds > 0)
  })
}
