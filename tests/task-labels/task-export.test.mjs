import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { existsSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { client } from '../support.mjs'

if (!process.env.TASK_LABEL_BUNDLE || !process.env.TASK_LABEL_DOM_MODULE || !process.env.SUITAGENT_CLI) {
  test('bound export requires isolated combined CLI and offline DOM', { skip: true }, () => {})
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
  const delay = () => new Promise((resolve) => setTimeout(resolve, 15))
  const panel = () => document.querySelector('[data-task-export]')
  const button = (text) => [...panel().querySelectorAll('button')].find((b) => b.textContent.includes(text))
  const contains = (text) => panel()?.textContent.includes(text)
  async function settle(condition) {
    for (let i = 0; i < 35 && !condition(); i++)
      await act(async () => {
        await delay()
      })
    assert.ok(condition(), panel()?.textContent)
  }
  async function click(text) {
    const node = button(text)
    assert.ok(node, panel()?.textContent)
    await act(async () => {
      node.dispatchEvent(new window.Event('click', { bubbles: true }))
      await delay()
    })
  }
  async function submit(twice = false) {
    const form = panel().querySelector('form')
    assert.ok(form, panel().textContent)
    await act(async () => {
      form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
      if (twice) form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
      await delay()
    })
  }
  async function name(value) {
    const node = panel().querySelector('input')
    const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
    await act(async () => {
      node[key].onChange({ currentTarget: { value }, target: { value } })
      await delay()
    })
  }
  const bind = ({ id, taskId, revision }) => ({ id, taskId, revision })
  function accepted(q, m, requestId = 'fictional-assignment') {
    let t = q('agent.assign', {
      id: m.id,
      branchId: m.branches[0].id,
      roleId: 'manager',
      prompt: '虚构任务 ' + requestId,
      requestId,
    })
    t = q('agent.run', bind(t))
    return q('agent.review', { ...bind(t), action: 'accept' })
  }
  const rows = (q, t) => q('agent.evidence', { id: t.id, taskId: t.taskId }).exports.items
  function setup(t, q, matters, task) {
    const calls = [],
      opened = []
    let root = createRoot(document.querySelector('#root')),
      seq = 0,
      locks = new Map()
    t.after(async () => {
      await act(async () => root.unmount())
    })
    const state = { marker: 1 }
    window.__TAURI_INTERNALS__ = {
      async invoke(command, args) {
        assert.equal(command, 'connection_scoped')
        calls.push({ op: args.op, workspace: args.workspace, params: args.params })
        let result
        if (args.op === 'scope.probe') {
          if (state.holdNextProbe && args.workspace === 'fictional-workspace-A') {
            state.holdNextProbe = false
            await new Promise((resolve) => {
              state.release = resolve
            })
          }
          result = {
            protocol: 1,
            ...(state.marker === undefined ? {} : { agentExportReceipts: state.marker }),
          }
        } else if (args.op === 'agent.list') result = q('agent.list')
        else if (args.op === 'connection.routes') result = { routes: [], revision: 1 }
        else if (args.op === 'agent.evidence') {
          result = q('agent.evidence', args.params)
          if (state.wrongEvidence) result = { ...result, id: 'fictional-wrong-case' }
          if (state.holdAfterEvidence && args.workspace === 'fictional-workspace-A') {
            state.holdAfterEvidence = false
            state.holdNextProbe = true
          }
        } else if (args.op === 'agent.export') {
          if (state.beforeWrite) throw Error('fictional interruption before persistence')
          if (state.pendingWrite) {
            q('agent.export', args.params, undefined, true)
            throw Error('fictional interruption after creation')
          }
          result = q('agent.export', args.params)
          if (state.holdReply)
            await new Promise((resolve) => {
              state.releaseReply = resolve
            })
          if (state.lostReply) throw Error('fictional response lost')
        } else throw Error('unexpected operation ' + args.op)
        return { workspace: args.workspace, demo: args.demo, result }
      },
    }
    const render = async (selected = task, workspace = 'fictional-workspace-A', signature = 'fixture') => {
      await act(async () => {
        root.render(
          h(
            WorkspaceScope,
            { workspace, demo: true, locks },
            h(AgentDesk, {
              active: true,
              execute: async () => {
                throw Error('unscoped invocation')
              },
              matters,
              target: { id: selected.id, taskId: selected.taskId, seq: ++seq },
              connections: {
                profiles: [],
                onConnections: noop,
                reloadProfiles: async () => {},
                requestState: noop,
              },
              refresh: async () => {},
              notify: noop,
              onOpen: (...args) => opened.push(args),
              onPeek: noop,
              onNew: noop,
              onGrants: noop,
              signature,
            }),
          ),
        )
        await delay()
      })
      if (!panel()) {
        const node = [...document.querySelectorAll('.ag-task-list button')].find((b) =>
          b.textContent.includes(selected.prompt),
        )
        if (node)
          await act(async () => {
            node.dispatchEvent(new window.Event('click', { bubbles: true }))
            await delay()
          })
      }
      assert.ok(panel())
    }
    const restart = async () => {
      await act(async () => root.unmount())
      root = createRoot(document.querySelector('#root'))
      locks = new Map()
      await render()
    }
    return {
      state,
      render,
      restart,
      calls,
      opened,
      writes: () => calls.filter((c) => c.op === 'agent.export'),
    }
  }
  test('explicit confirmed scoped export; double submit creates once; lost response and restart recover without rewriting', async (t) => {
    setLanguage('zh-CN')
    const { req: q } = client(t)
    const [m] = q('matter.list'),
      task = accepted(q, m),
      matter = q('matter.get', { id: m.id })
    const desk = setup(t, q, [matter], task)
    await desk.render()
    const before = readdirSync(m.path)
    const proofPanel = () => document.querySelector('[data-task-evidence]')
    const readProof = async () => {
      const b = [...proofPanel().querySelectorAll('button')].find((n) =>
        n.textContent.includes('读取并核对任务证据'),
      )
      await act(async () => {
        b.dispatchEvent(new window.Event('click', { bubbles: true }))
        await delay()
      })
    }
    await readProof()
    await settle(() => proofPanel().textContent.includes('未登记导出回执'))
    await click('另建 Word 工作稿')
    await settle(() => !!panel().querySelector('form'))
    assert.equal(desk.writes().length, 0)
    await name('fictional-original.docx')
    desk.state.lostReply = true
    await submit(true)
    await settle(() => contains('导出结果待核'))
    assert.equal(desk.writes().length, 1)
    const sent = desk.writes()[0].params
    assert.equal(sent.confirmed, true)
    assert.match(sent.requestId, /^agent-export-v1-[0-9a-f]{64}$/)
    assert.deepEqual(readdirSync(m.path).sort(), [...before, 'fictional-original.docx'].sort())
    assert.equal(rows(q, task)[0].requestId, sent.requestId)
    assert.ok(!proofPanel().textContent.includes('未登记导出回执'))
    await readProof()
    await settle(() => proofPanel().textContent.includes('历史导出已确认，当前文件身份及版本已核对'))
    desk.state.lostReply = false
    await desk.restart()
    await click('另建 Word 工作稿')
    await settle(() => panel().querySelector('input')?.value === 'fictional-original.docx')
    await submit()
    await settle(() => contains('已有导出回执，已核对当前文件'))
    assert.equal(desk.writes().length, 1)
    await click('打开工作稿')
    await settle(() => desk.opened.length === 1)
    assert.equal(desk.opened[0][0], task.id)
    assert.equal(desk.opened[0][3].path, 'fictional-original.docx')
    await click('另建 Word 工作稿')
    await settle(() => !!panel().querySelector('form'))
    await name('fictional-separate.docx')
    await submit()
    await settle(() => !!button('确认另建独立工作稿'))
    assert.equal(desk.writes().length, 1)
    assert.ok(!existsSync(join(m.path, 'fictional-separate.docx')))
    await submit()
    await settle(() => contains('已登记工作稿并核对导出回执'))
    assert.equal(desk.writes().length, 2)
    assert.notEqual(desk.writes()[1].params.requestId, sent.requestId)
    assert.equal(rows(q, task).length, 2)
  })

  test('restart after interruption before persistence uses exact same deterministic request; pending historical intent blocks another target', async (t) => {
    setLanguage('zh-CN')
    const { req: q, home } = client(t)
    const [m] = q('matter.list'),
      task = accepted(q, m),
      matter = q('matter.get', { id: m.id })
    const desk = setup(t, q, [matter], task)
    await desk.render()
    await click('另建 Word 工作稿')
    await settle(() => !!panel().querySelector('form'))
    await name('fictional-retry.docx')
    desk.state.beforeWrite = true
    await submit()
    await settle(() => contains('导出结果待核'))
    assert.equal(rows(q, task).length, 0)
    const request = desk.writes()[0].params.requestId
    desk.state.beforeWrite = false
    await desk.restart()
    await click('另建 Word 工作稿')
    await settle(() => !!panel().querySelector('form'))
    await name('fictional-retry.docx')
    await submit()
    await settle(() => contains('已登记工作稿并核对导出回执'))
    assert.equal(desk.writes()[1].params.requestId, request)
    const db = new DatabaseSync(join(home, 'demo', 'agents.sqlite'))
    try {
      db.exec(
        "CREATE TRIGGER fictional_interrupt BEFORE UPDATE ON export_receipts BEGIN SELECT RAISE(FAIL,'interrupted'); END;",
      )
    } finally {
      db.close()
    }
    await click('另建 Word 工作稿')
    await settle(() => !!panel().querySelector('form'))
    await name('fictional-pending.docx')
    await submit()
    await settle(() => !!button('确认另建独立工作稿'))
    desk.state.pendingWrite = true
    await submit()
    await settle(() => contains('导出结果待核'))
    assert.equal(rows(q, task).at(-1).recordStatus, 'pending')
    const total = desk.writes().length
    desk.state.pendingWrite = false
    await desk.restart()
    await click('另建 Word 工作稿')
    await settle(() => panel().querySelector('input')?.value === 'fictional-pending.docx')
    await submit()
    await settle(() => contains('同一目标已有待核'))
    await name('fictional-should-not-create.docx')
    await submit()
    await settle(() => contains('导出结果待核'))
    assert.equal(desk.writes().length, total)
    assert.ok(!existsSync(join(m.path, 'fictional-should-not-create.docx')))
  })

  test('old native marker or wrong evidence forbids export; scope swap before actual issue does not deliver old action', async (t) => {
    setLanguage('zh-CN')
    const { req: q } = client(t)
    const [m] = q('matter.list'),
      task = accepted(q, m),
      matter = q('matter.get', { id: m.id })
    const desk = setup(t, q, [matter], task)
    desk.state.marker = undefined
    await desk.render()
    await click('另建 Word 工作稿')
    await settle(() => contains('当前工作区未核实持久导出能力'))
    assert.equal(button('另建 Word 工作稿').disabled, true)
    assert.equal(desk.writes().length, 0)
    desk.state.marker = 0
    await desk.restart()
    await click('另建 Word 工作稿')
    await settle(() => contains('当前工作区未核实持久导出能力'))
    assert.equal(desk.writes().length, 0)
    desk.state.marker = 1
    desk.state.wrongEvidence = true
    await desk.restart()
    await click('另建 Word 工作稿')
    await settle(() => contains('导出前无法核对'))
    assert.equal(desk.writes().length, 0)
    desk.state.wrongEvidence = false
    await click('另建 Word 工作稿')
    await settle(() => !!panel().querySelector('form'))
    await name('fictional-scope-change.docx')
    desk.state.holdAfterEvidence = true
    await submit()
    await settle(() => typeof desk.state.release === 'function')
    assert.equal(desk.writes().length, 0)
    await desk.render(task, 'fictional-workspace-B')
    await act(async () => {
      desk.state.release()
      await delay()
    })
    assert.equal(desk.writes().length, 0)
    assert.ok(!contains('已登记工作稿'))
    assert.ok(!existsSync(join(m.path, 'fictional-scope-change.docx')))
    // When the original explicit request has already reached the kernel,
    // changing scope cannot undo its receipt and cannot show it in the new scope.
    await desk.render(task, 'fictional-workspace-A')
    await click('另建 Word 工作稿')
    await settle(() => !!panel().querySelector('form'))
    await name('fictional-late-receipt.docx')
    desk.state.holdReply = true
    await submit()
    await settle(() => typeof desk.state.releaseReply === 'function')
    assert.equal(desk.writes().length, 1)
    assert.ok(existsSync(join(m.path, 'fictional-late-receipt.docx')))
    await desk.render(task, 'fictional-workspace-B', 'scope-late')
    desk.state.holdReply = false
    await act(async () => {
      desk.state.releaseReply()
      await delay()
    })
    assert.ok(!contains('已登记工作稿') && !button('打开工作稿'))
    assert.equal(desk.writes().length, 1)
    assert.equal(rows(q, task)[0].recordStatus, 'confirmed')
  })

  test('same-looking case tasks bind separate destinations, three languages stay explicit', async (t) => {
    const { req: q } = client(t)
    const [m] = q('matter.list')
    const newMatter = q('matter.create', {
      name: '虚构另一案',
      kind: '非诉',
      client: '虚构',
      branchName: '咨询',
      requestId: 'fictional-new-case',
    })
    const other = q('matter.update', {
      id: newMatter.id,
      revision: newMatter.revision,
      name: m.name,
      requestId: 'fictional-same-name',
    })
    const a = accepted(q, m, 'fictional-A'),
      b = accepted(q, other, 'fictional-B')
    const desk = setup(t, q, [q('matter.get', { id: m.id }), q('matter.get', { id: other.id })], a)
    for (const [language, task, confirmLabel, saved] of [
      [
        'en-US',
        a,
        'Confirm creation and record receipt',
        'Working draft recorded and export receipt verified',
      ],
      ['ja-JP', b, '新規作成と記録登録を確認', '作業原稿を登録し、出力記録を確認済み'],
    ]) {
      setLanguage(language)
      await desk.render(task, 'fictional-workspace-A', language)
      // Existing translated entry label can vary; locate the single entry action.
      const entry = panel().querySelector('button')
      assert.ok(entry.textContent)
      await act(async () => {
        entry.dispatchEvent(new window.Event('click', { bubbles: true }))
        await delay()
      })
      await settle(() => !!panel().querySelector('form'))
      assert.ok(button(confirmLabel))
      await name('fictional-same-target.docx')
      await submit()
      await settle(() => contains(saved))
    }
    const writes = desk.writes()
    assert.equal(writes.length, 2)
    assert.equal(writes[0].params.id, a.id)
    assert.equal(writes[1].params.id, b.id)
    assert.notEqual(writes[0].params.requestId, writes[1].params.requestId)
    assert.ok(existsSync(join(m.path, 'fictional-same-target.docx')))
    assert.ok(existsSync(join(other.path, 'fictional-same-target.docx')))
  })
}
