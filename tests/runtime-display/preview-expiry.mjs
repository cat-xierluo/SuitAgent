import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
// Standalone actual React RunConnection + WorkspaceScope replay; local synthetic bridge only.
assert(
  process.env.RUNTIME_LABEL_BUNDLE && process.env.LINKEDOM_ENTRY,
  'Set the offline bundle and DOM entry paths',
)
const { parseHTML } = await import(pathToFileURL(process.env.LINKEDOM_ENTRY).href)
const { window } = parseHTML('<!doctype html><html><body><main id="root"></main></body></html>')
for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'MutationObserver'])
  if (window[key]) globalThis[key] = window[key]
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { language: 'zh-CN', languages: ['zh-CN'], userAgent: 'offline-fixture' },
})
const storage = new Map()
window.localStorage = globalThis.localStorage = {
  getItem: (k) => storage.get(k) ?? null,
  setItem(k, v) {
    storage.set(k, v)
  },
  removeItem(k) {
    storage.delete(k)
  },
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.fetch = () => {
  throw Error('Real network forbidden')
}
window.HTMLElement.prototype.showModal = function () {
  this.setAttribute('open', '')
}
window.HTMLElement.prototype.close = function () {
  this.removeAttribute('open')
}
window.HTMLElement.prototype.focus = function () {}
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
const { createElement: h, act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { RunConnection, WorkspaceScope, setLanguage, t } = await import(
  pathToFileURL(process.env.RUNTIME_LABEL_BUNDLE).href
)
setLanguage(process.argv[2] || 'zh-CN')
const root = createRoot(document.querySelector('#root'))
const workspace = '/synthetic-fixture/workspace'
const profile = {
  id: 'synthetic-service',
  revision: 1,
  kind: 'api',
  name: 'Fixture A',
  preset: 'custom',
  baseUrl: 'http://127.0.0.1:49001/v1',
  protocol: 'chat',
  keyMode: 'none',
  hasKey: false,
  keyState: 'none',
  model: 'fixture-model',
  models: ['fixture-model', 'fixture-other-model'],
  status: 'saved',
}
const task0 = {
  id: 'synthetic-matter',
  taskId: 'synthetic-task',
  revision: 1,
  matterRevision: 1,
  branchId: 'branch',
  roleId: 'research',
  roleName: 'Fixture',
  prompt: 'Synthetic task',
  status: 'queued',
  requestId: 'task-receipt',
  engine: 'local',
  feedback: '',
  output: '',
  sources: [],
}
const matter = {
  id: 'synthetic-matter',
  name: 'Synthetic matter',
  branches: [{ id: 'branch', name: 'Synthetic branch' }],
}
const completed = { ...task0, revision: 2, status: 'review', output: 'Synthetic result' }
let calls = [],
  results = [],
  busy = [],
  locked,
  memories,
  props,
  clock,
  monotonic,
  ticket,
  pausePreview,
  pauseGenerate,
  pauseProbe,
  invalidDeadline
let fails = 0
let expirySeconds = 600
const actualNow = Date.now.bind(Date)
Date.now = () => clock ?? actualNow()
const actualMonotonic = performance.now.bind(performance)
Object.defineProperty(performance, 'now', { configurable: true, value: () => monotonic ?? actualMonotonic() })
function advance(ms) {
  clock += ms
  monotonic += ms
}
window.__TAURI_INTERNALS__ = {
  transformCallback() {
    return 1
  },
  async invoke(command, args = {}) {
    assert.equal(command, 'connection_scoped')
    const { op, params, demo } = args
    assert.equal(args.workspace, workspace)
    calls.push({ op, params, at: Date.now() })
    let result
    if (op === 'scope.probe') {
      result = { protocol: 1 }
      if (pauseProbe) {
        const pending = pauseProbe
        pauseProbe = null
        pending.started = true
        await pending.promise
      }
    } else if (op === 'connection.discover') result = { items: [], runtime: [] }
    else if (op === 'connection.routes') result = { revision: 1, routes: [] }
    else if (op === 'connection.preview') {
      result = {
        approvalId: 'ticket-' + calls.filter((x) => x.op === 'connection.preview').length,
        sourceStamp: 'source-stamp',
        expiresAt: Math.floor(Date.now() / 1000) + expirySeconds,
        destination: profile.baseUrl + '/chat/completions',
        name: profile.name,
        kind: 'api',
        model: params.modelOverride || profile.model,
        protocol: 'chat',
        system: 'Synthetic instructions',
        prompt: task0.prompt,
        body: { synthetic: true },
        stdin: null,
        sources: [],
        uncertain: false,
      }
      if (invalidDeadline) delete result.expiresAt
      ticket = result
      if (pausePreview) {
        const pending = pausePreview
        pausePreview = null
        pending.started = true
        await pending.promise
      }
    } else if (op === 'connection.dismiss') result = { dismissed: true }
    else if (op === 'connection.generate') {
      assert.equal(params.confirm, true)
      assert.equal(params.approvalId, ticket.approvalId)
      assert.equal(params.sourceStamp, ticket.sourceStamp)
      if (Date.now() / 1000 > ticket.expiresAt)
        throw Error('本次预览已用过、已撤销、超时或内容已变化，请先检查任务。')
      if (pauseGenerate) {
        const pending = pauseGenerate
        pauseGenerate = null
        pending.started = true
        await pending.promise
      }
      result = completed
    } else throw Error('Unexpected virtual operation ' + op)
    return { workspace, demo, result }
  },
}
const count = (op) => calls.filter((x) => x.op === op).length
const button = (name, base = document) =>
  [...base.querySelectorAll('button')].find((b) => b.textContent.trim() === t(name))
const previewButton = () => document.querySelector('.cn-run-line .cn-action')
const dialog = () => document.querySelector('dialog[open]')
const confirm = () => button('确认发送', dialog())
const click = async (el) => {
  assert.ok(el)
  assert.equal(el.disabled, false)
  await act(async () => el.click())
}
const render = () =>
  act(async () =>
    root.render(
      h(WorkspaceScope, { workspace, demo: true, locks: locked, memories }, h(RunConnection, props)),
    ),
  )
async function scenario(name, fn) {
  await act(async () => root.render(null))
  clock = Date.UTC(2026, 11, 30, 13)
  monotonic = 0
  calls = []
  results = []
  busy = []
  ticket = null
  pausePreview = null
  pauseGenerate = null
  pauseProbe = null
  invalidDeadline = false
  expirySeconds = 600
  locked = new Map()
  memories = new Map()
  props = {
    execute: async () => {
      throw Error('Unscoped call forbidden')
    },
    task: task0,
    matter,
    initialId: profile.id,
    initialRevision: profile.revision,
    profiles: [profile],
    profileRead: 'ready',
    disabled: false,
    onConnections: () => {},
    onResult: async (r) => results.push(r),
    onRecheck: async () => {},
    reloadProfiles: async () => {},
    requestState: (v) => busy.push(v),
  }
  await render()
  try {
    await fn()
    console.log('PASS', name)
  } catch (e) {
    fails++
    console.log('FAIL', name, e.stack)
  }
}
await scenario('normal confirmed once, including rapid repeated click', async () => {
  await click(previewButton())
  assert.ok(dialog())
  assert.equal(count('connection.generate'), 0)
  const pending = Promise.withResolvers()
  pauseGenerate = pending
  const node = confirm()
  await act(async () => {
    node.click()
    node.click()
  })
  assert.equal(count('connection.generate'), 1)
  assert.equal(pending.started, true)
  assert.deepEqual(busy, [true])
  await act(async () => pending.resolve())
  assert.equal(count('connection.generate'), 1)
  assert.deepEqual(results, [completed])
  assert.deepEqual(busy, [true, false])
})
await scenario('cancel preview then fresh preview', async () => {
  await click(previewButton())
  await click(button('取消', dialog()))
  assert.equal(dialog(), null)
  assert.equal(count('connection.dismiss'), 1)
  assert.equal(count('connection.generate'), 0)
  await click(previewButton())
  assert.equal(ticket.approvalId, 'ticket-2')
  await click(button('取消', dialog()))
  assert.equal(count('connection.generate'), 0)
})
await scenario('changed profile revision disables old confirmation', async () => {
  await click(previewButton())
  props = { ...props, profiles: [{ ...profile, revision: 2 }] }
  await render()
  assert.equal(confirm().disabled, true)
  assert.equal(count('connection.generate'), 0)
  await click(button('取消', dialog()))
  assert.equal(count('connection.dismiss'), 1)
})
await scenario('late preview after task revision change does not open dialog', async () => {
  const pending = Promise.withResolvers()
  pausePreview = pending
  await click(previewButton())
  assert.equal(pending.started, true)
  props = { ...props, task: { ...task0, revision: 2 } }
  await render()
  await act(async () => pending.resolve())
  assert.equal(dialog(), null)
  assert.equal(count('connection.generate'), 0)
})
await scenario('expired preview should not submit confirmation', async () => {
  await click(previewButton())
  assert.equal(confirm().disabled, false)
  advance(601000)
  // Normal user returns after reading the dialog, then confirms.
  console.log('expired confirmation enabled =', !confirm().disabled)
  if (!confirm().disabled) await click(confirm())
  console.log('expired local generate request count =', count('connection.generate'))
  console.log(
    'pending warning =',
    document.body.textContent.includes(t('上次发送结果待核，请核对原任务与服务记录，系统不会自动重发。')),
  )
  assert.equal(count('connection.generate'), 0, 'expired preview must renew without submitting')
  assert.equal(confirm().disabled, true)
  assert.ok(dialog().textContent.includes(t('本次预览已过期或期限无法核对，请重新预览。')))
  assert.ok(
    !document.body.textContent.includes(t('上次发送结果待核，请核对原任务与服务记录，系统不会自动重发。')),
  )
  await click(button('取消', dialog()))
  await click(previewButton())
  assert.equal(ticket.approvalId, 'ticket-2')
  assert.equal(confirm().disabled, false)
  assert.equal(count('connection.generate'), 0, 'creation of a new preview does not send')
  await click(confirm())
  assert.equal(count('connection.generate'), 1)
})
await scenario('focus updates expired display without a confirmation click', async () => {
  await click(previewButton())
  advance(601000)
  await act(async () => window.dispatchEvent(new window.Event('focus')))
  assert.equal(confirm().disabled, true)
  assert.ok(dialog().textContent.includes(t('本次预览已过期或期限无法核对，请重新预览。')))
  assert.equal(count('connection.generate'), 0)
})
await scenario('expiry timer disables confirmation while the dialog stays open', async () => {
  expirySeconds = 1
  await click(previewButton())
  assert.equal(confirm().disabled, false)
  advance(1001)
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1020))
  })
  assert.equal(confirm().disabled, true)
  assert.equal(count('connection.generate'), 0)
})
await scenario('wall clock moving backward cannot extend monotonic expiry', async () => {
  await click(previewButton())
  monotonic += 601000
  clock -= 30000
  await act(async () => window.dispatchEvent(new window.Event('focus')))
  assert.equal(confirm().disabled, true)
  assert.equal(count('connection.generate'), 0)
})
await scenario('expiry during local scope proof clears only the not-issued attempt', async () => {
  await click(previewButton())
  const pending = Promise.withResolvers()
  pauseProbe = pending
  await click(confirm())
  assert.equal(pending.started, true)
  assert.equal(count('connection.generate'), 0)
  advance(601000)
  await act(async () => pending.resolve())
  assert.equal(count('connection.generate'), 0)
  assert.deepEqual(busy, [true, false])
  assert.equal(dialog(), null)
  assert.ok(document.body.textContent.includes(t('本次预览已过期或期限无法核对，请重新预览。')))
  assert.ok(
    !document.body.textContent.includes(t('上次发送结果待核，请核对原任务与服务记录，系统不会自动重发。')),
  )
  assert.equal(previewButton().disabled, false)
  await click(previewButton())
  assert.equal(ticket.approvalId, 'ticket-2')
  assert.equal(count('connection.generate'), 0)
  await click(confirm())
  assert.equal(count('connection.generate'), 1)
})
await scenario('a request issued before expiry can still return its real receipt', async () => {
  await click(previewButton())
  const pending = Promise.withResolvers()
  pauseGenerate = pending
  await click(confirm())
  assert.equal(pending.started, true)
  assert.equal(count('connection.generate'), 1)
  advance(601000)
  await act(async () => window.dispatchEvent(new window.Event('focus')))
  await act(async () => pending.resolve())
  assert.deepEqual(results, [completed])
  assert.equal(count('connection.generate'), 1)
  assert.equal(dialog(), null)
  assert.ok(
    !document.body.textContent.includes(t('上次发送结果待核，请核对原任务与服务记录，系统不会自动重发。')),
  )
})
await scenario('an issued request with an unknown response stays pending despite expiry', async () => {
  await click(previewButton())
  const pending = Promise.withResolvers()
  pauseGenerate = pending
  await click(confirm())
  assert.equal(pending.started, true)
  advance(601000)
  await act(async () => pending.reject(Error('Synthetic interrupted response')))
  assert.equal(count('connection.generate'), 1)
  assert.deepEqual(results, [])
  assert.equal(previewButton().disabled, true)
  assert.ok(
    document.body.textContent.includes(t('上次发送结果待核，请核对原任务与服务记录，系统不会自动重发。')),
  )
})
await scenario('unverified deadline never becomes confirmable', async () => {
  invalidDeadline = true
  await click(previewButton())
  assert.equal(dialog(), null)
  assert.equal(count('connection.generate'), 0)
  assert.equal(count('connection.dismiss'), 1)
  assert.ok(document.body.textContent.includes(t('本次预览已过期或期限无法核对，请重新预览。')))
})
await act(async () => root.unmount())
Date.now = actualNow
Object.defineProperty(performance, 'now', { configurable: true, value: actualMonotonic })
process.exitCode = fails ? 1 : 0
