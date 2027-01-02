import { t, locale } from '../../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from '../../shared'
import type { Features } from '../../types'
import { fieldLabels, type Project, type Row } from './types'
import {
  type UiError,
  type Delimiter,
  type DelimiterSelection,
  SheetError,
  delimiterForFile,
  MAX_BYTES,
  parseDelimitedSheet,
  type Table,
} from './sheet-parser'
import './sheet.css'

type Change = { rowId: string; name?: string; values: Record<string, string> }
type Addition = { id: string; code: string; name: string; values: Record<string, string> }
export type Payload = { id: string; revision: number; changes: Change[]; additions: Addition[] }
type Preview = {
  previewId: string
  cells: { rowId: string; code: string; fieldId: string; before: string; after: string }[]
  additions: number
}
type Props = {
  project: Project
  execute: Features['execute']
  close: () => void
  apply: (payload: Payload, previewId: string, requestId: string) => Promise<void>
}
const PAGE = 30
const display = (s: string) => (s === '' ? t('（空白）') : s)
const encode = (buffer: ArrayBuffer) => {
  const bytes = new Uint8Array(buffer)
  let raw = ''
  for (let i = 0; i < bytes.length; i += 16384) raw += String.fromCharCode(...bytes.subarray(i, i + 16384))
  return btoa(raw)
}
export default function Batch({ project, execute, close, apply }: Props) {
  const [mode, setMode] = useState<'compare' | 'update'>('compare')
  const [text, setText] = useState('')
  const [delimiter, setDelimiter] = useState<DelimiterSelection>('auto')
  const [fileDelimiter, setFileDelimiter] = useState<Delimiter>()
  const [book, setBook] = useState<{ base64: string; sheets: string[]; name: string }>()
  const [sheet, setSheet] = useState('')
  const [table, setTable] = useState<Table>()
  const [code, setCode] = useState(0)
  const [name, setName] = useState(-1)
  const [mapping, setMapping] = useState<string[]>([])
  const [field, setField] = useState('')
  const [value, setValue] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [page, setPage] = useState(0)
  const [preview, setPreview] = useState<Preview>()
  const [previewPage, setPreviewPage] = useState(0)
  const [additionPage, setAdditionPage] = useState(0)
  const [clearConfirmed, setClearConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | UiError | { comparison: true }>('')
  const additionsIds = useRef(new Map<number, string>())
  const attempt = useRef<{ body: string; id: string } | undefined>(undefined)
  const fileVersion = useRef(0)
  const reviewHeading = useRef<HTMLHeadingElement>(null)
  const rowHeading = useRef<HTMLHeadingElement>(null)
  const errorMessage = useRef<HTMLParagraphElement>(null)
  const reveal = (section: HTMLElement | null) => {
    section?.focus({ preventScroll: true })
    section?.scrollIntoView({ block: 'start' })
  }
  useEffect(() => {
    if (!busy && (error || preview)) reveal(error ? errorMessage.current : reviewHeading.current)
  }, [preview, error, busy])
  const invalidate = () => {
    setPreview(undefined)
    setPreviewPage(0)
    setAdditionPage(0)
    setClearConfirmed(false)
    setError('')
  }
  const reset = () => {
    invalidate()
    setSelected(new Set())
    setPage(0)
  }
  const fields = project.fields.filter((f) => !f.hidden)
  const chosen = fields.find((f) => f.id === field)
  const needsClear = preview?.cells.some((c) => c.before !== '' && c.after === '') ?? false
  const newValue = (next: string) => {
    setValue(next)
    invalidate()
  }
  const identity = (col: number, title: boolean) => {
    if (title) setName(col)
    else setCode(col)
    setMapping((old) => old.map((key, i) => (i === col ? '' : key)))
    reset()
  }
  const cellText = (id: string, input: string) =>
    input === 'done' && fields.some((f) => f.id === id && f.type === 'node') ? t('已完成') : display(input)
  const loadFile = async (file?: File) => {
    if (!file) return
    const version = ++fileVersion.current
    reset()
    setTable(undefined)
    setBook(undefined)
    setText('')
    setDelimiter('auto')
    setFileDelimiter(undefined)
    if (file.size > MAX_BYTES || !/\.(xlsx|csv|tsv|txt)$/i.test(file.name)) {
      setError({ key: '请选择不超过 2 MiB 的 XLSX、CSV 或 TSV 文件。' })
      return
    }
    setBusy(true)
    try {
      const bytes = await file.arrayBuffer()
      if (version !== fileVersion.current) return
      if (/\.xlsx$/i.test(file.name)) {
        const base64 = encode(bytes)
        const result = await execute<{ sheets: string[] }>('project.preview', { base64 })
        if (version !== fileVersion.current) return
        if (!result.sheets.length) {
          setError({ key: '没有可用工作表', prefix: 'Error: ' })
          return
        }
        setBook({ base64, sheets: result.sheets, name: file.name })
        setSheet(result.sheets[0])
      } else {
        setText(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
        const supplied = delimiterForFile(file.name)
        setFileDelimiter(supplied === 'auto' ? undefined : supplied)
        setDelimiter(supplied === 'auto' ? 'auto' : 'file')
      }
    } catch (e) {
      if (version === fileVersion.current) setError(String(e))
    } finally {
      if (version === fileVersion.current) setBusy(false)
    }
  }
  const parse = async () => {
    setBusy(true)
    reset()
    setTable(undefined)
    try {
      const t = book
        ? (await execute<{ table: Table }>('project.preview', { base64: book.base64, sheet })).table
        : parseDelimitedSheet(text, delimiter, fileDelimiter)
      const headers = t.headers.map((h) => h.trim())
      if (headers.some((h) => !h) || new Set(headers).size !== headers.length)
        throw new Error('表头不能为空或重复，请先修正，避免列映射歧义。')
      const c = headers.findIndex((h) => /^(编号|清册编号|业务编号|code)$/i.test(h))
      const n = headers.findIndex((h) => /^(标题|名称|案件名称|name)$/i.test(h))
      setCode(c < 0 ? 0 : c)
      setName(n)
      setMapping(headers.map(() => ''))
      additionsIds.current = new Map(t.rows.map((_, i) => [i, crypto.randomUUID()]))
      setTable(t)
    } catch (e) {
      const local = e instanceof SheetError && !book ? e.issue : undefined
      setError(
        local
          ? { ...local, prefix: 'Error: ' }
          : e instanceof Error && e.message === '表头不能为空或重复，请先修正，避免列映射歧义。'
            ? { key: e.message, prefix: 'Error: ' }
            : String(e),
      )
    } finally {
      setBusy(false)
    }
  }
  const comparison = useMemo(() => {
    const errors: string[] = []
    if (!table)
      return {
        errors,
        items: [] as { key: string; row?: Row; cells: string[]; index: number; status: string }[],
        missing: [] as Row[],
      }
    const active = mapping.filter(Boolean)
    if (new Set(active).size !== active.length) errors.push('同一字段不可映射多列。')
    if (mapping[code] || (name >= 0 && (name === code || mapping[name])))
      errors.push('编号、标题与字段列不能重复映射。')
    const canonicalCodes = project.rows.map((r) => r.code.trim())
    if (
      new Set(canonicalCodes).size !== canonicalCodes.length ||
      project.rows.some((r) => r.code !== r.code.trim())
    )
      errors.push('原清册编号包含首尾空格或有歧义，请先修正。')
    const existing = new Map(project.rows.map((r) => [r.code, r]))
    const seen = new Set<string>()
    const items = table.rows.map((cells, index) => {
      const number = (cells[code] || '').trim()
      if (!number || seen.has(number))
        errors.push(t('第 {line} 行编号为空或重复：{number}', { line: table.lines[index], number }))
      seen.add(number)
      const row = existing.get(number)
      const changed =
        row &&
        ((name >= 0 && row.name !== (cells[name] || '').trim()) ||
          mapping.some((id, col) => id && (row.values[id] || '') !== (cells[col] || '')))
      return {
        key: row ? `old:${row.id}` : `new:${index}`,
        row,
        cells,
        index,
        status: row ? (changed ? '差异' : '无变化') : '新增',
      }
    })
    return { errors, items, missing: project.rows.filter((r) => !seen.has(r.code)) }
  }, [table, mapping, code, name, project, locale()])
  const updateRows = project.rows.map((row) => ({
    key: `old:${row.id}`,
    row,
    cells: [] as string[],
    index: 0,
    status: row.closed ? '已办结' : '可选',
  }))
  const items = mode === 'compare' ? comparison.items : updateRows
  const countPages = Math.max(1, Math.ceil(items.length / PAGE))
  const pageItems = items.slice(page * PAGE, (page + 1) * PAGE)
  const payload = useMemo<Payload>(() => {
    const changes: Change[] = [],
      additions: Addition[] = []
    if (mode === 'compare' && table) {
      for (const item of comparison.items) {
        if (!selected.has(item.key)) continue
        const values: Record<string, string> = {}
        mapping.forEach((id, col) => {
          if (id && (!item.row || (item.row.values[id] || '') !== (item.cells[col] || '')))
            values[id] = item.cells[col] || ''
        })
        if (
          item.row &&
          (Object.keys(values).length || (name >= 0 && item.row.name !== (item.cells[name] || '').trim()))
        )
          changes.push({
            rowId: item.row.id,
            values,
            ...(name >= 0 && item.row.name !== (item.cells[name] || '').trim()
              ? { name: (item.cells[name] || '').trim() }
              : {}),
          })
        if (!item.row)
          additions.push({
            id: additionsIds.current.get(item.index)!,
            code: (item.cells[code] || '').trim(),
            name: name < 0 ? '' : (item.cells[name] || '').trim(),
            values,
          })
      }
    } else if (field) {
      for (const row of project.rows)
        if (selected.has(`old:${row.id}`) && (row.values[field] || '') !== value)
          changes.push({ rowId: row.id, values: { [field]: value } })
    }
    return { id: project.id, revision: project.revision, changes, additions }
  }, [mode, table, comparison, selected, mapping, code, name, field, value, project])
  const runPreview = async () => {
    if (mode === 'compare' && comparison.errors.length) {
      setError({ comparison: true })
      return
    }
    if (payload.additions.some((r) => !r.name)) {
      setError({ key: '新增行需要选择非空标题列。' })
      return
    }
    setBusy(true)
    invalidate()
    try {
      setPreview(await execute<Preview>('project.batch.preview', payload))
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  const submit = async () => {
    if (!preview || (needsClear && !clearConfirmed)) return
    const body = JSON.stringify([preview.previewId, payload])
    if (attempt.current?.body !== body) attempt.current = { body, id: crypto.randomUUID() }
    setBusy(true)
    setError('')
    try {
      await apply(payload, preview.previewId, attempt.current.id)
      close()
    } catch (e) {
      setError({
        key: '提交未完成：{error}。原样重试会使用同一请求号；若版本冲突请关闭后读取新版并重做预览。',
        values: { error: String(e) },
      })
    } finally {
      setBusy(false)
    }
  }
  const changeSelection = (keys: string[], checked: boolean) => {
    invalidate()
    setSelected((old) => {
      const next = new Set(old)
      keys.forEach((k) => (checked ? next.add(k) : next.delete(k)))
      return next
    })
  }
  return (
    <Modal
      title={t('批量操作')}
      subtitle={t('专项「{name}」 · 版本 {revision}', { name: project.name, revision: project.revision })}
      close={close}
      blocked={busy}
      wide
    >
      <div className="sa-sheet-body sa-scroll sa-batch">
        <fieldset disabled={busy} className="sa-sheet-form">
          <section className="sa-sheet-section">
            <label>
              {t('操作')}{' '}
              <select
                value={mode}
                onChange={(e) => {
                  setMode(e.target.value as typeof mode)
                  reset()
                }}
              >
                <option value="compare">{t('清册换版')}</option>
                <option value="update">{t('批量更新')}</option>
              </select>
            </label>
          </section>
          {mode === 'compare' ? (
            <>
              <section className="sa-sheet-section">
                <h3>{t('1. 读取新一期清册')}</h3>
                {book ? (
                  <label>
                    {t('工作表')}{' '}
                    <select
                      value={sheet}
                      onChange={(e) => {
                        setSheet(e.target.value)
                        setTable(undefined)
                        reset()
                      }}
                    >
                      {book.sheets.map((s) => (
                        <option key={s}>{s}</option>
                      ))}
                    </select>{' '}
                    · {book.name}
                  </label>
                ) : (
                  <textarea
                    aria-label={t('粘贴新清册')}
                    rows={4}
                    value={text}
                    onChange={(e) => {
                      setText(e.target.value)
                      setTable(undefined)
                      reset()
                    }}
                    placeholder={t('粘贴含表头的清册')}
                  />
                )}
                <div className="sa-sheet-actions">
                  {!book && (
                    <label>
                      {t('表格分隔符')}{' '}
                      <select
                        aria-label={t('表格分隔符')}
                        value={delimiter}
                        onChange={(e) => {
                          setDelimiter(e.currentTarget.value as DelimiterSelection)
                          setTable(undefined)
                          reset()
                        }}
                      >
                        {fileDelimiter && (
                          <option value="file">
                            {t('按文件扩展名：{format}', {
                              format: t(fileDelimiter === ',' ? 'CSV（逗号）' : 'TSV（制表符）'),
                            })}
                          </option>
                        )}
                        <option value="auto">{t('自动识别')}</option>
                        <option value=",">{t('CSV（逗号）')}</option>
                        <option value={'\t'}>{t('TSV（制表符）')}</option>
                      </select>
                    </label>
                  )}
                  <label className="sa-sheet-file">
                    {t('选择 XLSX / CSV / TSV')}
                    <input
                      type="file"
                      accept=".xlsx,.csv,.tsv,.txt"
                      onChange={(e) => {
                        void loadFile(e.target.files?.[0])
                        e.currentTarget.value = ''
                      }}
                    />
                  </label>
                  <button type="button" onClick={() => void parse()} disabled={!book && !text.trim()}>
                    {t('读取清册')}
                  </button>
                  {book && (
                    <button
                      type="button"
                      onClick={() => {
                        setBook(undefined)
                        setDelimiter('auto')
                        setFileDelimiter(undefined)
                        setTable(undefined)
                        reset()
                      }}
                    >
                      {t('改为粘贴')}
                    </button>
                  )}
                </div>
                <p>{t('编号按文本精确配对，前导零有意义。Excel 公式、格式和前导零请先复制显示值核对。')}</p>
              </section>
              {table && (
                <section className="sa-sheet-section">
                  <h3>{t('2. 明确映射')}</h3>
                  <div className="sa-sheet-identifiers">
                    <label>
                      {t('编号列')}{' '}
                      <select value={code} onChange={(e) => identity(Number(e.target.value), false)}>
                        {table.headers.map((h, i) => (
                          <option value={i} key={i}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {t('标题列（可忽略）')}{' '}
                      <select value={name} onChange={(e) => identity(Number(e.target.value), true)}>
                        <option value={-1}>{t('未选择')}</option>
                        {table.headers.map((h, i) => (
                          <option value={i} key={i}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="sa-sheet-mappings">
                    {table.headers.map((h, i) =>
                      i === code || i === name ? null : (
                        <label key={i}>
                          {h} →{' '}
                          <select
                            value={mapping[i] || ''}
                            onChange={(e) => {
                              const next = [...mapping]
                              next[i] = e.target.value
                              setMapping(next)
                              reset()
                            }}
                          >
                            <option value="">{t('忽略')}</option>
                            {fields.map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.name} · {t(fieldLabels[f.type])}
                              </option>
                            ))}
                          </select>
                        </label>
                      ),
                    )}
                  </div>
                  <p>
                    {t('新增 {added} · 减少 {removed}（保留原行） · 差异 {changed} · 无变化 {same}', {
                      added: comparison.items.filter((i) => i.status === '新增').length,
                      removed: comparison.missing.length,
                      changed: comparison.items.filter((i) => i.status === '差异').length,
                      same: comparison.items.filter((i) => i.status === '无变化').length,
                    })}
                  </p>
                  {comparison.missing.length > 0 && (
                    <details>
                      <summary>{t('查看新清册缺少的原行（不删除）')}</summary>
                      {comparison.missing.map((r) => (
                        <p key={r.id}>
                          {r.code} · {r.name}
                        </p>
                      ))}
                    </details>
                  )}
                  {comparison.errors.length > 0 && (
                    <p role="alert">
                      {comparison.errors
                        .slice(0, 5)
                        .map((item) => t(item))
                        .join('；')}
                    </p>
                  )}
                </section>
              )}
            </>
          ) : (
            <section className="sa-sheet-section">
              <h3>{t('1. 指定字段和值')}</h3>
              <label>
                {t('字段')}{' '}
                <select
                  value={field}
                  onChange={(e) => {
                    setField(e.target.value)
                    setValue('')
                    reset()
                  }}
                >
                  <option value="">{t('请选择')}</option>
                  {fields.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name} · {t(fieldLabels[f.type])}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t('新值')}
                {chosen?.type === 'node' || chosen?.type === 'select' ? (
                  <select value={value} onChange={(e) => newValue(e.target.value)}>
                    <option value="">{chosen.type === 'node' ? t('清除完成标记') : t('清空原值')}</option>
                    {chosen.type === 'node' ? (
                      <option value="done">{t('已完成')}</option>
                    ) : (
                      chosen.options?.map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))
                    )}
                  </select>
                ) : (
                  <input
                    type={chosen?.type === 'date' ? 'date' : 'text'}
                    value={value}
                    disabled={!chosen}
                    inputMode={chosen?.type === 'money' || chosen?.type === 'number' ? 'decimal' : undefined}
                    placeholder={chosen ? t('留空会清除已有值') : t('请先选择字段')}
                    onChange={(e) => newValue(e.target.value)}
                  />
                )}
              </label>
              <p>{t('空值会清除原有内容，需另行确认。已办结行须先重开并保存。')}</p>
            </section>
          )}
          {(mode === 'update' || table) && (
            <section className="sa-sheet-section">
              <h3 tabIndex={-1} ref={rowHeading}>
                {t('{n}. 选择行', { n: mode === 'compare' ? 3 : 2 })}
              </h3>
              <div className="sa-sheet-actions sa-batch-picks">
                <strong>{t('已选 {n} 行', { n: selected.size })}</strong>
                <button
                  type="button"
                  disabled={!pageItems.some((i) => !i.row?.closed)}
                  onClick={() =>
                    changeSelection(
                      pageItems.filter((i) => !i.row?.closed).map((i) => i.key),
                      true,
                    )
                  }
                >
                  {t('选择本页')}
                </button>
                <button
                  type="button"
                  disabled={!pageItems.some((i) => selected.has(i.key))}
                  onClick={() =>
                    changeSelection(
                      pageItems.map((i) => i.key),
                      false,
                    )
                  }
                >
                  {t('取消本页')}
                </button>
                <button
                  type="button"
                  disabled={!selected.size}
                  onClick={() => changeSelection([...selected], false)}
                >
                  {t('清空选择')}
                </button>
              </div>
              <p>{t('跨页保留选择。选择本页会跳过已办结行。仅更新已选字段。')}</p>
              <div className="sa-sheet-table">
                <table>
                  <thead>
                    <tr>
                      <th>{t('选择')}</th>
                      <th>{t('编号')}</th>
                      <th>{t('状态与差异')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageItems.map((item) => (
                      <tr key={item.key}>
                        <td>
                          <input
                            aria-label={t('选择 {code}', { code: item.row?.code || item.cells[code] })}
                            type="checkbox"
                            disabled={item.row?.closed}
                            checked={selected.has(item.key)}
                            onChange={(e) => changeSelection([item.key], e.target.checked)}
                          />
                        </td>
                        <td>
                          {item.row?.code || item.cells[code]} ·{' '}
                          {item.row?.name || (name >= 0 ? item.cells[name] : '')}
                        </td>
                        <td>
                          {t(item.status)}
                          {item.row?.closed && t(' · 已办结，请先重开并保存')}
                          {mode === 'compare' &&
                            item.row &&
                            name >= 0 &&
                            item.row.name !== (item.cells[name] || '').trim() && (
                              <div>
                                {t('标题：{before} → {after}', {
                                  before: display(item.row.name),
                                  after: display((item.cells[name] || '').trim()),
                                })}
                              </div>
                            )}
                          {mode === 'compare' &&
                            item.row &&
                            mapping.map((id, col) =>
                              id && (item.row!.values[id] || '') !== (item.cells[col] || '') ? (
                                <div key={id}>
                                  {fields.find((f) => f.id === id)?.name}：
                                  {cellText(id, item.row!.values[id] || '')} →{' '}
                                  {cellText(id, item.cells[col] || '')}
                                </div>
                              ) : null,
                            )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {countPages > 1 && (
                <div className="sa-sheet-actions">
                  <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>
                    {t('上一页')}
                  </button>
                  {t('第 {page} / {pages} 页', { page: page + 1, pages: countPages })}
                  <button type="button" disabled={page + 1 >= countPages} onClick={() => setPage(page + 1)}>
                    {t('下一页')}
                  </button>
                </div>
              )}
            </section>
          )}
          {preview && (
            <section className="sa-sheet-section">
              <h3 tabIndex={-1} ref={reviewHeading}>
                {t('{n}. 确认预览', { n: mode === 'compare' ? 4 : 3 })}
              </h3>
              <p>
                {t('将修改 {cells} 个单元格，新增 {rows} 行。原案、关联、未选字段和历史报送不变。', {
                  cells: preview.cells.length,
                  rows: preview.additions,
                })}
              </p>
              {preview.cells.length > 0 && (
                <div className="sa-sheet-table">
                  <table>
                    <thead>
                      <tr>
                        <th>{t('编号')}</th>
                        <th>{t('字段')}</th>
                        <th>{t('原值')}</th>
                        <th>{t('新值')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.cells.slice(previewPage * PAGE, (previewPage + 1) * PAGE).map((c) => (
                        <tr key={c.rowId + ':' + c.fieldId}>
                          <td>{c.code}</td>
                          <td>
                            {c.fieldId === '$name' ? t('标题') : fields.find((f) => f.id === c.fieldId)?.name}
                          </td>
                          <td>{cellText(c.fieldId, c.before)}</td>
                          <td>
                            <strong>{cellText(c.fieldId, c.after)}</strong>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {preview.cells.length > PAGE && (
                <div className="sa-sheet-actions">
                  <button
                    type="button"
                    disabled={previewPage === 0}
                    onClick={() => setPreviewPage(previewPage - 1)}
                  >
                    {t('上一页')}
                  </button>
                  {t('第 {page} / {pages} 页', {
                    page: previewPage + 1,
                    pages: Math.ceil(preview.cells.length / PAGE),
                  })}
                  <button
                    type="button"
                    disabled={(previewPage + 1) * PAGE >= preview.cells.length}
                    onClick={() => setPreviewPage(previewPage + 1)}
                  >
                    {t('下一页')}
                  </button>
                </div>
              )}
              {payload.additions.length > 0 && (
                <div>
                  <h4>{t('新增行明细（不关联案卷）')}</h4>
                  {payload.additions.slice(additionPage * PAGE, (additionPage + 1) * PAGE).map((row) => (
                    <div key={row.id}>
                      <strong>
                        {row.code} · {row.name}
                      </strong>
                      {Object.entries(row.values).map(([id, val]) => (
                        <div key={id}>
                          {fields.find((f) => f.id === id)?.name}：{cellText(id, val)}
                        </div>
                      ))}
                    </div>
                  ))}
                  {payload.additions.length > PAGE && (
                    <div className="sa-sheet-actions">
                      <button
                        type="button"
                        disabled={additionPage === 0}
                        onClick={() => setAdditionPage(additionPage - 1)}
                      >
                        {t('上一页')}
                      </button>
                      {t('第 {page} / {pages} 页', {
                        page: additionPage + 1,
                        pages: Math.ceil(payload.additions.length / PAGE),
                      })}
                      <button
                        type="button"
                        disabled={(additionPage + 1) * PAGE >= payload.additions.length}
                        onClick={() => setAdditionPage(additionPage + 1)}
                      >
                        {t('下一页')}
                      </button>
                    </div>
                  )}
                </div>
              )}
              {needsClear && (
                <label className="sa-sheet-check sa-batch-clear">
                  <input
                    type="checkbox"
                    checked={clearConfirmed}
                    onChange={(e) => setClearConfirmed(e.target.checked)}
                  />{' '}
                  {t('我已核对空值将清除原有内容')}
                </label>
              )}
            </section>
          )}
          {error && (
            <p ref={errorMessage} tabIndex={-1} role="alert" className="sa-sheet-error">
              {typeof error === 'string'
                ? error
                : 'comparison' in error
                  ? t(comparison.errors[0] || '')
                  : (error.prefix || '') + t(error.key, error.values)}
            </p>
          )}
        </fieldset>
      </div>
      <footer className="sa-sheet-footer sa-batch-footer">
        <span role="status">
          {preview
            ? needsClear && !clearConfirmed
              ? t('请先核对清空的内容')
              : t('请核对预览后再更新')
            : selected.size
              ? t('已选 {n} 行', { n: selected.size })
              : mode === 'compare' && !table
                ? t('请先读取清册')
                : t('请先选择要处理的行')}
        </span>
        <button onClick={close} disabled={busy}>
          {t('取消')}
        </button>
        <button
          type="button"
          disabled={busy || !selected.size || (mode === 'update' && !chosen)}
          className={!preview ? 'sa-sheet-primary' : undefined}
          onClick={() => (preview ? reveal(rowHeading.current) : void runPreview())}
        >
          {preview ? t('返回选行') : t('预览所选')}
        </button>
        <button
          className={preview ? 'sa-sheet-primary' : undefined}
          disabled={busy || !preview || (needsClear && !clearConfirmed)}
          onClick={() => void submit()}
        >
          {t('确认更新')}
        </button>
      </footer>
    </Modal>
  )
}
