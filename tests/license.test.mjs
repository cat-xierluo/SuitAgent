import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (file) => readFileSync(resolve(root, file), 'utf8')
const json = (file) => JSON.parse(read(file))

test('桌面、npm 与各 Rust 包均指向同一份项目许可', () => {
  const terms = read('LICENSE')
  const notices = 'docs/THIRD_PARTY_NOTICES.md'
  const sections = terms.split(/\n\[(?:简体中文|English)\]\r?\n/).slice(1)
  assert.equal(sections.length, 2)
  for (const section of sections) assert.ok(section.includes(notices))
  assert.ok(read(notices).includes('Lucide'))
  assert.deepEqual(terms.split(/\r?\n/).slice(0, 4), [
    'Personal Use License',
    '个人使用许可证',
    'Version 1.1 / 版本 1.1',
    'LicenseRef-SuitAgent-Personal-1.1',
  ])
  assert.equal(json('package.json').license, 'SEE LICENSE IN LICENSE')
  assert.equal(json('package-lock.json').packages[''].license, json('package.json').license)
  assert.equal(
    resolve(root, 'desktop/src-tauri', json('desktop/src-tauri/tauri.conf.json').bundle.licenseFile),
    resolve(root, 'LICENSE'),
  )
  const workspace = read('Cargo.toml')
  assert.match(workspace, /^license-file = "LICENSE"$/m)
  const members = JSON.parse(workspace.match(/^members = (\[.*\])$/m)[1])
  for (const folder of members) {
    assert.match(read(folder + '/Cargo.toml'), /^license-file\.workspace = true$/m, folder)
  }
})

test('中英文全文各有六节，条款编号、顺序和许可场景对应', () => {
  const [header, zh, en, ...extra] = read('LICENSE')
    .replace(/\r\n?/g, '\n')
    .split(/\n\n\[(?:简体中文|English)\]\n\n/)
  assert.equal(extra.length, 0)
  assert.ok(header.includes('SuitAgent 0.8.1 P2') && zh && en)
  const clauses = (s) => [...s.matchAll(/^(\d+\.\d*) /gm)].map((m) => m[1])
  const ids = [2, 5, 2, 5, 4, 3].flatMap((count, i) =>
    Array.from({ length: count + 1 }, (_, n) => i + 1 + '.' + (n || '')),
  )
  assert.deepEqual(clauses(zh), ids)
  assert.deepEqual(clauses(en), ids)
  const chinese = zh.replace(/\s/g, '')
  const english = en.replace(/\s+/g, ' ')
  for (const [cn, translation] of [
    ['SuitAgent自有部分', "SuitAgent's own protected materials"],
    ['不追溯变更、限制或撤销', 'does not retroactively change, limit or revoke'],
    ['可以就法律服务收费', 'may charge for their legal services'],
    ['配发或维护的电脑', 'firm-issued or firm-maintained computers'],
    ['机构及团队使用须事先取得书面许可', 'Prior written permission for organizational and team use'],
    ['多租户部署', 'multi-tenant deployment'],
    ['事先取得许可人明确覆盖相应行为的商业书面许可', 'must obtain a written commercial license'],
    ['产品集成', 'Product integration'],
    ['换皮销售和分发', 'Rebranding and distribution'],
    ['商业SaaS和对外软件服务', 'Commercial SaaS and software services for others'],
    [
      '无须仅因办理收费案件另取商业许可',
      'does not need a separate commercial license merely because it handles paid matters',
    ],
    ['一份书面授权可明确覆盖两类用途', 'one written agreement may expressly cover both categories'],
    ['以中文为准', 'the Chinese text prevails'],
  ]) {
    assert.ok(chinese.includes(cn), cn)
    assert.ok(english.includes(translation), translation)
  }
})

test('许可名称、双语说明和徽章均指向同一修订', () => {
  const readme = read('README.md')
  assert.ok(readme.includes('[![Personal Use License](docs/licenses/personal-use.svg)](LICENSE)'))
  const badge = read('docs/licenses/personal-use.svg')
  assert.match(badge, /Personal Use License · v1\.1/)
  assert.doesNotMatch(badge, /<script|<image|href=|onload=/i)
  for (const file of ['README.md', 'docs/CHANGELOG.md', 'docs/THIRD_PARTY_NOTICES.md']) {
    const text = read(file)
    assert.match(text, /Personal Use License/)
    assert.match(text, /个人使用许可证/)
    assert.match(text, /1\.1/)
    assert.ok(text.includes(file === 'README.md' ? '](LICENSE)' : '](../LICENSE)'))
  }
  assert.match(readme, /多租户须事先取得机构书面许可/)
  assert.match(readme, /公司集成、换皮销售、商业 SaaS 须事先取得商业书面许可/)
  assert.match(readme, /Personal noncommercial use and paid legal work by individual lawyers are free/)
  assert.match(readme, /white-label sales and commercial SaaS require prior written commercial permission/)
})

test('关于页保留中英全文、三语许可说明和第三方原文', () => {
  const about = read('desktop/src/features/settings/About.tsx')
  const catalog = json('desktop/src/i18n/catalog/preferences.json')
  assert.deepEqual(catalog['个人使用许可证'], ['Personal Use License', '個人利用ライセンス'])
  assert.ok(about.includes("t('个人使用许可证')") && about.includes('LICENSE?raw'))
  const key = Object.keys(catalog).find((text) => text.includes('律师个人可免费用于收费办案'))
  assert.ok(key && about.includes(key))
  assert.match(key, /事先取得机构书面许可.*事先取得商业书面许可/)
  assert.match(catalog[key][0], /paid legal work.*prior written organizational.*prior written commercial/)
  assert.match(catalog[key][1], /有償案件にも無料.*事前に組織利用の書面許諾.*事前に商用利用の書面許諾/)
  for (const [file, mark] of [
    ['docs/licenses/Lucide-Feather.txt', 'Cole Bemis'],
    ['docs/licenses/NotoSansSC-OFL.txt', 'SIL OPEN FONT LICENSE'],
  ]) {
    assert.ok(about.includes(file) && read(file).includes(mark))
  }
})
