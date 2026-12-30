import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { findMovedSource, readPreview } from '../desktop/src/features/reader/source.ts'

const originalPdf = new URL('../docs/examples/J1/青禾送货回单-v1-虚构样例.pdf', import.meta.url)
const otherPdf = new URL('../docs/examples/batch/02-补件/卷17/费用/回单.pdf', import.meta.url)
const digest = (pdf) => 'sha256:' + createHash('sha256').update(pdf).digest('hex')

test('旧引文只读原案原路径的同一版，失联和换版时不提供替代页面', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'suitagent-reader-source-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const id = '虚构甲案'
  const otherCase = '虚构乙案'
  const path = '证据/回单.pdf'
  const original = join(root, id, path)
  const alternative = join(root, id, '补充/回单.pdf')
  const elsewhere = join(root, otherCase, path)
  for (const target of [original, alternative, elsewhere]) mkdirSync(dirname(target), { recursive: true })
  copyFileSync(originalPdf, original)
  copyFileSync(otherPdf, alternative)
  copyFileSync(originalPdf, elsewhere)
  const version = digest(readFileSync(original))
  const otherVersion = digest(readFileSync(alternative))
  assert.notEqual(version, otherVersion)

  const execute = async (op, params) => {
    assert.equal(op, 'file.read')
    assert.deepEqual(params, { id, path })
    const pdf = readFileSync(join(root, params.id, params.path))
    return { path, name: basename(path), kind: 'pdf', version: digest(pdf), base64: pdf.toString('base64') }
  }
  const reference = Object.freeze({ path, version, page: 2, quote: '原版摘录' })
  const reopen = () => readPreview(execute, id, reference)
  const first = await reopen()
  assert.equal(first.state, 'ready')
  assert.equal(first.file.version, version)

  const moved = join(root, id, '证据/外部改名.pdf')
  renameSync(original, moved)
  await assert.rejects(reopen, { code: 'ENOENT' })
  const duplicate = join(root, id, '补充/原版副本.pdf')
  copyFileSync(moved, duplicate)
  await assert.rejects(reopen, { code: 'ENOENT' })
  rmSync(moved)
  rmSync(duplicate)
  await assert.rejects(reopen, { code: 'ENOENT' })

  copyFileSync(alternative, original)
  const changed = await reopen()
  assert.deepEqual(changed, { state: 'changed', current: { path, version: otherVersion } })
  assert.deepEqual(reference, { path, version, page: 2, quote: '原版摘录' })
  const selected = await readPreview(execute, id, changed.current)
  assert.equal(selected.state, 'ready')
  assert.equal(selected.file.version, otherVersion)

  copyFileSync(originalPdf, original)
  assert.deepEqual(await readPreview(execute, id, changed.current), {
    state: 'changed',
    current: { path, version },
  })
  assert.deepEqual(await reopen(), first)
  copyFileSync(otherPdf, original)
  assert.deepEqual(await reopen(), changed)
  assert.deepEqual(await readPreview(execute, id, { path, page: 2, quote: '历史摘录' }), {
    state: 'unverified',
    current: changed.current,
  })
  assert.deepEqual(await readPreview(execute, id, { path }), selected)
})

test('改名候选必须在原案完整索引中按摘要唯一匹配', async () => {
  const id = '虚构甲案'
  const ref = { path: '证据/旧件.pdf', page: 2, version: digest(readFileSync(originalPdf)) }
  const renamed = { path: '证据/已改名.pdf', isDir: false, version: ref.version, state: 'ok' }
  const unrelated = { ...renamed, path: '另一路径/旧件.pdf', version: digest(readFileSync(otherPdf)) }
  const scan = { items: [renamed, unrelated], skipped: 0, truncated: false }
  const execute = async (op, params) => {
    assert.equal(op, 'library.scan')
    assert.deepEqual(params, { id })
    return scan
  }
  assert.deepEqual(await findMovedSource(execute, id, ref), { ...ref, path: renamed.path })
  scan.items.push({ ...renamed, path: '另一份/副本.pdf' })
  assert.equal(await findMovedSource(execute, id, ref), undefined)
  scan.items.pop()
  scan.items.push({ ...unrelated, path: ref.path })
  assert.deepEqual(await findMovedSource(execute, id, ref), { ...ref, path: renamed.path })
  scan.items.pop()
  scan.items.push({ ...renamed, path: ref.path })
  assert.equal(await findMovedSource(execute, id, ref), undefined)
  scan.items.pop()
  scan.items.push({ ...unrelated, version: null, state: 'unverified' })
  assert.equal(await findMovedSource(execute, id, ref), undefined)
  scan.items = [renamed]
  scan.skipped = 1
  assert.equal(await findMovedSource(execute, id, ref), undefined)
  scan.skipped = 0
  scan.truncated = true
  assert.equal(await findMovedSource(execute, id, ref), undefined)
  assert.equal(await findMovedSource(() => assert.fail('无摘要不可查找'), id, { path: ref.path }), undefined)
})
