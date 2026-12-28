import { invoke } from '@tauri-apps/api/core'
import { useState } from 'react'
import { ArrowUpRight, RefreshCw } from '../../icons'
import { t } from '../../i18n'
import license from '../../../LICENSE?raw'
import iconsLicense from '../../../licenses/Lucide-Feather.txt?raw'
import fontLicense from '../../../licenses/NotoSansSC-OFL.txt?raw'
import './about.css'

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
          <p>{t('在一个工作区管理案件、查阅卷宗，和助理一起推进工作。')}</p>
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
        <p>© 2026 cat-xierluo · P1</p>
        <p>
          {t(
            '律师个人可免费用于收费办案。律所统一部署、多人共享或多租户使用须另获书面许可。禁止集成到商业产品或对外提供软件服务。',
          )}
        </p>
        <p className="st-source">github.com/cat-xierluo/SuitAgent</p>
        {[
          [t('SuitAgent 个人使用与律师执业许可证 1.0'), license],
          ['Lucide / Feather · ISC / MIT', iconsLicense],
          ['Noto Sans SC · SIL OFL 1.1', fontLicense],
        ].map(([label, terms]) => (
          <details key={label}>
            <summary>{label}</summary>
            <pre tabIndex={0} lang={terms === license ? 'zh-CN' : 'en'} aria-label={label}>
              {terms}
            </pre>
          </details>
        ))}
      </section>
    </article>
  )
}
