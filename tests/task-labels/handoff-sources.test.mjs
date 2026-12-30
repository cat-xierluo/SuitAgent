import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

// Build from the repository root with tests/task-labels/task-build.mjs.
// Set TASK_LABEL_BUNDLE to its output and TASK_LABEL_DOM_MODULE to the path to a LinkeDOM module.
if (!process.env.TASK_LABEL_BUNDLE || !process.env.TASK_LABEL_DOM_MODULE) {
  test('handoff sources need offline DOM fixture', { skip: true }, () => {})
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
  const { AgentDesk, setLanguage } = await import(pathToFileURL(process.env.TASK_LABEL_BUNDLE).href)
  const matter = {
    id: 'case-A',
    name: '虚构案',
    client: '',
    kind: '诉讼',
    status: 'active',
    accepted: false,
    engagement: { contract: '', payment: '', firm: '' },
    path: '',
    revision: 1,
    writable: true,
    updatedAt: '2026-01-01T00:00:00Z',
    branches: [{ id: 'branch', name: '程序', done: false }],
    records: [],
  }
  const baseTask = {
    id: matter.id,
    taskId: 'task-A',
    branchId: 'branch',
    roleId: 'writer',
    roleName: '研究',
    prompt: '虚构任务',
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
  const noop = () => {}
  test('handoff distinguishes recorded new attachment and potentially inherited sources', async () => {
    for (const [locale, none, added, inherited, unknown] of [
      ['zh-CN', '本次记录未显示新增材料', '本次记录显示新增材料', '接力可能继承材料', '附加材料信息不完整'],
      [
        'en-US',
        'No new attachment is recorded',
        'A new attachment is recorded',
        'may inherit',
        'attachment information is incomplete',
      ],
      [
        'ja-JP',
        '今回の記録に新規添付はありません',
        '今回の記録に新規添付があります',
        '引き継ぐ可能性',
        '添付情報が不完全',
      ],
    ]) {
      setLanguage(locale)
      for (const [variant, reference] of [
        ['none', undefined],
        ['added', { path: 'fictional.txt', version: 'v1' }],
        ['duplicate', { path: 'fictional.txt', version: 'v1' }],
        ['unknown', {}],
        ['missingVersion', { path: 'partial.txt' }],
        ['blankPath', { path: '  ', version: 'v1' }],
        ['blankVersion', { path: 'fictional.txt', version: '  ' }],
        ['missingPath', { version: 'v1' }],
        ['changedParent', { path: 'fictional.txt', version: 'v1' }],
        ['noParent', undefined],
      ]) {
        const calls = []
        const task = {
          ...baseTask,
          parentId: variant === 'noParent' ? undefined : 'parent-fictional',
          reference,
          ...(variant === 'duplicate' ? { sources: [{ path: 'fictional.txt', version: 'v1' }] } : {}),
        }
        const execute = async (op) => {
          calls.push(op)
          if (op === 'agent.list')
            return {
              roles: [],
              tasks:
                variant === 'changedParent'
                  ? [
                      task,
                      {
                        ...baseTask,
                        taskId: 'parent-fictional',
                        parentId: 'grandparent-fictional',
                        status: 'accepted',
                        prompt: '上游内容已变',
                        sources: [{ path: 'changed-upstream.txt', version: 'v2' }],
                      },
                    ]
                  : [task],
            }
          if (op === 'connection.routes') return { routes: [], revision: 1 }
          throw Error('unexpected operation')
        }
        const root = createRoot(document.querySelector('#root'))
        await act(async () => {
          root.render(
            h(AgentDesk, {
              active: true,
              execute,
              matters: [matter],
              connections: {
                profiles: [],
                onConnections: noop,
                reloadProfiles: async () => {},
                requestState: noop,
              },
              refresh: async () => {},
              notify: noop,
              onOpen: noop,
              onPeek: noop,
              onNew: noop,
              onGrants: noop,
              signature: 'fictional',
            }),
          )
          await Promise.resolve()
        })
        await act(async () => {
          document
            .querySelector('.ag-task-list button')
            .dispatchEvent(new window.Event('click', { bubbles: true }))
          await Promise.resolve()
        })
        const detail = document.querySelector('.ag-detail').textContent
        if (variant === 'noParent') {
          assert(!detail.includes(inherited))
          assert.equal(calls.filter((op) => !['agent.list', 'connection.routes'].includes(op)).length, 0)
          await act(async () => root.unmount())
          continue
        }
        assert(detail.includes(inherited))
        assert(
          detail.includes(
            variant === 'none'
              ? none
              : ['added', 'duplicate', 'changedParent'].includes(variant)
                ? added
                : unknown,
          ),
        )
        assert(!detail.includes('changed-upstream.txt'))
        assert(!detail.includes('本次未附原件'))
        assert.equal(calls.filter((op) => !['agent.list', 'connection.routes'].includes(op)).length, 0)
        await act(async () => root.unmount())
      }
    }
  })
}
