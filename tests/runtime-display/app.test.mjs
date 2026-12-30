import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'

test(
  'live selectors share safe labels and preserve workspace and revision checks',
  { timeout: 15000 },
  async (testContext) => {
    const { parseHTML } = await import(pathToFileURL(process.env.LINKEDOM_ENTRY).href)
    const { window, document } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>')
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
        configurable: true,
        value: name === 'window' ? window : window[name],
      })
    }
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    Object.defineProperty(globalThis.navigator, 'platform', { configurable: true, value: 'MacIntel' })
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    }
    globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0)
    globalThis.cancelAnimationFrame = clearTimeout
    window.HTMLElement.prototype.scrollIntoView = function () {}
    window.HTMLElement.prototype.showModal = function () {
      this.setAttribute('open', '')
    }
    window.HTMLElement.prototype.close = function () {
      this.removeAttribute('open')
    }
    window.location = { protocol: 'file:' }
    const store = new Map()
    window.localStorage = window.sessionStorage = {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, value),
      removeItem: (key) => store.delete(key),
    }
    window.matchMedia = globalThis.matchMedia = () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    })
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    globalThis.fetch = () => {
      throw Error('network forbidden')
    }

    const fixture = mkdtempSync(join(process.env.TMPDIR, 'runtime-display-'))
    testContext.after(() => rmSync(fixture, { recursive: true, force: true }))
    const locations = { a: join(fixture, 'a'), b: join(fixture, 'b') }
    let location = 'a'
    const actualRoot = (demo = false) => join(locations[location], demo ? 'demo' : 'personal')
    function cli(op, params = {}, demo = false) {
      const result = spawnSync(process.env.SUITAGENT_CLI, [...(demo ? ['--demo'] : []), op, '-'], {
        cwd: fixture,
        env: { HOME: fixture, TMPDIR: fixture, PATH: '/usr/bin:/bin', SUITAGENT_HOME: locations[location] },
        input: JSON.stringify(params),
        encoding: 'utf8',
        timeout: 10000,
      })
      assert.ifError(result.error)
      assert.equal(result.status, 0, result.stderr)
      return JSON.parse(result.stdout).result
    }
    const config = (name, baseUrl = 'http://127.0.0.1:12345/v1') => ({
      kind: 'api',
      name,
      preset: 'custom',
      protocol: 'chat',
      baseUrl,
      keyMode: 'none',
      model: 'fictional-model',
    })
    const first = cli('connection.save', config('Fictional service'))
    const other = cli('connection.save', config(first.name, 'http://127.0.0.1:12346/v1'))
    const long = cli('connection.save', config('Long fictional profile '.repeat(2).trim()))
    const sensitive = '/fictional/private/path'
    const colliders = ['fixture-32693', 'fixture-33980']
    const matter = cli('matter.create', {
      name: 'Fictional matter',
      client: 'Fictional client',
      kind: '非诉',
      branchName: '咨询',
      requestId: 'create',
    })
    cli('agent.assign', {
      id: matter.id,
      branchId: matter.branches[0].id,
      roleId: 'research',
      prompt: 'Fictional task',
      requestId: 'assign',
    })
    mkdirSync(locations.b, { recursive: true })
    cpSync(actualRoot(), join(locations.b, 'personal'), { recursive: true })

    let readState = 'ready'
    let collision = false
    const withheld = []
    const calls = []
    const prevented = new Set([
      'connection.generate',
      'connection.test',
      'connection.models',
      'connection.remove',
      'connection.select',
    ])
    window.__TAURI_INTERNALS__ = {
      transformCallback() {
        return 1
      },
      async invoke(command, args) {
        if (command === 'editor_dirty' || command.startsWith('plugin:event|')) return 1
        const { op, params = {}, demo } = args
        const workspace = actualRoot(demo)
        assert(['dispatch', 'connection_scoped'].includes(command), command)
        if (command === 'connection_scoped') assert.equal(args.workspace, workspace)
        calls.push({ op, workspace })
        assert(!prevented.has(op), `Unexpected write: ${op}`)
        if (op === 'scope.probe') return { workspace, demo, result: { protocol: 1 } }
        if (op === 'reminders.sync')
          return { enabled: false, problem: false, scheduled: 0, pending: 0, events: {} }
        if (op === 'connection.list' && readState === 'failed') throw Error('fixture read failed')
        const result = cli(op, params, demo)
        if (op === 'connection.list') {
          const profile = result.profiles.find((p) => p.id === other.id)
          if (profile) profile.name = sensitive
          if (collision)
            result.profiles.push(...colliders.map((id) => ({ ...first, id, name: 'Fictional collision' })))
        }
        const reply = command === 'connection_scoped' ? { workspace, demo, result } : result
        if (op === 'connection.list' && readState === 'loading')
          return new Promise((resolve) => withheld.push(() => resolve(reply)))
        return reply
      },
    }

    const { createElement: h, act } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { App, t, setLanguage, connectionMarker } = await import(
      pathToFileURL(process.env.RUNTIME_LABEL_BUNDLE).href
    )
    const root = createRoot(document.getElementById('root'))
    const find = (selector) => document.querySelector(selector)
    const visible = (selector) =>
      [...document.querySelectorAll(selector)].find((el) => !el.closest('[hidden]'))
    const button = (text, base = document) =>
      [...base.querySelectorAll('button')].find((el) => el.textContent.trim() === text)
    const fire = (el, event) => el.dispatchEvent(new window.Event(event, { bubbles: true, cancelable: true }))
    const step = (fn) =>
      act(async () => {
        fn()
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    const click = async (el) => {
      assert(el, 'expected visible action')
      assert(!el.hasAttribute('disabled'), el.outerHTML)
      await step(() => fire(el, 'click'))
    }
    const choose = async (select, value) => {
      Object.defineProperty(select, 'value', { configurable: true, value })
      await step(() => fire(select, 'change'))
      delete select.value
    }
    const home = () => find('.ah-method select')
    const homeOption = (id) => find(`.ah-method option[value="external:${id}"]`)
    const go = (page) => click(find(`[data-page=${page}] .sn-open`))
    const focus = () => step(() => window.dispatchEvent(new window.Event('focus')))
    const stale = () => find('.ah-method option[value="stale-selection"]')
    const forbidden = () =>
      calls.filter(({ op }) => prevented.has(op) || op === 'connection.preview' || op === 'agent.assign')
    const firstMarker = connectionMarker(first.id)
    const otherMarker = connectionMarker(other.id)
    const collisionMarker = connectionMarker(colliders[0])
    assert.equal(collisionMarker, connectionMarker(colliders[1]))

    try {
      await step(() => root.render(h(App, { initialDemo: false })))
      for (const language of ['zh-CN', 'en-US', 'ja-JP']) {
        await step(() => setLanguage(language))
        assert.match(homeOption(first.id).textContent, new RegExp(firstMarker))
        assert.match(homeOption(other.id).textContent, new RegExp(otherMarker))
        assert(homeOption(other.id).textContent.includes(t('已保存接入')))
        assert(!homeOption(other.id).textContent.includes(sensitive))
        await choose(home(), 'external:' + long.id)
        assert.equal(find('.ah-method [data-connection-marker]').textContent, connectionMarker(long.id))
        assert(find('.ah-method').title.includes(long.name))

        await choose(home(), 'connect')
        const row = [...document.querySelectorAll('.cn-row')].find((item) =>
          item.textContent.includes(otherMarker),
        )
        assert(row)
        assert(!row.textContent.includes(sensitive) && !row.textContent.includes(other.baseUrl))
        assert(row.querySelector('.cn-use').getAttribute('aria-label').includes(otherMarker))
        await go('agents')
        await click(visible('.ag-task'))
        const option = visible(`.cn-run option[value="${other.id}"]`)
        assert(option.textContent.includes(otherMarker) && option.textContent.includes(t('已保存接入')))
        assert(!option.textContent.includes(sensitive))
        await go('home')
      }

      await choose(home(), 'external:' + first.id)
      readState = 'loading'
      await focus()
      assert(withheld.length > 0)
      assert(stale().hasAttribute('disabled'))
      assert(!stale().textContent.includes(t('{name}（已移除）', { name: '' }).trim()))
      readState = 'failed'
      await focus()
      assert(stale().hasAttribute('disabled'))
      assert(stale().textContent.includes(firstMarker))
      assert(!stale().textContent.includes(t('{name}（已移除）', { name: '' }).trim()))
      await step(() => withheld.splice(0).forEach((resolve) => resolve()))
      assert(stale())
      readState = 'ready'
      await focus()
      assert(stale(), 'a recovered read does not select the old entry again')
      await choose(home(), 'external:' + first.id)
      assert(!stale(), 'an explicit reselection of the same ID restores the current entry')

      const changed = cli('connection.save', {
        ...config(first.name),
        id: first.id,
        revision: first.revision,
        model: 'new-model',
      })
      await focus()
      assert(stale().textContent.includes(firstMarker))
      assert(!stale().textContent.includes(t('{name}（已移除）', { name: '' }).trim()))
      await choose(home(), 'external:' + first.id)
      readState = 'loading'
      await focus()
      assert(withheld.length > 0)
      readState = 'ready'
      location = 'b'
      await focus()
      await step(() => withheld.splice(0).forEach((resolve) => resolve()))
      assert(
        !find('.ah-method [data-connection-marker]'),
        'the other workspace does not display the original marker',
      )
      location = 'a'
      await focus()
      assert(stale().textContent.includes(firstMarker))
      assert(!stale().textContent.includes(t('{name}（已移除）', { name: '' }).trim()))
      await choose(home(), 'external:' + first.id)
      cli('connection.remove', { id: first.id, revision: changed.revision, confirm: true })
      await focus()
      assert.match(stale().textContent, new RegExp(firstMarker))
      assert(stale().textContent.includes(t('{name}（已移除）', { name: '' }).trim()))
      assert.equal(stale().textContent.split(firstMarker).length - 1, 1)
      assert(!stale().textContent.includes(first.name))

      location = 'b'
      await focus()
      collision = true
      await focus()
      assert(homeOption(colliders[0]).hasAttribute('disabled'))
      await choose(home(), 'external:' + colliders[0])
      assert(find('.ah-warning[role="alert"]').textContent.includes(t('接入标记冲突，请先核对设置。')))
      await choose(home(), 'connect')
      const blocked = [...document.querySelectorAll('.cn-row')].filter((row) =>
        row.textContent.includes(collisionMarker),
      )
      assert.equal(blocked.length, 2)
      for (const row of blocked)
        assert([...row.querySelectorAll('.cn-actions button')].every((el) => el.hasAttribute('disabled')))
      await go('agents')
      await click(visible('.ag-task'))
      assert(visible(`.cn-run option[value="${colliders[0]}"]`).hasAttribute('disabled'))
      assert.equal(forbidden().length, 0)
    } finally {
      await step(() => root.unmount())
    }
  },
)
