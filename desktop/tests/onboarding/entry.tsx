import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { setLanguage } from '../../src/i18n'
import Desktop from '../../src/features/agent-home/Desktop'
import { AppearanceProvider } from '../../src/features/appearance'
import type { Snapshot } from '../../src/model'
import '../../src/style.css'
import '../../src/features/agent-home/home.css'

const calls: string[] = []
const fail = (name: string) => () => {
  calls.push(name)
}
Object.assign(window, { guideFixtureCalls: calls })

function Fixture() {
  const [demo, setDemo] = useState(false)
  const [compact, setCompact] = useState(false)
  const [arranging, setArranging] = useState(false)
  const [ready, setReady] = useState(true)
  const [lang, setLang] = useState('zh-CN')
  const data: Snapshot = {
    demo,
    workspace: ready ? 'synthetic-workspace' : '',
    matters: [],
    events: [],
    version: 'fixture',
  }
  return (
    <AppearanceProvider>
      <div className="sa-shell" style={{ display: 'block', height: '100%', overflow: 'auto' }}>
        <div className="fixture-controls" style={{ display: 'flex', gap: 12, padding: 12 }}>
          <button onClick={() => setDemo(!demo)}>Switch mode</button>
          <button onClick={() => setCompact(!compact)}>Toggle compact</button>
          <button onClick={() => setReady(!ready)}>Toggle ready</button>
          <button
            onClick={() => {
              const next = lang === 'zh-CN' ? 'en-US' : lang === 'en-US' ? 'ja-JP' : 'zh-CN'
              setLanguage(next)
              setLang(next)
            }}
          >
            Language
          </button>
        </div>
        <div className="ah-root">
          <div className="ah-page">
            <Desktop
              data={data}
              actions={[]}
              compact={compact}
              arranging={arranging}
              close={() => setArranging(false)}
              onOpen={fail('open')}
              onFiles={fail('files')}
              onTasks={fail('tasks')}
              onCases={fail('cases')}
              onAttention={fail('attention')}
              onToday={fail('today')}
              onCalendar={fail('calendar')}
              onProject={fail('project')}
              onLibrary={fail('library')}
              onConnect={fail('connect')}
              onDemo={fail('demo')}
              create={fail('create')}
            >
              <div data-testid="fixture-composer">Synthetic ordinary composer</div>
            </Desktop>
          </div>
        </div>
      </div>
    </AppearanceProvider>
  )
}
setLanguage('zh-CN')
createRoot(document.getElementById('root')!).render(<Fixture />)
