import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { Document, Packer, Paragraph } from 'docx'
import { Zip, ZipDeflate, strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { client } from './support.mjs'

test('流式保存的 DOCX 能重新打开和留版，目录大小不实则拒绝', async (t) => {
  const { req } = client(t)
  const [m] = req('matter.list')
  const parts = unzipSync(
    await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('外部重存的文书')] }] })),
  )
  const chunks = []
  const writer = new Zip((err, chunk) => {
    if (err) throw err
    chunks.push(chunk)
  })
  for (const [name, data] of Object.entries(parts)) {
    const entry = new ZipDeflate(name)
    writer.add(entry)
    entry.push(data, true)
  }
  writer.end()
  const raw = Buffer.concat(chunks)
  assert.ok(raw[6] & 8)
  const doc = { id: m.id, path: '流式写入.docx' }
  req('doc.create', { ...doc, base64: raw.toString('base64') })
  const { fileId, sha256, base64 } = req('doc.read', doc)
  assert.deepEqual(Buffer.from(base64, 'base64'), raw)
  const v = req('doc.snapshot', { ...doc, expectedSha256: sha256, expectedFileId: fileId, mode: 'internal' })
  assert.deepEqual(readFileSync(join(m.path, v.path)), raw)
  const entry = raw.indexOf(Buffer.from('PK\x01\x02', 'binary'))
  assert.ok(entry > 0)
  raw.writeUInt32LE(raw.readUInt32LE(entry + 24) + 2, entry + 24)
  req('doc.create', { ...doc, path: '目录大小不符.docx', base64: raw.toString('base64') }, undefined, true)
})

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships'

test('交付检查识别包内风险，留版绑定文件版本与身份', async (t) => {
  const { req } = client(t)
  const [m] = req('matter.list')
  const bytes = await Packer.toBuffer(
    new Document({ sections: [{ children: [new Paragraph('虚构工作稿')] }] }),
  )
  const original = unzipSync(bytes)
  function add(path, parts) {
    const f = { id: m.id, path }
    const raw = Buffer.from(zipSync(parts))
    req('doc.create', { ...f, base64: raw.toString('base64') })
    const stat = req('doc.stat', f)
    return { ...f, expectedSha256: stat.sha256, expectedFileId: stat.fileId }
  }
  const clean = add('检查干净.docx', original)
  const inspection = req('doc.inspect', clean)
  assert.equal(inspection.status, 'ready', JSON.stringify(inspection))
  const snapshot = req('doc.snapshot', { ...clean, mode: 'final' })
  assert.equal(snapshot.kind, 'final')
  assert.deepEqual(readFileSync(join(m.path, snapshot.path)), readFileSync(join(m.path, clean.path)))
  const fixture = { ...original }
  fixture['word/document.xml'] = strToU8(
    `<q:document xmlns:q="${W}"><q:body><q:p><q:commentRangeStart/><q:del><q:r><q:delText>旧文字</q:delText></q:r></q:del><q:r><q:rPr><q:vanish/></q:rPr><q:t>隐藏</q:t></q:r></q:p></q:body></q:document>`,
  )
  fixture['word/_rels/document.xml.rels'] = strToU8(
    `<r:Relationships xmlns:r="${REL}"><r:Relationship Id="rId1" Type="urn:test" TargetMode="Ex&#116;ernal" Target="https://example.invalid/a"/></r:Relationships>`,
  )
  const risky = add('内部稿.docx', fixture)
  const check = req('doc.inspect', risky)
  assert.equal(check.status, 'cleanup')
  for (const risk of ['comments', 'revisions', 'hidden', 'external'])
    assert.ok(check.risks.includes(risk), risk)
  assert.match(req('doc.snapshot', { ...risky, mode: 'final' }, undefined, true), /UNSUPPORTED/)
  const legacy = req('doc.save', {
    ...risky,
    final: true,
    base64: readFileSync(join(m.path, risky.path)).toString('base64'),
  })
  assert.equal(legacy.kind, 'final')
  assert.deepEqual(readFileSync(join(m.path, legacy.path)), readFileSync(join(m.path, risky.path)))
  const internal = req('doc.snapshot', { ...risky, mode: 'internal' })
  assert.equal(internal.kind, 'internal')
  assert.ok(
    req('doc.versions', risky).versions.some((v) => v.path === internal.path && v.internal && !v.final),
  )
  assert.deepEqual(readFileSync(join(m.path, internal.path)), readFileSync(join(m.path, risky.path)))
  const internalStat = req('doc.stat', { id: m.id, path: internal.path })
  assert.match(
    req(
      'doc.save',
      {
        id: m.id,
        path: internal.path,
        expectedSha256: internalStat.sha256,
        expectedFileId: internalStat.fileId,
        base64: readFileSync(join(m.path, internal.path)).toString('base64'),
      },
      undefined,
      true,
    ),
    /PROTECTED/,
  )

  const { token } = req('grant.create', { label: '测试', id: m.id, hours: 1, scope: 'read' })
  req('doc.inspect', risky, token, true)
  req('doc.snapshot', { ...risky, mode: 'internal' }, token, true)
  writeFileSync(join(m.path, risky.path), bytes)
  assert.match(req('doc.inspect', risky, undefined, true), /CONFLICT/)
  assert.match(req('doc.snapshot', { ...risky, mode: 'internal' }, undefined, true), /CONFLICT/)
})

test('错误 XML、对象和隐藏状态按保守边界分类', async (t) => {
  const { req } = client(t)
  const [m] = req('matter.list')
  const bytes = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('合成样本')] }] }))
  const original = unzipSync(bytes)
  function inspect(name, contents, extras = {}) {
    const f = { id: m.id, path: name + '.docx' }
    const parts = { ...original, ...extras, 'word/document.xml': strToU8(contents) }
    req('doc.create', { ...f, base64: Buffer.from(zipSync(parts)).toString('base64') })
    const stat = req('doc.stat', f)
    return req('doc.inspect', { ...f, expectedSha256: stat.sha256, expectedFileId: stat.fileId })
  }
  const wrap = (body) => `<document xmlns="${W}"><body>${body}</body></document>`
  assert.equal(
    inspect('关闭隐藏', wrap('<p><r><rPr><vanish xmlns:w="' + W + '" w:val="0"/></rPr></r></p>')).status,
    'ready',
  )
  assert.equal(inspect('相似标签', wrap('<p xmlns:x="urn:other"><x:del/><x:comment/></p>')).status, 'ready')
  for (const xml of [
    wrap('<p>'),
    '<document/>',
    `<!DOCTYPE x [<!ENTITY e "hello">]>${wrap('<p>&e;</p>')}`,
    wrap('<p>&bogus;</p>'),
  ]) {
    assert.equal(inspect('错误' + Math.random(), xml).status, 'internal')
  }
  assert.equal(inspect('对象', wrap('<p><object/></p>')).status, 'internal')
  assert.equal(
    inspect('嵌入', wrap('<p/>'), { 'word/embeddings/object.bin': strToU8('sample') }).status,
    'internal',
  )
})

test('损坏和过大内容不能报告可定稿，同字节替换仍拒绝旧身份', async (t) => {
  const { req } = client(t)
  const [m] = req('matter.list')
  const bytes = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('合成样本')] }] }))
  const f = { id: m.id, path: '变化稿.docx' }
  req('doc.create', { ...f, base64: bytes.toString('base64') })
  let stat = req('doc.stat', f)
  const old = { ...f, expectedSha256: stat.sha256, expectedFileId: stat.fileId }
  const replacement = join(m.path, '替换文件.docx')
  writeFileSync(replacement, bytes)
  // Replace by rename without changing the content; identity must still be rechecked.
  const { renameSync } = await import('node:fs')
  renameSync(replacement, join(m.path, f.path))
  assert.match(req('doc.inspect', old, undefined, true), /CONFLICT/)
  for (const raw of [
    bytes.subarray(0, bytes.length - 20),
    Buffer.from(
      zipSync({
        ...unzipSync(bytes),
        'word/document.xml': strToU8('<a>' + 'x'.repeat(9 * 1024 * 1024) + '</a>'),
      }),
    ),
    Buffer.from(zipSync({ ...unzipSync(bytes), 'word/large.bin': new Uint8Array(33 * 1024 * 1024) })),
  ]) {
    writeFileSync(join(m.path, f.path), raw)
    stat = req('doc.stat', f)
    const result = req('doc.inspect', { ...f, expectedSha256: stat.sha256, expectedFileId: stat.fileId })
    assert.equal(result.status, 'internal')
    assert.ok(result.risks.includes('unverified'))
  }
})

test('文档变量阻止直接定稿，身份属性只提示且不回显，隐藏样式说明继承不确定', async (t) => {
  const { req } = client(t)
  const [m] = req('matter.list')
  const bytes = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('样本')] }] }))
  const original = unzipSync(bytes)
  function check(name, changes) {
    const f = { id: m.id, path: `${name}.docx` }
    req('doc.create', { ...f, base64: Buffer.from(zipSync({ ...original, ...changes })).toString('base64') })
    const stat = req('doc.stat', f)
    const params = { ...f, expectedSha256: stat.sha256, expectedFileId: stat.fileId }
    return [req('doc.inspect', params), params]
  }
  const [variable, variableParams] = check('变量', {
    'word/settings.xml': strToU8(
      `<w:settings xmlns:w="${W}"><w:docVars><w:docVar w:name="secret" w:val="private"/></w:docVars></w:settings>`,
    ),
  })
  assert.ok(variable.risks.includes('docvars'))
  assert.match(req('doc.snapshot', { ...variableParams, mode: 'final' }, undefined, true), /UNSUPPORTED/)
  const [metadata, metadataParams] = check('属性', {
    'docProps/core.xml': strToU8(
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>虚构个人</dc:creator><cp:lastModifiedBy>虚构个人</cp:lastModifiedBy></cp:coreProperties>',
    ),
    'docProps/app.xml': strToU8(
      '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Company>虚构公司</Company></Properties>',
    ),
  })
  assert.equal(metadata.status, 'ready')
  assert.ok(metadata.warnings.includes('metadata'))
  assert.doesNotMatch(JSON.stringify(metadata), /虚构个人|虚构公司/)
  assert.equal(req('doc.snapshot', { ...metadataParams, mode: 'final' }).kind, 'final')
  const [style] = check('未使用样式', {
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}"><w:style w:styleId="Unused"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>`,
    ),
  })
  assert.ok(style.risks.includes('hidden_style'))
  assert.ok(!style.risks.includes('hidden'))
  const [inherited] = check('继承样式', {
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}"><w:style w:styleId="Base"><w:rPr><w:vanish/></w:rPr></w:style><w:style w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`,
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr><w:r><w:t>内容</w:t></w:r></w:p></w:body></w:document>`,
    ),
  })
  assert.ok(inherited.risks.includes('hidden_style'))
  assert.ok(!inherited.risks.includes('hidden'))
  const [direct] = check('直接隐藏', {
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>隐藏</w:t></w:r></w:p></w:body></w:document>`,
    ),
  })
  assert.ok(direct.risks.includes('hidden'))
})
