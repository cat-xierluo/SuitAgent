import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { setLanguage, useLanguage } from '../../src/i18n'
import ContextSource from '../../src/features/context-source'
import { AppearanceProvider } from '../../src/features/appearance'
import { contextDestination, SideMenu } from '../../src/features/settings/navigation'
import '../../src/style.css'

function Workspace({ workspace }: { workspace: number }) {
  const [active, setActive] = useState('home')
  return (
    <div className="sa-shell">
      <aside className="sa-side">
        <SideMenu
          active={active}
          sidebar={{
            hidden: ['legal-tools'],
            showRecent: true,
            busy: false,
            problem: false,
            save: async () => {
              throw Error('Unexpected preference write')
            },
            toggle: async () => {
              throw Error('Unexpected preference write')
            },
          }}
          badges={{}}
          visit={setActive}
          manage={() => {}}
          notify={() => {}}
        />
      </aside>
      <main className="sa-main">
        <textarea
          hidden={active !== 'home'}
          aria-label="Fixture composer"
          defaultValue="Synthetic draft preserved"
        />
        <div className="sa-view" hidden={active !== contextDestination.key}>
          {active === contextDestination.key && <ContextSource key={workspace} />}
        </div>
      </main>
    </div>
  )
}
function Fixture() {
  useLanguage()
  const [demo, setDemo] = useState(false)
  const [workspace, setWorkspace] = useState(0)
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div>
        <button onClick={() => setDemo(!demo)}>Switch workspace</button>
        <button onClick={() => setWorkspace((n) => n + 1)}>Change workspace identity</button>
        <button onClick={() => setLanguage('en-US')}>English</button>
        <button onClick={() => setLanguage('ja-JP')}>Japanese</button>
      </div>
      <AppearanceProvider>
        <Workspace key={String(demo)} workspace={workspace} />
      </AppearanceProvider>
    </div>
  )
}
setLanguage('zh-CN')
createRoot(document.getElementById('root')!).render(<Fixture />)
