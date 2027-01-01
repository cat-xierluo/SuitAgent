import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

// Build in an isolated copy; supply TASK_LABEL_BUNDLE and TASK_LABEL_DOM_MODULE.
if (!process.env.TASK_LABEL_BUNDLE || !process.env.TASK_LABEL_DOM_MODULE) {
  test('task label needs offline DOM fixture', { skip: true }, () => {})
} else {
  const { parseHTML } = await import(pathToFileURL(process.env.TASK_LABEL_DOM_MODULE).href)
  const { window } = parseHTML('<!doctype html><html><body><main id="root"></main></body></html>')
  Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  Object.defineProperty(globalThis, 'navigator', {
    value: { language: 'zh-CN', languages: ['zh-CN'], userAgent: 'offline-dom' },
    configurable: true,
  })
  window.localStorage = globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.requestAnimationFrame = () => 0
  globalThis.cancelAnimationFrame = () => {}
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.HTMLElement.prototype.scrollIntoView = function () {}
  globalThis.fetch = () => {
    throw Error('network forbidden')
  }
  const { createElement: h, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { AgentDesk, setLanguage, taskIdentity } = await import(
    pathToFileURL(process.env.TASK_LABEL_BUNDLE).href
  )
  const baseMatter = {
    name: '同名案',
    client: '',
    kind: '诉讼',
    status: 'active',
    accepted: false,
    engagement: { contract: '', payment: '', firm: '' },
    path: '',
    revision: 1,
    writable: true,
    updatedAt: '2026-01-01T00:00:00Z',
    branches: [{ id: 'branch', name: '同程序', done: false }],
    records: [],
  }
  const matters = [
    { ...baseMatter, id: 'case-A' },
    { ...baseMatter, id: 'case-B' },
  ]
  const baseTask = {
    branchId: 'branch',
    roleId: 'writer',
    roleName: '研究',
    prompt: '同任务',
    status: 'queued',
    revision: 1,
    matterRevision: 1,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    output: '',
    sources: [],
    engine: 'local',
    feedback: '',
    requestId: 'fake',
  }
  const tasks = [
    { ...baseTask, id: 'case-A', taskId: 'task-A' },
    { ...baseTask, id: 'case-B', taskId: 'task-B' },
  ]
  const calls = []
  const execute = async (op, args) => {
    calls.push({ op, args })
    if (op === 'agent.list') return { roles: [], tasks }
    if (op === 'connection.routes') return { routes: [], revision: 1 }
    if (op === 'agent.review') return {}
    throw Error('unexpected operation')
  }
  const noop = () => {}
  const props = {
    active: true,
    execute,
    matters,
    connections: { profiles: [], onConnections: noop, reloadProfiles: async () => {}, requestState: noop },
    refresh: async () => {},
    notify: noop,
    onOpen: noop,
    onPeek: noop,
    onNew: noop,
    onGrants: noop,
    signature: 'fictional',
  }
  const root = createRoot(document.querySelector('#root'))
  test('same-looking tasks have distinguishable case and task indicators', async () => {
    for (const language of ['zh-CN', 'en-US', 'ja-JP']) {
      setLanguage(language)
      await act(async () => {
        root.render(h(AgentDesk, props))
        await Promise.resolve()
      })
      const rows = [...document.querySelectorAll('.ag-task-list button')]
      assert.equal(rows.length, 2)
      assert.notEqual(rows[0].textContent, rows[1].textContent)
      assert(rows.every((row) => !row.textContent.includes('case-A') && !row.textContent.includes('task-A')))
      await act(async () => {
        rows[0].dispatchEvent(new window.Event('click', { bubbles: true }))
        await Promise.resolve()
      })
      const detail = document.querySelector('.ag-detail').textContent
      assert(detail.includes(rows[0].querySelector('[data-task-identity]').textContent))
      assert(!detail.includes('task-A') && !detail.includes('case-A'))
    }
    assert.deepEqual(
      taskIdentity(tasks[0], tasks, matters),
      taskIdentity(tasks[0], [...tasks].reverse(), [...matters].reverse()),
    )
    assert.equal(
      taskIdentity(tasks[0], tasks, matters, (id) => (id.startsWith('case-') ? 'collision' : id)),
      undefined,
    )
    assert.equal(
      taskIdentity(tasks[0], tasks, matters, (id) => (id.startsWith('task-') ? 'collision' : id)),
      undefined,
    )
    assert.notEqual(tasks[0].taskId, tasks[1].taskId)
    assert.equal(taskIdentity(tasks[0], tasks, [matters[1]]), undefined)
    assert.deepEqual(
      calls.filter((c) => !['agent.list', 'connection.routes'].includes(c.op)).map((c) => c.op),
      [],
    )
    setLanguage('zh-CN')
    const missingProps = { ...props, matters: [matters[1]] }
    await act(async () => {
      root.render(h(AgentDesk, missingProps))
      await Promise.resolve()
    })
    const missing = [...document.querySelectorAll('.ag-task-list button')][0]
    assert(missing.querySelector('[data-task-identity]').textContent.includes('无法可靠区分'))
    await act(async () => {
      root.render(h(AgentDesk, props))
      await Promise.resolve()
    })
    const rows = [...document.querySelectorAll('.ag-task-list button')]
    await act(async () => {
      rows[0].dispatchEvent(new window.Event('click', { bubbles: true }))
      await Promise.resolve()
    })
    const find = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === text)
    await act(async () => {
      find('取消任务').dispatchEvent(new window.Event('click', { bubbles: true }))
      await Promise.resolve()
    })
    assert.equal(calls.filter((c) => c.op === 'agent.review').length, 0)
    await act(async () => {
      find('确认取消').dispatchEvent(new window.Event('click', { bubbles: true }))
      await Promise.resolve()
    })
    const writes = calls.filter((c) => c.op === 'agent.review')
    assert.equal(writes.length, 1)
    assert.equal(writes[0].args.id, tasks[0].id)
    assert.equal(writes[0].args.taskId, tasks[0].taskId)
    await act(async () => root.unmount())
  })
}
