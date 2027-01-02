import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { createPetIntakeHandoff } from '../desktop/src/features/pet/handoff.ts'

const scope = { workspace: 'synthetic-workspace', demo: true }
const other = { workspace: 'synthetic-other', demo: false }

test('one request is claimed once; duplicates and stale completion cannot release another handoff', () => {
  const h = createPetIntakeHandoff()
  const first = h.issue(scope)
  assert.ok(first)
  assert.equal(h.issue(scope), undefined)
  assert.equal(h.claim({ ...first }, scope), false)
  assert.equal(h.claim(first, scope), true)
  assert.equal(h.claim(first, scope), false)
  assert.equal(h.current(first), true)
  assert.equal(h.issue(scope), undefined)
  h.finish(first)
  const second = h.issue(scope)
  h.finish(first)
  assert.equal(h.claim(second, scope), true)
  assert.equal(h.current(first), false)
})

test('close/reopen before claim, workspace or mode mismatch, and restore invalidation fail closed', () => {
  const h = createPetIntakeHandoff()
  const first = h.issue(scope)
  h.cancelPending()
  const second = h.issue(scope)
  assert.equal(h.claim(first, scope), false)
  assert.equal(h.claim(second, other), false)
  assert.equal(h.claim(second, scope), false)
  const third = h.issue(scope)
  assert.equal(h.claim(third, { ...scope, demo: false }), false)
  const fourth = h.issue(scope)
  assert.equal(h.claim(fourth, scope), true)
  h.cancelPending() // closing Pet does not cancel a picker Home has already opened
  assert.equal(h.current(fourth), true)
  h.invalidate()
  assert.equal(h.current(fourth), false)
  assert.equal(h.pending(fourth), false)
})

function actualHandlers(path, names, deps) {
  const source = ts.createSourceFile(
    path,
    readFileSync(new URL('../desktop/src/' + path, import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  const found = new Map()
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) found.set(node.name.text, node)
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.equal(found.size, names.length)
  const js = ts.transpileModule(names.map((name) => found.get(name).getText(source)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  return new Function(...Object.keys(deps), js + '\nreturn {' + names.join(',') + '}')(...Object.values(deps))
}

test('actual App request checks restore, dialog, scope and duplicate before Home navigation; claims once', () => {
  const h = createPetIntakeHandoff()
  let ticket
  let modal = false
  const restoringNow = { current: true }
  const navigations = []
  const notices = []
  const actions = actualHandlers('App.tsx', ['requestPetIntake', 'claimPetIntake', 'togglePet'], {
    data: scope,
    demo: true,
    petOpen: true,
    active: 'home',
    restoringNow,
    intakeDialogOpen: () => modal,
    notify: (text) => notices.push(text),
    t: (text) => text,
    petHandoff: h,
    setPetTicket: (next) => {
      ticket = typeof next === 'function' ? next(ticket) : next
    },
    setPetWorkspace: () => {},
    go: (dest) => navigations.push(dest),
  })
  actions.requestPetIntake()
  restoringNow.current = false
  modal = true
  actions.requestPetIntake()
  assert.equal(ticket, undefined)
  assert.deepEqual(navigations, [])
  modal = false
  actions.requestPetIntake()
  const first = ticket
  actions.requestPetIntake()
  assert.deepEqual(navigations, ['home'])
  assert.equal(ticket, first)
  actions.togglePet()
  assert.equal(actions.claimPetIntake(first), false)
  actions.requestPetIntake()
  const second = ticket
  assert.equal(actions.claimPetIntake(second), true)
  assert.equal(actions.claimPetIntake(second), false)
  assert.equal(ticket, undefined)
  assert.equal(notices.length, 3)
})

function pickerHarness() {
  const deferred = Promise.withResolvers()
  const calls = []
  const h = createPetIntakeHandoff()
  const ticket = h.issue(scope)
  assert.ok(h.claim(ticket, scope))
  const request = { current: () => h.current(ticket), finish: () => h.finish(ticket) }
  const busy = { current: false }
  const materialScope = { current: scope }
  const isActive = { current: true }
  let dialog = false
  const { chooseFiles } = actualHandlers('features/agent-home/index.tsx', ['chooseFiles'], {
    busy,
    materialScope,
    isActive,
    mounted: { current: true },
    intakeDialogOpen: () => dialog,
    progress: (text) => calls.push(['progress', text]),
    pick: (params) => {
      calls.push(['pick', params])
      return deferred.promise
    },
    notify: (text) => calls.push(['notice', text]),
    warn: (text) => calls.push(['warn', text]),
    tr: (text) => text,
    errorText: (error) => String(error),
    handleDrop: {
      current: async (paths, guard) => {
        assert.ok(guard?.())
        calls.push(['receive', paths])
      },
    },
  })
  return {
    chooseFiles,
    request,
    deferred,
    calls,
    h,
    ticket,
    busy,
    materialScope,
    isActive,
    dialog: (val) => {
      dialog = val
    },
  }
}

test('actual Home picker cancellation never calls intake or touches the draft; selected paths go through receive once', async () => {
  for (const paths of [null, ['/synthetic/a.pdf']]) {
    const p = pickerHarness()
    const pending = p.chooseFiles(p.request)
    assert.equal(p.busy.current, true)
    p.deferred.resolve(paths)
    await pending
    assert.equal(p.busy.current, false)
    assert.equal(p.h.current(p.ticket), false)
    assert.equal(p.calls.filter(([kind]) => kind === 'pick').length, 1)
    assert.equal(p.calls.filter(([kind]) => kind === 'receive').length, paths ? 1 : 0)
    if (paths) assert.deepEqual(p.calls.find(([kind]) => kind === 'receive')[1], paths)
    assert.ok(!p.calls.some(([kind]) => kind === 'warn'))
  }
})

test('busy or dialog blocks the actual Home picker without retrying; later scope changes invalidate selection', async () => {
  for (const kind of ['busy', 'dialog']) {
    const p = pickerHarness()
    if (kind === 'busy') p.busy.current = true
    else p.dialog(true)
    await p.chooseFiles(p.request)
    assert.ok(p.calls.some(([type]) => type === 'notice'))
    assert.ok(!p.calls.some(([type]) => type === 'pick' || type === 'receive'))
    assert.equal(p.h.current(p.ticket), false)
  }
  const withdrawn = pickerHarness()
  withdrawn.h.invalidate()
  await withdrawn.chooseFiles(withdrawn.request)
  assert.deepEqual(withdrawn.calls, [])
  for (const invalidate of ['scope', 'restore', 'leave', 'dialog']) {
    const p = pickerHarness()
    const pending = p.chooseFiles(p.request)
    if (invalidate === 'scope') p.materialScope.current = other
    if (invalidate === 'restore') p.h.invalidate()
    if (invalidate === 'leave') p.isActive.current = false
    if (invalidate === 'dialog') p.dialog(true)
    p.deferred.resolve(['/synthetic/a.pdf'])
    await pending
    assert.ok(!p.calls.some(([kind]) => kind === 'receive'))
    assert.equal(p.h.current(p.ticket), false)
  }
})

test('invalidation during actual intake preview prevents appending stale sources', async () => {
  const h = createPetIntakeHandoff()
  const ticket = h.issue(scope)
  assert.ok(h.claim(ticket, scope))
  const delayed = Promise.withResolvers()
  const writes = []
  const busy = { current: false }
  const { receive } = actualHandlers('features/agent-home/index.tsx', ['receive'], {
    busy,
    isActive: { current: true },
    mounted: { current: true },
    materialScope: { current: scope },
    petPreviewScopes: { current: new WeakMap() },
    sources: [{ name: 'original.pdf', version: 'v1', size: 1 }],
    execute: (op, params) => {
      assert.equal(op, 'file.intake')
      assert.deepEqual(params.sources, ['/synthetic/new.pdf'])
      return delayed.promise
    },
    progress: () => {},
    warn: () => {},
    tr: (text) => text,
    notify: () => {},
    errorText: (error) => String(error),
    attach: (items) => writes.push(items),
    selected: false,
    show: () => {},
    newCase: false,
    enter: () => {},
  })
  const pending = receive(['/synthetic/new.pdf'], () => h.current(ticket))
  h.invalidate()
  delayed.resolve({ items: [{ name: 'new.pdf', version: 'v2', size: 1 }], rejected: [] })
  await pending
  assert.deepEqual(writes, [])
  assert.equal(busy.current, false)
})

test('explicit workspace change revokes pending or consumed requests before changing mode', () => {
  for (const claimed of [false, true]) {
    const h = createPetIntakeHandoff()
    const ticket = h.issue(scope)
    if (claimed) assert.ok(h.claim(ticket, scope))
    let changed = false
    const { switchWorkspace } = actualHandlers('App.tsx', ['switchWorkspace', 'invalidatePetIntake'], {
      petHandoff: h,
      setPetTicket: (next) => assert.equal(next, undefined),
      change: (mode) => {
        assert.equal(mode, false)
        assert.equal(h.pending(ticket), false)
        assert.equal(h.current(ticket), false)
        changed = true
      },
    })
    switchWorkspace(false)
    assert.equal(changed, true)
  }
})
