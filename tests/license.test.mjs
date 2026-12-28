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
  assert.match(terms, /^SuitAgent 个人使用与律师执业许可证 1\.0/)
  assert.match(terms, /LicenseRef-SuitAgent-Individual-Practice-1\.0/)
  assert.equal(json('package.json').license, 'SEE LICENSE IN LICENSE')
  assert.equal(json('package-lock.json').packages[''].license, json('package.json').license)
  assert.equal(
    resolve(root, 'src-tauri', json('src-tauri/tauri.conf.json').bundle.licenseFile),
    resolve(root, 'LICENSE'),
  )
  const workspace = read('Cargo.toml')
  assert.match(workspace, /^license-file = "LICENSE"$/m)
  const members = JSON.parse(workspace.match(/^members = (\[.*\])$/m)[1])
  for (const folder of members) {
    assert.match(read(folder + '/Cargo.toml'), /^license-file\.workspace = true$/m, folder)
  }
})

test('律师可承办收费案件和交付成果，律所内部使用许可不授予商业集成权', () => {
  const terms = read('LICENSE').replace(/\s/g, '')
  assert.match(terms, /律师本人使用SuitAgent办理收费案件免费/)
  assert.match(terms, /统一接受委托、签约、收费、开票和归档，均不影响这项免费许可/)
  assert.match(terms, /可以就相应法律服务收费/)
  assert.match(terms, /多名律师各自独立安装/)
  assert.match(terms, /律所配发或统一维护的电脑.*交换具体文书和案卷材料，不构成机构部署/)
  assert.match(terms, /多租户使用，须事先另获书面许可/)
  assert.match(terms, /个人许可和机构内部使用许可均不授予以下权利。科技公司/)
  assert.match(terms, /集成到商业产品、法律科技平台/)
  assert.match(terms, /不追溯变更、限制或撤销已依法取得的其他许可/)
})

test('三语区分律师办案、机构授权和禁止商业产品集成，保留第三方条款入口', () => {
  const about = read('src/features/settings/About.tsx')
  const catalog = json('src/i18n/catalog/preferences.json')
  const key = Object.keys(catalog).find((text) => text.includes('律师个人可免费用于收费办案'))
  assert.ok(key && about.includes(key))
  assert.match(key, /多租户使用须另获书面许可。禁止集成到商业产品/)
  assert.match(catalog[key][0], /free of charge for paid legal work.*multi-tenancy requires.*prohibited/)
  assert.match(catalog[key][1], /有償案件にも無料.*マルチテナント.*書面.*商用製品.*禁止/)
  const readme = read('README.md')
  assert.match(readme, /律师个人收费办案可免费使用/)
  const examples = readme.split('## 授权与版本')[1]
  assert.match(examples, /律所配发的电脑.*办理收费案件.*个人免费/)
  assert.match(examples, /多租户.*须事先另获机构书面许可/)
  assert.match(examples, /嵌入商业产品.*禁止，机构内部使用许可也不包含这些权利/)
  assert.doesNotMatch(examples, /以下情形需事先取得单独书面授权/)
  assert.match(read('THIRD_PARTY_NOTICES.md'), /个人使用与律师执业许可证/)
  for (const [file, mark] of [
    ['licenses/Lucide-Feather.txt', 'Cole Bemis'],
    ['licenses/NotoSansSC-OFL.txt', 'SIL OPEN FONT LICENSE'],
  ]) {
    assert.ok(about.includes(file) && read(file).includes(mark))
  }
})
