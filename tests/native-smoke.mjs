// Start only the test build with an empty scratch profile and virtual cases.
import { spawnSync } from 'node:child_process'
import { join, resolve, sep } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { realpathSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { Script } from 'node:vm'

// Check the injected script before opening WebKit. A syntax error can't report itself to the host.
new Script(readFileSync(new URL('./native.js', import.meta.url), 'utf8'), { filename: 'tests/native.js' })
const home = realpathSync(mkdtempSync(join(tmpdir(), 'suitagent-wk-test-')))
writeFileSync(join(home, '.fixture-only'), 'SuitAgent/test\n')
writeFileSync(join(home, '新交办材料.txt'), '仅供测试，虚构交办。回单签收数量待核。')
const localIndex = join(home, 'SuitAgent-latest.json')
const authorLink = join(home, 'author-link.txt')
writeFileSync(
  localIndex,
  JSON.stringify({
    identifier: 'com.suitagent.casework',
    version: '77.42.1',
    platforms: [
      (process.platform === 'darwin'
        ? 'macos'
        : process.platform === 'win32'
          ? 'windows'
          : process.platform) +
        '-' +
        (process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : process.arch),
    ],
  }),
)
const suffix = process.platform === 'win32' ? '.exe' : ''
const env = { ...process.env, SUITAGENT_HOME: home }
delete env.SUITAGENT_GRANT
const desktop = process.env.SUITAGENT_TEST_DESKTOP || resolve('target/debug/suitagent-desktop' + suffix)
const cli = process.env.SUITAGENT_CLI || resolve('target/debug/suitagent' + suffix)
const r = spawnSync(desktop, ['--demo'], { env, timeout: 240000, encoding: 'utf8' })
try {
  if (r.error) throw r.error
  const report = JSON.parse(readFileSync(join(home, 'native-result.json'), 'utf8'))
  console.log(JSON.stringify(report, null, 2))
  assert.equal(report.ok, true)
  assert.equal(r.status, 0)
  assert.equal(readFileSync(authorLink, 'utf8'), 'https://github.com/cat-xierluo')
  console.log('关于页作者链接固定，隔离测试没有启动真实浏览器')
  const sidebar = spawnSync(cli, ['--demo', 'settings.sidebar.get'], { env, encoding: 'utf8' })
  assert.equal(sidebar.status, 0, sidebar.stderr)
  const prefs = JSON.parse(sidebar.stdout).result
  assert.deepEqual(prefs.hidden, ['calendar'])
  assert.equal(prefs.showRecent, false)
  const update = spawnSync(cli, ['--demo', 'settings.sidebar.update', '-'], {
    env,
    encoding: 'utf8',
    input: JSON.stringify({ revision: prefs.revision, hidden: ['calendar', 'files'] }),
  })
  assert.equal(update.status, 0, update.stderr)
  const personalPrefs = spawnSync(cli, ['settings.sidebar.get'], { env, encoding: 'utf8' })
  assert.equal(personalPrefs.status, 0, personalPrefs.stderr)
  assert.deepEqual(JSON.parse(personalPrefs.stdout).result.hidden, [])
  console.log('CLI 读取桌面侧栏并收起第二项，个人区仍保留全部入口')
  const config = spawnSync(cli, ['--demo', 'connection.list'], { env, encoding: 'utf8' })
  assert.equal(config.status, 0)
  assert.equal(JSON.parse(config.stdout).result.profiles[0].keyState, 'missing')
  assert.ok(!config.stdout.includes('fixture-session-only'))
  assert.ok(!readFileSync(join(home, 'demo', 'connections.sqlite')).includes('fixture-session-only'))
  console.log('CLI 可读取设置，无法继承桌面会话密钥，连接数据库无测试密钥')
  const read = spawnSync(cli, ['--demo', 'receipt.get', JSON.stringify({ requestId: report.requestId })], {
    env,
    encoding: 'utf8',
  })
  const record = JSON.parse(read.stdout).result.result.records.find(
    (rec) => rec.requestId === report.requestId,
  )
  assert.equal(record.note, '桌面测试回电 15 分钟')
  assert.equal(record.minutes, 15)
  console.log('CLI 已独立确认桌面写入的回电与 15 分钟工时')
  const assistant = spawnSync(
    cli,
    ['--demo', 'receipt.get', JSON.stringify({ requestId: 'agent-accept-' + report.assistant })],
    { env, encoding: 'utf8' },
  )
  assert.equal(assistant.status, 0, assistant.stderr)
  const adopted = JSON.parse(assistant.stdout).result.result.records[0]
  assert.equal(adopted.reference.page, 2)
  assert.match(adopted.note, /岗位助理结果/)
  console.log('CLI 已独立确认桌面采用的助理结果和回单页码')
  const saved = spawnSync(cli, ['--demo', 'file.read', JSON.stringify(report.doc)], { env, encoding: 'utf8' })
  assert.equal(saved.status, 0, saved.stderr)
  assert.ok(JSON.parse(saved.stdout).result.text.includes('请对照原件复核回款记录。'))
  console.log('CLI 已独立读回桌面保存的 DOCX')
  // The test app has exited with one unsaved but checkpointed draft.
  // Simulate a second writer while the app is offline, using only the fixture.
  const item = spawnSync(cli, ['--demo', 'matter.get', JSON.stringify({ id: report.doc.id })], {
    env,
    encoding: 'utf8',
  })
  const docPath = join(JSON.parse(item.stdout).result.path, report.doc.path)
  assert.ok(
    realpathSync(docPath)
      .toLowerCase()
      .startsWith(realpathSync(home).toLowerCase() + sep),
  )
  const pkg = unzipSync(readFileSync(docPath))
  const body = 'word/document.xml'
  const xml = strFromU8(pkg[body]).replace('</w:t>', '外部新增内容</w:t>')
  assert.match(xml, /外部新增内容/)
  pkg[body] = strToU8(xml)
  writeFileSync(docPath, zipSync(pkg))
  const askDemo = (op, params = {}) => {
    const v = spawnSync(cli, ['--demo', op, '-'], { env, encoding: 'utf8', input: JSON.stringify(params) })
    assert.equal(v.status, 0, v.stderr)
    return JSON.parse(v.stdout).result
  }
  const event = askDemo('calendar.list').find((x) => x.title === '初次咨询')
  const calendarFile = join(home, 'consult.ics')
  askDemo('calendar.exchange.export', {
    items: [{ id: event.id, revision: event.revision }],
    includeTitle: false,
    path: calendarFile,
  })
  const exported = readFileSync(calendarFile, 'utf8')
  assert.ok(
    exported.includes('SUMMARY:忙碌') &&
      !exported.includes(event.title) &&
      !exported.includes(event.id) &&
      !exported.includes(home),
  )
  const shifted = exported
    .replace('SEQUENCE:0', 'SEQUENCE:1')
    .replace(
      /(DTSTART|DTEND):(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/g,
      (_, prop, y, m, d, h, min, s) => {
        const date = new Date(Date.UTC(+y, +m - 1, +d + 1, +h, +min, +s))
        return prop + ':' + date.toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z'
      },
    )
  const inbox = join(home, 'consult-updated.ics')
  writeFileSync(inbox, shifted)
  assert.equal(askDemo('calendar.exchange.import', { path: inbox }).added, 1)
  assert.equal(askDemo('calendar.exchange.import', { path: inbox }).duplicate, 1)
  const moved = askDemo('calendar.exchange.list')[0].proposed.start
  assert.notEqual(moved, event.start)
  console.log('CLI 仅导出忙碌时间，回传改期重放仍只有一项待核')
  writeFileSync(localIndex, '{')
  writeFileSync(authorLink, '')
  const again = spawnSync(desktop, ['--demo'], { env, timeout: 240000, encoding: 'utf8' })
  if (again.error) throw again.error
  const second = JSON.parse(readFileSync(join(home, 'native-result.json'), 'utf8'))
  console.log(JSON.stringify(second, null, 2))
  assert.equal(second.ok, true)
  assert.ok(second.checks.some((v) => v.includes('保存完毕清理该份恢复草稿')))
  assert.equal(again.status, 0)
  assert.equal(readFileSync(authorLink, 'utf8'), 'https://github.com/cat-xierluo')
  assert.equal(askDemo('calendar.list').find((x) => x.id === event.id).start, moved)
  assert.equal(askDemo('calendar.exchange.list').length, 0)
  const corrected = second.corrected
  const revision = askDemo('file.read', { id: corrected.id, path: corrected.path })
  assert.equal(revision.version, corrected.version)
  assert.ok(revision.text.includes(corrected.quote))
  assert.ok(askDemo('matter.get', { id: corrected.id }).records.some((r) => r.id === corrected.recordId))
  console.log('CLI 读回个人改期和 Word 实际改稿，核对原案工作记录')
  const intake = spawnSync(cli, ['--demo', 'filing.list', JSON.stringify({ id: report.doc.id })], {
    env,
    encoding: 'utf8',
  })
  assert.equal(intake.status, 0, intake.stderr)
  const recordsForFirm = JSON.parse(intake.stdout).result
  assert.equal(recordsForFirm.length, 1)
  assert.equal(recordsForFirm[0].status, 'received')
  assert.ok(recordsForFirm[0].recordId && recordsForFirm[0].receipt.number.startsWith('DEMO-'))
  const binding = spawnSync(cli, ['--demo', 'connector.get'], { env, encoding: 'utf8' })
  assert.equal(binding.status, 0, binding.stderr)
  const configuration = JSON.parse(binding.stdout).result
  assert.equal(configuration.profile, 'partner')
  assert.equal(recordsForFirm[0].receipt.service, configuration.profiles.find((p) => p.id === 'demo').service)
  console.log('CLI 查到原单模拟回执、工作记录和收案摘要，切换到 B 仍可核对 A 的回执')
  const personal = spawnSync(cli, ['matter.list'], { env, encoding: 'utf8' })
  assert.equal(personal.status, 0, personal.stderr)
  const records = JSON.parse(personal.stdout).result
  assert.equal(records.length, 1)
  assert.equal(records[0].accepted, true)
  const onDisk = join(records[0].path, '案卷台账.json')
  assert.ok(realpathSync(onDisk).startsWith(realpathSync(home) + sep))
  assert.ok(readFileSync(onDisk, 'utf8').includes('虚构异议事项'))
  assert.equal(
    readFileSync(join(records[0].path, '00 收件', '新交办材料.txt'), 'utf8'),
    readFileSync(join(home, '新交办材料.txt'), 'utf8'),
  )
  const projects = spawnSync(cli, ['project.list'], { env, encoding: 'utf8' })
  assert.equal(projects.status, 0, projects.stderr)
  const sheet = JSON.parse(projects.stdout).result[0]
  assert.equal(sheet.closedCount, 1)
  const get = spawnSync(cli, ['project.get', JSON.stringify({ id: sheet.id })], { env, encoding: 'utf8' })
  assert.equal(get.status, 0, get.stderr)
  const { rows: lines, fields } = JSON.parse(get.stdout).result
  assert.deepEqual(
    lines.map((row) => row.values[fields[0].id]),
    ['0', '42', '42'],
  )
  console.log('个人工作区、原卷台账、收件与专项办结均与 CLI 读取一致')

  rmSync(home, { recursive: true, force: true })
} catch (e) {
  console.error(r.stderr.slice(-1000), home)
  throw e
}
