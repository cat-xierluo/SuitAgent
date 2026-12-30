import { useEffect, useId, useRef, useState } from 'react'
import { t as tr } from '../../i18n'
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  FileText,
  Layers3,
  Search,
  Sparkles,
  Terminal,
} from '../../icons'
import { DotMark } from '../appearance'
import {
  guideStorageKey,
  guideTransition,
  lastGuideStep,
  loadGuide,
  saveGuide,
  type GuideAction,
} from './onboarding'
import './onboarding.css'

const titles = [
  '你好，我是你的法律工作助理',
  '你决定我能做什么',
  '选择适合你的执行方式',
  '先预览，再确认',
  '成果交给你复核',
] as const

const modes = [
  {
    id: 'builtin',
    Icon: Sparkles,
    title: '内置工具',
    detail: '用现有规则处理工作记录与交办，不必先连接外部模型。',
  },
  {
    id: 'local',
    Icon: Terminal,
    title: '已安装的本机助理',
    detail: '在设置中核对可信程序并启用；正式请求仍由你逐次确认。',
  },
  {
    id: 'external',
    Icon: Layers3,
    title: '外接模型服务',
    detail: '自行选择服务和模型，在真正发送前核对目标与内容。',
  },
] as const

/** This component deliberately receives no business data or execution callbacks. */
export function AgentOnboarding({ demo, hidden }: { demo: boolean; hidden: boolean }) {
  const storage = guideStorageKey(demo)
  const [state, setState] = useState(() => loadGuide(storage))
  const [mode, setMode] = useState<(typeof modes)[number]['id']>('builtin')
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const reopen = useRef<HTMLButtonElement>(null)
  const moveFocus = useRef(false)

  useEffect(() => {
    if (!moveFocus.current || hidden) return
    moveFocus.current = false
    if (state.status === 'active') heading.current?.focus({ preventScroll: true })
    else reopen.current?.focus({ preventScroll: true })
  }, [state, hidden])

  function go(action: GuideAction) {
    const progress = guideTransition(state, action)
    if (progress === state) return
    saveGuide(storage, progress)
    moveFocus.current = true
    setState(progress)
  }

  if (hidden) return null
  if (state.status !== 'active') {
    return (
      <div className="og-closed">
        <button type="button" ref={reopen} onClick={() => go('reopen')}>
          <BookOpen size={16} />
          {tr(state.status === 'complete' ? '重看 Agent 引导' : '继续 Agent 引导')}
          <ChevronRight size={15} />
        </button>
        {state.status === 'complete' && (
          <span>
            <Check size={14} />
            {tr('已完成本地练习')}
          </span>
        )}
      </div>
    )
  }

  return (
    <section className="og-card" aria-labelledby={headingId}>
      <div className="og-character" aria-hidden="true">
        <div className="og-orbit">
          <i />
          <i />
          <i />
          <DotMark size={44} />
        </div>
        <span>AGENT</span>
      </div>
      <div className="og-content">
        <header className="og-header">
          <span className="og-eyebrow">
            <Sparkles size={15} />
            {tr('认识 SuitAgent')}
          </span>
          <button type="button" className="og-quiet" onClick={() => go('skip')}>
            {tr('稍后体验')}
          </button>
        </header>
        <div className="og-progress" role="status">
          <div className="og-steps" aria-hidden="true">
            {titles.map((title, i) => (
              <i key={title} data-done={i <= state.step} />
            ))}
          </div>
          <span>{tr('引导 {step}/{total}', { step: state.step + 1, total: titles.length })}</span>
        </div>
        <h2 id={headingId} ref={heading} tabIndex={-1}>
          {tr(titles[state.step])}
        </h2>

        {state.step === 0 && (
          <>
            <p>{tr('我可以陪你整理案卷、核对材料和准备文书。最后的事实判断与决定，始终由你作出。')}</p>
            <div className="og-roles">
              <span>
                <Layers3 size={16} />
                {tr('案管')}
              </span>
              <span>
                <Search size={16} />
                {tr('研究')}
              </span>
              <span>
                <FileText size={16} />
                {tr('文书')}
              </span>
            </div>
          </>
        )}
        {state.step === 1 && (
          <>
            <p>{tr('从当前案卷和选定材料开始，先明确交办目标，再核对实际要使用的内容。')}</p>
            <ul className="og-points">
              <li>
                <Check size={16} />
                {tr('选择案卷与材料，由你控制。')}
              </li>
              <li>
                <Check size={16} />
                {tr('外接请求在明确确认后才会发送。')}
              </li>
              <li>
                <Check size={16} />
                {tr('助理提出建议，正式成果仍由你复核。')}
              </li>
            </ul>
          </>
        )}
        {state.step === 2 && (
          <>
            <p>{tr('先了解三种方式。这里的选择仅用于说明，不改变任何接入设置。')}</p>
            <div className="og-modes" role="group" aria-label={tr('了解执行方式')}>
              {modes.map(({ id, Icon, title }) => (
                <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)}>
                  <Icon size={17} />
                  {tr(title)}
                </button>
              ))}
            </div>
            <div className="og-note" role="status">
              {tr(modes.find((item) => item.id === mode)!.detail)}
            </div>
          </>
        )}
        {state.step === 3 && (
          <>
            <p>{tr('这是一项完全虚构的本地练习。先查看交办内容，再决定是否演练确认。')}</p>
            <div className="og-example">
              <div className="og-example-title">
                <span>{tr('练习预览')}</span>
                <em>{tr('不会发送')}</em>
              </div>
              <dl>
                <dt>{tr('示例目标')}</dt>
                <dd>{tr('列出虚构案卷还需补齐的材料。')}</dd>
                <dt>{tr('示例材料')}</dt>
                <dd>{tr('已收到申请说明，尚未收到签字页。')}</dd>
                <dt>{tr('本次去向')}</dt>
                <dd>{tr('仅此页面的模拟练习')}</dd>
              </dl>
            </div>
          </>
        )}
        {state.step === lastGuideStep && (
          <>
            <p>{tr('你已演练确认。下面是预设的示例答复，不是实际模型生成的结果。')}</p>
            <div className="og-example">
              <div className="og-example-title">
                <span>{tr('练习结果')}</span>
                <em>{tr('待复核')}</em>
              </div>
              <p>{tr('待补材料：签字页。请先核对原材料是否已经包含签字页，再决定后续办理。')}</p>
              <small>{tr('这一步没有写入案卷、创建任务或运行模型。')}</small>
            </div>
          </>
        )}

        <footer className="og-actions">
          <button type="button" className="og-quiet" onClick={() => go('back')} disabled={state.step === 0}>
            {tr('上一步引导')}
          </button>
          <button
            type="button"
            className="og-primary"
            onClick={() =>
              go(state.step === 3 ? 'confirm-example' : state.step === lastGuideStep ? 'finish' : 'next')
            }
          >
            {tr(
              state.step === 0
                ? '开始了解'
                : state.step === 3
                  ? '确认模拟交办'
                  : state.step === lastGuideStep
                    ? '完成练习并返回工作台'
                    : '继续引导',
            )}
            {state.step === lastGuideStep ? <Check size={16} /> : <ArrowRight size={16} />}
          </button>
        </footer>
      </div>
    </section>
  )
}
