// Offline component test. Point these variables at already-available public packages.
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const modules = process.env.ADOPTION_TEST_MODULES
const domPath = process.env.ADOPTION_TEST_LINKEDOM
if (!modules || !domPath) throw Error('Set ADOPTION_TEST_MODULES and ADOPTION_TEST_LINKEDOM to existing offline packages')
const dir = await mkdtemp(join(tmpdir(), 'adoption-test-'))
try {
  await symlink(modules, join(dir, 'node_modules'), 'dir')
  const entry = join(dir, 'entry.mjs')
  await writeFile(
    entry,
    `export { Adoption } from ${JSON.stringify(resolve('desktop/src/features/agents/Adoption.tsx'))};\n` +
      `export { setLanguage } from ${JSON.stringify(resolve('desktop/src/i18n/index.ts'))};\n`,
  )
  const { rolldown } = await import(pathToFileURL(join(modules, 'rolldown/dist/index.mjs')))
  const bundle = await rolldown({
    input: entry,
    external: (id) =>
      id === 'react' || id.startsWith('react/') || id === 'react-dom' || id.startsWith('react-dom/'),
    plugins: [
      {
        name: 'css-stub',
        resolveId: (id) =>
          id.endsWith('.css')
            ? '\0css'
            : id === '@tauri-apps/api/core'
              ? join(modules, '@tauri-apps/api/core.js')
              : undefined,
        load: (id) => (id === '\0css' ? '' : undefined),
      },
    ],
  })
  await bundle.write({ file: join(dir, 'bundle.mjs'), format: 'esm' })
  const { parseHTML } = await import(pathToFileURL(domPath))
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
  Object.assign(globalThis, {
    window,
    document,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  window.HTMLElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  window.HTMLElement.prototype.close = function () {
    this.removeAttribute('open')
  }
  const React = await import(pathToFileURL(join(modules, 'react/index.js')))
  const { createRoot } = await import(pathToFileURL(join(modules, 'react-dom/client.js')))
  const { Adoption, setLanguage } = await import(pathToFileURL(join(dir, 'bundle.mjs')))
  const root = createRoot(document.getElementById('root'))
  let back = 0,
    accepted = 0
  const versionA = 'sha256:' + 'a'.repeat(64),
    versionB = 'sha256:' + 'b'.repeat(64)
  const long = '甲段'.repeat(3000)
  const request = { id: 'case-a', taskId: 'task-a', revision: 3, action: 'accept' }
  const calls = []
  const props = {
    output: '虚构结果',
    name: '甲案',
    branch: '一审',
    role: '研究',
    busy: false,
    error: '',
    sources: [
      { path: '北/同名.pdf', page: 8, version: versionA, quote: long },
      { path: '南/同名.pdf', version: versionB },
    ],
    back: () => back++,
    accept: () => {
      accepted++
      calls.push({ ...request })
    },
  }
  const render = async (p) => React.act(async () => root.render(React.createElement(Adoption, p)))
  const click = async (text) =>
    React.act(async () => {
      const button = [...document.querySelectorAll('dialog button')].find(
        (b) => b.textContent.trim() === text,
      )
      assert.ok(button, text)
      button.dispatchEvent(new window.Event('click', { bubbles: true }))
    })
  await render(props)
  let text = document.querySelector('dialog').textContent
  for (const value of [
    '甲案',
    '北/同名.pdf',
    '南/同名.pdf',
    '物理第 8 页',
    '未提供物理页码',
    versionA,
    versionB,
    long,
    '未提供来源摘录',
    '并非当前原文',
  ])
    assert.ok(text.includes(value), value.slice(0, 40))
  assert.equal(document.querySelectorAll('.dm-context section').length, 2)
  assert.equal(document.querySelectorAll('.dm-context button').length, 0)
  await click('返回')
  assert.equal(back, 1)
  assert.equal(accepted, 0)
  await render({
    ...props,
    name: '乙案',
    sources: [{ path: '北/同名.pdf', version: versionB, quote: '乙案内容' }],
  })
  text = document.querySelector('dialog').textContent
  assert.ok(text.includes('乙案') && text.includes(versionB) && text.includes('乙案内容'))
  assert.ok(!text.includes(versionA) && !text.includes(long))
  await render({
    ...props,
    sources: [{ path: '北/同名.pdf', page: 8, version: versionB, quote: '同路径新版' }],
  })
  text = document.querySelector('dialog').textContent
  assert.ok(text.includes(versionB) && text.includes('同路径新版') && !text.includes(versionA))
  await render({ ...props, sources: [{ path: '北/同名.pdf', quote: '新版' }] })
  text = document.querySelector('dialog').textContent
  assert.ok(text.includes('未提供来源版本') && text.includes('新版') && !text.includes(versionA))
  await click('确认写入')
  assert.equal(accepted, 1)
  assert.equal(back, 1)
  assert.deepEqual(calls, [{ id: 'case-a', taskId: 'task-a', revision: 3, action: 'accept' }])
  for (const [lang, expected] of [
    ['en-US', 'not the current originals'],
    ['ja-JP', '現在の原文ではありません'],
  ]) {
    setLanguage(lang)
    await render({ ...props, sources: [{ path: 'same.pdf' }] })
    text = document.querySelector('dialog').textContent
    assert.ok(text.includes(expected), lang)
    assert.ok(!text.includes('未提供来源摘录') && !text.includes('未提供物理页码'), lang)
  }
  assert.equal(accepted, 1)
  assert.equal(back, 1)
  await React.act(async () => root.unmount())
  console.log(
    'Adoption component assertions passed: snapshots, cases, replacement, missing fields, long text, back, confirm, translations',
  )
} finally {
  await rm(dir, { recursive: true, force: true })
}
