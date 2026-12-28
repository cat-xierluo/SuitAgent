import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { client } from './support.mjs'

const bind = ({ id, taskId, revision }) => ({ id, taskId, revision })

test('选段更正绑定原案原版、本人换依据、历史与权限', (t) => {
  const { req: q } = client(t)
  const [m, other] = q('matter.list')
  const branchId = m.branches.find((b) => !b.done).id
  const otherBranch = m.branches.find((b) => b.id !== branchId && !b.done)?.id
  const sampleRef = m.records.find((r) => r.reference?.page === 2).reference
  const ref = { ...sampleRef, path: '01 证据/仅任务引用的回单.pdf' }
  copyFileSync(join(m.path, sampleRef.path), join(m.path, ref.path))
  const path = '02 文书/答复稿-v2.docx'
  const doc = q('file.read', { id: m.id, path })
  const correction = { path, version: doc.version, quote: '三、据此，买方已签收全部设备并完成技术验收。' }
  const request = {
    id: m.id,
    branchId,
    roleId: 'research',
    prompt: '请对照所选依据原页核对工作稿选段，指出需本人判断的差异。',
    requestId: 'correction-1',
    reference: { path: ref.path, version: ref.version, page: 2 },
    correction,
  }
  assert.match(
    q(
      'agent.assign',
      { ...request, requestId: 'bad-quote', correction: { ...correction, quote: '不存在的选段' } },
      undefined,
      true,
    ),
    /选|正文/,
  )
  assert.match(
    q(
      'agent.assign',
      { ...request, requestId: 'ambiguous', correction: { ...correction, quote: '。' } },
      undefined,
      true,
    ),
    /不唯一/,
  )
  const task = q('agent.assign', request)
  assert.equal(q('agent.assign', request).taskId, task.taskId)
  const preview = q('agent.preview', bind(task))
  assert.match(preview.prompt, /匹配[^\n]*签收/)
  let result = q('agent.run', bind(task))
  assert.match(result.output, /命中[^\n]*签收/)
  assert.equal(result.correction.quote, correction.quote)
  assert.equal(result.sources[0].version, ref.version)
  assert.equal(result.sources[0].page, 2)
  assert.match(result.output, /不自动改稿/)
  const before = readFileSync(join(m.path, path))
  const pdf = join(m.path, ref.path)
  const original = readFileSync(pdf)
  writeFileSync(pdf, Buffer.concat([original, Buffer.from('\n% correction test\n')]))
  assert.match(q('agent.review', { ...bind(result), action: 'accept' }, undefined, true), /换版/)
  const returned = q('agent.review', { ...bind(result), action: 'return', feedback: '依据已更换' })
  q('agent.run', bind(returned), undefined, true)
  const current = q('file.read', { id: m.id, path: ref.path }).version
  q(
    'agent.correction.rebind',
    { ...bind(returned), reference: { path: ref.path, page: 2, version: current }, confirm: false },
    undefined,
    true,
  )
  const rebound = q('agent.correction.rebind', {
    ...bind(returned),
    reference: { path: ref.path, page: 2, version: current },
    confirm: true,
  })
  result = q('agent.run', bind(rebound))
  assert.equal(result.sources[0].version, current)
  const history = q('agent.history', { id: m.id, taskId: result.taskId })
  assert.ok(history.runs.some((run) => run.sources[0].version === ref.version))
  assert.ok(history.events.some((event) => event.action === 'rebind'))
  assert.deepEqual(readFileSync(join(m.path, path)), before)
  q(
    'agent.correction.rebind',
    {
      ...bind(result),
      id: other.id,
      reference: { path: ref.path, page: 2, version: current },
      confirm: true,
    },
    undefined,
    true,
  )
  const replacement = '01 证据/新送货回单.pdf'
  copyFileSync(pdf, join(m.path, replacement))
  const replacementRef = { path: replacement, page: 2, version: current }
  const reboundAgain = q('agent.correction.rebind', {
    ...bind(result),
    reference: replacementRef,
    confirm: true,
  })
  result = q('agent.run', bind(reboundAgain))
  assert.equal(result.sources[0].path, replacement)
  assert.ok(
    q('agent.history', { id: m.id, taskId: result.taskId }).runs.some(
      (run) => run.sources[0].path === ref.path,
    ),
  )
  const plan = { id: m.id, items: [{ path: ref.path, version: current, target: '01 证据/旧回单.pdf' }] }
  const blocked = q('file.plan', plan)
  assert.equal(blocked.canApply, false)
  assert.match(blocked.items[0].problem, /助理任务引用/)
  const moved = q('file.relocate', plan)
  assert.equal(moved.items[0].moved, false)
  assert.deepEqual(readFileSync(pdf), Buffer.concat([original, Buffer.from('\n% correction test\n')]))

  const noMatch = q('agent.assign', {
    ...request,
    requestId: 'no-match',
    reference: replacementRef,
    correction: { ...correction, quote: '第二版' },
  })
  assert.match(q('agent.preview', bind(noMatch)).prompt, /未找到匹配词/)
  const noMatchResult = q('agent.run', bind(noMatch))
  assert.match(noMatchResult.output, /未找到工作稿选段中的匹配词/)
  assert.doesNotMatch(noMatchResult.output, /命中：/)

  if (otherBranch) {
    const separate = q('agent.assign', {
      ...request,
      branchId: otherBranch,
      requestId: 'separate',
      reference: { path: ref.path, page: 2, version: current },
    })
    const separateRun = q('agent.run', bind(separate))
    assert.equal(separateRun.branchId, otherBranch)
    assert.equal(separateRun.sources[0].path, ref.path)
  }
  const { token } = q('grant.create', { scope: 'record', hours: 1, label: '虚构受托', id: m.id })
  q('agent.correction.rebind', { ...bind(result), reference: replacementRef, confirm: true }, token, true)
  const accepted = q('agent.review', { ...bind(result), action: 'accept' })
  assert.equal(accepted.status, 'accepted')
  const updated = q('matter.get', { id: m.id })
  assert.ok(updated.records.some((r) => r.id === accepted.recordId && r.branchId === branchId))
  assert.deepEqual(readFileSync(join(m.path, path)), before)
})
