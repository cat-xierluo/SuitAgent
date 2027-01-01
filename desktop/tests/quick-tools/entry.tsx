import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { setLanguage, useLanguage } from '../../src/i18n'
import LegalToolbox from '../../src/features/legal-toolbox'
import { QuickTools } from '../../src/features/legal-toolbox/QuickTools'
import '../../src/style.css'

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
setLanguage('zh-CN')
createRoot(document.getElementById('root')!).render(<Fixture />)
