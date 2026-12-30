import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { renameSync } from 'node:fs'
import { client } from '../support.mjs'

if (!process.env.TASK_LABEL_BUNDLE || !process.env.TASK_LABEL_DOM_MODULE || !process.env.SUITAGENT_CLI) {
  test('task evidence needs the isolated combined CLI and offline DOM fixture', { skip: true }, () => {})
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
  const { AgentDesk, WorkspaceScope, setLanguage } = await import(
    pathToFileURL(process.env.TASK_LABEL_BUNDLE).href
  )
  const noop = () => {}
  const panel = () => document.querySelector('[data-task-evidence]')
  const click = async (node) => {
    assert.ok(node)
    await act(async () => {
      node.dispatchEvent(new window.Event('click', { bubbles: true }))
      await Promise.resolve()
    })
  }
  const button = (phrase) =>
    [...panel().querySelectorAll('button')].find((n) => n.textContent.includes(phrase))
  const setup = async (t, q, matter, task, transform = async (value) => value) => {
    const calls = []
    const locks = new Map()
    const root = createRoot(document.querySelector('#root'))
    t.after(async () => {
      await act(async () => root.unmount())
    })
    let sequence = 0
    window.__TAURI_INTERNALS__ = {
      invoke: async (command, args) => {
        assert.equal(command, 'connection_scoped')
        calls.push({ workspace: args.workspace, op: args.op, params: args.params })
        let result
        if (args.op === 'scope.probe') result = { protocol: 1 }
        else if (args.op === 'agent.list') result = q('agent.list')
        else if (args.op === 'connection.routes') result = { routes: [], revision: 1 }
        else if (args.op === 'agent.evidence')
          result = await transform(q('agent.evidence', args.params), args)
        else throw Error('unexpected operation ' + args.op)
        return { workspace: args.workspace, demo: args.demo, result }
      },
    }
    const render = async (
      workspace = 'fictional-workspace-A',
      selected = task,
      active = true,
      signature = 'fixture',
    ) => {
      await act(async () => {
        root.render(
          h(
            WorkspaceScope,
            { workspace, demo: true, locks },
            h(AgentDesk, {
              active,
              execute: async () => {
                throw Error('unscoped invocation')
              },
              matters: [matter],
              target: { id: selected.id, taskId: selected.taskId, seq: ++sequence },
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
              signature,
            }),
          ),
        )
        await Promise.resolve()
      })
      // The target is applied after tasks are loaded. Click the visible task if
      // the persisted scope's selection was reset during a workspace change.
      if (active && !panel()) {
        const item = [...document.querySelectorAll('.ag-task-list button')].find((n) =>
          n.textContent.includes(selected.prompt),
        )
        if (item) await click(item)
      }
      assert.equal(!!panel(), active)
    }
    return { render, calls }
  }
  const assign = (q, m, requestId) =>
    q('agent.assign', {
      id: m.id,
      branchId: m.branches[0].id,
      roleId: 'manager',
      prompt: '虚构任务 ' + requestId,
      requestId,
    })
  const bind = ({ id, taskId, revision }) => ({ id, taskId, revision })

  test('real CLI evidence in the scoped AgentDesk: pagination, historic and current export states, three languages', async (t) => {
    const { req: q } = client(t)
    const [m] = q('matter.list')
    let task = assign(q, m, 'fictional-long')
    for (let i = 0; i < 51; i++) {
      task = q('agent.run', bind(task))
      if (i < 50) task = q('agent.review', { ...bind(task), action: 'return', feedback: '虚构复核' })
    }
    task = q('agent.review', { ...bind(task), action: 'accept' })
    const params = (path, requestId) => ({ ...bind(task), path, requestId, confirmed: true })
    q('agent.export', params('fictional-good.docx', 'fictional-good'))
    q('agent.export', params('fictional-moved.docx', 'fictional-moved'))
    renameSync(join(m.path, 'fictional-moved.docx'), join(m.path, 'fictional-moved-away.docx'))
    q('agent.export', params('fictional-good.docx', 'fictional-pending'), undefined, true)
    const matter = q('matter.get', { id: m.id })
    const { render, calls } = await setup(t, q, matter, task)
    for (const [lang, read, earlier, accepted, good, changed, pending] of [
      [
        'zh-CN',
        '读取并核对任务证据',
        '读取更早的运行凭据',
        '采用回执已登记',
        '当前文件身份及版本已核对',
        '当前文件待核',
        '导出意图已登记，结果待核',
      ],
      [
        'en-US',
        'Read and check task evidence',
        'Read earlier run evidence',
        'Acceptance receipt recorded',
        'current file identity and version checked',
        'current file needs review',
        'Export intent recorded; result needs review',
      ],
      [
        'ja-JP',
        'タスクの証拠を読み取って確認',
        'さらに古い実行記録を読む',
        '採用の記録あり',
        '現在のファイル識別と版を確認済み',
        '現在のファイルは要確認',
        '出力の意図を記録済み。結果は要確認',
      ],
    ]) {
      setLanguage(lang)
      await render('fictional-workspace-A', task, true, lang)
      assert.ok(!panel().textContent.includes(accepted))
      const firstRead = calls.length
      await click(button(read))
      assert.deepEqual(
        calls.slice(firstRead).map((c) => c.op),
        ['scope.probe', 'agent.evidence'],
      )
      assert.ok(panel().textContent.includes(accepted))
      assert.ok(panel().textContent.includes(good))
      assert.ok(panel().textContent.includes(changed))
      assert.ok(panel().textContent.includes(pending))
      assert.equal(panel().querySelectorAll('ol li').length, 50)
      const nextRead = calls.length
      await click(button(earlier))
      assert.deepEqual(
        calls.slice(nextRead).map((c) => c.op),
        ['scope.probe', 'agent.evidence'],
      )
      assert.equal(panel().querySelectorAll('ol li').length, 51)
      assert.ok(!button(earlier))
      assert.ok(!panel().textContent.includes(task.output))
      assert.ok(!panel().textContent.includes('fictional-moved-away.docx'))
    }
    const readCalls = calls.filter((c) => c.op === 'agent.evidence')
    assert.equal(readCalls.length, 6)
    assert.ok(readCalls.every((c) => c.params.id === task.id && c.params.taskId === task.taskId))
    assert.ok(
      !calls.some((c) =>
        [
          'agent.export',
          'agent.review',
          'agent.correction.record',
          'agent.generate',
          'connection.generate',
          'connection.test',
        ].includes(c.op),
      ),
    )
  })

  test('wrong-task or wrong-revision evidence is not displayed; legacy absence and delayed scoped response stay unverified', async (t) => {
    setLanguage('zh-CN')
    const { req: q } = client(t)
    const [m] = q('matter.list')
    let task = q('agent.run', bind(assign(q, m, 'fictional-one')))
    task = q('agent.review', { ...bind(task), action: 'accept' })
    q('agent.export', { ...bind(task), path: 'fictional-legacy.docx' })
    const matter = q('matter.get', { id: m.id })
    let mode = 'wrong-task',
      release
    const { render, calls } = await setup(t, q, matter, task, async (value, args) => {
      if (mode === 'unsupported') throw Error('operation unavailable')
      if (mode === 'wrong-task') return { ...value, taskId: 'another-task' }
      if (mode === 'wrong-case') return { ...value, id: 'another-case' }
      if (mode === 'wrong-revision') return { ...value, matterRevision: value.matterRevision + 1 }
      if (mode === 'old-scope')
        return new Promise((resolve) => {
          release = () => resolve({ ...value, exports: { status: 'unrecorded', items: [] } })
        })
      if (mode === 'edit-ok' || mode === 'edit-pending') {
        return {
          ...value,
          correction: {
            status: mode === 'edit-ok' ? 'recorded' : 'needs_review',
            recordStatus: 'recorded',
            recordId: 'fictional-edit',
            decisionRecordId: value.adoption.recordId,
            taskRevision: value.taskRevision,
            fileStatus: mode === 'edit-ok' ? 'matches_identity_and_version' : 'needs_review',
            sourceStatus: 'matches_version',
            after: { quote: 'fictional-unrendered-quote' },
          },
          runs: {
            ...value.runs,
            items: value.runs.items.map((r) => ({
              ...r,
              externalReceipt: { status: 'metadata_only', model: 'fictional-unrendered-model' },
              output: 'fictional-unrendered-output',
            })),
          },
        }
      }
      return value
    })
    await render()
    await click(button('读取并核对任务证据'))
    assert.ok(panel().querySelector('[role=alert]'))
    assert.ok(!panel().textContent.includes('采用回执已登记'))
    mode = 'unsupported'
    await click(button('读取并核对任务证据'))
    assert.ok(panel().querySelector('[role=alert]'))
    assert.ok(!panel().textContent.includes('采用回执已登记'))
    mode = 'wrong-case'
    await click(button('读取并核对任务证据'))
    assert.ok(panel().querySelector('[role=alert]'))
    mode = 'wrong-revision'
    await click(button('读取并核对任务证据'))
    assert.ok(panel().querySelector('[role=alert]'))
    mode = 'old-scope'
    await click(button('读取并核对任务证据'))
    assert.ok(release)
    await render('fictional-workspace-B')
    assert.ok(!panel().textContent.includes('采用回执已登记'))
    await act(async () => {
      release()
      await Promise.resolve()
    })
    assert.ok(!panel().textContent.includes('采用回执已登记'))
    mode = 'valid'
    await click(button('读取并核对任务证据'))
    assert.ok(panel().textContent.includes('未登记导出回执，不等于从未导出'))
    assert.ok(!panel().textContent.includes('fictional-legacy.docx'))
    assert.ok(calls.some((c) => c.op === 'agent.evidence' && c.workspace === 'fictional-workspace-B'))
    // Narrow synthetic status variants exercise rendering, not an actual edit
    // or provider call. The case/task/revision and run rows come from the CLI.
    mode = 'edit-ok'
    await click(button('读取并核对任务证据'))
    assert.ok(panel().textContent.includes('当前文件及来源已核对'))
    assert.ok(panel().textContent.includes('仅运行连接元数据，不证明外部交付'))
    assert.ok(!panel().textContent.includes('fictional-unrendered'))
    mode = 'edit-pending'
    await click(button('读取并核对任务证据'))
    assert.ok(panel().textContent.includes('历史改稿已登记，当前文件或来源待核'))
    assert.ok(!panel().textContent.includes('当前文件及来源已核对'))
    mode = 'old-scope'
    await click(button('读取并核对任务证据'))
    await render('fictional-workspace-B', task, true, 'refresh')
    await act(async () => {
      release()
      await Promise.resolve()
    })
    assert.ok(!panel().textContent.includes('采用回执已登记'))
    await render('fictional-workspace-B', task, false)
    assert.ok(!panel())
  })
}
