import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {
  ContextPreviewError,
  contextExcerpt,
  contextExcerptLimit,
  contextFileLimit,
  readContextFile,
} from '../desktop/src/features/context-source/preview.ts'
import { messages } from '../desktop/src/i18n/catalog.ts'

const fixture = (name, value, type = '') => new File([value], name, { type })
const reject = (file, code) =>
  assert.rejects(readContextFile(file), (e) => e instanceof ContextPreviewError && e.code === code)

test('explicit local text preview preserves plain markup and normalizes line endings only', async () => {
  const file = fixture('meeting.MD', '\uFEFF标题\r\n<em>原文</em>\r第二行\t甲', 'text/markdown')
  const preview = await readContextFile(file)
  assert.deepEqual(preview, {
    name: 'meeting.MD',
    size: file.size,
    text: '标题\n<em>原文</em>\n第二行\t甲',
  })
  assert.equal(await file.text(), '标题\r\n<em>原文</em>\r第二行\t甲')
  assert.equal(
    (await readContextFile(fixture('note.markdown', 'plain', 'application/octet-stream'))).text,
    'plain',
  )
  assert.equal(
    (await readContextFile(fixture('note.txt', 'a'.repeat(contextFileLimit)))).text.length,
    contextFileLimit,
  )
})

test('invalid extension, mismatched MIME, size, UTF-8, binary controls and incomplete read fail closed', async () => {
  await reject(fixture('mail.eml', 'mail'), 'type')
  await reject(fixture('audio.txt', 'audio', 'audio/mpeg'), 'type')
  await reject(fixture('note.txt', ''), 'size')
  await reject(fixture('note.txt', 'a'.repeat(contextFileLimit + 1)), 'size')
  await reject(fixture('note.txt', new Uint8Array([0xc0, 0xaf])), 'encoding')
  await reject(fixture('note.txt', new Uint8Array([0x61, 0x00, 0x62])), 'content')
  await reject(fixture('note.txt', '\t\n '), 'content')
  await reject({ name: 'note.txt', type: '', size: 4, arrayBuffer: async () => new ArrayBuffer(2) }, 'read')
  await reject(
    {
      name: 'note.txt',
      type: '',
      size: 1,
      arrayBuffer: async () => {
        throw Error('fixture')
      },
    },
    'read',
  )
  let read = 0
  await reject(
    {
      name: 'oversize.txt',
      type: '',
      size: contextFileLimit + 1,
      arrayBuffer: async () => {
        read++
        return new ArrayBuffer(1)
      },
    },
    'size',
  )
  assert.equal(read, 0)
})

test('copy only accepts an explicit non-empty, bounded selection without surrogate splitting', () => {
  const text = '前😀后'
  assert.equal(contextExcerpt(text, 1, 3), '😀')
  assert.equal(contextExcerpt(text, 1, 2), undefined)
  assert.equal(contextExcerpt(text, 2, 3), undefined)
  assert.equal(contextExcerpt(text, 0, text.length), text)
  assert.equal(contextExcerpt(text, 0, 0), undefined)
  assert.equal(contextExcerpt(text, -1, 1), undefined)
  assert.equal(contextExcerpt(text, 0, text.length + 1), undefined)
  assert.equal(contextExcerpt(' \n\t', 0, 3), undefined)
  assert.equal(
    contextExcerpt('a'.repeat(contextExcerptLimit), 0, contextExcerptLimit)?.length,
    contextExcerptLimit,
  )
  assert.equal(contextExcerpt('a'.repeat(contextExcerptLimit + 1), 0, contextExcerptLimit + 1), undefined)
})

test('context page has independent fixed navigation, no persisted kernel ID or auto Agent draft handoff', () => {
  const app = readFileSync('desktop/src/App.tsx', 'utf8')
  const navigation = readFileSync('desktop/src/features/settings/navigation.tsx', 'utf8')
  const sidebar = readFileSync('crates/kernel/src/sidebar.rs', 'utf8')
  const view = readFileSync('desktop/src/features/context-source/index.tsx', 'utf8')
  assert.match(
    app,
    /mainKeys: string\[\] = \[\.\.\.destinations\.map\(\(d\) => d\.key\), contextDestination\.key, 'settings'\]/,
  )
  assert.match(app, /active === contextDestination\.key && <ContextSource key=\{data\.workspace\} \/>/)
  assert.match(app, /<Workspace key=\{String\(demo\)\}/)
  assert.match(navigation, /data-page=\{contextDestination\.key\}/)
  assert.doesNotMatch(sidebar, /context-source/)
  assert.doesNotMatch(
    view,
    /\b(?:fetch\(|invoke\(|execute\(|localStorage|sessionStorage|dangerouslySetInnerHTML)/,
  )
  for (const name of ['本机上下文材料', '选择导出的文本', '清除本页预览', '复制选中的文本'])
    assert.equal(messages[name]?.length, 2)
})
