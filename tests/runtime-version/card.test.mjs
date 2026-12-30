import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  realpathSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

// The exact #36 UI must be tested with #37's kernel command. The fixture
// calls the real combined CLI for local observations, and supplies synthetic
// receipts for the official-reference request. No vendor network is used.
if (
  !process.env.RUNTIME_VERSION_BUNDLE ||
  !process.env.LINKEDOM_ENTRY ||
  !process.env.SUITAGENT_CLI ||
  process.platform === 'win32'
) {
  test('Runtime version card needs combined kernel and offline DOM fixture', { skip: true }, () => {})
} else {
  const { parseHTML } = await import(pathToFileURL(process.env.LINKEDOM_ENTRY).href)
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
  window.HTMLElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  window.HTMLElement.prototype.close = function () {
    this.removeAttribute('open')
  }
  globalThis.fetch = () => {
    throw Error('Network forbidden')
  }
  const { createElement: h, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Settings, WorkspaceScope, validatedRuntimeReference, setLanguage } = await import(
    pathToFileURL(process.env.RUNTIME_VERSION_BUNDLE).href
  )
  const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))
  const button = (text, base = document) =>
    [...base.querySelectorAll('button')].find((x) => x.textContent.trim() === text)
  const card = () => document.querySelector('.cn-version-card')
  const dialog = () => document.querySelector('dialog.cn-notice[open]')
  const click = async (node) => {
    assert(node)
    assert(!node.hasAttribute('disabled'), node.textContent)
    await act(async () => {
      node.dispatchEvent(new window.Event('click', { bubbles: true }))
      await tick()
    })
  }
  const nowReceipt = (p, state = 'referenceHigher', current = '1.2.3', reference = '2.0.0') => ({
    profileId: p.id,
    revision: p.revision,
    harnessId: p.harnessId,
    state,
    current,
    sourceHint: null,
    sourceVerified: false,
    managedUpdate: false,
    referenceChannel: 'latest',
    referenceSource: 'https://releases.openai.com/codex/channels/latest',
    officialReferenceVersion: reference,
    checkedAt: new Date().toISOString(),
  })

  test('receipt binding rejects false higher, unsupported management, stale identities and malformed reference', () => {
    const p = { id: 'fictional', revision: 2, harnessId: 'codex' }
    const start = Date.now()
    const good = nowReceipt(p)
    assert(validatedRuntimeReference(good, p, true, start))
    for (const raw of [
      { ...good, revision: 3 },
      { ...good, profileId: 'other' },
      { ...good, managedUpdate: true },
      { ...good, sourceVerified: true },
      { ...good, referenceSource: 'https://fixture.invalid' },
      { ...good, current: '2.0.0' },
      { ...good, officialReferenceVersion: '2.0.0+incorrect' },
      { ...good, checkedAt: '2000-01-01T00:00:00Z' },
    ])
      assert.equal(validatedRuntimeReference(raw, p, true, start), null)
    assert.equal(validatedRuntimeReference(good, p, false, start), null)
    assert(
      validatedRuntimeReference(nowReceipt(p, 'referenceHigher', '1.2.3-beta.2', '1.2.3'), p, true, start),
    )
    const claude = { ...p, harnessId: 'claude' }
    const claudeReceipt = {
      ...nowReceipt(claude, 'referenceHigher', '2.3.4', '2.3.5'),
      referenceSource: 'https://downloads.claude.ai/claude-code-releases/latest',
    }
    assert(validatedRuntimeReference(claudeReceipt, claude, true, start))
    assert.equal(validatedRuntimeReference(nowReceipt(claude), claude, true, start), null)
    assert.equal(validatedRuntimeReference({ ...good, current: '1.2.3\n' }, p, true, start), null)
  })

  test('Settings mounted card confirms real offline CLI and uses only explicit mock upstream references', async (t) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'suitagent-runtime-card-')))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const bin = join(home, '.local', 'bin')
    mkdirSync(bin, { recursive: true, mode: 0o700 })
    const path = join(bin, 'codex'),
      marker = join(home, 'calls')
    const script =
      '#!/bin/sh\ntest "$#" -eq 1 && test "$1" = --version || exit 2\nprintf "version\\n" >> "$HOME/calls"\nprintf "codex-cli 1.2.3\\n"\n'
    writeFileSync(path, script, { mode: 0o700 })
    function run(workHome, op, params = {}) {
      const result = spawnSync(process.env.SUITAGENT_CLI, ['--demo', op, '-'], {
        cwd: home,
        env: { HOME: home, SUITAGENT_HOME: workHome, PATH: bin + ':/usr/bin:/bin' },
        input: JSON.stringify(params),
        encoding: 'utf8',
        timeout: 12000,
      })
      assert.ifError(result.error)
      if (result.status !== 0) throw Error(JSON.parse(result.stderr).error || result.stderr)
      return JSON.parse(result.stdout).result
    }
    function prepare(name) {
      const workHome = join(home, name)
      const detected = run(workHome, 'connection.discover').items.find((x) => x.id === 'codex')
      assert.equal(detected.path, path)
      const p = run(workHome, 'connection.save', {
        kind: 'harness',
        harnessId: 'codex',
        name: '合成助理 ' + name,
        path,
        confirm: true,
      })
      const api = run(workHome, 'connection.save', {
        kind: 'api',
        name: '合成API ' + name,
        baseUrl: 'http://127.0.0.1:12345/v1',
        protocol: 'chat',
        model: 'fixture-model',
        keyMode: 'none',
      })
      return { workHome, p, api, workspace: run(workHome, 'app.snapshot').workspace }
    }
    const a = prepare('a'),
      b = prepare('b')
    const all = [a, b]
    const requests = []
    let reply = 'higher',
      release,
      actualReads = 0
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      async invoke(command, args) {
        assert.equal(command, 'connection_scoped')
        const work = all.find((x) => x.workspace === args.workspace)
        assert(work)
        assert.equal(args.demo, true)
        const { op, params } = args
        if (op === 'scope.probe') return { workspace: work.workspace, demo: true, result: { protocol: 1 } }
        if (op === 'connection.update.inspect') {
          requests.push({ workspace: work.workspace, params })
          let result
          if (!params.checkLatest) {
            actualReads++
            result = run(work.workHome, op, params)
          } else {
            const p = work.p
            assert.deepEqual(params, { id: p.id, revision: p.revision, confirm: true, checkLatest: true })
            if (reply === 'higher') result = nowReceipt(p)
            else if (reply === 'equal') result = nowReceipt(p, 'referenceEqual', '1.2.3', '1.2.3')
            else if (reply === 'lower') result = nowReceipt(p, 'referenceLower', '1.2.3', '1.0.0')
            else if (reply === 'unknown') result = nowReceipt(p, 'unknown', '1.2.3', null)
            else if (reply === 'invalid') result = { ...nowReceipt(p), managedUpdate: true }
            else if (reply === 'changed')
              result = {
                ...nowReceipt(p, 'changed', null, null),
                referenceChannel: null,
                referenceSource: null,
              }
            else if (reply === 'late')
              return new Promise((resolve) => {
                release = () => resolve({ workspace: work.workspace, demo: true, result: nowReceipt(p) })
              })
            else throw Error('unexpected mode')
          }
          return { workspace: work.workspace, demo: true, result }
        }
        return { workspace: work.workspace, demo: true, result: run(work.workHome, op, params) }
      },
    }
    const locks = new Map(),
      memories = new Map()
    const root = createRoot(document.querySelector('#root'))
    const render = async (work, active = true) =>
      act(async () => {
        root.render(
          h(
            WorkspaceScope,
            { workspace: work.workspace, demo: true, locks, memories },
            h(Settings, {
              active,
              demo: true,
              execute: () => {
                throw Error('unscoped call')
              },
              onDirty() {},
              onChange() {},
              onChoose() {},
            }),
          ),
        )
        await tick(60)
      })
    const open = async (action) => {
      await click(button(action, card()))
      assert(dialog())
    }
    const confirm = async (action) => {
      await click(button(action, dialog()))
      await act(async () => await tick(60))
    }
    setLanguage('zh-CN')
    try {
      await render(a)
      assert.equal(
        document.querySelectorAll('.cn-version-card').length,
        1,
        'API profile must not mount the card',
      )
      assert.equal(requests.length, 0)
      assert(!existsSync(marker))
      await open('读取本机版本')
      await click(button('取消', dialog()))
      assert.equal(requests.length, 0)
      await open('读取本机版本')
      await confirm('确认读取本机版本')
      assert.equal(actualReads, 1)
      assert.equal(readFileSync(marker, 'utf8'), 'version\n')
      assert.deepEqual(requests[0], {
        workspace: a.workspace,
        params: { id: a.p.id, revision: a.p.revision, confirm: true, checkLatest: false },
      })
      assert(card().textContent.includes('本机版本：1.2.3'))
      assert(card().textContent.includes('安装来源未确认'))
      assert(!card().textContent.includes('官方 latest 参考（非安装渠道）：'))
      await open('查询官方参考')
      await click(button('取消', dialog()))
      assert.equal(requests.length, 1)
      for (const mode of ['higher', 'equal', 'lower', 'unknown', 'invalid']) {
        reply = mode
        await open('查询官方参考')
        await confirm('确认查询官方参考版本')
        assert.equal(card().textContent.includes('官方上游参考版本较高，仅供比对。'), mode === 'higher')
        if (mode === 'unknown') assert(card().textContent.includes('官方参考版本未能确认。'))
        if (mode === 'invalid') {
          assert(card().textContent.includes('版本读取结果无法确认'))
          assert(!card().textContent.includes('官方 latest 参考（非安装渠道）：'))
        }
        assert(
          [...card().querySelectorAll('button')].every((b) =>
            ['读取本机版本', '查询官方参考'].includes(b.textContent.trim()),
          ),
        )
      }
      // Expiry is display-only; it never queries in the background.
      await open('读取本机版本')
      await confirm('确认读取本机版本')
      const oldNow = Date.now
      const callsBefore = requests.length
      try {
        const time = oldNow()
        Date.now = () => time + 6 * 60 * 1000
        await render(a)
        assert(card().textContent.includes('上次版本观察已失效'))
        assert(!card().textContent.includes('本机版本：1.2.3'))
      } finally {
        Date.now = oldNow
      }
      assert.equal(requests.length, callsBefore)
      // Switch during the reference request; the old receipt cannot fill the new scope.
      reply = 'late'
      await open('查询官方参考')
      await confirm('确认查询官方参考版本')
      assert(release)
      await render(b)
      await act(async () => {
        release()
        await tick(50)
      })
      assert(!card().textContent.includes('2.0.0'))
      assert(!card().textContent.includes('1.2.3'))
      reply = 'changed'
      await open('查询官方参考')
      await confirm('确认查询官方参考版本')
      assert(button('读取本机版本', card()).hasAttribute('disabled'))
      assert(button('查询官方参考', card()).hasAttribute('disabled'))
      assert(card().textContent.includes('读取期间程序身份或版本已变化，请刷新检测。'))
      assert(!card().textContent.includes('2.0.0'))
      assert(!card().textContent.includes('1.2.3'))
      // Neither local version read nor a mock official comparison changed the saved connection.
      assert.deepEqual(
        run(a.workHome, 'connection.list').profiles.find((p) => p.id === a.p.id),
        a.p,
      )
      assert.deepEqual(
        run(b.workHome, 'connection.list').profiles.find((p) => p.id === b.p.id),
        b.p,
      )
    } finally {
      await act(async () => root.unmount())
    }
  })
}
