import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const { parseHTML } = await import(process.env.LINKEDOM_ENTRY)
const { document, window } = parseHTML(
  '<!doctype html><html><body><button id="return">Outside</button><div id="root"></div><pre id="result">RUNNING</pre></body></html>',
)
for (const name of [
  'window',
  'document',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'HTMLIFrameElement',
  'navigator',
]) {
  Object.defineProperty(globalThis, name, {
    value: name === 'window' ? window : window[name],
    configurable: true,
  })
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
let focus = document.body
Object.defineProperty(document, 'activeElement', { get: () => (focus?.isConnected ? focus : document.body) })
const modalStack = []
window.HTMLElement.prototype.focus = function () {
  if (this.isConnected && !this.hasAttribute('disabled')) focus = this
}
window.HTMLElement.prototype.showModal = function () {
  modalStack.push(this)
  this.setAttribute('open', '')
  this.querySelector('button:not([disabled]), input:not([disabled])')?.focus()
}
window.HTMLElement.prototype.close = function () {
  modalStack.splice(modalStack.lastIndexOf(this), 1)
  this.removeAttribute('open')
}
window.HTMLElement.prototype.scrollIntoView = function () {}
function fire(el, type, options = {}) {
  const event = new window.Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, options)
  el.dispatchEvent(event)
  return event
}
window.location = { protocol: 'file:' }
Object.defineProperty(globalThis.navigator, 'platform', { value: 'MacIntel', configurable: true })
globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0)
globalThis.cancelAnimationFrame = (timer) => clearTimeout(timer)

const { createElement: h, act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { App, ConnectionsPage, WorkspaceScope, useWorkspaceScope } = await import(
  pathToFileURL(process.env.WORKSPACE_REPAIR_BUNDLE).href
)
globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
}
const storage = new Map([['suitagent.language.v1', 'zh-CN']])
window.localStorage = window.sessionStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: (key) => storage.delete(key),
}
window.matchMedia = globalThis.matchMedia = () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
})
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }

const root = createRoot(document.querySelector('#root'))
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const step = (action) =>
  act(async () => {
    action()
    await tick()
  })
const get = (selector) => {
  const el = document.querySelector(selector)
  assert(el, selector)
  return el
}
const button = (text, parent = document) =>
  [...parent.querySelectorAll('button')].find((el) => el.textContent.trim() === text)
const click = async (el) => {
  assert(el && !el.disabled, el?.outerHTML ?? 'button absent')
  await step(() => {
    el.focus()
    fire(el, 'click')
  })
}
// LinkeDOM does not model React's native input value tracker. Seed controlled fields
// via their mounted change handlers. Navigation and confirmations use DOM clicks.
const handlers = (el) => el[Object.keys(el).find((key) => key.startsWith('__reactProps$'))]
const input = async (selector, value) => {
  const el = get(selector)
  await step(() => {
    el.focus()
    handlers(el).onChange({ target: { value }, currentTarget: { value } })
  })
  assert.equal(get(selector).value, value)
}

async function appDrafts() {
  const fixture = mkdtempSync(join(process.env.TMPDIR, 'drafts-'))
  const snapshots = []
  const roleWrites = []
  const listeners = new Map(),
    callbacks = new Map()
  let serial = 0
  window.__TAURI_INTERNALS__ = {
    transformCallback(fn) {
      callbacks.set(++serial, fn)
      return serial
    },
    async invoke(command, args) {
      if (command === 'editor_dirty' || command === 'plugin:event|unlisten') return 1
      if (command === 'plugin:event|listen') {
        listeners.set(args.event, callbacks.get(args.handler))
        return ++serial
      }
      if (command === 'cli_location') return null
      const { op, params = {}, demo } = args
      assert(['dispatch', 'connection_scoped'].includes(command), command)
      const workspace = join(fixture, demo ? 'demo' : 'personal')
      if (command === 'connection_scoped') assert.equal(args.workspace, workspace)
      if (op === 'scope.probe') return { workspace, demo, result: { protocol: 1 } }
      if (op === 'app.snapshot') snapshots.push(demo)
      if (op === 'agent.role') roleWrites.push({ demo, params })
      const proc = spawnSync(process.env.SUITAGENT_CLI, [...(demo ? ['--demo'] : []), op, '-'], {
        cwd: fixture,
        env: { HOME: fixture, TMPDIR: fixture, PATH: '/usr/bin:/bin', SUITAGENT_HOME: fixture },
        input: JSON.stringify(params),
        encoding: 'utf8',
        timeout: 10000,
      })
      assert.ifError(proc.error)
      if (proc.status !== 0) throw Error(proc.stderr)
      const result = JSON.parse(proc.stdout).result
      return command === 'connection_scoped' ? { workspace, demo, result } : result
    },
  }
  const homeField = '.sa-home .ah-compose textarea'
  const roleField = '.role-settings-editor input'
  const roleTab = '#st-tab-roles'
  const workspaceTab = '#st-tab-workspace'
  const toggle = async () => {
    await click(get(workspaceTab))
    await click(get('.st-switch'))
  }
  const roleVisible = () => get(roleTab).getAttribute('aria-selected') === 'true' && get('.sa-home').hidden
  const homeVisible = () => !get('.sa-home').hidden
  const noSwitch = () => {
    assert(snapshots.length > 0)
    assert(snapshots.every((demo) => demo === false))
    assert.equal(storage.get('sa.mode'), undefined)
  }
  await step(() => root.render(h(App, { initialDemo: false })))
  await input(homeField, 'Fictional unsent home draft')
  await click(get('.sa-settings-link'))
  await click(get(roleTab))
  const original = get(roleField).value
  const roles = [...document.querySelectorAll('.role-settings-list button[aria-pressed]')]
  assert(roles.length >= 2)
  await click(roles[1])
  const selectedOriginal = get(roleField).value
  assert.notEqual(selectedOriginal, original)
  await input(roleField, 'Fictional selected role draft')

  await toggle()
  noSwitch()
  assert(roleVisible(), 'dual drafts: workspace switch must return to the existing role editor')
  assert.equal(get(roleField).value, 'Fictional selected role draft')
  assert.equal(get(homeField).value, 'Fictional unsent home draft')
  assert.equal(roleWrites.length, 0)
  console.log(
    'Dual drafts: actual App toggle returns to the selected role and preserves both drafts without switching',
  )

  await click(get('[data-page=home] .sn-open'))
  assert(homeVisible())
  const keepDraft = listeners.get('keep-draft')
  assert.equal(typeof keepDraft, 'function')
  await step(() => {
    get(homeField).focus()
    keepDraft({})
  })
  assert(homeVisible(), 'current home input should stay available')
  await step(() => {
    get('[data-page=home] .sn-open').focus()
    keepDraft({})
  })
  assert(roleVisible(), 'merely opening home does not move protection away from the role editor')
  noSwitch()
  assert.equal(get(roleField).value, 'Fictional selected role draft')
  assert.equal(get(homeField).value, 'Fictional unsent home draft')

  await click(button('保存岗位', get('.role-settings-actions')))
  assert.equal(roleWrites.length, 1)
  assert.equal(roleWrites[0].params.name, 'Fictional selected role draft')
  assert.equal(roleWrites[0].demo, false)
  await toggle()
  assert(homeVisible(), 'home-only draft remains protected after role save')
  noSwitch()
  await input(homeField, '')
  await click(get('.sa-settings-link'))
  await click(get(roleTab))
  await input(roleField, 'Fictional cancelled edit')
  await toggle()
  assert(roleVisible(), 'role-only draft remains protected')
  noSwitch()
  await click(button('取消修改', get('.role-settings-actions')))
  assert.equal(get(roleField).value, 'Fictional selected role draft')
  assert.equal(roleWrites.length, 1)
  await toggle()
  assert(snapshots.includes(true), 'both cleared: workspace switch is allowed')
  console.log(
    'Current home input, keep-draft routing, single drafts, save, cancel and eventual switch verified',
  )
}

async function trialLifecycle(scenario) {
  const harness = scenario !== 'trial'
  const original = {
    id: 'fixture-profile',
    revision: 1,
    kind: 'api',
    name: 'Fictional endpoint',
    preset: 'custom',
    model: 'fixture',
    models: [],
    protocol: 'chat',
    baseUrl: 'http://127.0.0.1:11999/v1',
    keyMode: 'none',
    keyState: 'none',
    hasKey: false,
    status: 'saved',
    ...(harness
      ? { kind: 'harness', protocol: 'harness', harnessId: 'claude', path: '/fictional/assistant' }
      : {}),
  }
  const a = '/fictional/workspace-a',
    b = '/fictional/workspace-b'
  const profiles = new Map([
    [a, original],
    [b, { ...original }],
  ])
  const calls = []
  const discoveries = []
  let workspace = a,
    active = true,
    pending,
    holdProbe = false,
    preflight,
    holdRecoveryRead = false,
    releaseRecoveryRead
  let observedScope
  function ObserveScope() {
    observedScope = useWorkspaceScope()
    return null
  }
  window.__TAURI_INTERNALS__ = {
    async invoke(command, args) {
      assert.equal(command, 'connection_scoped')
      assert.equal(args.workspace, workspace)
      assert.equal(args.demo, true)
      const op = args.op
      const envelope = (result) => ({ workspace: args.workspace, demo: true, result })
      if (op === 'scope.probe') {
        if (!holdProbe) return envelope({ protocol: 1 })
        holdProbe = false
        return new Promise((resolve) => {
          preflight = () => resolve(envelope({ protocol: 1 }))
        })
      }
      if (op === 'connection.list') {
        const reply = envelope({ profiles: [profiles.get(workspace)], presets: [], secureSupported: false })
        if (!holdRecoveryRead) return reply
        holdRecoveryRead = false
        return new Promise((resolve) => {
          releaseRecoveryRead = () => resolve(reply)
        })
      }
      if (op === 'connection.discover') {
        discoveries.push(workspace)
        const profile = profiles.get(workspace)
        const runtime = harness
          ? [{ profileId: profile.id, revision: profile.revision, state: 'matched' }]
          : []
        return envelope({ items: [], runtime })
      }
      if (op === 'agent.roles') return envelope({ roles: [] })
      if (op === 'connection.routes') return envelope({ revision: 1, routes: [] })
      assert.equal(op, 'connection.test')
      const profile = profiles.get(workspace)
      assert.deepEqual(args.params, {
        id: profile.id,
        revision: profile.revision,
        confirm: true,
        ...(harness ? { classifyTestFailure: true } : {}),
      })
      calls.push(args.workspace)
      return new Promise((resolve) => {
        pending = (result, source = args.workspace) => resolve({ ...envelope(result), workspace: source })
      })
    },
  }
  const locks = new Map(),
    memories = new Map()
  const render = async (target, shown = true) => {
    workspace = target
    active = shown
    await step(() =>
      root.render(
        h(
          WorkspaceScope,
          { workspace, demo: true, locks, memories },
          h(ObserveScope),
          h(ConnectionsPage, {
            execute: () => {
              throw Error('unexpected unscoped call')
            },
            active,
            demo: true,
            onDirty() {},
            onChange() {},
            onChoose() {},
          }),
        ),
      ),
    )
  }
  const trial = () => button('试答')
  const acknowledge = () => button('我已核对试答记录', get('.cn-row'))
  const status = () => acknowledge()?.parentElement.textContent ?? ''
  const start = async () => {
    await click(trial())
    await click(button('确认试答', get('dialog[open]')))
  }
  const waitLocked = () => {
    assert(acknowledge()?.disabled, 'in-flight trial cannot be cleared')
    assert(trial().disabled)
    assert.match(status(), /正在等待试答结果/)
    assert.doesNotMatch(status(), /结果无法确认|未发出/)
  }
  const valid = (profile) => ({
    ...profile,
    status: 'verified',
    revision: profile.revision + 1,
    verifiedAt: new Date().toISOString(),
  })
  await render(a)
  await start()
  assert.deepEqual(calls, [a])
  waitLocked()
  const inFlightClick = handlers(acknowledge()).onClick
  await step(inFlightClick)
  waitLocked()
  if (scenario === 'recovery' || scenario === 'recovery-current') {
    const firstScopeKey = observedScope.key
    const firstAttempt = observedScope.trialToken(original.id)
    holdRecoveryRead = true
    await step(() => pending({ testFailure: { stage: 'unrecognized', message: 'Fictional failure' } }))
    assert.equal(typeof releaseRecoveryRead, 'function')
    const stays = scenario === 'recovery-current'
    if (!stays) {
      await render(b)
      assert.equal(observedScope.status(profiles.get(b)), 'matched')
      assert(!trial().disabled)
      assert(!acknowledge())
    }
    const scansBeforeReadback = discoveries.length
    await step(releaseRecoveryRead)
    assert.deepEqual(calls, [a], 'recovery does not send another trial')
    assert.deepEqual(memories.get(firstScopeKey).trials.get(original.id), {
      revision: original.revision,
      attemptId: firstAttempt,
      stage: 'unknown',
    })
    if (stays) {
      assert.deepEqual(discoveries.slice(scansBeforeReadback), [a], 'a current recovery still scans')
      assert.match(status(), /结果无法确认/)
      assert(acknowledge() && !acknowledge().disabled)
      assert(trial().disabled, 'the original identity lock still requires a manual refresh')
      console.log('Current recovery performs its own scan and retains the trial for review')
    } else {
      assert.equal(discoveries.length, scansBeforeReadback)
      assert(
        !trial().disabled,
        'stale recovery readback must not disable the matched runtime in the second workspace',
      )
      assert.equal(observedScope.status(profiles.get(b)), 'matched')
      assert(!acknowledge())
      await render(a)
      assert.match(status(), /结果无法确认/)
      console.log(
        'Late recovery leaves the matched second workspace intact and settles only the original attempt',
      )
    }
    return
  }
  if (harness) {
    await step(() => pending({ testFailure: { stage: 'unrecognized', message: 'Fictional failure' } }))
    assert.match(status(), /结果无法确认/)
    await click(acknowledge())
    assert(trial().disabled, 'acknowledgement alone must not override the identity lock')
    await click(button('刷新检测'))
    assert.deepEqual(calls, [a])
    await start()
    waitLocked()
    const saved = valid(original)
    profiles.set(a, saved)
    await step(() => pending(saved))
    assert(!acknowledge())
    assert.deepEqual(calls, [a, a])
    console.log(
      'Harness trial: invalid classification remains unresolved; manual refresh and new confirmation allow one retry',
    )
    return
  }
  await step(() => pending({ ...original, revision: 7, status: 'verified' }))
  assert.match(status(), /结果无法确认/)
  assert.equal(acknowledge().disabled, false)
  const terminalClick = handlers(acknowledge()).onClick
  const oldRecord = observedScope.trialToken(original.id)
  assert.equal(calls.length, 1, 'invalid result does not retry')
  await click(acknowledge())
  await start()
  assert.deepEqual(calls, [a, a])
  waitLocked()
  const newRecord = observedScope.trialToken(original.id)
  await step(() => {
    terminalClick()
    observedScope.settleTrial(original.id, oldRecord, 'not-issued')
    observedScope.finishTrial(original.id, oldRecord)
  })
  assert.equal(observedScope.trialToken(original.id), newRecord)
  waitLocked()
  const late = pending
  await render(b)
  assert(!acknowledge(), 'other workspace gets no trial record')
  await start()
  const other = pending
  waitLocked()
  await step(() => late(valid(original)))
  waitLocked()
  assert.deepEqual(calls, [a, a, b])
  await render(a)
  assert.match(status(), /结果无法确认/)
  await click(acknowledge())

  await click(trial())
  holdProbe = true
  await click(button('确认试答', get('dialog[open]')))
  waitLocked()
  assert.equal(typeof preflight, 'function')
  await render(b)
  await step(preflight)
  waitLocked()
  await step(() => other(valid(original), a))
  assert.match(status(), /结果无法确认/, 'mismatched envelope stays uncertain in the originating workspace')
  await render(a)
  assert.match(status(), /本次试答未发出/)
  assert.deepEqual(calls, [a, a, b], 'preflight blocked without business invocation')
  await click(acknowledge())
  await start()
  waitLocked()
  const saved = valid(original)
  profiles.set(a, saved)
  await step(() => pending(saved))
  assert(!acknowledge())
  assert.deepEqual(calls, [a, a, b, a])
  console.log(
    'Trial lifecycle: pending guard, invalid and mismatched receipts, stale acknowledgement, late ownership, zero preflight send and explicit retry',
  )
}

async function catalogLifecycle(timing) {
  const a = '/fictional/a'
  const b = '/fictional/b'
  const id = 'fixture-catalog'
  const profile = {
    id, revision: 7, kind: 'api', protocol: 'gemini', preset: 'custom', name: 'Fictional catalog',
    baseUrl: 'http://127.0.0.1:11999/v1', keyMode: 'none', keyState: 'none', hasKey: false, status: 'listed',
  }
  const profiles = new Map([
    [a, { ...profile, model: 'a-model', models: ['a-model'] }],
    [b, { ...profile, model: 'b-model', models: ['b-model'] }],
  ])
  const loads = []
  const changes = []
  const writes = []
  let workspace, releaseCatalog, releaseList
  window.__TAURI_INTERNALS__ = {
    async invoke(command, { op, params, workspace: origin, demo }) {
      assert.equal(command, 'connection_scoped')
      assert.equal(origin, workspace)
      assert.equal(demo, true)
      const reply = (result) => ({ workspace: origin, demo, result })
      if (op === 'scope.probe') return reply({ protocol: 1 })
      if (op === 'connection.list') {
        loads.push(origin)
        const response = reply({ profiles: [profiles.get(origin)], presets: [], secureSupported: false })
        if (origin === b && !releaseList) {
          return new Promise((resolve) => { releaseList = () => resolve(response) })
        }
        return response
      }
      if (op === 'connection.discover') return reply({ items: [], runtime: [] })
      if (op === 'agent.roles') return reply({ roles: [] })
      if (op === 'connection.routes') return reply({ revision: 1, routes: [] })
      assert.equal(op, 'connection.models')
      assert.equal(origin, a)
      assert.deepEqual(params, { id, revision: 7, confirm: true })
      writes.push(origin)
      return new Promise((resolve, reject) => {
        releaseCatalog = () => {
          if (timing === 'same-error') {
            reject(Error('Fictional directory failure'))
            return
          }
          const updated = { ...profiles.get(a), revision: 8, models: ['a-model', 'a-latest'] }
          profiles.set(a, updated)
          resolve(reply(updated))
        }
      })
    },
  }
  const locks = new Map()
  const memories = new Map()
  const render = async (target, active = true) => {
    workspace = target
    await step(() =>
      root.render(h(WorkspaceScope, { workspace, demo: true, locks, memories },
        h(ConnectionsPage, {
          execute() { throw Error('unexpected unscoped call') },
          active, demo: true, onDirty() {}, onChange() { changes.push(target) }, onChoose() {},
        }),
      )),
    )
  }
  const options = () => [...document.querySelectorAll('#models-fixture-catalog option')].map(
    (item) => item.getAttribute('value'),
  )
  await render(a)
  assert.deepEqual(options(), ['a-model'])
  await click(button('读取模型'))
  await click(button('确认读取', get('dialog[open]')))
  assert.equal(typeof releaseCatalog, 'function')
  if (timing === 'same-error') {
    await step(releaseCatalog)
    assert.match(get('.cn-alert').textContent, /Fictional directory failure/)
    assert.deepEqual(options(), ['a-model'])
    assert.deepEqual(loads, [a, a])
    assert.deepEqual(changes, [a])
    assert.equal(profiles.get(a).revision, 7)
  } else if (timing === 'refocus') {
    await render(a, false)
    await render(a)
    const readsBeforeRelease = [...loads]
    await step(releaseCatalog)
    assert.deepEqual(loads, readsBeforeRelease, 'old view must not read a new list after reactivation')
    assert.deepEqual(changes, [])
    assert.deepEqual(options(), ['a-model'])
    assert(!document.querySelector('.cn-success, .cn-alert'))
    assert.equal(profiles.get(a).revision, 8)
  } else {
    await render(b)
    assert.equal(typeof releaseList, 'function')
    if (timing === 'fast-list') await step(releaseList)
    await step(releaseCatalog)
    if (timing === 'late-list') await step(releaseList)
    assert.deepEqual(options(), ['b-model'])
    assert.deepEqual(loads, [a, b])
    assert.deepEqual(changes, [])
    assert(!document.querySelector('.cn-success, .cn-alert'))
    assert.equal(profiles.get(b).revision, 7)
    assert.equal(profiles.get(a).revision, 8)
    await render(a)
    assert.deepEqual(options(), ['a-model', 'a-latest'])
    assert.deepEqual(loads, [a, b, a])
  }
  assert.deepEqual(writes, [a], 'only the original confirmed catalog call is issued')
  console.log('Catalog ' + timing + ': readback remains in its own view, with one confirmed directory call')
}

try {
  const scenario = process.argv[2]
  if (scenario?.startsWith('catalog-')) {
    const timing = scenario.slice('catalog-'.length)
    assert(['late-list', 'fast-list', 'same-error', 'refocus'].includes(timing))
    await catalogLifecycle(timing)
  } else {
    assert(['drafts', 'trial', 'harness', 'recovery', 'recovery-current'].includes(scenario))
    await (scenario === 'drafts' ? appDrafts() : trialLifecycle(scenario))
  }
} finally {
  await step(() => root.unmount())
}
