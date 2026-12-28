import { t as tr } from '../../i18n'
import { useState } from 'react'
import type { Task } from './index'
import './output.css'

export function SourceVersion({ value }: { value: string }) {
  const [expanded, toggle] = useState(false)
  if (!/^sha256:[\da-f]{64}$/i.test(value)) return <>{value}</>
  return (
    <button
      type="button"
      className="sa-source-version"
      aria-expanded={expanded}
      aria-label={expanded ? tr('收起原件版本') : tr('展开完整原件版本')}
      title={expanded ? tr('收起版本号') : value}
      onClick={() => toggle(!expanded)}
    >
      {expanded ? value : value.slice(7, 15) + '…' + value.slice(-4)}
    </button>
  )
}

// Preserve the raw text for copying, history, the case receipt and Word.
// Only give the built-in report a reading layout. Never interpret markup
// in a quoted source, a user prompt, or the result of model inference.
export function TaskOutput({ task }: { task: Pick<Task, 'output' | 'engine' | 'sources' | 'connection'> }) {
  if (task.engine !== 'local')
    return (
      <>
        {task.connection?.reportedModel && (
          <small className="cn-reported">
            {tr('服务返回的型号 · {model}', { model: task.connection.reportedModel })}
          </small>
        )}
        {task.output}
      </>
    )
  return (
    <div className="sa-result-text">
      {task.output.split('\n').map((line, index) => {
        if (!index)
          return (
            <strong className="sa-result-title" key={index}>
              {line}
            </strong>
          )
        if (line.startsWith('来源：')) {
          const version = task.sources?.find(
            (ref) => ref.version && line.endsWith('版本 ' + ref.version + '）'),
          )?.version
          if (version)
            return (
              <div className="sa-result-note" key={index}>
                {line.slice(0, -version.length - 1)}
                <SourceVersion key={version} value={version} />）
              </div>
            )
        }
        if (line.startsWith('原文：')) return <blockquote key={index}>{line}</blockquote>
        if (line.startsWith('待核：'))
          return (
            <div key={index} className="sa-result-check">
              <b>{tr('待核')}</b>
              {line.slice(3)}
            </div>
          )
        if (/^(?:岗位：|本次目标：|片段.+?｜命中|可核实：|未指定材料)/.test(line))
          return (
            <div className="sa-result-note" key={index}>
              {line}
            </div>
          )
        if (/^[一二三四五]、/.test(line))
          return (
            <div className="sa-result-subtitle" key={index}>
              {line}
            </div>
          )
        const priority = line.match(/^(\d+\. )(优先|近期|补齐)：/)
        if (priority)
          return (
            <div key={index} className="sa-result-item">
              <b data-priority={priority[2]}>
                {priority[1]}
                {priority[2]}
              </b>
              {line.slice(priority[0].length)}
            </div>
          )
        return <div key={index}>{line || <br />}</div>
      })}
    </div>
  )
}
