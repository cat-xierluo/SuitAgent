import { invoke } from '@tauri-apps/api/core'
import { useState } from 'react'
import { ArrowUpRight, RefreshCw } from '../../icons'
import { locale, t } from '../../i18n'
import license from '../../../../LICENSE?raw'
import iconsLicense from '../../../../docs/licenses/Lucide-Feather.txt?raw'
import fontLicense from '../../../../docs/licenses/NotoSansSC-OFL.txt?raw'
import './about.css'

// Both offline texts come from the same file as the source and installer.
const [licenseHeader, chineseTerms, englishTerms] = license
  .replace(/\r\n?/g, '\n')
  .split(/\n\n\[(?:简体中文|English)\]\n\n/)
const chinese = ['中文全文', chineseTerms ? licenseHeader + '\n\n' + chineseTerms : license, 'zh-CN']
const english = ['Full text in English', englishTerms ? licenseHeader + '\n\n' + englishTerms : license, 'en']

type Update =
  | { state: 'idle' | 'checking' | 'missing' | 'unsupported' | 'invalid' | 'unavailable' }
  | { state: 'current' | 'available' | 'ahead'; version: string }

function resultText(result: Update): string {
  switch (result.state) {
    case 'idle':
    case 'checking':
      return ''
    case 'current':
      return t('本机发布清单与当前版本 v{version} 一致。', { version: result.version })
    case 'available':
      return t('本机清单列有新版 v{version}。请核对对应的试用包后手动更新。', { version: result.version })
    case 'ahead':
      return t('本机清单中的 v{version} 比当前版本旧。', { version: result.version })
    case 'missing':
      return t('没有找到 SuitAgent-latest.json。请保留试用包的目录结构，或将清单放在独立应用旁再检查。')
    case 'unsupported':
      return t('本机发布清单不适用于此平台，无法判断是否有更新。')
    case 'invalid':
      return t('无法核对清单。请确认它是 SuitAgent 桌面版的完整发布清单。')
    default:
      return t('未能读取本机发布清单，请稍后重试。')
  }
}

export default function About({ version }: { version: string }) {
  const [result, setResult] = useState<Update>({ state: 'idle' })
  const [linkFailed, setLinkFailed] = useState(false)
  const checking = result.state === 'checking'

  async function checkUpdate() {
    if (checking) return
    setResult({ state: 'checking' })
    try {
      setResult(await invoke<Update>('check_desktop_update'))
    } catch {
      setResult({ state: 'unavailable' })
    }
  }

  async function openProfile() {
    setLinkFailed(false)
    try {
      await invoke<void>('open_author_github')
    } catch {
      setLinkFailed(true)
    }
  }

  return (
    <article className="st-about" aria-labelledby="about-name">
      <header>
        <img src="/mark.svg" width="76" height="76" alt="" />
        <div>
          <div className="st-about-title">
            <h2 id="about-name">SuitAgent</h2>
            <span>v{version}</span>
          </div>
          <p>{t('面向律师与法律团队的本地优先法律 Agent 工作台，连接案件、材料、任务与可复核交付。')}</p>
        </div>
      </header>
      <section aria-labelledby="about-update">
        <div className="st-about-row">
          <div>
            <h3 id="about-update">{t('软件更新')}</h3>
            <p>{t('试用版只核对本机发布清单。不会联网、下载或安装。')}</p>
          </div>
          <button
            className="sa-btn primary st-about-check"
            type="button"
            disabled={checking}
            aria-busy={checking}
            onClick={checkUpdate}
          >
            <RefreshCw size={15} />
            {checking ? t('正在检查…') : t('检查更新')}
          </button>
        </div>
        <p className="st-about-result" data-state={result.state} role="status" aria-atomic="true">
          {resultText(result)}
        </p>
      </section>
      <section aria-labelledby="about-author">
        <h3 id="about-author">{t('关于作者')}</h3>
        <strong>{t('杨卫薪律师')}</strong>
        <p>
          {t(
            '从律师日常办案出发，设计和开发法律 AI 工具。SuitAgent 源于整理案卷、跟进案件和复核文书的实际需要。',
          )}
        </p>
        <button
          type="button"
          className="sa-link st-author-link"
          title={t('在浏览器中打开作者的 GitHub 主页')}
          onClick={openProfile}
        >
          <span>github.com/cat-xierluo</span>
          <ArrowUpRight size={15} />
        </button>
        {linkFailed && <p role="alert">{t('无法打开浏览器。请复制上方地址，手动访问。')}</p>}
      </section>
      <section className="st-licenses" aria-labelledby="about-license">
        <h3 id="about-license">{t('使用许可与署名')}</h3>
        <strong>{t('个人使用许可证')}</strong>
        <p>© 2026 cat-xierluo · v1.1 · P2</p>
        <p>
          {t(
            '律师个人可免费用于收费办案。律所统一部署、团队共享、多租户须事先取得机构书面许可。公司集成、换皮销售、商业 SaaS 须事先取得商业书面许可。',
          )}
        </p>
        <p className="st-source">github.com/cat-xierluo/SuitAgent</p>
        {[
          ...(locale() === 'en-US' ? [english, chinese] : [chinese, english]),
          ['Lucide / Feather · ISC / MIT', iconsLicense, 'en'],
          ['Noto Sans SC · SIL OFL 1.1', fontLicense, 'en'],
        ].map(([label, terms, lang]) => (
          <details key={label} lang={lang}>
            <summary>{label}</summary>
            <pre tabIndex={0} aria-label={label}>
              {terms}
            </pre>
          </details>
        ))}
      </section>
    </article>
  )
}
