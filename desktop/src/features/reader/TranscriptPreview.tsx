import { useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react'
import { t } from '../../i18n'

type Line = { number: number; start: number; end: number }
type Issue = { line: number; kind: 'invalid' | 'duplicate' | 'descending' }

function timeSeconds(value: string) {
  const fields = /^(?:(\d{2})[:：])?(\d{2})[:：](\d{2})$/.exec(value.trim())
  if (!fields) return undefined
  const [, hours = '00', minutes, seconds] = fields
  if (+minutes > 59 || +seconds > 59) return undefined
  return +hours * 3600 + +minutes * 60 + +seconds
}

function indexTranscript(text: string) {
  const times = new Map<number, Line[]>()
  const issues: Issue[] = []
  let previous: number | undefined
  let start = 0
  let number = 1

  function readLine(end: number) {
    const line = text.slice(start, end).trimStart()
    // Only explicit markers at the start of the source line are locatable.
    const bracketed = /^(?:\[([^\]]*)\]|【([^】]*)】)/.exec(line)
    const marker = bracketed ? (bracketed[1] ?? bracketed[2]) : /^\d+[:：]\S*/.exec(line)?.[0]
    if (marker === undefined) {
      if (/^[\[【]\d+[:：]/.test(line)) issues.push({ line: number, kind: 'invalid' })
      return
    }
    if (!/^\d+[:：]/.test(marker.trim())) return
    const seconds = timeSeconds(marker)
    if (seconds === undefined) {
      issues.push({ line: number, kind: 'invalid' })
      return
    }
    const existing = times.get(seconds)
    if (existing) {
      issues.push({ line: number, kind: 'duplicate' })
      existing.push({ number, start, end })
    } else {
      times.set(seconds, [{ number, start, end }])
    }
    if (previous !== undefined && seconds < previous) issues.push({ line: number, kind: 'descending' })
    previous = seconds
  }

  for (const newline of text.matchAll(/\r\n|\r|\n/g)) {
    readLine(newline.index)
    start = newline.index + newline[0].length
    number++
  }
  readLine(text.length)
  return { times, issues }
}

export default function TranscriptPreview({
  text,
  version,
  contentRef,
}: {
  text: string
  version: string
  contentRef: RefObject<HTMLDivElement | null>
}) {
  const { times, issues } = useMemo(() => indexTranscript(text), [text])
  const timeInput = useRef<HTMLInputElement>(null)
  const mark = useRef<HTMLElement>(null)
  const [target, setTarget] = useState<Line>()
  const [choices, setChoices] = useState<Line[]>([])
  const [failure, setFailure] = useState<'invalid' | 'missing'>()
  const [detailsOpen, setDetailsOpen] = useState(false)

  useEffect(() => {
    mark.current?.scrollIntoView({ block: 'center' })
  }, [target])

  function locate(event: FormEvent) {
    event.preventDefault()
    const seconds = timeSeconds(timeInput.current?.value ?? '')
    const matches = seconds === undefined ? [] : times.get(seconds) || []
    setFailure(seconds === undefined ? 'invalid' : matches.length ? undefined : 'missing')
    setChoices(matches.length > 1 ? matches : [])
    setTarget(matches.length === 1 ? { ...matches[0] } : undefined)
  }

  return (
    <section className="sr-text" aria-label={t('时间稿查看')}>
      <p title={version}>{t('已加载文本快照 · 版本 {version}，磁盘当前版本未核对。', { version })}</p>
      <p>{t('未关联音频，时长未核。')}</p>
      {times.size === 0 ? (
        <p role="status">{t('未找到明确的行首时间标记。原文按原顺序保留。')}</p>
      ) : (
        <form className="sr-search" onSubmit={locate}>
          <input ref={timeInput} type="text" aria-label={t('稿内时间')} placeholder="02:15" />
          <button type="submit">{t('定位文本行')}</button>
        </form>
      )}
      <div role="status">
        {failure === 'invalid' && t('请输入 MM:SS 或 HH:MM:SS。')}
        {failure === 'missing' && t('未找到这个时间对应的文本行。')}
        {choices.length > 0 && t('此时间出现在 {n} 行，请选择。', { n: choices.length })}
        {target && t('已定位文本第 {n} 行。', { n: target.number })}
      </div>
      {choices.length > 0 && (
        <ul>
          {choices.map((line) => (
            <li key={line.number}>
              <button
                type="button"
                onClick={() => {
                  setChoices([])
                  setTarget({ ...line })
                }}
              >
                {t('文本第 {n} 行', { n: line.number })}
              </button>
            </li>
          ))}
        </ul>
      )}
      {issues.length > 0 && (
        <details onToggle={(event) => setDetailsOpen(event.currentTarget.open)}>
          <summary>{t('时间标记诊断 · {n} 项', { n: issues.length })}</summary>
          {detailsOpen && (
            <ul>
              {issues.map(({ line, kind }) => (
                <li key={`${line}-${kind}`}>
                  {kind === 'invalid'
                    ? t('第 {n} 行：时间无效', { n: line })
                    : kind === 'duplicate'
                      ? t('第 {n} 行：时间重复', { n: line })
                      : t('第 {n} 行：时间倒序', { n: line })}
                </li>
              ))}
            </ul>
          )}
        </details>
      )}
      <div ref={contentRef}>
        {target ? (
          <>
            {text.slice(0, target.start)}
            <mark ref={mark} data-transcript-line={target.number}>
              {text.slice(target.start, target.end)}
            </mark>
            {text.slice(target.end)}
          </>
        ) : (
          text
        )}
      </div>
    </section>
  )
}
