import { createRoot } from 'react-dom/client'
import StarBreak from '../../src/features/appearance/StarBreak'
import { setLanguage } from '../../src/i18n'
import '../../src/style.css'
import '../../src/forms.css'
import '../../src/features/appearance/appearance.css'
import '../../src/features/appearance/theme.css'

const query = new URLSearchParams(location.search)
setLanguage(query.get('lang') || 'zh-CN')
document.documentElement.dataset.skin = query.get('skin') || 'matrix'
createRoot(document.getElementById('root')!).render(
  <div className="sa-shell">
    <div className="sa-brand">
      <StarBreak>SuitAgent</StarBreak>
    </div>
    <textarea aria-label="fixture editor" defaultValue="unsaved fixture draft" />
  </div>,
)
