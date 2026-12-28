import { locale, t } from '../../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { save as saveDialog } from '@tauri-apps/plugin-dialog'
import { Modal } from '../../shared'
import type { Features } from '../../types'
import type { Project, Row } from './types'

type Column = { id: string; name: string }
type ReportRow = { id: string; code: string; name: string; missing: string; values: Record<string, string> }
type Snapshot = {
  projectId: string
  projectName: string
  revision: number
  recipient: string
  deadline: string
  columns: Column[]
  rows: ReportRow[]
  previousId: string | null
}
type Preview = { previewId: string; snapshot: Snapshot }
type Report = {
  id: string
  version: number
  createdAt: string
  sha256: string
  status: string
  snapshot: Snapshot
}
type Summary = Pick<Report, 'id' | 'version' | 'createdAt' | 'sha256' | 'status'> & {
  recipient: string
  deadline: string
  rowCount: number
  revision: number
}
const errorText = (e: unknown) =>
  e instanceof Error ? e.message : typeof e === 'string' ? e : JSON.stringify(e)

// Display only contract-owned labels in the selected language. Frozen report values are immutable.
function deliveryStatus(value: string) {
  return value === '未发送' ? t('未发送') : value
}
function frozenAt(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.valueOf())) return iso
  return date.toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'long' })
}
function linkStatus(value: string) {
  return ['缺卷', '不可用', '已关联'].includes(value) ? t(value) : value
}
function Changes({ before, after }: { before: Snapshot; after: Snapshot }) {
  const [page, setPage] = useState(0)
  useEffect(() => setPage(0), [before, after])
  const oldRows = new Map(before.rows.map((r) => [r.id, r]))
  const newRows = new Map(after.rows.map((r) => [r.id, r]))
  const oldColumns = new Map(before.columns.map((c) => [c.id, c]))
  const newColumns = new Map(after.columns.map((c) => [c.id, c]))
  const addedRows = after.rows.filter((r) => !oldRows.has(r.id))
  const removedRows = before.rows.filter((r) => !newRows.has(r.id))
  const addedColumns = after.columns.filter((c) => !oldColumns.has(c.id))
  const removedColumns = before.columns.filter((c) => !newColumns.has(c.id))
  const renamed = after.columns.filter((c) => oldColumns.has(c.id) && oldColumns.get(c.id)?.name !== c.name)
  const changes: { row: string; field: string; old: string; current: string }[] = []
  for (const row of after.rows) {
    const old = oldRows.get(row.id)
    if (!old) continue
    for (const [field, a, b] of [
      [t('编号'), old.code, row.code],
      [t('标题'), old.name, row.name],
      [t('缺卷状态'), linkStatus(old.missing), linkStatus(row.missing)],
      ...after.columns
        .filter((c) => oldColumns.has(c.id))
        .map((c) => [c.name, old.values[c.id] || '', row.values[c.id] || '']),
    ]) {
      if (a !== b) changes.push({ row: row.code, field, old: a, current: b })
    }
  }
  return (
    <section className="pr-report-changes" aria-label={t('与上期对照')}>
      <h3>{t('与上期对照')}</h3>
      <p>
        {t(
          '新增 {addedRows} 行 · 减少 {removedRows} 行 · 新增 {addedColumns} 列 · 减少 {removedColumns} 列 · 改名 {renamed} 列 · {changes} 处值变化',
          {
            addedRows: addedRows.length,
            removedRows: removedRows.length,
            addedColumns: addedColumns.length,
            removedColumns: removedColumns.length,
            renamed: renamed.length,
            changes: changes.length,
          },
        )}
      </p>
      {!!addedRows.length && (
        <p>{t('新增行：{items}', { items: addedRows.map((r) => r.code).join('、') })}</p>
      )}
      {!!removedRows.length && (
        <p>{t('减少行：{items}', { items: removedRows.map((r) => r.code).join('、') })}</p>
      )}
      {!!addedColumns.length && (
        <p>{t('新增列：{items}', { items: addedColumns.map((c) => c.name).join('、') })}</p>
      )}
      {!!removedColumns.length && (
        <p>{t('减少列：{items}（不带入旧值）', { items: removedColumns.map((c) => c.name).join('、') })}</p>
      )}
      {!!renamed.length && (
        <p>
          {t('表头改名：{items}', {
            items: renamed.map((c) => `${oldColumns.get(c.id)?.name} → ${c.name}`).join('、'),
          })}
        </p>
      )}
      {!!changes.length && (
        <details>
          <summary>{t('查看 {n} 处值变化', { n: changes.length })}</summary>
          <div className="pr-report-scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('编号')}</th>
                  <th>{t('字段')}</th>
                  <th>{t('上期')}</th>
                  <th>{t('本期')}</th>
                </tr>
              </thead>
              <tbody>
                {changes.slice(page * 50, (page + 1) * 50).map((c, i) => (
                  <tr key={i}>
                    <td>{c.row}</td>
                    <td>{c.field}</td>
                    <td>{c.old || t('（空）')}</td>
                    <td>{c.current || t('（空）')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {changes.length > 50 && (
            <div className="pr-report-actions">
              <button disabled={page === 0} onClick={() => setPage(page - 1)}>
                {t('上一页变化')}
              </button>
              <span>
                {t('第 {page} / {pages} 页', { page: page + 1, pages: Math.ceil(changes.length / 50) })}
              </span>
              <button disabled={(page + 1) * 50 >= changes.length} onClick={() => setPage(page + 1)}>
                {t('下一页变化')}
              </button>
            </div>
          )}
        </details>
      )}
    </section>
  )
}

function Contents({ snapshot }: { snapshot: Snapshot }) {
  const [page, setPage] = useState(0)
  useEffect(() => setPage(0), [snapshot])
  return (
    <>
      <p className="pr-report-meta">
        {t(
          '收件方：{recipient} · 截止日：{deadline} · 项目修订 {revision} · {rows} 行 · 缺卷或不可用 {missing} 行',
          {
            recipient: snapshot.recipient,
            deadline: snapshot.deadline,
            revision: snapshot.revision,
            rows: snapshot.rows.length,
            missing: snapshot.rows.filter((r) => r.missing !== '已关联').length,
          },
        )}
      </p>
      <div className="pr-report-scroll" tabIndex={0} aria-label={t('冻结内容表格，可横向滚动')}>
        <table>
          <thead>
            <tr>
              <th>{t('编号')}</th>
              <th>{t('标题')}</th>
              {snapshot.columns.map((c) => (
                <th key={c.id}>{c.name}</th>
              ))}
              <th>{t('缺卷状态')}</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.rows.slice(page * 30, (page + 1) * 30).map((r) => (
              <tr key={r.id}>
                <td>{r.code}</td>
                <td>{r.name}</td>
                {snapshot.columns.map((c) => (
                  <td key={c.id}>{r.values[c.id]}</td>
                ))}
                <td>{linkStatus(r.missing)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {snapshot.rows.length > 30 && (
        <div className="pr-report-actions">
          <button disabled={page === 0} onClick={() => setPage(page - 1)}>
            {t('上一页')}
          </button>
          <span>
            {t('第 {page} / {pages} 页', { page: page + 1, pages: Math.ceil(snapshot.rows.length / 30) })}
          </span>
          <button disabled={(page + 1) * 30 >= snapshot.rows.length} onClick={() => setPage(page + 1)}>
            {t('下一页')}
          </button>
        </div>
      )}
    </>
  )
}

export default function Reports({
  project,
  rows,
  execute,
  close,
}: {
  project: Project
  rows: Row[]
  execute: Features['execute']
  close: () => void
}) {
  const [recipient, setRecipient] = useState('')
  const [deadline, setDeadline] = useState('')
  const [list, setList] = useState<Summary[]>([])
  const [loaded, setLoaded] = useState(false)
  const [message, setMessage] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [fingerprint, setFingerprint] = useState('')
  const [selected, setSelected] = useState<Report>()
  const [previous, setPrevious] = useState<Report>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const selection = useMemo(
    () => ({
      id: project.id,
      revision: project.revision,
      rowIds: rows.map((r) => r.id),
      fieldIds: project.fields.filter((f) => !f.hidden).map((f) => f.id),
      recipient,
      deadline,
    }),
    [project, rows, recipient, deadline],
  )
  const signature = JSON.stringify(selection)
  useEffect(() => {
    if (preview && fingerprint !== signature) {
      setPreview(undefined)
      setPrevious(undefined)
      setMessage('选择或对象已变化，请重新预演。')
    }
  }, [signature, fingerprint, preview])
  const run = async (fn: () => Promise<void>) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await fn()
    } catch (e) {
      setError(errorText(e))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  const refresh = async () => {
    setList(await execute<Summary[]>('project.report.list', { id: project.id }))
    setLoaded(true)
  }
  useEffect(() => {
    void run(refresh)
  }, [project.id])
  const detail = async (id: string) => {
    const item = await execute<Report>('project.report.get', { id: project.id, reportId: id })
    const prior = item.snapshot.previousId
      ? await execute<Report>('project.report.get', { id: project.id, reportId: item.snapshot.previousId })
      : undefined
    setSelected(item)
    setPrevious(prior)
    setPreview(undefined)
  }
  const doPreview = () =>
    void run(async () => {
      const value = await execute<Preview>('project.report.preview', selection)
      const prior = value.snapshot.previousId
        ? await execute<Report>('project.report.get', { id: project.id, reportId: value.snapshot.previousId })
        : undefined
      setSelected(undefined)
      setPrevious(prior)
      setPreview(value)
      setFingerprint(signature)
    })
  const confirm = () =>
    void run(async () => {
      if (!preview || signature !== fingerprint) throw new Error('选择已变化，请重新预演。')
      const item = await execute<Report>('project.report.confirm', { previewId: preview.previewId })
      setSelected(item)
      setPreview(undefined)
      await refresh()
    })
  const exportReport = () =>
    void run(async () => {
      if (!selected) return
      const path = await saveDialog({
        title: t('另存冻结报送'),
        defaultPath: `报送-${selected.version}.xlsx`,
        filters: [{ name: t('Excel 工作簿'), extensions: ['xlsx'] }],
      })
      if (!path) return
      await execute('project.report.export', {
        id: project.id,
        reportId: selected.id,
        path: /\.xlsx$/i.test(path) ? path : path + '.xlsx',
      })
      setMessage('已另存冻结报送，请打开工作簿复核。')
    })
  const shown = selected?.snapshot || preview?.snapshot
  return (
    <Modal
      title={t('历次报送')}
      subtitle={t('{name} · 冻结留底，不会发送或修改原卷', { name: project.name })}
      close={close}
      blocked={busy}
      wide
    >
      <div className="pr-reports">
        <section>
          <h3>{t('新建报送')}</h3>
          <p>
            {t(
              '使用当前筛选的全部 {rows} 行和 {fields} 个可见字段，另含编号、标题和缺卷状态。请先保存专项修改。',
              { rows: rows.length, fields: selection.fieldIds.length },
            )}
          </p>
          <div className="pr-report-form">
            <label>
              {t('收件方')}
              <input
                disabled={busy}
                data-focus
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
              />
            </label>
            <label>
              {t('截止日')}
              <input
                disabled={busy}
                type="date"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
              />
            </label>
            <button
              disabled={busy || !rows.length || !selection.fieldIds.length || !recipient.trim() || !deadline}
              onClick={doPreview}
            >
              {t('预演本次报送')}
            </button>
          </div>
          {!rows.length && <p>{t('当前筛选没有行，请返回选择行。')}</p>}
          {!selection.fieldIds.length && <p>{t('没有可见字段，请先在专项配置中显示字段。')}</p>}
        </section>
        <section>
          <h3>{t('已冻结版本')}</h3>
          {!loaded ? (
            <p>{t('正在读取报送历史，若读取失败请关闭后重试。')}</p>
          ) : !list.length ? (
            <p>{t('还没有报送版本。预演并确认后会在此留底。')}</p>
          ) : (
            <div className="pr-report-list">
              {list.map((r) => (
                <button
                  key={r.id}
                  disabled={busy}
                  aria-pressed={selected?.id === r.id}
                  onClick={() => void run(() => detail(r.id))}
                >
                  {t('第 {version} 版 · {recipient} · {deadline} · {rows} 行 · {status}', {
                    version: r.version,
                    recipient: r.recipient,
                    deadline: r.deadline,
                    rows: r.rowCount,
                    status: deliveryStatus(r.status),
                  })}
                </button>
              ))}
            </div>
          )}
        </section>
        {message && <p role="status">{t(message)}</p>}
        {error && (
          <p role="alert" className="pr-report-error">
            {error === '选择已变化，请重新预演。' ? t('选择已变化，请重新预演。') : error}
          </p>
        )}
        {shown && (
          <section key={selected?.id ?? preview?.previewId}>
            <h3>
              {selected
                ? t('第 {version} 版 · {status}', {
                    version: selected.version,
                    status: deliveryStatus(selected.status),
                  })
                : t('预演 · 尚未冻结')}
            </h3>
            {selected && (
              <p>
                <time dateTime={selected.createdAt} title={selected.createdAt}>
                  {t('冻结时间：{time} · 内容 SHA-256：', { time: frozenAt(selected.createdAt) })}
                </time>
                <code>{selected.sha256}</code>
              </p>
            )}
            <Contents snapshot={shown} />
            {previous ? (
              <Changes before={previous.snapshot} after={shown} />
            ) : (
              <p>{t('这是第一版，没有上期可对照。')}</p>
            )}
            <div className="pr-report-actions">
              {selected ? (
                <button disabled={busy} onClick={exportReport}>
                  {t('导出冻结内容 Excel')}
                </button>
              ) : (
                <button className="pr-primary" disabled={busy || signature !== fingerprint} onClick={confirm}>
                  {t('本人确认冻结（未发送）')}
                </button>
              )}
              {!selected && signature !== fingerprint && <span>{t('选择或对象已变化，请重新预演。')}</span>}
            </div>
          </section>
        )}
      </div>
    </Modal>
  )
}
