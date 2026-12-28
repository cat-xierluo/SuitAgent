import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { realpathSync } from 'node:fs'
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, cpSync, copyFileSync } from 'node:fs'
import { client } from './support.mjs'

test('全案摘要查重和按页正文。旧摘要、越界页、越权和错案都拒绝', (t) => {
  const { req } = client(t)
  const [a, b] = req('matter.list')
  const ref = a.records.find((r) => r.reference?.page === 2).reference
  const p = { id: a.id, ...ref }
  const excerpt = req('file.excerpt', p)
  assert.match(excerpt.text, /签收/)
  assert.equal(excerpt.page, 2)
  assert.equal(excerpt.pages, 2)
  assert.equal(excerpt.version, ref.version)
  assert.notEqual(req('file.excerpt', { ...p, page: 1 }).text, excerpt.text)
  for (const page of [0, 3, -1, 1.1, '2']) req('file.excerpt', { ...p, page }, undefined, true)
  req('file.excerpt', { ...p, version: 'old' }, undefined, true)
  req('file.excerpt', { ...p, id: b.id }, undefined, true)
  const label = req('grant.create', { id: a.id, scope: 'read', hours: 1, label: '仅看进度' })
  for (const op of [
    'file.excerpt',
    'file.locate',
    'library.scan',
    'library.annotate',
    'file.plan',
    'file.mkdir',
    'matter.rebind.preview',
    'file.list',
    'matter.files',
  ]) {
    req(op, p, label.token, true)
  }
  const scan = req('library.scan', p)
  assert.equal(scan.items.filter((x) => x.version === ref.version).length, 2)
  const result = req('file.plan', { id: a.id, items: [{ ...ref, target: '01 证据/替换.pdf' }] })
  assert.equal(result.canApply, false)
  assert.match(result.items[0].problem, /引用/)
  assert.equal(req('file.locate', p).path, join(a.path, p.path))
  assert.equal(req('file.locate', { id: a.id, path: '' }).path, a.path)
})
test('批量标注、收藏和筛选不碰原件。移动后保留标注，外部改名仅建议，换版待核', (t) => {
  const { req } = client(t)
  const [a, b] = req('matter.list')
  const id = a.id
  const ledger = () => readFileSync(join(a.path, '案卷台账.json'))
  const original = ledger()
  const scan = () => req('library.scan', { id })
  const path = '00 收件/补件说明.txt'
  const source = join(a.path, path)
  const data = readFileSync(source)
  const get = (p) => scan().items.find((x) => x.path === p)
  const version = get(path).version
  const rows = scan()
    .items.filter((x) => x.path.startsWith('00 收件/') && !x.isDir)
    .map(({ path, version }) => ({
      path,
      version,
      revision: 0,
      favorite: true,
      tags: ['需回电', '优先'],
      groups: ['补充材料', '争点一'],
      note: '核对交付',
    }))
  assert.equal(rows.length, 2)
  req('library.annotate', { id, items: rows })
  req('library.annotate', { id, items: rows }, undefined, true)
  assert.deepEqual(readFileSync(source), data)
  assert.deepEqual(get(path).groups, ['补充材料', '争点一'])
  const filter = { query: '', tag: '需回电', group: '', extension: 'txt', scope: '', favorite: true }
  const v = { id, name: '本周回电', revision: 0, filter }
  req('library.view.save', v)
  req('library.view.save', v, undefined, true)
  assert.deepEqual(scan().views[0].filter, filter)
  assert.equal(req('library.scan', { id: b.id }).views.length, 0)
  req('file.mkdir', { id, path: '04 补充材料' })
  const target = '04 补充材料/清单.txt'
  const plan = { id, items: [{ path, version, target }] }
  assert.equal(req('file.plan', plan).canApply, true)
  const destination = join(a.path, target)
  writeFileSync(destination, '他人先到')
  assert.equal(req('file.relocate', plan).items[0].moved, false)
  assert.deepEqual(readFileSync(source), data)
  assert.equal(readFileSync(destination, 'utf8'), '他人先到')
  renameSync(destination, join(a.path, '04 补充材料/另存.txt'))
  const moved = req('file.relocate', plan).items[0]
  assert.ok(moved.moved && moved.annotationsMoved, JSON.stringify(moved))
  assert.equal(existsSync(source), false)
  assert.equal(get(target).note, '核对交付')
  assert.deepEqual(readFileSync(destination), data)
  const renamed = '04 补充材料/客户说明.txt'
  renameSync(destination, join(a.path, renamed))
  const missing = get(target)
  assert.equal(missing.state, 'missing')
  assert.equal(missing.suggestedPath, renamed)
  assert.equal(get(renamed).favorite, false)
  req('library.relink', { id, path: target, target: renamed, version, revision: missing.revision })
  assert.equal(get(renamed).favorite, true)
  writeFileSync(join(a.path, renamed), '材料已补齐')
  const different = get(renamed)
  assert.equal(different.state, 'changed')
  req(
    'library.relink',
    { id, path: renamed, target: renamed, version, revision: different.revision },
    undefined,
    true,
  )
  req('library.relink', {
    id,
    path: renamed,
    target: renamed,
    version: different.version,
    revision: different.revision,
  })
  assert.equal(get(renamed).state, 'ok')
  req('library.view.delete', { id, name: v.name, revision: 1 })
  assert.equal(scan().views.length, 0)
  assert.deepEqual(ledger(), original)
})
test('案卷移走后拒读替代目录。重连同一原卷只更新工作区位置，旧只读卷仍可读', (t) => {
  const { req, home } = client(t, false)
  const m = req('matter.create', {
    name: '原卷重连',
    kind: '非诉',
    client: '虚构甲',
    branchName: '咨询',
    requestId: 'new',
  })
  const { id, revision } = m
  const delegated = req('grant.create', { id, scope: 'record', hours: 1, label: '虚构受托' })
  req('matter.rebind.preview', { id, revision, path: m.path }, delegated.token, true)
  req(
    'matter.rebind',
    {
      id,
      revision,
      path: m.path,
      previousPath: m.path,
      hash: 'x',
      targetIdentity: 'x',
      requestId: 'no-access',
      acceptUnverified: true,
      confirmOriginalId: id,
    },
    delegated.token,
    true,
  )
  const name = '收件.txt'
  const p = { id, path: name }
  writeFileSync(join(m.path, name), '原来的材料')
  const content = readFileSync(join(m.path, '案卷台账.json'))
  const path = join(realpathSync(home), '调整目录')
  renameSync(m.path, path)
  cpSync(path, m.path, { recursive: true })
  writeFileSync(join(m.path, name), '副本不同内容')
  const preview = { id, revision, path }
  assert.equal(req('matter.get', { id }).writable, false)
  for (const op of [
    'library.scan',
    'file.read',
    'file.search',
    'file.excerpt',
    'file.locate',
    'doc.list',
    'matter.rebind.preview',
  ]) {
    const error = req(op, op === 'matter.rebind.preview' ? preview : { ...p, query: '副本' }, undefined, true)
    if (op !== 'matter.rebind.preview') assert.match(error, /目录身份/)
  }
  const other = join(realpathSync(home), '副本')
  renameSync(m.path, other)
  req('matter.rebind.preview', { ...preview, path: other }, undefined, true)
  const plan = req('matter.rebind.preview', preview)
  assert.equal(plan.identityStatus, 'matched')
  const update = { ...plan, requestId: 'reconnect' }
  req('matter.rebind', { ...update, targetIdentity: 'changed' }, undefined, true)
  req('matter.rebind', update)
  req('matter.rebind', update)
  assert.equal(req('matter.get', { id }).path, path)
  assert.equal(req('file.read', p).text, '原来的材料')
  assert.deepEqual(readFileSync(join(path, '案卷台账.json')), content)
  const readonly = join(realpathSync(home), '只读案')
  mkdirSync(readonly)
  writeFileSync(join(readonly, name), '可读不可改')
  const old = req('matter.connect', { path: readonly, requestId: 'readonly' })
  assert.equal(req('file.read', { id: old.id, path: name }).text, '可读不可改')
  req('file.mkdir', { id: old.id, path: '不应出现' }, undefined, true)
})
test('Word 工作稿与历史同目录。整理不得拆散定稿或继承别人的历史', (t) => {
  const { req } = client(t)
  const [m] = req('matter.list')
  const id = m.id
  const base = join(m.path, '02 文书/答复稿-v2.docx')
  const path = '新稿.docx'
  copyFileSync(base, join(m.path, path))
  const { version } = req('file.read', { id, path })
  const target = '02 文书/定稿前.docx'
  const args = { id, items: [{ path, target, version }] }
  assert.equal(req('file.plan', args).canApply, true)
  copyFileSync(base, join(m.path, '02 文书/定稿前__SuitAgent_final_test.docx'))
  const result = req('file.relocate', args)
  assert.equal(result.items[0].moved, false)
  assert.match(result.items[0].problem, /历史|定稿/)
  copyFileSync(base, join(m.path, '新稿__SuitAgent_v_test.docx'))
  assert.equal(req('file.plan', { id, items: [{ path, target: '另稿.docx', version }] }).canApply, false)
  assert.equal(existsSync(join(m.path, path)), true)
})
