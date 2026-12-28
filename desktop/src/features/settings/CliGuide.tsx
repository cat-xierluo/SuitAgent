import { locale, t } from '../../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronRight, Clipboard, Search, Terminal } from '../../icons'
import catalog from '../../../../sdk/commands.v1.json'
import './cli-guide.css'

type Props = {
  demo: boolean
  version: string
  platform: 'macos' | 'windows' | 'other'
  executable?: string
  home?: string
}
type Command = {
  summary: string
  required: string[]
  optional: string[]
  effect: string
  result: string
  notes?: string
}
const commands: [string, Command][] = Object.entries(catalog)
const labels: Record<string, string> = {
  agent: '岗位助理',
  app: '工作台',
  attention: '个人关注',
  branch: '案件程序',
  calendar: '个人日程',
  capabilities: '身份权限',
  channel: '消息与 Claw',
  client: '客户',
  connection: '服务接入',
  connector: '模拟律所连接器',
  handoff: '模拟收案交接',
  doc: '文书',
  draft: '恢复草稿',
  file: '案卷文件',
  filing: '模拟律所收案',
  grant: '受托授权',
  library: '材料管理',
  matter: '案卷',
  project: '专项清册',
  receipt: '回执',
  review: '复核草稿',
  reminders: '提醒',
  settings: '设置',
  work: '工作记录',
}
const effects: Record<string, string> = { read: '读取', write: '写入', request: '请求服务', export: '导出' }
const quotePosix = (value: string) => `'${value.replace(/'/g, "'\\''")}'`
const quotePowerShell = (value: string) => `'${value.replace(/['\u2018-\u201b]/g, '$&$&')}'`

function CopyCommand({ value, label }: { value: string; label: string }) {
  return <CopyCommandInner key={value} value={value} label={label} />
}

function CopyCommandInner({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState('')
  const code = useRef<HTMLElement>(null)
  useEffect(() => {
    if (status !== '已复制') return
    const timer = window.setTimeout(() => setStatus(''), 2200)
    return () => window.clearTimeout(timer)
  }, [status])
  async function copy() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable')
      await navigator.clipboard.writeText(value)
      setStatus('已复制')
    } catch {
      const selection = window.getSelection()
      if (selection && code.current?.isConnected) {
        const range = document.createRange()
        range.selectNodeContents(code.current)
        selection.removeAllRanges()
        selection.addRange(range)
      }
      setStatus('无法自动复制，请手动复制命令')
    }
  }
  return (
    <div className="cli-guide-code">
      <code ref={code} tabIndex={0} aria-label={label}>
        {value}
      </code>
      <button type="button" onClick={copy} aria-label={t('复制{label}', { label })}>
        {status === '已复制' ? <Check size={15} /> : <Clipboard size={15} />}
        <span>{status === '已复制' ? t('已复制') : t('复制')}</span>
      </button>
      <span className={status === '已复制' ? 'cli-guide-sr' : 'cli-guide-copy-status'} role="status">
        {status ? t(status) : status}
      </span>
    </div>
  )
}

export default function CliGuide({ demo, version, platform, executable, home }: Props) {
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('all')
  const [selected, setSelected] = useState(commands[0]?.[0] ?? '')
  const groups = useMemo(() => Array.from(new Set(commands.map(([name]) => name.split('.')[0]))), [])
  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    return commands.filter(([name, command]) => {
      const section = name.split('.')[0]
      return (
        (group === 'all' || group === section) &&
        [
          name,
          labels[section] ?? section,
          command.summary,
          t(labels[section] ?? section),
          t(command.summary),
          t(command.result),
          t(command.notes ?? ''),
          ...command.required,
          ...command.optional,
          command.result,
          command.notes ?? '',
        ]
          .join(' ')
          .toLocaleLowerCase()
          .includes(term)
      )
    })
  }, [query, group, locale()])
  const activeName = filtered.some(([name]) => name === selected) ? selected : filtered[0]?.[0]
  const active = filtered.find(([name]) => name === activeName)?.[1]
  const binary = executable
    ? platform === 'windows'
      ? `& ${quotePowerShell(executable)}`
      : quotePosix(executable)
    : 'suitagent'
  const demoCommand = (directory: string, args: string) => {
    const query = `${binary} --protocol 1 --demo ${args}`
    if (platform !== 'windows') return `SUITAGENT_HOME=${quotePosix(directory)} ${query}`
    return `& {
  $previous = $env:SUITAGENT_HOME
  try {
    $env:SUITAGENT_HOME = ${quotePowerShell(directory)}
    ${query}
  } finally { $env:SUITAGENT_HOME = $previous }
}`
  }
  const helpCommand = (args: string) => `${binary} ${args}`

  return (
    <div className="cli-guide" data-testid="cli-guide">
      <div className="cli-guide-intro">
        <div className="cli-guide-intro-icon">
          <Terminal size={20} aria-hidden="true" />
        </div>
        <div>
          <div className="cli-guide-eyebrow">
            SUITAGENT CLI <span>v{version}</span>
          </div>
          <p>{t('在终端中查询能力，用脚本接续工作。')}</p>
          <p className="cli-guide-muted">
            {t(
              demo
                ? '当前桌面位于演示区。以下查询示例使用演示区。'
                : '当前桌面位于个人区。以下查询示例使用演示区。',
            )}
          </p>
        </div>
        <button
          className="cli-guide-jump"
          type="button"
          onClick={() => {
            const input = search.current
            if (!input) return
            input.closest('.cli-guide-reference')?.scrollIntoView({ block: 'start' })
            input.focus({ preventScroll: true })
            input.select()
          }}
        >
          <Search size={15} aria-hidden="true" />
          {t('查找命令')}
        </button>
      </div>

      <section className="cli-guide-start" aria-labelledby="cli-guide-start-title">
        <div className="cli-guide-heading">
          <div>
            <span className="cli-guide-kicker">{t('准备工作')}</span>
            <h2 id="cli-guide-start-title">{t('开始使用')}</h2>
          </div>
          <span className="cli-guide-badge">{t('协议 v1')}</span>
        </div>
        <div className="cli-guide-steps">
          <div>
            <span>01</span>
            <p>
              <strong>{t('打开终端')}</strong>
              {t(
                platform === 'windows'
                  ? '在系统终端的 PowerShell 运行包内 CLI。'
                  : '在系统终端运行包内 CLI。',
              )}{' '}
              {executable
                ? t('下方命令已使用程序路径。')
                : t('请先找到应用包内的 CLI，或将其所在目录加入 PATH。')}
            </p>
          </div>
          <div>
            <span>02</span>
            <p>
              <strong>{t('确认身份')}</strong>
              {t('先用')} <code>capabilities</code> {t('查询当前权限。执行时会再次核对身份和目标。')}
            </p>
          </div>
          <div>
            <span>03</span>
            <p>
              <strong>{t('区分数据')}</strong>
              <code>--demo</code>{' '}
              {t('使用演示区。去掉它会使用个人工作区。演示区的服务请求仍可能真实发送并产生费用。')}
            </p>
          </div>
        </div>
        {!home && (
          <p className="cli-guide-notice">
            {t('暂时无法确认桌面数据目录。已隐藏演示命令，仍可查看离线帮助。')}
          </p>
        )}
        <div className="cli-guide-examples">
          <div>
            <span>{t('离线查看帮助')}</span>
            <CopyCommand label={t('离线帮助')} value={helpCommand('--help')} />
          </div>
          {home && (
            <>
              <div>
                <span>{t('确认演示区权限')}</span>
                <CopyCommand label={t('演示区权限查询')} value={demoCommand(home, 'capabilities')} />
              </div>
              <div>
                <span>{t('查看演示案卷')}</span>
                <CopyCommand label={t('演示案卷查询')} value={demoCommand(home, 'matter list')} />
              </div>
            </>
          )}
        </div>
        {executable && (
          <p className="cli-guide-muted cli-guide-portable">
            {t('已将 CLI 所在目录加入 PATH 后，可用短命令')} <code>suitagent --help</code>
            {t('。')}
          </p>
        )}
      </section>

      <section className="cli-guide-reference" aria-labelledby="cli-guide-reference-title">
        <div className="cli-guide-heading">
          <div>
            <span className="cli-guide-kicker">{t('命令目录')}</span>
            <h2 id="cli-guide-reference-title">{t('命令参考')}</h2>
            <p>{t('查找用途、命令名或参数字段')}</p>
          </div>
          <span className="cli-guide-count">{t('{n} 项命令', { n: commands.length })}</span>
        </div>
        <label className="cli-guide-search">
          <Search size={18} aria-hidden="true" />
          <span className="cli-guide-sr">{t('搜索命令')}</span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            ref={search}
            placeholder={t('搜索命令或字段')}
            data-testid="cli-guide-search"
          />
        </label>
        <div className="cli-guide-groups" aria-label={t('命令分组')}>
          <button type="button" aria-pressed={group === 'all'} onClick={() => setGroup('all')}>
            {t('全部')}
          </button>
          {groups.map((key) => (
            <button type="button" key={key} aria-pressed={group === key} onClick={() => setGroup(key)}>
              {t(labels[key] ?? key)}
            </button>
          ))}
        </div>
        <div className="cli-guide-browser">
          <div className="cli-guide-list" aria-label={t('命令列表')} data-testid="cli-guide-command-list">
            <div className="cli-guide-list-count">{t('{n} 项结果', { n: filtered.length })}</div>
            {filtered.map(([name, command]) => (
              <button
                type="button"
                key={name}
                className={name === activeName ? 'is-active' : ''}
                aria-pressed={name === activeName}
                onClick={() => setSelected(name)}
                data-command={name}
              >
                <span>
                  <strong>{t(command.summary)}</strong>
                  <small>{name}</small>
                </span>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            ))}
            {!filtered.length && <p className="cli-guide-empty">{t('没有找到命令，试试其他关键词。')}</p>}
          </div>
          <div className="cli-guide-detail" data-testid="cli-guide-detail">
            {active && activeName ? (
              <>
                <div className="cli-guide-detail-top">
                  <span className="cli-guide-effect">{t(effects[active.effect] ?? active.effect)}</span>
                  <span>{t(labels[activeName.split('.')[0]] ?? activeName.split('.')[0])}</span>
                </div>
                <h3>{t(active.summary)}</h3>
                <div className="cli-guide-command-name">{activeName}</div>
                <div className="cli-guide-detail-block">
                  <h4>{t('输入字段')}</h4>
                  <div className="cli-guide-fields">
                    <span>{t('必填')}</span>
                    <div>
                      {active.required.length ? (
                        active.required.map((field) => <code key={field}>{field}</code>)
                      ) : (
                        <em>{t('无')}</em>
                      )}
                    </div>
                  </div>
                  <div className="cli-guide-fields">
                    <span>{t('可选')}</span>
                    <div>
                      {active.optional.length ? (
                        active.optional.map((field) => <code key={field}>{field}</code>)
                      ) : (
                        <em>{t('无')}</em>
                      )}
                    </div>
                  </div>
                </div>
                <div className="cli-guide-detail-block">
                  <h4>{t('返回结果')}</h4>
                  <p>{t(active.result)}</p>
                </div>
                {active.notes && (
                  <div className="cli-guide-detail-block">
                    <h4>{t('使用说明')}</h4>
                    <p>{t(active.notes)}</p>
                  </div>
                )}
                <div className="cli-guide-detail-block">
                  <h4>{t('离线查看参数')}</h4>
                  <CopyCommand
                    label={t('{name} 参数说明', { name: activeName })}
                    value={helpCommand(`schema ${activeName}`)}
                  />
                </div>
              </>
            ) : (
              <p className="cli-guide-empty">{t('选择命令后查看说明。')}</p>
            )}
          </div>
        </div>
      </section>
      <section className="cli-guide-footer" aria-label={t('使用提示')}>
        <div>
          <h3>{t('受托调用')}</h3>
          <p>
            {t('受托进程使用')} <code>--delegated</code>
            {t('，凭据缺失时会失败。不要将凭据放入命令行或提示词。')}
          </p>
        </div>
        <div>
          <h3>{t('脚本与 SDK')}</h3>
          <p>
            {t('脚本固定')} <code>--protocol 1</code> {t('和操作名，例如')} <code>matter.get</code>
            {t('。用')} <code>-</code> {t('或')} <code>--stdin</code>{' '}
            {t('传入 JSON 对象。包内附 Python 和 Node 客户端。')}
          </p>
        </div>
        <div>
          <h3>{t('结果不明时')}</h3>
          <p>{t('先核对任务、服务记录或请求回执，再决定是否重试。不要自动重复发送。')}</p>
        </div>
      </section>
    </div>
  )
}
