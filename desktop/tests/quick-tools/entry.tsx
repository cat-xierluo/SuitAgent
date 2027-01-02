import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { setLanguage, useLanguage } from '../../src/i18n'
import Calendar from '../../src/features/calendar'
import LegalToolbox from '../../src/features/legal-toolbox'
import { QuickTools } from '../../src/features/legal-toolbox/QuickTools'
import { AppearanceProvider } from '../../src/features/appearance'
import '../../src/style.css'

function CalendarFixture() {
  return (
    <div className="sa-shell">
      <aside className="sa-side">Synthetic workspace</aside>
      <div className="sa-content">
        <div className="sa-topbar" style={{ justifyContent: 'end' }}>
          <QuickTools demo={false} />
        </div>
        <main className="sa-main">
          <div className="sa-view sa-calendar-wrap">
            <Calendar
              matters={[]}
              events={[]}
              initialDate="2026-12-29"
              execute={async () => {
                document.documentElement.dataset.fixtureBusinessCall = 'true'
                throw Error('Fixture must not call business operations')
              }}
              refresh={async () => {}}
              notify={() => {}}
              onOpen={() => {}}
            />
          </div>
        </main>
      </div>
    </div>
  )
}

function Fixture() {
  useLanguage()
  const [demo, setDemo] = useState(false)
  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
      <div className="sa-topbar">
        <textarea aria-label="Fixture composer" defaultValue="Synthetic text" />
        <button onClick={() => setDemo(!demo)}>Switch mode</button>
        <button onClick={() => setLanguage('en-US')}>English</button>
        <button onClick={() => setLanguage('ja-JP')}>Japanese</button>
        <QuickTools demo={demo} />
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <LegalToolbox />
      </div>
    </div>
  )
}
function EscapeFixture({ demo }: { demo: boolean }) {
  return (
    <AppearanceProvider>
      <div className="sa-topbar" style={{ justifyContent: 'end' }}>
        <QuickTools demo={demo} />
      </div>
    </AppearanceProvider>
  )
}

setLanguage('zh-CN')
const params = new URLSearchParams(location.search)
createRoot(document.getElementById('root')!).render(
  params.has('escape-menu') ? (
    <EscapeFixture demo={params.get('escape-menu') === 'demo'} />
  ) : params.has('calendar') ? (
    <CalendarFixture />
  ) : (
    <Fixture />
  ),
)
