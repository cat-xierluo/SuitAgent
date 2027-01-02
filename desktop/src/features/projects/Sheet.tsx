import { t, locale } from '../../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from '../../shared'
import { fieldLabels } from './types'
import type { Field, FieldType, Row, SheetProps, Intake } from './types'
import {
  type UiError,
  SheetError,
  delimiterForFile,
  type Delimiter,
  type DelimiterSelection,
  inferType,
  invalidValue,
  MAX_BYTES,
  parseDelimitedSheet,
  type Table,
} from './sheet-parser'
import './sheet.css'

type Mapping = {
  target: string
  name: string
  type: FieldType
  options: string
  required: boolean
  id: string
}

const example =
  '编号\t标题\t通知金额\t办理进度\n17\t青禾示例一\t1200\t待核回单\n18\t青禾示例二\t1200\t已核回单\n19\t青禾示例三\t\t待找卷'
const optionList = (s: string) =>
  s
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)

const encodeWorkbook = (buffer: ArrayBuffer) => {
  const bytes = new Uint8Array(buffer)
  let raw = ''
  for (let i = 0; i < bytes.length; i += 16384) raw += String.fromCharCode(...bytes.subarray(i, i + 16384))
  return btoa(raw)
}
type Book = { filename: string; base64: string; sheets: string[] }
export default function Sheet({ project, close, apply, execute }: SheetProps) {
  const [book, setBook] = useState<Book>()
  const [sheet, chooseSheet] = useState('')
  const [parsing, parse] = useState(false)
  const [text, setText] = useState('')
  const [delimiter, setDelimiter] = useState<DelimiterSelection>('auto')
  const [fileDelimiter, setFileDelimiter] = useState<Delimiter>()
  const [table, setTable] = useState<Table | null>(null)
  const [maps, setMaps] = useState<Mapping[]>([])
  const [code, setCode] = useState(0)
  const [name, setName] = useState(1)
  const [error, setError] = useState<string | UiError>('')
  const [busy, setBusy] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const fileVersion = useRef(0)
  const submitting = useRef(false)
  const submission = useRef<{ data: string; payload: Intake } | undefined>(undefined)
  useEffect(() => setConfirmed(false), [project.id, project.revision])
  const replaceText = (value: string, choice: DelimiterSelection = delimiter, resetFile = false) => {
    fileVersion.current++
    setBook(undefined)
    chooseSheet('')
    parse(false)
    setText(value)
    setDelimiter(choice)
    if (resetFile) setFileDelimiter(undefined)
    setTable(null)
    setConfirmed(false)
    setError('')
  }
  const prepare = async () => {
    const version = ++fileVersion.current
    parse(true)
    setConfirmed(false)
    try {
      const parsed = book
        ? (await execute<{ table: Table }>('project.preview', { base64: book.base64, sheet })).table
        : parseDelimitedSheet(text, delimiter, fileDelimiter)
      if (version !== fileVersion.current) return
      if (parsed.headers.length < 2) {
        setTable(null)
        setError({ key: '至少需要编号和标题两列，请检查分隔符。' })
        return
      }
      const firstCode = parsed.headers.findIndex((h) => /^(编号|清册编号|业务编号|code)$/i.test(h.trim()))
      const firstName = parsed.headers.findIndex((h) => /^(标题|名称|案件名称|name)$/i.test(h.trim()))
      const c = firstCode >= 0 ? firstCode : 0
      const n = firstName >= 0 && firstName !== c ? firstName : c === 0 ? 1 : 0
      setCode(c)
      setName(n)
      setMaps(
        parsed.headers.map((header, index) => {
          const matches = project.fields.filter((field) => field.name === header.trim())
          return {
            target: matches.length === 1 ? `field:${matches[0].id}` : 'new',
            name: header.trim(),
            type: inferType(
              header,
              parsed.rows.map((r) => r[index]),
            ),
            options: '',
            required: false,
            id: crypto.randomUUID(),
          }
        }),
      )
      setTable(parsed)
      setConfirmed(false)
      setError('')
    } catch (e) {
      if (version !== fileVersion.current) return
      setTable(null)
      setError(
        e instanceof Error && !book
          ? (e instanceof SheetError ? e.issue : undefined) ||
              (e.message === '至少需要编号和标题两列，请检查分隔符。' ? { key: e.message } : e.message)
          : e instanceof Error
            ? e.message
            : String(e),
      )
    } finally {
      if (version === fileVersion.current) parse(false)
    }
  }
  const readFile = async (file: File | undefined) => {
    if (!file) return
    const version = ++fileVersion.current
    setBook(undefined)
    chooseSheet('')
    setText('')
    setDelimiter('auto')
    setFileDelimiter(undefined)
    parse(false)
    setTable(null)
    setConfirmed(false)
    setError('')
    if (!/\.(xlsx|csv|tsv|txt)$/i.test(file.name)) {
      setError({ key: '请选择 XLSX 工作簿或 UTF-8 编码的 CSV、TSV 文件。' })
      return
    }
    if (file.size > MAX_BYTES) {
      setError({ key: '文件超过 2 MB，请拆分后导入。' })
      return
    }
    parse(true)
    try {
      const bytes = await file.arrayBuffer()
      if (version !== fileVersion.current) return
      if (/\.xlsx$/i.test(file.name)) {
        const base64 = encodeWorkbook(bytes)
        const { sheets } = await execute<{ sheets: string[] }>('project.preview', { base64 })
        if (version !== fileVersion.current) return
        if (!sheets?.length) {
          setError({ key: '未找到可用的工作表。' })
          return
        }
        setBook({ base64, filename: file.name, sheets })
        chooseSheet(sheets[0])
        return
      }
      const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      setText(content)
      const supplied = delimiterForFile(file.name)
      setFileDelimiter(supplied === 'auto' ? undefined : supplied)
      setDelimiter(supplied === 'auto' ? 'auto' : 'file')
    } catch (e) {
      if (version === fileVersion.current)
        setError(
          e instanceof TypeError
            ? { key: '读取失败，请确认文件为 UTF-8 编码。' }
            : e instanceof Error
              ? e.message
              : String(e),
        )
    } finally {
      if (version === fileVersion.current) parse(false)
    }
  }
  const updateMap = (i: number, patch: Partial<Mapping>) => {
    setMaps((old) => old.map((m, idx) => (idx === i ? { ...m, ...patch } : m)))
    setConfirmed(false)
  }
  const result = useMemo(() => {
    const errors: string[] = [],
      fields: Field[] = [],
      rows: Row[] = []
    if (!table) return { errors, fields, rows }
    if (code === name) errors.push('编号列和标题列不能相同。')
    const active = maps
      .map((map, i) => ({ map, i }))
      .filter(({ i, map }) => i !== code && i !== name && map.target !== 'ignore')
    const used = new Set<string>()
    for (const { map, i } of active) {
      if (map.target === 'new') {
        if (!map.name.trim()) errors.push(t('第 {n} 列：新字段名称不能为空。', { n: i + 1 }))
        if (map.type === 'node' && map.required && project.rows.some((row) => row.closed))
          errors.push(t('第 {n} 列：项目已有办结行，请先重开这些行，再新增必经节点。', { n: i + 1 }))
        const options = optionList(map.options)
        if (map.type === 'select' && (!options.length || new Set(options).size !== options.length))
          errors.push(t('第 {n} 列：选项不能为空或重复。', { n: i + 1 }))
        fields.push({
          id: map.id,
          name: map.name.trim(),
          type: map.type,
          ...(map.type === 'select' ? { options } : {}),
          ...(map.type === 'node' ? { required: map.required } : {}),
        })
      } else {
        const id = map.target.slice(6)
        if (!project.fields.some((f) => f.id === id))
          errors.push(t('第 {n} 列：目标字段不存在。', { n: i + 1 }))
        if (used.has(id)) errors.push(t('第 {n} 列：同一字段不能映射多列。', { n: i + 1 }))
        used.add(id)
      }
    }
    if (project.rows.length + table.rows.length > 3000)
      errors.push('导入后将超过 3000 行，请拆分为多个专项。')
    if (project.fields.length + fields.length > 80)
      errors.push('导入后将超过 80 个字段，请忽略不需要的列或改为映射已有字段。')
    const names = [...project.fields, ...fields].map((f) => f.name.trim())
    if (new Set(names).size !== names.length) errors.push('字段名称重复，请修改映射或更名。')
    const seen = new Map(project.rows.map((r) => [r.code, t('项目已有行')]))
    table.rows.forEach((cells, index) => {
      const line = table.lines[index],
        rowCode = (cells[code] ?? '').trim(),
        rowName = (cells[name] ?? '').trim()
      if (!rowCode) errors.push(t('第 {line} 行，第 {col} 列：编号不能为空。', { line, col: code + 1 }))
      else if (seen.has(rowCode))
        errors.push(
          t('第 {line} 行，第 {col} 列：编号「{code}」重复（{where}）。', {
            line,
            col: code + 1,
            code: rowCode,
            where: seen.get(rowCode) || '',
          }),
        )
      else seen.set(rowCode, t('第 {line} 行', { line }))
      if (!rowName) errors.push(t('第 {line} 行，第 {col} 列：标题不能为空。', { line, col: name + 1 }))
      const values: Record<string, string> = {}
      for (const { map, i } of active) {
        const field =
          map.target === 'new'
            ? fields.find((f) => f.id === map.id)
            : project.fields.find((f) => `field:${f.id}` === map.target)
        if (!field) continue
        const raw = cells[i] ?? '',
          value = field.type === 'text' ? raw : raw.trim()
        const invalid = invalidValue(field.type, value, field.options)
        if (invalid)
          errors.push(
            t('第 {line} 行，第 {col} 列「{header}」：{error}。', {
              line,
              col: i + 1,
              header: table.headers[i] || t('未命名'),
              error: t(invalid),
            }),
          )
        values[field.id] = value
      }
      rows.push({ id: '', code: rowCode, name: rowName, matterId: '', values, closed: false })
    })
    return { errors, fields, rows }
  }, [table, maps, code, name, project, locale()])
  const submit = async () => {
    if (!table || result.errors.length || !confirmed || submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const data = JSON.stringify([project.id, project.revision, result.fields, result.rows])
      if (submission.current?.data !== data)
        submission.current = {
          data,
          payload: {
            fields: result.fields,
            rows: result.rows.map((row) => ({ ...row, id: crypto.randomUUID() })),
          },
        }
      await apply(submission.current.payload)
      close()
    } catch (e) {
      setError({ key: '导入未完成：{error}', values: { error: e instanceof Error ? e.message : String(e) } })
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  return (
    <Modal
      title={t('导入清册')}
      subtitle={t('向「{name}」新增项目行', { name: project.name })}
      close={close}
      blocked={busy}
      wide
    >
      <div className="sa-sheet-body sa-scroll">
        <fieldset disabled={busy} className="sa-sheet-form">
          <section className="sa-sheet-section">
            <div className="sa-sheet-heading">
              <div>
                <h3>{t('1. 放入表格')}</h3>
                <p>
                  {t(
                    '首行是表头。支持 XLSX、Excel 粘贴、UTF-8 CSV 或 TSV。最多 2 MB、3000 行、100 列。每个专项最多 80 个字段。',
                  )}
                </p>
              </div>
              <button
                type="button"
                className="sa-sheet-link"
                onClick={() => replaceText(example, '\t', true)}
              >
                {t('填入 17、18、19 虚构示例')}
              </button>
            </div>
            {book ? (
              <div className="sa-sheet-book">
                <strong>{book.filename}</strong>
                <label>
                  {t('工作表')}{' '}
                  <select
                    aria-label={t('工作表')}
                    disabled={parsing}
                    value={sheet}
                    onChange={(e) => {
                      chooseSheet(e.currentTarget.value)
                      setTable(null)
                      setError('')
                      setConfirmed(false)
                    }}
                  >
                    {book.sheets.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </label>
                <button className="sa-sheet-link" type="button" onClick={() => replaceText('', 'auto', true)}>
                  {t('移除工作簿')}
                </button>
              </div>
            ) : (
              <textarea
                aria-label={t('粘贴表格')}
                value={text}
                onChange={(e) => replaceText(e.target.value)}
                placeholder={t('在此粘贴含表头的表格')}
                rows={4}
              />
            )}
            <div className="sa-sheet-actions">
              {!book && (
                <label>
                  {t('表格分隔符')}{' '}
                  <select
                    aria-label={t('表格分隔符')}
                    value={delimiter}
                    disabled={parsing}
                    onChange={(e) => {
                      setDelimiter(e.currentTarget.value as DelimiterSelection)
                      setTable(null)
                      setConfirmed(false)
                      setError('')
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
                {t('选择 XLSX / CSV / TSV 文件')}
                <input
                  type="file"
                  accept=".xlsx,.csv,.tsv,.txt,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  onChange={(e) => {
                    void readFile(e.target.files?.[0])
                    e.currentTarget.value = ''
                  }}
                />
              </label>
              <button
                type="button"
                className="sa-sheet-secondary"
                onClick={() => void prepare()}
                disabled={parsing || (!book && !text.trim())}
              >
                {parsing ? t('正在读取…') : t('解析并预演')}
              </button>
              <span>
                {book
                  ? t('请核对工作表、数字格式、编号和日期。含公式或合并单元格时，请先在 Excel 中复制显示值。')
                  : t('保留编号前导零时，请将 Excel 编号列设为文本。')}
              </span>
            </div>
          </section>
          {table && (
            <>
              <section className="sa-sheet-section">
                <h3>{t('2. 对照列')}</h3>
                <p>{t('编号必须在本项目内唯一。其他列可关联已有字段、新建字段或忽略；不会覆盖已有行。')}</p>
                <div className="sa-sheet-identifiers">
                  <label>
                    {t('编号列')}
                    <select
                      value={code}
                      onChange={(e) => {
                        setCode(Number(e.target.value))
                        setConfirmed(false)
                      }}
                    >
                      {table.headers.map((h, i) => (
                        <option value={i} key={i}>
                          {i + 1}. {h || t('未命名')}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {t('标题列')}
                    <select
                      value={name}
                      onChange={(e) => {
                        setName(Number(e.target.value))
                        setConfirmed(false)
                      }}
                    >
                      {table.headers.map((h, i) => (
                        <option value={i} key={i}>
                          {i + 1}. {h || t('未命名')}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="sa-sheet-mappings">
                  {maps.map((map, i) =>
                    i === code || i === name ? null : (
                      <div className="sa-sheet-map" key={i}>
                        <div>
                          <strong>
                            {i + 1}. {table.headers[i] || t('未命名')}
                          </strong>
                          <small>
                            {t('示例：{value}', {
                              value: table.rows.find((row) => row[i]?.trim())?.[i] || t('空'),
                            })}
                          </small>
                        </div>
                        <label>
                          {t('导入到')}
                          <select
                            value={map.target}
                            onChange={(e) => updateMap(i, { target: e.target.value })}
                          >
                            <option value="new">{t('新建字段')}</option>
                            <option value="ignore">{t('忽略此列')}</option>
                            {project.fields.map((f) => (
                              <option key={f.id} value={`field:${f.id}`}>
                                {f.name}
                                {f.hidden ? t('（已隐藏）') : ''} · {t(fieldLabels[f.type])}
                              </option>
                            ))}
                          </select>
                        </label>
                        {map.target === 'new' && (
                          <>
                            <label>
                              {t('字段名称')}
                              <input
                                value={map.name}
                                onChange={(e) => updateMap(i, { name: e.target.value })}
                              />
                            </label>
                            <label>
                              {t('类型')}
                              <select
                                value={map.type}
                                onChange={(e) => updateMap(i, { type: e.target.value as FieldType })}
                              >
                                {Object.entries(fieldLabels).map(([type, label]) => (
                                  <option key={type} value={type}>
                                    {t(label)}
                                  </option>
                                ))}
                              </select>
                            </label>
                            {map.type === 'select' && (
                              <label className="sa-sheet-extra">
                                {t('可选值（每行一个）')}
                                <textarea
                                  rows={2}
                                  value={map.options}
                                  onChange={(e) => updateMap(i, { options: e.target.value })}
                                />
                              </label>
                            )}
                            {map.type === 'node' && (
                              <label className="sa-sheet-check">
                                <input
                                  type="checkbox"
                                  checked={map.required}
                                  onChange={(e) => updateMap(i, { required: e.target.checked })}
                                />
                                {t('办结必经（留空为未完成，done 为完成）')}
                              </label>
                            )}
                          </>
                        )}
                        {map.target.startsWith('field:') && (
                          <small className="sa-sheet-extra">
                            {t('按已有字段类型及选项校验；节点只接受 done 或空值。')}
                          </small>
                        )}
                      </div>
                    ),
                  )}
                </div>
              </section>
              <section className="sa-sheet-section">
                <h3>{t('3. 检查预览')}</h3>
                <p>
                  {t('将新增 {rows} 行、{fields} 个字段。所有行暂未关联案卷，需之后人工核对。', {
                    rows: table.rows.length,
                    fields: result.fields.length,
                  })}
                </p>
                {result.errors.length > 0 && (
                  <div className="sa-sheet-errors" role="alert">
                    <strong>
                      {t('有 {n} 处问题，请修改原表或调整映射后重新检查：', { n: result.errors.length })}
                    </strong>
                    <ul>
                      {result.errors.slice(0, 30).map((item, i) => (
                        <li key={i}>{t(item)}</li>
                      ))}
                    </ul>
                    {result.errors.length > 30 && (
                      <p>{t('另有 {n} 处未展开。', { n: result.errors.length - 30 })}</p>
                    )}
                  </div>
                )}
                <div className="sa-sheet-table">
                  <table>
                    <thead>
                      <tr>
                        <th>{t('原行')}</th>
                        {table.headers.map((h, i) => (
                          <th key={i}>
                            {h || t('未命名列 {n}', { n: i + 1 })}
                            {i === code
                              ? t('（编号）')
                              : i === name
                                ? t('（标题）')
                                : maps[i]?.target === 'ignore'
                                  ? t('（忽略）')
                                  : ''}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {table.rows.slice(0, 50).map((row, idx) => (
                        <tr key={idx}>
                          <td>{table.lines[idx]}</td>
                          {row.map((v, i) => (
                            <td key={i}>{v || '—'}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {table.rows.length > 50 && (
                  <p>{t('仅展示前 50 行，校验覆盖全部 {n} 行。', { n: table.rows.length })}</p>
                )}
                <label className="sa-sheet-check">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  {t('我已核对编号、标题、字段映射及未关联案卷的情况，确认新增。')}
                </label>
              </section>
            </>
          )}
        </fieldset>
        {error && (
          <p className="sa-sheet-error" role="alert">
            {typeof error === 'string' ? error : (error.prefix || '') + t(error.key, error.values)}
          </p>
        )}
      </div>
      <footer className="sa-sheet-footer">
        <button type="button" className="sa-sheet-secondary" onClick={close} disabled={busy}>
          {t('取消')}
        </button>
        <button
          type="button"
          className="sa-sheet-primary"
          onClick={() => void submit()}
          disabled={busy || parsing || !table || !!result.errors.length || !confirmed}
        >
          {busy ? t('正在导入…') : t('确认导入')}
        </button>
      </footer>
    </Modal>
  )
}
