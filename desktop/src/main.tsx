import { t } from './i18n'
import { Component, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import App from './App'
import './style.css'
class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (this.state.failed)
      return (
        <div className="sa-center">
          <h2>{t('无法显示此页面')}</h2>
          <p>{t('已保存的案卷仍在本机。重新打开前请先核对未保存的内容。')}</p>
          <button className="sa-btn" onClick={() => location.reload()}>
            {t('重新加载')}
          </button>
        </div>
      )
    return this.props.children
  }
}
function preferredDemo() {
  try {
    return localStorage.getItem('sa.mode') === 'demo'
  } catch {
    // A blocked preference store is not a failure of the native workspace service.
    return false
  }
}
const root = createRoot(document.getElementById('root')!)
invoke<boolean>('launch_mode')
  .then((forced) => {
    root.render(
      <Boundary>
        <App initialDemo={forced || preferredDemo()} />
      </Boundary>,
    )
  })
  .catch(() =>
    root.render(
      <div className="sa-center">
        <img width="48" src="/mark.svg" />
        <h2>{t('请从 SuitAgent 桌面端打开工作区')}</h2>
        <p>{t('此页面需要本机案卷服务。开发时请运行 npm run desktop。')}</p>
      </div>,
    ),
  )
