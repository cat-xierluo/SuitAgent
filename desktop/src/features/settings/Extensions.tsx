import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { t } from '../../i18n'
import { errorText } from '../../model'
import type { Features } from '../../types'
import {
  checkPreview,
  versionNote,
  itemName,
  itemSummary,
  type Catalog,
  type Item,
  type Content as Document,
} from '../extensions'
import './extensions.css'

type Action = 'install' | 'enable' | 'disable' | 'update' | 'rollback' | 'uninstall'
type Plan = {
  token: string
  version: string
  permissions: string[]
  changes: string
  sha256: string
  installed: string | null
  priorChanges: string | null
  commit: string
}
const labels: Record<Action, string> = {
  install: '安装',
  enable: '启用',
  disable: '停用',
  update: '更新',
  rollback: '回退',
  uninstall: '卸载',
}

export default function Extensions({ execute, demo }: Pick<Features, 'execute'> & { demo: boolean }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [busy, setBusy] = useState(false)
  const [reading, setReading] = useState(false)
  const lock = useRef(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [tab, setTab] = useState<'discover' | 'installed' | 'updates'>('discover')
  const [kind, setKind] = useState('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [version, setVersion] = useState('')
  const [plan, setPlan] = useState<{ action: Action; item: Item; value: Plan } | null>(null)
  const [document, setDocument] = useState<Document | null>(null)
  const generation = useRef(0)
  const importGeneration = useRef(0)
  const review = useRef<HTMLElement>(null)
  const items = (catalog?.items ?? []).filter(
    (entry) =>
      (tab === 'discover' ||
        (tab === 'installed' ? !!entry.installed : !!entry.installed && entry.canUpdate)) &&
      (kind === 'all' || entry.kind === kind) &&
      `${itemName(entry)} ${itemSummary(entry)} ${entry.name} ${entry.summary} ${entry.id}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  )
  const item = items.find((entry) => entry.id === selected)
  useEffect(() => {
    if (plan || document) review.current?.scrollIntoView({ block: 'nearest' })
  }, [plan, document])
  function clearSelection() {
    importGeneration.current++
    setReading(false)
    setSelected(null)
    setPlan(null)
    setVersion('')
    setDocument(null)
    setNotice('')
    setError('')
  }
  async function run<T>(operation: () => Promise<T>, done: (result: T) => void) {
    if (lock.current) return
    importGeneration.current++
    setReading(false)
    lock.current = true
    setBusy(true)
    setError('')
    setNotice('')
    const current = generation.current
    try {
      const result = await operation()
      if (current === generation.current) done(result)
    } catch (e) {
      if (current === generation.current) setError(errorText(e))
    } finally {
      if (current === generation.current) {
        lock.current = false
        setBusy(false)
      }
    }
  }
  useEffect(() => {
    void run(() => execute<Catalog>('extensions.list', {}), setCatalog)
    return () => {
      generation.current++
      importGeneration.current++
      lock.current = false
    }
    // The component is remounted when its workspace or active section changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [execute])
  function load() {
    setDocument(null)
    setPlan(null)
    void run(() => execute<Catalog>('extensions.list', {}), setCatalog)
  }
  function refresh() {
    setVersion('')
    setDocument(null)
    setPlan(null)
    void run(
      () => execute<Catalog>('extensions.refresh', {}),
      (value) => {
        setCatalog(value)
        setNotice(t('已核对本机目录。'))
      },
    )
  }
  function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || lock.current) return
    const current = ++importGeneration.current
    setVersion('')
    setDocument(null)
    setPlan(null)
    setError('')
    setNotice('')
    if (file.size > 1024 * 1024) {
      setReading(false)
      setError(t('文件超过 1 MiB，未导入。'))
      return
    }
    setReading(true)
    void (async () => {
      try {
        const bundle = await file.text()
        if (current !== importGeneration.current || lock.current) return
        setReading(false)
        void run(
          () => execute<Catalog>('extensions.import', { bundle }),
          (value) => {
            setCatalog(value)
            setNotice(t('本机签名目录已导入。'))
          },
        )
      } catch (e) {
        if (current === importGeneration.current) {
          setReading(false)
          setError(errorText(e))
        }
      }
    })()
  }
  function prepare(action: Action) {
    if (!item || item.kind !== 'skill' || (item.example && !demo)) return
    setPlan(null)
    setDocument(null)
    const params =
      action === 'install' && version ? { id: item.id, action, version } : { id: item.id, action }
    void run(
      () => execute<Plan>('extensions.plan', params),
      (value) => setPlan({ action, item, value }),
    )
  }
  function confirm() {
    if (!plan) return
    const token = plan.value.token
    setPlan(null)
    void run(
      () => execute<Catalog>('extensions.apply', { token }),
      (value) => {
        setCatalog(value)
        setVersion('')
        setNotice(
          t(
            plan.action === 'install' || plan.action === 'update' || plan.action === 'rollback'
              ? '版本已保存，请手动启用。'
              : plan.action === 'enable'
                ? '已启用，可在首页的「技能指引」中使用。'
                : '操作已完成。',
          ),
        )
      },
    )
  }
  function use() {
    if (!item || (item.example && !demo)) return
    setPlan(null)
    setDocument(null)
    void run(() => execute<Document>('extensions.use', { id: item.id }), setDocument)
  }
  function copy() {
    if (!document || !item || !catalog) return
    const current = generation.current
    void run(
      async () => {
        let fresh: Document
        try {
          fresh = await checkPreview(execute, demo, { item, catalog, content: document })
        } catch (error) {
          if (generation.current === current) setDocument(null)
          throw error
        }
        if (generation.current !== current) return
        try {
          await navigator.clipboard.writeText(fresh.content)
        } catch (error) {
          throw new Error(t('复制失败，请手动选择正文。') + ' ' + errorText(error))
        }
      },
      () => setNotice(t('正文已复制。')),
    )
  }
  const unavailable = !item || item.kind !== 'skill'
  const cannotInstall = unavailable || !item.installable || (item.example && !demo)
  return (
    <section className="ext" data-testid="extensions" aria-labelledby="ext-title" aria-busy={busy || reading}>
      <header className="ext-header">
        <div>
          <h2 id="ext-title">{t('扩展中心')}</h2>
          <p>{t('发现文档技能，核对权限后在当前工作区使用。')}</p>
        </div>
        <div className="ext-actions">
          <button type="button" className="sa-btn" disabled={busy || reading} onClick={refresh}>
            {t('刷新本机目录')}
          </button>
          <label className={'sa-btn ext-import' + (busy ? ' disabled' : '')}>
            {t('导入签名目录')}
            <input type="file" accept=".json,application/json" disabled={busy} onChange={importFile} />
          </label>
        </div>
      </header>
      <p className="ext-hint">{t('刷新核对本机快照或内置目录，不会联网。导入失败不会替换旧目录。')}</p>
      {catalog && (
        <p className="ext-source">
          {t('来源')}：{catalog.source} · {t('序号')} {catalog.serial} ·{' '}
          {t(catalog.origin === 'bundled' ? '内置目录' : '本机缓存')} · {t('来源摘要')}：
          <code>{catalog.commit}</code>
          {catalog.expired && <strong> · {t('目录已过期')}</strong>}
        </p>
      )}
      {catalog?.origin === 'bundled' && (
        <p className="ext-hint">{t('最近一次成功读取使用内置目录，当时本机缓存槽无记录。')}</p>
      )}
      {catalog && !catalog.items.some((entry) => !entry.example) && (
        <p className="ext-demo">{t('暂无正式条目。示例仅在演示工作区可安装。')}</p>
      )}
      {(busy || reading) && <p role="status">{t('正在处理…')}</p>}
      {error && (
        <div className="ext-error" role="alert">
          {t('操作未完成')}：{error}{' '}
          {!catalog && (
            <button type="button" className="sa-link" disabled={busy || reading} onClick={load}>
              {t('重试')}
            </button>
          )}
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {catalog && (
        <>
          <nav className="ext-tabs" aria-label={t('扩展视图')}>
            {(
              [
                ['discover', '发现'],
                ['installed', '已安装'],
                ['updates', '可更新'],
              ] as const
            ).map(([id, label]) => (
              <button
                type="button"
                key={id}
                aria-pressed={tab === id}
                disabled={busy || reading}
                onClick={() => {
                  if (tab !== id) clearSelection()
                  setTab(id)
                }}
              >
                {t(label)}
              </button>
            ))}
          </nav>
          <div className="ext-filters">
            <label>
              <span>{t('搜索名称或场景')}</span>
              <input
                type="search"
                value={query}
                disabled={busy || reading}
                onChange={(e) => {
                  clearSelection()
                  setQuery(e.target.value)
                }}
                placeholder={t('搜索名称或场景')}
              />
            </label>
            <label>
              <span>{t('类型')}</span>
              <select
                value={kind}
                disabled={busy || reading}
                onChange={(e) => {
                  clearSelection()
                  setKind(e.target.value)
                }}
              >
                <option value="all">{t('全部类型')}</option>
                <option value="skill">Skill</option>
                <option value="connector">Connector</option>
                <option value="plugin">Plugin</option>
              </select>
            </label>
          </div>
          <div className="ext-layout">
            <div className="ext-list" aria-label={t('扩展列表')}>
              {!items.length && <p className="ext-empty">{t('没有符合条件的扩展。')}</p>}
              {items.map((entry) => (
                <button
                  type="button"
                  key={entry.id}
                  disabled={busy || reading}
                  data-extension-id={entry.id}
                  className={'ext-row' + (selected === entry.id ? ' selected' : '')}
                  aria-pressed={selected === entry.id}
                  onClick={() => {
                    clearSelection()
                    setSelected(entry.id)
                  }}
                >
                  <span className="ext-row-top">
                    <strong>{itemName(entry)}</strong>
                    <span>
                      {entry.kind === 'skill' ? 'Skill' : entry.kind === 'connector' ? 'Connector' : 'Plugin'}
                    </span>
                  </span>
                  <span>{itemSummary(entry)}</span>
                  <small>
                    {t(entry.example ? '示例' : '正式')} ·{' '}
                    {entry.installed ? t(entry.enabled ? '已启用' : '已停用') : t('未安装')}
                    {entry.canUpdate && entry.installed ? ' · ' + t('可更新') : ''}
                  </small>
                </button>
              ))}
            </div>
            <div className="ext-detail">
              {item ? (
                <>
                  <div className="ext-detail-head">
                    <div>
                      <small>
                        {item.kind} · {t(item.example ? '示例' : '正式')}
                      </small>
                      <h3>{itemName(item)}</h3>
                    </div>
                    <span>{item.installed ? t(item.enabled ? '已启用' : '已停用') : t('未安装')}</span>
                  </div>
                  <p>{itemSummary(item)}</p>
                  <dl>
                    <dt>{t('最低客户端版本')}</dt>
                    <dd>SuitAgent {catalog.minClient}</dd>
                    <dt>{t('维护者')}</dt>
                    <dd>{item.maintainer}</dd>
                    <dt>{t('许可')}</dt>
                    <dd>{item.license}</dd>
                    <dt>{t('最新版本')}</dt>
                    <dd>{item.version}</dd>
                    <dt>{t('已安装版本')}</dt>
                    <dd>{item.installed ?? '—'}</dd>
                    <dt>{t('权限')}</dt>
                    <dd>{item.permissions.length ? item.permissions.join('、') : t('无')}</dd>
                  </dl>
                  {item.changes && (
                    <>
                      <h4>{t('版本说明')}</h4>
                      <p>{versionNote(item, item.version, item.changes)}</p>
                    </>
                  )}
                  {item.kind === 'connector' && (
                    <p>
                      {t('服务')}：{item.service} · {item.transport} · MCP {item.protocolVersion}
                    </p>
                  )}
                  {item.kind === 'connector' && (
                    <p>
                      {t('工具')}：{item.tools.join('、')}
                    </p>
                  )}
                  {item.kind === 'plugin' && (
                    <p>
                      {t('成员')}：
                      {Object.entries(item.members)
                        .map(([key, value]) => `${key}: ${value}`)
                        .join('、')}
                    </p>
                  )}
                  {item.kind !== 'skill' && <p className="ext-hint">{t('此类型仅供查看，暂不可操作。')}</p>}
                  {item.kind === 'skill' && item.example && !demo && (
                    <p className="ext-hint">{t('示例仅可在演示工作区安装。')}</p>
                  )}
                  {item.kind === 'skill' && item.reason && !(item.example && !demo) && (
                    <p className="ext-hint">{t(item.reason)}</p>
                  )}
                  {item.kind === 'skill' && !item.installed && (
                    <label className="ext-version">
                      {t('选择安装版本')}
                      <select
                        data-ext-version
                        value={version || item.version}
                        disabled={busy || reading || cannotInstall}
                        onChange={(e) => {
                          setPlan(null)
                          setVersion(e.target.value)
                        }}
                      >
                        {[...new Set([item.version, ...item.versions])].map((v) => (
                          <option key={v} value={v}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <div className="ext-actions">
                    {item.kind === 'skill' &&
                      (!item.installed ? (
                        <button
                          type="button"
                          className="sa-btn primary"
                          data-ext-action="install"
                          disabled={busy || reading || cannotInstall}
                          onClick={() => prepare('install')}
                        >
                          {t('安装')}
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="sa-btn"
                            data-ext-action={item.enabled ? 'disable' : 'enable'}
                            disabled={busy || reading || (item.example && !demo)}
                            onClick={() => prepare(item.enabled ? 'disable' : 'enable')}
                          >
                            {t(item.enabled ? '停用' : '启用')}
                          </button>
                          <button
                            type="button"
                            className="sa-btn"
                            data-ext-action="use"
                            disabled={busy || reading || !item.enabled || (item.example && !demo)}
                            onClick={use}
                          >
                            {t('打开技能正文')}
                          </button>
                          <button
                            type="button"
                            className="sa-btn"
                            data-ext-action="update"
                            disabled={busy || reading || !item.canUpdate || (item.example && !demo)}
                            onClick={() => prepare('update')}
                          >
                            {t('更新')}
                          </button>
                          <button
                            type="button"
                            className="sa-btn"
                            data-ext-action="rollback"
                            disabled={busy || reading || !item.previous || (item.example && !demo)}
                            onClick={() => prepare('rollback')}
                          >
                            {t('回退')}
                          </button>
                          <button
                            type="button"
                            className="sa-btn"
                            data-ext-action="uninstall"
                            disabled={busy || reading || (item.example && !demo)}
                            onClick={() => prepare('uninstall')}
                          >
                            {t('卸载')}
                          </button>
                        </>
                      ))}
                  </div>
                  {plan && (
                    <section ref={review} className="ext-plan" aria-label={t('操作预览')}>
                      <h4>
                        {t('操作预览')} · {t(labels[plan.action])}
                      </h4>
                      <p>
                        {itemName(plan.item)} · {t(demo ? '演示工作区' : '个人工作区')} · {t('版本')}{' '}
                        {plan.value.installed && plan.value.installed !== plan.value.version
                          ? plan.value.installed + ' → '
                          : ''}
                        {plan.value.version}
                      </p>
                      <p>
                        {t('权限')}：
                        {plan.value.permissions.length ? plan.value.permissions.join('、') : t('无')}
                      </p>
                      {plan.value.installed && plan.value.installed !== plan.value.version && (
                        <p>
                          {t('当前版本说明')}：
                          {versionNote(plan.item, plan.value.installed, plan.value.priorChanges)}
                        </p>
                      )}
                      {plan.action === 'uninstall' ? (
                        <p>{t('仅移除当前工作区的技能和回退版本，保留案卷与历史结果。')}</p>
                      ) : (
                        <p>
                          {t('版本说明')}：{versionNote(plan.item, plan.value.version, plan.value.changes)}
                        </p>
                      )}
                      <p>
                        {t('来源')}：{catalog.source} · {t('来源摘要')}：{plan.value.commit}
                      </p>
                      <p className="ext-hash">SHA-256: {plan.value.sha256}</p>
                      <div className="ext-actions">
                        <button
                          type="button"
                          className="sa-btn"
                          disabled={busy || reading}
                          onClick={() => setPlan(null)}
                        >
                          {t('取消')}
                        </button>
                        <button
                          type="button"
                          className="sa-btn primary"
                          data-ext-action="confirm"
                          disabled={busy || reading}
                          onClick={confirm}
                        >
                          {t('确认')}
                        </button>
                      </div>
                    </section>
                  )}
                  {document && (
                    <section ref={review} className="ext-document">
                      <h4>
                        {itemName(item)} · {document.version}
                      </h4>
                      <p>{t('正文可复制到任务中。')}</p>
                      <pre tabIndex={0}>{document.content}</pre>
                      <button type="button" className="sa-btn" disabled={busy || reading} onClick={copy}>
                        {t('复制正文')}
                      </button>
                    </section>
                  )}
                </>
              ) : (
                <p className="ext-empty">{t('选择扩展查看详情。')}</p>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  )
}
