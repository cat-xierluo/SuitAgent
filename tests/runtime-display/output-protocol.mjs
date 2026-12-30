import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const { RUNTIME_LABEL_BUNDLE, LINKEDOM_ENTRY, OUTPUT_CAPABILITY_CLI, OUTPUT_LEGACY_CLI } = process.env
assert.ok(
  RUNTIME_LABEL_BUNDLE && LINKEDOM_ENTRY && OUTPUT_CAPABILITY_CLI && OUTPUT_LEGACY_CLI,
  'Set the isolated DOM bundle and exact new/old test CLI paths',
)
const { parseHTML } = await import(pathToFileURL(LINKEDOM_ENTRY).href)
const { window } = parseHTML('<!doctype html><html><body><main id="root"></main></body></html>')
for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'MutationObserver'])
  if (window[key]) globalThis[key] = window[key]
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { language: 'zh-CN', languages: ['zh-CN'], userAgent: 'offline-fixture' },
})
const storage = new Map()
window.localStorage = globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: (key) => storage.delete(key),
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
  pathToFileURL(RUNTIME_LABEL_BUNDLE).href
)

const root = createRoot(document.querySelector('#root'))
const protocolFor = (name) => (name === 'codex' ? 'codex-jsonl' : 'claude-json')
const answer = 'Synthetic structured result'
const text = 'Synthetic text result'
const jsonl = [
  { type: 'thread.started', thread_id: 'fixture' },
  { type: 'turn.started' },
  { type: 'item.completed', item: { id: 'fixture', type: 'agent_message', text: answer } },
  { type: 'turn.completed', usage: {} },
]
  .map(JSON.stringify)
  .join('\n')
const result = JSON.stringify({
  type: 'result',
  subtype: 'success',
  is_error: false,
  num_turns: 1,
  result: answer,
})
const script = `#!/bin/sh
set -e
printf '%s\\n' "$@" > "$HOME/argv"
/bin/cat > "$HOME/input"
echo invoked >> "$HOME/calls"
case " $* " in
  *" --json "*) /bin/cat "$HOME/codex-result" ;;
  *" --output-format json "*) /bin/cat "$HOME/claude-result" ;;
  *) echo '${text}' ;;
esac
`
const runFixture = (executable, tool) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'suitagent-output-ui-fixture-')))
  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true, mode: 0o700 })
  writeFileSync(join(bin, tool), script, { mode: 0o700 })
  writeFileSync(join(home, 'codex-result'), jsonl + '\n')
  writeFileSync(join(home, 'claude-result'), result + '\n')
  const call = (op, params = {}) => {
    const child = spawnSync(executable, ['--demo', op, '-'], {
      cwd: home,
      env: { PATH: bin + ':/usr/bin:/bin', HOME: home, SUITAGENT_HOME: join(home, 'trial') },
      input: JSON.stringify(params),
      encoding: 'utf8',
      timeout: 18000,
    })
    if (child.status !== 0) throw Error(child.stderr)
    return JSON.parse(child.stdout).result
  }
  const profile = call('connection.save', {
    kind: 'harness',
    harnessId: tool,
    name: 'Synthetic ' + tool,
    path: join(bin, tool),
    confirm: true,
  })
  const matter = call('matter.list')[0]
  const task = call('agent.assign', {
    id: matter.id,
    branchId: matter.branches[0].id,
    roleId: 'research',
    prompt: 'Synthetic task',
    requestId: 'fixture-task',
  })
  return {
    home,
    call,
    profile,
    matter,
    task,
    count: () =>
      existsSync(join(home, 'calls'))
        ? readFileSync(join(home, 'calls'), 'utf8').trim().split('\n').length
        : 0,
  }
}
let ctx, props, calls, receipts, locks, memories, mutatePreview, workspace, useScope, pausePreview
window.__TAURI_INTERNALS__ = {
  transformCallback() {
    return 1
  },
  async invoke(command, args = {}) {
    assert.equal(command, 'connection_scoped')
    assert.equal(args.workspace, workspace)
    assert.equal(args.demo, true)
    const { op, params, demo } = args
    calls.push({ op, params })
    let result = op === 'scope.probe' ? { protocol: 1 } : ctx.call(op, params)
    if (op === 'connection.preview' && mutatePreview) result = mutatePreview(result)
    if (op === 'connection.preview' && pausePreview) {
      const held = pausePreview
      held.started = true
      await held.promise
    }
    return { workspace, demo, result }
  },
}
const count = (op) => calls.filter((c) => c.op === op).length
const last = (op) => calls.filter((c) => c.op === op).at(-1)?.params
const previewButton = () =>
  [...document.querySelectorAll('.cn-run-line .cn-action')].find(
    (b) => b.textContent.trim() === t('预览发送'),
  )
const modeSelect = () =>
  [...document.querySelectorAll('select')].find((el) => el.getAttribute('aria-label') === t('本次答复格式'))
const sheet = () => document.querySelector('dialog[open]')
const button = (name, base = document) =>
  [...base.querySelectorAll('button')].find((b) => b.textContent.trim() === t(name))
const click = async (el) => {
  assert.ok(el, 'button exists')
  assert.equal(el.disabled, false)
  await act(async () => el.click())
}
const pickOutput = async () => {
  const el = modeSelect()
  assert.ok(el)
  const value = protocolFor(ctx.profile.harnessId)
  assert.equal(el.querySelector(`option[value="${value}"]`)?.value, value)
  // LinkeDOM does not implement writable select.value in all versions.
  const option = el.querySelector(`option[value="${value}"]`)
  await act(async () => {
    for (const candidate of el.querySelectorAll('option')) candidate.selected = candidate === option
    Object.defineProperty(el, 'value', { configurable: true, get: () => value })
    el.dispatchEvent(new window.Event('change', { bubbles: true }))
    delete el.value
  })
}
const render = async () => {
  const child = h(RunConnection, props)
  await act(async () =>
    root.render(useScope ? h(WorkspaceScope, { workspace, demo: true, locks, memories }, child) : child),
  )
}
async function scenario(name, binary, tool, language, fn) {
  await act(async () => root.render(null))
  ctx = runFixture(binary, tool)
  try {
    setLanguage(language)
    calls = []
    receipts = []
    locks = new Map()
    memories = new Map()
    mutatePreview = undefined
    pausePreview = undefined
    workspace = 'synthetic-workspace'
    useScope = true
    props = {
      execute: async (op, params) => ctx.call(op, params),
      task: ctx.task,
      matter: ctx.matter,
      initialId: ctx.profile.id,
      initialRevision: ctx.profile.revision,
      profiles: [ctx.profile],
      profileRead: 'ready',
      disabled: false,
      onConnections: () => {},
      onResult: async (task) => receipts.push(task),
      onRecheck: async () => {},
      reloadProfiles: async () => {},
      requestState: () => {},
    }
    await render()
    await fn()
    console.log('PASS', name)
  } finally {
    await act(async () => root.render(null))
    rmSync(ctx.home, { force: true, recursive: true })
  }
}
for (const [tool, language] of [
  ['codex', 'en-US'],
  ['claude', 'ja-JP'],
]) {
  await scenario('new-' + tool, OUTPUT_CAPABILITY_CLI, tool, language, async () => {
    assert.deepEqual(ctx.profile.outputProtocols, [protocolFor(tool)])
    assert.ok(modeSelect())
    assert.equal(modeSelect().querySelector('option[value=""]').textContent, t('默认文本答复'))
    assert.equal(ctx.count(), 0)
    await pickOutput()
    await click(previewButton())
    assert.equal(last('connection.preview').outputProtocol, protocolFor(tool))
    assert.equal(ctx.count(), 0)
    assert.ok(sheet())
    const label = t(tool === 'codex' ? 'Codex JSONL（结构化终态）' : 'Claude JSON（结构化终态）')
    assert.ok(sheet().textContent.includes(t('本次答复格式：{format}', { format: label })))
    await click(button('确认发送', sheet()))
    assert.equal(last('connection.generate').outputProtocol, protocolFor(tool))
    assert.equal(receipts[0].output, answer)
    assert.equal(ctx.count(), 1)
    assert.match(
      readFileSync(join(ctx.home, 'argv'), 'utf8'),
      tool === 'codex' ? /--json/ : /--output-format\njson/,
    )
  })
}
await scenario('legacy-text', OUTPUT_LEGACY_CLI, 'codex', 'zh-CN', async () => {
  assert.equal(ctx.profile.outputProtocols, undefined)
  assert.equal(modeSelect(), undefined)
  await click(previewButton())
  assert.equal(last('connection.preview').outputProtocol, undefined)
  await click(button('确认发送', sheet()))
  assert.equal(last('connection.generate').outputProtocol, undefined)
  assert.equal(receipts[0].output.trim(), text)
  assert.equal(ctx.count(), 1)
})
await scenario('legacy-host-ignores-field', OUTPUT_LEGACY_CLI, 'codex', 'zh-CN', async () => {
  props.profiles = [{ ...ctx.profile, outputProtocols: ['codex-jsonl'] }]
  await render()
  await pickOutput()
  await click(previewButton())
  assert.equal(last('connection.preview').outputProtocol, 'codex-jsonl')
  assert.equal(sheet(), null)
  assert.ok(document.body.textContent.includes(t('预览未核实所选答复格式，本次未发送。请重新预览。')))
  assert.equal(count('connection.dismiss'), 1)
  assert.equal(count('connection.generate'), 0)
  assert.equal(ctx.count(), 0)
})
await scenario('incorrect-echo', OUTPUT_CAPABILITY_CLI, 'claude', 'zh-CN', async () => {
  mutatePreview = (p) => ({ ...p, outputProtocol: 'codex-jsonl' })
  await pickOutput()
  await click(previewButton())
  assert.equal(sheet(), null)
  assert.equal(count('connection.dismiss'), 1)
  assert.equal(count('connection.generate'), 0)
  assert.equal(ctx.count(), 0)
})
await scenario('capability-drift', OUTPUT_CAPABILITY_CLI, 'codex', 'zh-CN', async () => {
  await pickOutput()
  await click(previewButton())
  assert.ok(sheet())
  props.profiles = [{ ...ctx.profile, outputProtocols: undefined }]
  await render()
  assert.equal(button('确认发送', sheet()).disabled, true)
  await click(button('取消', sheet()))
  assert.ok(
    document.body.textContent.includes(t('所选结构化答复格式当前不可用，请重新核对程序或明确改用文本。')),
  )
  assert.equal(previewButton().disabled, true)
  assert.equal(count('connection.generate'), 0)
  assert.equal(ctx.count(), 0)
  await click(button('明确改用文本'))
  assert.equal(modeSelect(), undefined)
  await click(previewButton())
  assert.equal(last('connection.preview').outputProtocol, undefined)
  await click(button('确认发送', sheet()))
  assert.equal(receipts[0].output.trim(), text)
  assert.equal(ctx.count(), 1)
})
await scenario('no-scope', OUTPUT_CAPABILITY_CLI, 'claude', 'zh-CN', async () => {
  useScope = false
  await render()
  assert.equal(modeSelect(), undefined)
})
await scenario('profile-revision-drift', OUTPUT_CAPABILITY_CLI, 'claude', 'zh-CN', async () => {
  await pickOutput()
  const changed = ctx.call('connection.select', {
    id: ctx.profile.id,
    revision: ctx.profile.revision,
    model: 'fictional-model',
  })
  props.profiles = [changed]
  await render()
  assert.equal(modeSelect(), undefined)
  assert.equal(previewButton().disabled, true)
  assert.equal(ctx.count(), 0)
  assert.equal(count('connection.generate'), 0)
})
await scenario('capability-drift-during-preview', OUTPUT_CAPABILITY_CLI, 'codex', 'zh-CN', async () => {
  await pickOutput()
  let release
  pausePreview = { started: false, promise: new Promise((resolve) => (release = resolve)) }
  await click(previewButton())
  assert.equal(pausePreview.started, true)
  props.profiles = [{ ...ctx.profile, outputProtocols: undefined }]
  await render()
  await act(async () => release())
  assert.equal(sheet(), null)
  // The scoped bridge deliberately withholds a stale response (including its
  // ticket ID); no confirmation is shown. A later fresh preview replaces it.
  assert.equal(count('connection.dismiss'), 0)
  assert.equal(count('connection.preview'), 1)
  assert.equal(count('connection.generate'), 0)
  assert.equal(ctx.count(), 0)
})
await scenario('scope-drift', OUTPUT_CAPABILITY_CLI, 'codex', 'zh-CN', async () => {
  await pickOutput()
  await click(previewButton())
  assert.ok(sheet())
  workspace = 'other-synthetic-workspace'
  await render()
  assert.equal(sheet(), null)
  assert.equal(modeSelect(), undefined)
  assert.equal(previewButton().disabled, true)
  assert.equal(count('connection.generate'), 0)
  assert.equal(ctx.count(), 0)
})
await scenario('normal-identity-change-after-preview', OUTPUT_CAPABILITY_CLI, 'claude', 'zh-CN', async () => {
  await pickOutput()
  await click(previewButton())
  assert.ok(sheet())
  const next = join(ctx.home, '.local', 'bin', 'new-claude')
  writeFileSync(next, script + '\n# changed\n', { mode: 0o700 })
  renameSync(next, join(ctx.home, '.local', 'bin', 'claude'))
  await click(button('确认发送', sheet()))
  // The cached view was correct at preview. The real kernel refuses changed
  // identity at dispatch; preserve the existing conservatively unknown receipt.
  assert.equal(count('connection.generate'), 1)
  assert.equal(ctx.count(), 0)
  assert.deepEqual(receipts, [])
  assert.ok(
    document.body.textContent.includes(t('上次发送结果待核，请核对原任务与服务记录，系统不会自动重发。')),
  )
  assert.equal(count('connection.generate'), 1)
})
setLanguage('zh-CN')
await act(async () => root.unmount())
