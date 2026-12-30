// From an isolated source copy with same-lock dependencies and LinkeDOM,
// set ROLE_CONFIRMATION_CLI to the verified local fixture CLI. Run once with "build",
// then run "<case> <zh-CN|en-US|ja-JP>" in separate processes.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseHTML } from 'linkedom'
import { rolldown } from 'rolldown'

const [scenario, locale = 'zh-CN'] = process.argv.slice(2)
const bundle = 'node_modules/.role-confirmation'
if (scenario === 'build') {
  const build = await rolldown({
    input: { app: 'desktop/src/App.tsx', language: 'desktop/src/i18n/index.ts' },
    platform: 'node',
    external: ['react', 'react-dom', 'react/jsx-runtime'],
    plugins: [
      {
        name: 'offline-dom-assets',
        resolveId(source) {
          if (/\.(css|svg)(\?.*)?$|\?(raw|url)$/.test(source)) return '\0fixture:' + source + '.js'
        },
        load(id) {
          if (id.startsWith('\0fixture:')) return 'export default ""'
        },
      },
    ],
  })
  await build.write({ dir: bundle, format: 'esm' })
  await build.close()
  process.exit(0)
}

const labels = {
  'zh-CN': [
    '设置',
    '保存设置',
    '确认更改',
    '取消',
    '刷新检测',
    '正在核对本机设置…',
    '请取消，刷新检测后重新选择。',
  ],
  'en-US': [
    'Settings',
    'Save settings',
    'Confirm change',
    'Cancel',
    'Detect again',
    'Checking local settings…',
    'Cancel, run detection again, then reselect.',
  ],
  'ja-JP': [
    '設定',
    '設定を保存',
    '変更を確認',
    'キャンセル',
    '再検出',
    'ローカル設定を確認中…',
    'キャンセルして再検出し、選び直してください。',
  ],
}
const [settings, save, confirm, cancel, refresh, checking, notice] = labels[locale]
const cli = process.env.ROLE_CONFIRMATION_CLI
assert(cli?.startsWith('/'), 'Set ROLE_CONFIRMATION_CLI to the absolute path of the offline fixture CLI')
const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'role-confirmation-')))
const home = join(fixture, 'home')
mkdirSync(home)
const data = join(home, 'data')
const calls = []
const uiReads = new Set([
  'app.snapshot',
  'agent.roles',
  'connection.list',
  'connection.routes',
  'connection.discover',
  'reminders.status',
  'settings.session.get',
  'channel.list',
  'agent.pending',
  'agent.tasks',
  'agent.batches',
  'agent.inbox',
  'connector.get',
])
function run(actor, op, params = {}, demo = false) {
  const reply = spawnSync(cli, ['--protocol', '1', ...(demo ? ['--demo'] : []), op, '-'], {
    cwd: fixture,
    env: { HOME: home, SUITAGENT_HOME: data, PATH: '/usr/bin:/bin', TMPDIR: fixture },
    input: JSON.stringify(params),
    encoding: 'utf8',
    timeout: 8000,
  })
  if (reply.error) throw reply.error
  const payload = JSON.parse(reply.status === 0 ? reply.stdout : reply.stderr)
  calls.push({ actor, op, params, demo, status: reply.status })
  if (!payload.ok) throw new Error(payload.error)
  return payload.result
}
const readRoutes = () => run('readback', 'connection.routes')
const readProfiles = () => run('readback', 'connection.list').profiles
const initial = (name, port, model) =>
  run('fixture', 'connection.save', {
    kind: 'api',
    name,
    baseUrl: 'http://127.0.0.1:' + port + '/v1',
    model,
    keyMode: 'none',
    protocol: 'chat',
  })
const a = initial('Fixture A', 49191, 'fixture-a')
const b = initial('Fixture B', 49192, 'fixture-b')
const route = (target, revision) => ({
  roleId: 'research',
  profileId: target.id,
  profileRevision: target.revision,
  model: target.model,
  revision,
  confirm: true,
})
const original = run('fixture', 'connection.route', route(a, readRoutes().revision))
const routeWrites = () => calls.filter(({ actor, op }) => actor === 'ui' && op === 'connection.route')

const { window } = parseHTML('<!doctype html><html><body><main id="root"></main></body></html>')
Object.assign(globalThis, {
  window,
  document: window.document,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
})
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { language: locale, languages: [locale], userAgent: 'offline-dom', platform: 'MacIntel' },
})
function storage() {
  const store = new Map()
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  }
}
globalThis.localStorage = window.localStorage = storage()
globalThis.sessionStorage = window.sessionStorage = storage()
globalThis.fetch = () => {
  throw Error('Network forbidden')
}
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
globalThis.requestAnimationFrame = window.requestAnimationFrame = (fn) =>
  setTimeout(() => fn(performance.now()), 16)
globalThis.cancelAnimationFrame = window.cancelAnimationFrame = clearTimeout
window.HTMLElement.prototype.scrollIntoView = function () {}
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
let callbacks = 0
let listFault
let holdList
let releaseList
let holdWrite
let releaseWrite
let deferCommit = false
let pendingCommit
const denied = new Set()
window.__TAURI_INTERNALS__ = {
  transformCallback: () => ++callbacks,
  async invoke(command, args = {}) {
    if (command === 'editor_dirty' || command === 'plugin:event|unlisten') return
    if (command === 'plugin:event|listen') return callbacks
    const { op, demo, params } = args
    if (
      !['dispatch', 'connection_scoped'].includes(command) ||
      !(uiReads.has(op) || op === 'scope.probe' || op === 'connection.route')
    ) {
      denied.add(command + ':' + op)
      throw Error('IPC outside offline fixture: ' + command + ':' + op)
    }
    const workspace = join(data, demo ? 'demo' : 'personal')
    if (command === 'connection_scoped') assert.equal(args.workspace, realpathSync(workspace))
    if (op === 'scope.probe') return { workspace, demo, result: { protocol: 1 } }
    if (op === 'connection.route' && deferCommit) {
      deferCommit = false
      await new Promise((release) => {
        pendingCommit = { params, release }
      })
    }
    const result = run('ui', op, params, demo)
    if (op === 'connection.list' && holdList) {
      holdList = false
      await new Promise((resolve) => {
        releaseList = resolve
      })
    }
    if (op === 'connection.route' && holdWrite) {
      holdWrite = false
      await new Promise((resolve) => {
        releaseWrite = resolve
      })
    }
    if (op === 'connection.list' && listFault) {
      const fault = listFault
      listFault = undefined
      if (fault === 'failure') throw Error('Synthetic read failure')
      if (fault === 'scope') return { workspace: 'wrong-fixture-root', demo, result }
      const profile = result.profiles.find((p) => p.id === b.id)
      if (fault === 'unavailable')
        Object.assign(profile, { keyMode: 'session', keyState: 'missing', hasKey: false })
      if (fault === 'model') profile.model = 'different-model-same-revision'
      if (fault === 'duplicate') result.profiles.push({ ...profile })
    }
    return command === 'connection_scoped' ? { workspace, demo, result } : result
  },
}

const { createElement: h, act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { default: App } = await import('../../' + bundle + '/app.js')
const { setLanguage } = await import('../../' + bundle + '/language.js')
setLanguage(locale)
const root = createRoot(document.querySelector('#root'))
const section = () => document.querySelector('.cn-routes')
const editor = () => section().querySelector('.cn-route-editor')
const settingsTab = (id) => document.querySelector('#st-tab-' + id)
function button(text, within = document) {
  return [...within.querySelectorAll('button')].find((node) => node.textContent.trim() === text)
}
function operable(node) {
  assert(node?.isConnected)
  assert.equal(node.closest('[hidden],[inert],[disabled]'), null)
  const dialog = document.querySelector('dialog[open]')
  assert(!dialog || dialog.contains(node))
}
async function click(node) {
  operable(node)
  await act(async () => {
    node.click()
  })
}
async function choose(id, displayed = 'Fixture A') {
  const article = [...section().querySelectorAll('.cn-route')].find((el) =>
    el.textContent.includes(displayed),
  )
  await click(button(settings, article))
  const select = editor().querySelector('select')
  const option = [...select.options].find((node) => node.value === id)
  operable(select)
  operable(option)
  await act(async () => {
    option.selected = true
    assert.equal(select.value, id)
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await click(button(save, editor()))
  operable(button(confirm, editor()))
}
async function away() {
  await click(settingsTab('workspace'))
  assert(editor().closest('[hidden]'))
  await click(settingsTab('models'))
}
function preserved(expected = original) {
  assert.equal(routeWrites().length, 0)
  assert.deepEqual(readRoutes(), expected)
  assert(section().textContent.includes('Fixture A'))
}
async function recover(target, revision = original.revision) {
  assert(section().textContent.includes(notice))
  assert(editor())
  assert(button(save, editor()).disabled)
  await click(button(cancel, editor()))
  await click(button(refresh))
  await choose(target.id)
  await click(button(confirm, editor()))
  assert.equal(routeWrites().length, 1)
  const write = routeWrites()[0]
  assert.deepEqual(write.params, route(target, revision))
  assert.equal(write.status, 0)
  assert.equal(readRoutes().routes[0].profileId, target.id)
}

try {
  await act(async () => {
    root.render(h(App, { initialDemo: false }))
  })
  await click(document.querySelector('button[aria-label="' + settings + '"]'))
  await click(settingsTab('models'))
  if (scenario === 'clear') {
    await choose('')
    await click(button(confirm, editor()))
    assert.deepEqual(routeWrites()[0].params, {
      roleId: 'research',
      profileId: null,
      revision: original.revision,
      confirm: true,
    })
    assert.equal(routeWrites().length, 1)
    assert.deepEqual(readRoutes().routes, [])
  } else {
    await choose(b.id)
    if (scenario === 'normal') {
      await click(button(cancel, editor()))
      preserved()
      await choose(b.id)
      const node = button(confirm, editor())
      operable(node)
      await act(async () => {
        node.click()
        node.click()
      })
      assert.equal(routeWrites().length, 1)
      assert.deepEqual(routeWrites()[0].params, route(b, original.revision))
      assert.equal(routeWrites()[0].status, 0)
      assert.equal(readRoutes().routes[0].profileId, b.id)
    } else if (scenario === 'commit-race') {
      deferCommit = true
      const beforeConfirm = calls.length
      await click(button(confirm, editor()))
      assert(pendingCommit)
      const required = ['agent.roles', 'connection.list', 'connection.routes']
      assert.deepEqual(
        calls
          .slice(beforeConfirm)
          .map(({ op }) => op)
          .sort(),
        required,
      )
      assert.deepEqual(pendingCommit.params, route(b, original.revision))
      assert.equal(routeWrites().length, 0)
      run('independent-cli', 'connection.select', { id: b.id, revision: b.revision, model: 'fixture-b-v2' })
      assert.equal(readProfiles().find((p) => p.id === b.id).revision, b.revision + 1)
      await act(async () => pendingCommit.release())
      assert.equal(routeWrites().length, 1)
      assert.deepEqual(routeWrites()[0].params, route(b, original.revision))
      assert.equal(routeWrites()[0].status, 2)
      assert.deepEqual(readRoutes(), original)
      assert(section().querySelector('.cn-alert[role="alert"]').textContent.length > 0)
      await away()
      assert.equal(routeWrites().length, 1)
    } else if (scenario === 'late-write') {
      holdWrite = true
      await click(button(confirm, editor()))
      assert(releaseWrite)
      const committed = readRoutes()
      assert.equal(committed.routes[0].profileId, b.id)
      await away()
      await click(button(cancel, editor()))
      await choose(a.id, 'Fixture B')
      const current = button(confirm, editor())
      await act(async () => releaseWrite())
      assert.equal(button(confirm, editor()), current)
      assert.equal(routeWrites().length, 1)
      await click(current)
      assert.equal(routeWrites().length, 2)
      assert.deepEqual(routeWrites()[1].params, route(a, committed.revision))
      assert.equal(readRoutes().routes[0].profileId, a.id)
    } else if (scenario === 'workspace-late') {
      assert.equal(locale, 'zh-CN')
      holdList = true
      await click(button(confirm, editor()))
      assert(releaseList)
      await click(settingsTab('workspace'))
      await click(button('切换到演示工作区'))
      assert.equal(settingsTab('models').getAttribute('aria-selected'), 'true')
      assert.equal(
        calls.some(({ demo }) => demo),
        false,
      )
      await click(button(cancel, editor()))
      await click(settingsTab('workspace'))
      await click(button('切换到演示工作区'))
      assert(calls.some(({ demo, op }) => demo && op === 'app.snapshot'))
      await act(async () => releaseList())
      assert.equal(routeWrites().length, 0)
      assert.deepEqual(readRoutes(), original)
    } else if (scenario === 'late' || scenario === 'cancel-late' || scenario === 'old-handler') {
      const node = button(confirm, editor())
      if (scenario === 'old-handler') {
        const props = Object.keys(node).find((key) => key.startsWith('__reactProps$'))
        assert(props)
        const detachedHandler = node[props].onClick
        await away()
        const count = calls.length
        await act(async () => detachedHandler())
        assert.equal(calls.length, count)
        preserved()
        await click(button(confirm, editor()))
      } else {
        holdList = true
        await click(node)
        assert(button(checking, editor()).disabled)
        assert(releaseList)
        if (scenario === 'late') await away()
        await click(button(cancel, editor()))
        await choose(a.id)
        const newConfirmation = button(confirm, editor())
        await act(async () => releaseList())
        assert.equal(button(confirm, editor()), newConfirmation)
        assert(editor().querySelector('[role="alert"]').textContent.includes('Fixture A'))
        preserved()
        await click(newConfirmation)
        assert.deepEqual(routeWrites()[0].params, route(a, original.revision))
      }
      assert.equal(routeWrites().length, 1)
      assert.equal(routeWrites()[0].status, 0)
    } else {
      let target = b
      let expected = original
      if (scenario === 'removed') {
        run('independent-cli', 'connection.remove', { id: b.id, revision: b.revision, confirm: true })
        assert(!readProfiles().some((p) => p.id === b.id))
        target = a
      } else if (scenario === 'changed') {
        run('independent-cli', 'connection.select', { id: b.id, revision: b.revision, model: 'fixture-b-v2' })
        target = readProfiles().find((p) => p.id === b.id)
        assert.equal(target.revision, b.revision + 1)
      } else if (scenario === 'role-revision') {
        const { revision } = run('independent-cli', 'agent.roles').roles.find((r) => r.roleId === 'research')
        run('independent-cli', 'agent.role', {
          roleId: 'research',
          revision,
          name: 'Fixture research',
          instruction: 'Fixture revision',
        })
      } else if (scenario === 'route-revision') {
        expected = run('independent-cli', 'connection.route', route(a, original.revision))
      } else {
        assert(['failure', 'scope', 'unavailable', 'model', 'duplicate', 'draft'].includes(scenario))
      }
      if (scenario === 'draft') {
        await click(settingsTab('roles'))
        const input = document.querySelector('.role-settings-editor textarea')
        operable(input)
        const props = Object.keys(input).find((key) => key.startsWith('__reactProps$'))
        // LinkeDOM does not emulate React's native text-input value tracking.
        await act(async () => input[props].onChange({ target: { value: 'Fixture unsaved role preference' } }))
        assert.equal(input.value, 'Fixture unsaved role preference')
        await click(settingsTab('models'))
      }
      const beforeSwitch = calls.length
      await away()
      assert.equal(calls.slice(beforeSwitch).filter(({ op }) => op === 'connection.list').length, 0)
      if (['failure', 'scope', 'unavailable', 'model', 'duplicate'].includes(scenario)) listFault = scenario
      if (scenario === 'draft') listFault = 'failure'
      await click(button(confirm, editor()))
      preserved(expected)
      assert(section().textContent.includes(notice))
      await recover(target, expected.revision)
      if (scenario === 'draft') {
        await click(settingsTab('roles'))
        assert.equal(
          document.querySelector('.role-settings-editor textarea').value,
          'Fixture unsaved role preference',
        )
      }
    }
  }
  if (scenario !== 'workspace-late') assert.equal(calls.filter((entry) => entry.demo).length, 0)
  assert(
    [...denied].every((op) =>
      [
        'dispatch:settings.portfolio.get',
        'dispatch:reminders.sync',
        'dispatch:settings.session.update',
      ].includes(op),
    ),
  )
  console.log(
    JSON.stringify({
      scenario,
      locale,
      routeWrites: routeWrites().map(({ status }) => status),
      blockedUnrelatedIpc: [...denied],
    }),
  )
} finally {
  await act(async () => root.unmount())
}
