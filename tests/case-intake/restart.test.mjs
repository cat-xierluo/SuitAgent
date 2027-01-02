import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { once } from 'node:events'
if (!process.env.CASE_INTAKE_CLI || !process.env.CASE_INTAKE_LINKEDOM || !process.env.CASE_INTAKE_BUNDLE)
  throw Error('missing CASE_INTAKE paths')
const bin = process.env.CASE_INTAKE_CLI
function cli(db, home, op, p = {}) {
  const q = spawnSync(bin, [op, '-'], {
    input: JSON.stringify(p),
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: home, SUITAGENT_HOME: db },
    maxBuffer: 2 ** 26,
  })
  assert.equal(q.status, 0, q.stderr)
  return JSON.parse(q.stdout).result
}
if (!process.env.CASE_INTAKE_PHASE) {
  const root = mkdtempSync(join(tmpdir(), 'case-intake-restart-'))
  for (const kind of ['before', 'after', 'after-moved', 'after-delivered', 'pending-storage-cleared']) {
    const dir = join(root, kind),
      home = join(dir, 'home'),
      db = join(dir, 'db')
    mkdirSync(home, { recursive: true })
    const create = (name, requestId) =>
      cli(db, home, 'matter.create', {
        name,
        kind: '诉讼',
        client: '虚构同一联系人',
        branchName: '一审',
        requestId,
      })
    const a = create('同名案', 'a')
    let b = create('暂名乙', 'b')
    b = cli(db, home, 'matter.update', {
      id: b.id,
      revision: b.revision,
      name: '同名案',
      requestId: 'b-rename',
    })
    const source = join(dir, '材料.txt')
    writeFileSync(source, '虚构材料')
    const fixture = join(dir, 'fixture.json')
    writeFileSync(
      fixture,
      JSON.stringify({ dir, home, db, a, b, source, storage: join(dir, 'storage.json') }),
    )
    const env = {
      ...process.env,
      CASE_INTAKE_PHASE: 'begin',
      CASE_INTAKE_KIND: kind,
      CASE_INTAKE_FIXTURE: fixture,
    }
    const child = spawn(process.execPath, [process.argv[1]], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    const closed = once(child, 'close')
    let output = '',
      errors = ''
    child.stderr.on('data', (x) => (errors += x))
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        reject(Error('child checkpoint timeout: ' + errors))
      }, 20000)
      child.stdout.on('data', (x) => {
        output += x
        if (output.includes('CASE_INTAKE_CHECKPOINT')) {
          clearTimeout(timer)
          child.kill('SIGKILL')
          resolve()
        }
      })
      child.on('error', reject)
      child.on('exit', (code, signal) => {
        if (!output.includes('CASE_INTAKE_CHECKPOINT')) {
          clearTimeout(timer)
          reject(Error(`child exited ${code} ${signal}: ${errors} ${output}`))
        }
      })
    })
    const [code, signal] = await closed
    assert.equal(code, null)
    assert.equal(signal, 'SIGKILL')
    if (kind === 'after-moved') renameSync(join(a.path, '00 收件', '材料.txt'), join(dir, '移出的材料.txt'))
    if (kind === 'pending-storage-cleared') {
      writeFileSync(source, '虚构材料')
      unlinkSync(join(dir, 'storage.json'))
    }
    const verify = spawnSync(process.execPath, [process.argv[1]], {
      env: { ...env, CASE_INTAKE_PHASE: 'reopen' },
      encoding: 'utf8',
      timeout: 20000,
    })
    assert.equal(verify.status, 0, verify.stderr + '\n' + verify.stdout)
    console.log(verify.stdout.trim())
    assert.equal(readFileSync(source, 'utf8'), '虚构材料')
    assert(!existsSync(join(b.path, '00 收件', '材料.txt')))
  }
  console.log('fixture', root)
} else {
  const f = JSON.parse(readFileSync(process.env.CASE_INTAKE_FIXTURE, 'utf8')),
    phase = process.env.CASE_INTAKE_PHASE,
    kind = process.env.CASE_INTAKE_KIND
  const { parseHTML } = await import(pathToFileURL(process.env.CASE_INTAKE_LINKEDOM).href)
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
  for (const k of [
    'window',
    'document',
    'HTMLElement',
    'Element',
    'Node',
    'Event',
    'HTMLIFrameElement',
    'navigator',
  ])
    Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true })
  window.location = { protocol: 'file:' }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const read = () => (existsSync(f.storage) ? JSON.parse(readFileSync(f.storage, 'utf8')) : {})
  const storage = {
    get length() {
      return Object.keys(read()).length
    },
    key(i) {
      return Object.keys(read())[i] ?? null
    },
    getItem(k) {
      return Object.hasOwn(read(), k) ? read()[k] : null
    },
    setItem(k, v) {
      const x = read()
      x[k] = String(v)
      writeFileSync(f.storage, JSON.stringify(x))
    },
    removeItem(k) {
      const x = read()
      delete x[k]
      writeFileSync(f.storage, JSON.stringify(x))
    },
  }
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true })
  const { createElement: h, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Catalog, WorkspaceScope } = await import(pathToFileURL(process.env.CASE_INTAKE_BUNDLE).href)
  const workspace = join(f.db, 'personal')
  let writes = 0,
    checks = 0
  globalThis.caseIntakePicker = async () => f.source
  globalThis.caseIntakeInvoke = async (cmd, args) => {
    assert.equal(cmd, 'connection_scoped')
    assert.equal(args.workspace, workspace)
    if (args.op === 'scope.probe') return { workspace, demo: false, result: { protocol: 1 } }
    if (args.op === 'connection.discover') return { workspace, demo: false, result: { runtime: [] } }
    if (phase === 'begin' && kind === 'before' && args.op === 'receipt.get') {
      process.stdout.write('CASE_INTAKE_CHECKPOINT\n')
      return new Promise(() => {})
    }
    if (args.op === 'receipt.get') checks++
    if (args.op === 'file.import') writes++
    if (phase === 'begin' && kind === 'pending-storage-cleared' && args.op === 'file.import') {
      writeFileSync(f.source, '虚构换版')
      assert.throws(() => cli(f.db, f.home, args.op, args.params))
      process.stdout.write('CASE_INTAKE_CHECKPOINT\n')
      return new Promise(() => {})
    }
    const result = cli(f.db, f.home, args.op, args.params)
    if (phase === 'begin' && kind !== 'before' && kind !== 'after-delivered' && args.op === 'file.import') {
      assert.equal(result.saved[0].created, true)
      process.stdout.write('CASE_INTAKE_CHECKPOINT\n')
      return new Promise(() => {})
    }
    return { workspace, demo: false, result }
  }
  const root = createRoot(document.querySelector('#root')),
    step = (fn) =>
      act(async () => {
        fn?.()
        await new Promise((r) => setTimeout(r, 5))
      }),
    fire = (x, t) => x.dispatchEvent(new window.Event(t, { bubbles: true, cancelable: true }))
  const render = () =>
    step(() =>
      root.render(
        h(
          WorkspaceScope,
          { workspace, demo: false, locks: new Map() },
          h(Catalog, {
            matters: [f.a, f.b],
            active: true,
            execute: async (op, p) => cli(f.db, f.home, op, p),
            notify: () => {},
            onOpen: () => {},
            onNew: () => {},
            onPeek: () => {},
          }),
        ),
      ),
    )
  const area = () => document.querySelector('.sa-catalog section'),
    text = () => area().textContent,
    button = (s) => [...area().querySelectorAll('button')].find((x) => x.textContent.includes(s))
  const click = async (s) =>
    step(() => {
      const x = button(s)
      assert(x && !x.disabled, s)
      fire(x, 'click')
    })
  const select = async (id) =>
    step(() => {
      const x = area().querySelector('select')
      Object.defineProperty(x, 'value', { configurable: true, value: id })
      fire(x, 'change')
    })
  await render()
  await select(f.a.id)
  if (phase === 'begin') {
    await click('选择并预览')
    await click('确认收到本案')
    if (kind === 'after-delivered') {
      assert(text().includes('已收到本案'))
      process.stdout.write('CASE_INTAKE_CHECKPOINT\n')
    }
    setInterval(() => {}, 1000)
  } else {
    if (kind === 'after-delivered') {
      assert(!text().includes('结果待核'))
      await click('查询本案收件记录')
      assert(text().includes('已记录当时结果'))
      assert(text().includes('回执记载当时创建'))
      assert(text().includes('材料.txt'))
      assert(text().includes('sha256:'))
      assert.equal(writes, 0)
      await step(() => root.unmount())
      console.log('PASS 新进程恢复 after-delivered：本案可查历史回执且零自动重发')
      process.exit(0)
    }
    if (kind === 'pending-storage-cleared') {
      assert(!text().includes('结果待核'))
      await click('查询本案收件记录')
      assert(text().includes('原请求结果未明'))
      await click('选择并预览')
      await click('确认收到本案')
      assert(text().includes('本案有相同来源或可能相同目标的未明收件'))
      assert.equal(writes, 0)
      assert(!existsSync(join(f.a.path, '00 收件', '材料.txt')))
      await step(() => root.unmount())
      console.log('PASS 新进程丢失客户端标记后，同源同版本新号仍被原待核记录阻断')
      process.exit(0)
    }
    assert(text().includes('结果待核'))
    assert(button('选择并预览').disabled)
    assert.equal(writes, 0)
    await click('查询本次回执')
    assert.equal(writes, 0)
    assert.equal(checks, 1)
    if (kind === 'before') {
      assert(text().includes('本次结果仍未明'))
      assert(!existsSync(join(f.a.path, '00 收件', '材料.txt')))
      await click('已核对原案')
      assert(text().includes('原请求仍未明'))
      await click('选择并预览')
      await click('确认收到本案')
      assert.equal(writes, 0)
      assert(text().includes('本案有相同来源或可能相同目标的未明收件'))
      assert(!existsSync(join(f.a.path, '00 收件', '材料.txt')))
    } else {
      assert(text().includes('已查到本次回执'))
      assert(text().includes('回执记载当时创建'))
      assert(text().includes('当前文件状态须另行核对'))
      if (kind === 'after-moved') {
        assert(!existsSync(join(f.a.path, '00 收件', '材料.txt')))
        assert.equal(readFileSync(join(f.dir, '移出的材料.txt'), 'utf8'), '虚构材料')
        await click('已核对原案')
        await click('选择并预览')
        await click('确认收到本案')
        assert.equal(writes, 1)
        assert.equal(readFileSync(join(f.a.path, '00 收件', '材料.txt'), 'utf8'), '虚构材料')
      } else assert.equal(readFileSync(join(f.a.path, '00 收件', '材料.txt'), 'utf8'), '虚构材料')
    }
    await select(f.b.id)
    assert(!text().includes('结果待核'))
    assert.equal(writes, kind === 'after-moved' ? 1 : 0)
    await step(() => root.unmount())
    console.log('PASS 新进程恢复 ' + kind + '：原请求查询，另案隔离，零自动重发')
  }
}
