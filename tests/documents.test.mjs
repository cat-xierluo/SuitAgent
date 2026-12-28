import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { Document, Packer, Paragraph } from 'docx'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { client } from './support.mjs'

async function document(text) {
  return (await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph(text)] }] }))).toString(
    'base64',
  )
}

test('草稿跨进程读取，原卷和另一案不变，过期修改与越权清理均拒绝', async (t) => {
  const { req } = client(t)
  const [m, other] = req('matter.list')
  const f = { id: m.id, path: '工作稿.docx' }
  const original = await document('起稿')
  const draft = await document('稍后补充')
  req('doc.create', { ...f, base64: original })
  const initial = req('doc.read', f)
  const put = {
    ...f,
    draftId: 'editor-0001',
    revision: 0,
    baseSha256: initial.sha256,
    baseFileId: initial.fileId,
    base64: draft,
  }
  const result = req('draft.put', put)
  assert.equal(result.revision, 1)
  assert.equal(req('draft.list', { id: f.id }).drafts.length, 1)
  assert.deepEqual(req('draft.list', { id: other.id }).drafts, [])
  const key = { id: f.id, revision: 1, draftId: put.draftId }
  assert.equal(req('draft.read', key).base64, draft)
  assert.equal(req('draft.read', key).externalChanged, false)
  req('draft.put', { ...put, path: '../越界.docx', draftId: 'editor-0002' }, undefined, true)
  req('draft.put', put, undefined, true)
  req('draft.read', { ...key, id: other.id }, undefined, true)
  const { token } = req('grant.create', { label: '只读验证', id: m.id, hours: 1, scope: 'read' })
  for (const op of [
    'doc.stat',
    'doc.read',
    'doc.save',
    'draft.list',
    'draft.put',
    'draft.drop',
    'reminders.status',
  ]) {
    req(op, { ...f, ...key }, token, true)
  }
  const second = req('draft.put', { ...put, revision: 1 })
  req('draft.drop', key, undefined, true)
  assert.equal(req('doc.read', f).base64, original)
  const external = await document('外部编辑')
  writeFileSync(join(m.path, f.path), Buffer.from(external, 'base64'))
  const out = req('draft.read', { ...key, revision: second.revision })
  assert.equal(out.externalChanged, true)
  const save = { ...f, expectedSha256: out.baseSha256, expectedFileId: out.baseFileId, base64: out.base64 }
  assert.match(req('doc.save', save, undefined, true), /CONFLICT/)
  const copy = req('doc.save', { ...save, saveCopy: true })
  assert.ok(copy.externalChanged)
  assert.equal(req('doc.read', { id: m.id, path: copy.path }).base64, draft)
  assert.equal(req('doc.read', f).base64, external)
  assert.equal(req('draft.drop', { ...key, revision: 2 }).removed, true)
  assert.equal(req('draft.list', { id: f.id }).drafts.length, 0)
})

test('审阅稿只检索现行文字。脚注引用数量不变也不能静默删除脚注正文', async (t) => {
  const { req } = client(t)
  const [m] = req('matter.list')
  const f = { id: m.id, path: '注释稿.docx' }
  const zip = unzipSync(Buffer.from(await document('现行文字'), 'base64'))
  const body = 'word/document.xml'
  zip[body] = strToU8(
    strFromU8(zip[body]).replace(
      '<w:p>',
      '<w:p><w:moveFrom><w:r><w:t>移去旧文</w:t></w:r></w:moveFrom><w:r><w:footnoteReference w:id="8"/></w:r>',
    ),
  )
  zip['word/footnotes.xml'] = strToU8(
    '<w:footnotes><w:footnote w:id="8"><w:p><w:r><w:t>脚注的内容</w:t></w:r></w:p></w:footnote></w:footnotes>',
  )
  const raw = Buffer.from(zipSync(zip))
  req('doc.create', { ...f, base64: raw.toString('base64') })
  assert.equal(req('file.read', f).text.trim(), '现行文字')
  assert.equal(req('file.search', { id: m.id, query: '移去旧文' }).hits.length, 0)
  assert.ok(req('file.search', { id: m.id, query: '现行文字' }).hits.some((h) => h.path === f.path))
  // Isolate footnote preservation from change tracking.
  const g = { id: m.id, path: '单独脚注.docx' }
  zip[body] = strToU8(strFromU8(zip[body]).replace(/<w:moveFrom>.*?<\/w:moveFrom>/, ''))
  const withNote = Buffer.from(zipSync(zip))
  req('doc.create', { ...g, base64: withNote.toString('base64') })
  const status = req('doc.stat', g)
  delete zip['word/footnotes.xml']
  const lost = Buffer.from(zipSync(zip)).toString('base64')
  const p = { ...g, base64: lost, expectedFileId: status.fileId, expectedSha256: status.sha256 }
  assert.match(req('doc.save', p, undefined, true), /UNSUPPORTED/)
  assert.deepEqual(readFileSync(join(m.path, g.path)), withNote)
})

test('CLI 只能核查本机提醒回执，演示区、个人空库均不会安排提醒', (t) => {
  for (const demo of [true, false]) {
    const { req, home } = client(t, demo)
    const state = req('reminders.status')
    assert.equal(state.enabled, false)
    assert.equal(state.scheduled, 0)
    assert.equal(state.pending, 0)
    assert.ok(!req('capabilities').operations.includes('reminders.enable'))
    req('reminders.enable', {}, undefined, true)
    req('notification.schedule', {}, undefined, true)
    assert.ok(!existsSync(join(home, demo ? 'demo' : 'personal', 'reminder-plan.sqlite')))
  }
})
