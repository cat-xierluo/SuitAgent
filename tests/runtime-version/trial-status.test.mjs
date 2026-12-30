import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn, spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

// Real locked kernel + mounted scoped Settings. Only a fictional CLI is
// executed; stale/unavailable discovery receipts are deliberately synthetic.
if (
  !process.env.RUNTIME_VERSION_BUNDLE ||
  !process.env.LINKEDOM_ENTRY ||
  !process.env.SUITAGENT_CLI ||
  process.platform === 'win32'
) {
  test('runtime trial notice needs offline DOM fixture and combined kernel', { skip: true }, () => {})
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
    value: { language: 'zh-CN', languages: ['zh-CN'], userAgent: 'fixture' },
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
    throw Error('network forbidden')
  }
  const { createElement: h, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Settings, WorkspaceScope, setLanguage } = await import(
    pathToFileURL(process.env.RUNTIME_VERSION_BUNDLE).href
  )
  setLanguage('zh-CN')
  const button = (text) => [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === text)
  const click = async (node) => {
    assert(node)
    assert(!node.hasAttribute('disabled'), node.textContent)
    await act(async () => {
      node.dispatchEvent(new window.Event('click', { bubbles: true }))
      await delay(25)
    })
  }

  test('real local trial notice distinguishes current matched from historical and unread observations', async () => {
    for (const mode of [
      'matched',
      'changed',
      'stale-revision',
      'unknown',
      'missing',
      'unavailable',
      'scan-failure',
    ]) {
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'runtime-trial-notice-')))
      const bin = join(home, '.local', 'bin')
      mkdirSync(bin, { recursive: true, mode: 0o700 })
      const path = join(bin, 'codex'),
        marker = join(home, 'marker')
      const script =
        '#!/bin/sh\n/bin/cat > "$HOME/input"\nprintf trial > "$HOME/marker"\n/bin/sleep 1\nprintf "OK\\n"\n'
      writeFileSync(path, script, { mode: 0o700 })
      const env = { HOME: home, PATH: bin + ':/usr/bin:/bin', SUITAGENT_HOME: join(home, 'workspace') }
      function run(op, params = {}) {
        const result = spawnSync(process.env.SUITAGENT_CLI, ['--demo', op, '-'], {
          cwd: home,
          env,
          encoding: 'utf8',
          input: JSON.stringify(params),
          timeout: 10000,
        })
        assert.ifError(result.error)
        assert.equal(result.status, 0, result.stderr)
        return JSON.parse(result.stdout).result
      }
      const detected = run('connection.discover').items.find((x) => x.id === 'codex')
      assert.equal(detected.path, path)
      const profile = run('connection.save', {
        kind: 'harness',
        name: '合成助理',
        harnessId: 'codex',
        path,
        confirm: true,
      })
      const workspace = run('app.snapshot').workspace
      let receipt,
        postScan = false,
        trialCalls = 0
      const recorded = []
      async function execute(op, params = {}) {
        if (op === 'connection.discover' && receipt && !postScan) {
          postScan = true
          const result = run(op, params)
          if (mode === 'scan-failure') throw Error('synthetic current scan unavailable')
          if (mode === 'stale-revision')
            return {
              ...result,
              runtime: result.runtime.map((x) =>
                x.profileId === profile.id ? { ...x, revision: profile.revision } : x,
              ),
            }
          if (['unknown', 'missing', 'unavailable'].includes(mode))
            return {
              ...result,
              runtime: result.runtime.map((x) => (x.profileId === profile.id ? { ...x, state: mode } : x)),
            }
          return result
        }
        if (op !== 'connection.test') return run(op, params)
        trialCalls++
        assert.deepEqual(params, {
          id: profile.id,
          revision: profile.revision,
          confirm: true,
          classifyTestFailure: true,
        })
        const child = spawn(process.env.SUITAGENT_CLI, ['--demo', op, '-'], {
          cwd: home,
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
          timeout: 10000,
        })
        const stdout = [],
          stderr = []
        child.stdout.on('data', (x) => stdout.push(x))
        child.stderr.on('data', (x) => stderr.push(x))
        const done = new Promise((ok, fail) => {
          child.on('error', fail)
          child.on('close', (code) =>
            ok({ code, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }),
          )
        })
        child.stdin.end(JSON.stringify(params))
        const deadline = Date.now() + 3000
        while (!existsSync(marker) && Date.now() < deadline) await delay(10)
        assert(existsSync(marker), 'fictional program began the trial')
        if (mode === 'changed') {
          assert.equal(child.exitCode, null, 'ordinary fixture replacement occurs while the trial is live')
          const next = join(bin, 'codex-next')
          writeFileSync(next, script + '# fictional next installation\n', { mode: 0o700 })
          renameSync(next, path)
        }
        const result = await done
        assert.equal(result.code, 0, result.stderr)
        receipt = JSON.parse(result.stdout).result
        return receipt
      }
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        async invoke(command, args) {
          assert.equal(command, 'connection_scoped')
          assert.equal(args.workspace, workspace)
          assert.equal(args.demo, true)
          recorded.push(args.op)
          const result = args.op === 'scope.probe' ? { protocol: 1 } : await execute(args.op, args.params)
          return { workspace, demo: true, result }
        },
      }
      const locks = new Map(),
        memories = new Map()
      const root = createRoot(document.querySelector('#root'))
      try {
        await act(async () => {
          root.render(
            h(
              WorkspaceScope,
              { workspace, demo: true, locks, memories },
              h(Settings, {
                active: true,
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
          await delay(100)
        })
        await click(button('试答'))
        assert(!existsSync(marker))
        await act(async () => {
          button('确认试答').dispatchEvent(new window.Event('click', { bubbles: true }))
          const done = Date.now() + 12000
          while ((!receipt || !postScan) && Date.now() < done) await delay(20)
          await delay(25)
        })
        assert.equal(trialCalls, 1, mode)
        assert(receipt, mode)
        assert.equal(receipt.status, 'verified', mode)
        assert.equal(receipt.revision, profile.revision + 1, mode)
        assert(postScan, mode)
        assert.match(readFileSync(join(home, 'input'), 'utf8'), /仅回复 OK/)
        const fresh = run('connection.discover', { includeRuntime: true }).runtime.find(
          (x) => x.profileId === profile.id,
        )
        assert.equal(fresh.state, mode === 'changed' ? 'changed' : 'matched', mode)
        assert.equal(fresh.revision, receipt.revision, mode)
        const success = document.querySelector('.cn-success')?.textContent
        const historical = [...document.querySelectorAll('.cn-note[role="status"]')].find((x) =>
          x.textContent.includes('历史试答已返回'),
        )
        if (mode === 'matched') {
          assert.equal(success, '试答成功。')
          assert(!historical)
          assert(!button('本次在首页使用').hasAttribute('disabled'))
        } else {
          assert.equal(success, undefined, mode)
          assert(historical, mode)
          assert(button('本次在首页使用').hasAttribute('disabled'), mode)
        }
        assert.equal(
          run('connection.list').profiles.find((x) => x.id === profile.id).status,
          'verified',
          mode,
        )
        assert(!recorded.includes('connection.update.inspect'), mode)
      } finally {
        await act(async () => root.unmount())
        rmSync(home, { recursive: true, force: true })
      }
    }
  })
}
