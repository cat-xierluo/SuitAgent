import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { locale, resolveLocale, setLanguage, t } from '../desktop/src/i18n/index.ts'
import { messages } from '../desktop/src/i18n/catalog.ts'

const root = fileURLToPath(new URL('../desktop/src/', import.meta.url))
const catalogRoot = join(root, 'i18n', 'catalog')
const placeholders = (text) => (text.match(/\{[a-zA-Z][a-zA-Z0-9_]*\}/g) || []).sort()

test('只读意图与交办目标跨语言分流，不能把进度询问落入交办', async () => {
  const { readIntent, defaultJob, isLookup } = await import('../desktop/src/features/agent-home/intent.ts')
  for (const q of [
    'What is the status of this case?',
    'Check case progress',
    'What are the next steps?',
    '案件の進捗を確認',
    'この案件の進行状況はどうですか？',
    '青禾の期限はいつですか？',
  ])
    assert.equal(readIntent(q), 'case', q)
  for (const q of ['今天青禾到哪一步了？', '查看案件进度', '之前交办的研究进度如何'])
    assert.equal(isLookup(q), true, q)
  for (const [q, expected] of [
    ['Calendar', 'calendar'],
    ['今日の予定', 'calendar'],
    ['Today', 'today'],
    ['今日の業務', 'today'],
    ['Projects', 'projects'],
    ['案件一覧', 'cases'],
    ['My assistant tasks', 'tasks'],
    ['アシスタントのタスク', 'tasks'],
    ['What do you think?', 'clarify'],
    ['どうですか？', 'clarify'],
  ])
    assert.equal(readIntent(q), expected, q)
  for (const [q, role] of [
    ['Draft a case status report', 'writer'],
    ['この資料を分析してください。', 'research'],
    ['Prepare a draft', 'writer'],
    ['文書の構成案を作成してください。', 'writer'],
    ['Research the evidence', 'research'],
  ]) {
    assert.equal(readIntent(q), undefined, q)
    assert.equal(defaultJob(q), role, q)
  }
})
test('本人别名在总表筛选中一致，负责人原值不改', async () => {
  const { isSelfOwner } = await import('../desktop/src/assignee.ts')
  const { branchMatches } = await import('../desktop/src/features/portfolio/matching.ts')
  for (const name of ['我', ' 本人 ', 'Me', 'ME', 'myself', '私', '自分', 'Mei', 'Team', '私の同僚', '']) {
    const b = { owner: name }
    const expected = !['Mei', 'Team', '私の同僚', ''].includes(name)
    assert.equal(isSelfOwner(name), expected)
    assert.equal(
      branchMatches({}, b, { query: '', owner: '', issue: '', filter: 'mine' }, () => false),
      expected,
    )
    assert.equal(b.owner, name)
  }
})
test('清册格式错误保留参数，可切语言重新显示，原始表头与业务字段不变', async () => {
  const { SheetError, parseSheet } = await import('../desktop/src/features/projects/sheet-parser.ts')
  const raw = '编号,标题\nA-01,查看案件进度'
  try {
    setLanguage('en-US')
    const payload = parseSheet(raw, ',')
    assert.deepEqual(payload.headers, ['编号', '标题'])
    assert.deepEqual(payload.rows, [['A-01', '查看案件进度']])
    let error
    try {
      parseSheet('编号,标题\n1,2,3', ',')
    } catch (e) {
      error = e
    }
    assert.ok(error instanceof SheetError)
    const { key, values } = error.issue
    assert.equal(values.line, 2)
    assert.equal(values.columns, 3)
    assert.equal(values.headers, 2)
    assert.equal(error.message, t(key, values))
    setLanguage('ja-JP')
    assert.notEqual(t(key, values), error.message)
    assert.deepEqual(parseSheet(raw, ','), payload)
    setLanguage('zh-CN')
    assert.match(t(key, values), /第 2 行有 3 列/)
  } finally {
    setLanguage('zh-CN')
  }
})

test('每条界面文案有唯一归属，英日译文保持插值，CLI 说明不缺项', () => {
  const seen = new Map()
  for (const file of readdirSync(catalogRoot).filter((x) => x.endsWith('.json'))) {
    const raw = readFileSync(join(catalogRoot, file), 'utf8')
    const data = JSON.parse(raw)
    const parsed = ts.parseJsonText(file, raw)
    assert.equal(
      parsed.statements[0].expression.properties.length,
      Object.keys(data).length,
      'duplicate in ' + file,
    )
    for (const [source, translations] of Object.entries(data)) {
      assert.ok(!seen.has(source), source + ' in ' + file + ' / ' + seen.get(source))
      seen.set(source, file)
      assert.equal(translations.length, 2, source)
      assert.deepEqual(messages[source], translations, source)
      for (const value of translations) {
        assert.ok(typeof value === 'string' && value.trim() && !value.includes('�'), source)
        assert.deepEqual(placeholders(value), placeholders(source), source)
      }
    }
  }
  assert.equal(Object.keys(messages).length, seen.size)
  const commands = JSON.parse(readFileSync(new URL('../sdk/commands.v1.json', import.meta.url), 'utf8'))
  for (const command of Object.values(commands)) {
    for (const key of ['summary', 'result', 'notes'])
      if (command[key]) assert.ok(seen.has(command[key]), command[key])
  }
})

test('编译期可见的翻译调用和参数均有定义，界面元素不遗留中文常量', () => {
  const missing = new Set()
  const errors = []
  for (const file of readdirSync(root, { recursive: true }).filter((name) => /\.tsx?$/.test(name))) {
    const source = ts.createSourceFile(
      file,
      readFileSync(join(root, file), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    )
    const names = new Set()
    for (const stmt of source.statements) {
      if (!ts.isImportDeclaration(stmt) || !/\/i18n(?:\/index\.ts)?$/.test(stmt.moduleSpecifier.text))
        continue
      for (const binding of stmt.importClause?.namedBindings?.elements || []) {
        if ((binding.propertyName ?? binding.name).text === 't') names.add(binding.name.text)
      }
    }
    if (!names.size) continue
    const mark = (node) => file + ':' + (source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)
    function visit(node) {
      if (
        ts.isJsxText(node) &&
        /[一-鿿]/.test(node.text) &&
        !(
          ts.isJsxElement(node.parent) &&
          node.parent.openingElement.tagName.getText(source) === 'option' &&
          node.parent.openingElement.attributes.properties.some(
            (p) => ts.isJsxAttribute(p) && p.name.text === 'lang',
          ) &&
          ['简体中文', '日本語'].includes(node.text.trim())
        )
      )
        errors.push(mark(node) + ' JSX ' + node.text.trim().slice(0, 22))
      if (
        ts.isJsxAttribute(node) &&
        ['title', 'aria-label', 'placeholder', 'alt'].includes(node.name.text) &&
        node.initializer &&
        ts.isStringLiteral(node.initializer) &&
        /[一-鿿]/.test(node.initializer.text)
      )
        errors.push(mark(node) + ' attr ' + node.initializer.text)
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.has(node.expression.text)) {
        const [src, args] = node.arguments
        if (src && ts.isStringLiteralLike(src) && src.text) {
          if (!Object.hasOwn(messages, src.text)) missing.add(mark(node) + ' ' + src.text)
          const slots = new Set(placeholders(src.text).map((x) => x.slice(1, -1)))
          if (!args && slots.size) errors.push(mark(node) + ' missing parameters ' + src.text)
          if (
            args &&
            ts.isObjectLiteralExpression(args) &&
            !args.properties.some((prop) => ts.isSpreadAssignment(prop))
          ) {
            const provided = args.properties.map((prop) => prop.name?.text)
            for (const slot of slots)
              if (!provided.includes(slot)) errors.push(mark(node) + ' ' + slot + ' ' + src.text)
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  assert.deepEqual([...missing, ...errors], [])
})

test('本机语言立即生效。系统偏好、中文回退、跨语言插值和失去存储权限可预测', () => {
  const saved = globalThis.window
  try {
    const entries = new Map()
    globalThis.window = { localStorage: { setItem: (key, value) => entries.set(key, value) } }
    assert.equal(resolveLocale('system', ['fr-CA', 'ja-JP', 'en-GB']), 'ja-JP')
    assert.equal(resolveLocale('system', ['en-GB']), 'en-US')
    assert.equal(resolveLocale('system', ['zh-Hant']), 'zh-CN')
    assert.equal(resolveLocale('system', []), 'zh-CN')
    assert.equal(resolveLocale('ja-JP', ['en-GB']), 'ja-JP')
    assert.equal(setLanguage('en-US'), true)
    assert.equal(t('案件总表'), 'Cases')
    assert.equal(t('未发送'), 'Not sent')
    assert.equal(t('未收入词库 · {n}', { n: 0 }), '未收入词库 · 0')
    const original = '青禾 $& $1 {name} 案件总表'
    assert.equal(t('打开{name}', { name: original }), 'Open ' + original)
    assert.equal(t('toString'), 'toString')
    assert.equal(t('__proto__'), '__proto__')
    assert.equal(setLanguage('fr'), false)
    assert.equal(locale(), 'en-US')
    assert.equal(setLanguage('ja-JP'), true)
    assert.equal(t('案件总表'), '案件一覧')
    assert.equal(t('未发送'), '未送信')
    assert.deepEqual([...entries], [['suitagent.language.v1', 'ja-JP']])
    globalThis.window.localStorage.setItem = () => {
      throw new Error('storage disabled')
    }
    assert.equal(setLanguage('zh-CN'), false)
    assert.equal(t('案件总表'), '案件总表')
    assert.equal(t('打开{name}', { name: original }), '打开' + original)
  } finally {
    if (saved === undefined) delete globalThis.window
    else globalThis.window = saved
  }
})
