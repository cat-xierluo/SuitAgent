import { t, locale } from './i18n'
import { useRef, useState, type ReactNode, type FormEvent } from 'react'
import { open as pick } from '@tauri-apps/plugin-dialog'
import { FolderOpen, ChevronDown, ArrowRight } from './icons'
import { Modal } from './shared'
import { errorText, makeId, statusNames } from './model'
import type { Branch, Execute, FileRef, Matter } from './types'

export type FormKind =
  | { kind: 'new' }
  | { kind: 'connect'; path?: string }
  | { kind: 'edit'; m: Matter }
  | { kind: 'branch'; m: Matter; b?: Branch }
  | { kind: 'log'; m: Matter; b?: Branch; ref?: FileRef }
type FormOps = {
  form: FormKind
  demo: boolean
  execute: Execute
  close: () => void
  finished: (m: Matter, message: string) => Promise<void>
}
function Field({
  name,
  children,
  full,
  className = '',
}: {
  name: string
  children: ReactNode
  full?: boolean
  className?: string
}) {
  return (
    <label className={'sa-field ' + (full ? 'full ' : '') + className}>
      <span>{name}</span>
      {children}
    </label>
  )
}
function OwnerField({ initial }: { initial?: string }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="sa-owner-input">
      <input name="owner" ref={input} defaultValue={initial} maxLength={70} placeholder={t('留空待分派')} />
      <button
        type="button"
        className="sa-link"
        onClick={(e) => {
          e.preventDefault()
          const target = input.current
          if (!target) return
          target.value = locale() === 'en-US' ? 'Me' : locale() === 'ja-JP' ? '自分' : '我'
          target.dispatchEvent(new Event('input', { bubbles: true }))
          target.focus()
        }}
      >
        {t('本人负责')}
      </button>
    </div>
  )
}
function BranchFields({ b }: { b?: Branch }) {
  return (
    <>
      <Field name={t('程序或工作线')}>
        <input
          required
          data-focus
          name="name"
          maxLength={80}
          defaultValue={b?.name}
          placeholder={t('一审、保全、谈判…')}
        />
      </Field>
      <Field name={t('负责人')}>
        <OwnerField initial={b ? b.owner : '我'} />
      </Field>
      <Field name={t('当前进度')} full>
        <input
          name="stage"
          maxLength={180}
          placeholder={t('如 对方已回复，待核对条款')}
          defaultValue={b?.stage}
        />
      </Field>
      <Field name={t('下一步')} full>
        <input name="next" maxLength={800} placeholder={t('接下来要办什么')} defaultValue={b?.next} />
      </Field>
      <Field name={t('卡点')} full>
        <input name="blocker" maxLength={800} placeholder={t('无卡点可留空')} defaultValue={b?.blocker} />
      </Field>
      <When label={t('内部回看')} name="reviewAt" value={b?.reviewAt} />
      <When label={t('约定期限')} name="due" value={b?.due} />
      {b && (
        <label className="sa-checkbox full">
          <input type="checkbox" name="done" defaultChecked={b.done} />
          {t('本条工作已结束，保留同案其他程序')}
        </label>
      )}
    </>
  )
}
function When({ label, name, value = '' }: { label: string; name: string; value?: string }) {
  const [withTime, toggle] = useState(value.includes('T'))
  const [date, setDate] = useState(value)
  return (
    <div className="sa-field">
      <div className="sa-between">
        <span>{label}</span>
        <button
          type="button"
          className="sa-link"
          onClick={() => {
            setDate(date ? (withTime ? date.slice(0, 10) : date.slice(0, 10) + 'T09:00') : '')
            toggle(!withTime)
          }}
        >
          {withTime ? t('只选日期') : t('指定时刻')}
        </button>
      </div>
      <input
        name={name}
        aria-label={label}
        type={withTime ? 'datetime-local' : 'date'}
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
    </div>
  )
}
function LogFields({ m, b, referral }: { m: Matter; b?: Branch; referral?: FileRef }) {
  const [id, setId] = useState(b?.id || (m.branches.length === 1 ? m.branches[0]?.id : ''))
  const current = m.branches.find((line) => line.id === id)
  return (
    <>
      {referral && (
        <div className="sa-quote full">
          <b>
            {referral.path}
            {referral.page ? t(' · 第 {n} 页', { n: referral.page }) : ''}
          </b>
          {referral.quote && <p>{referral.quote}</p>}
        </div>
      )}
      <Field name={t('归属程序')}>
        <select required name="branchId" value={id} onChange={(e) => setId(e.target.value)}>
          {!id && <option value="">{t('请选择归属程序')}</option>}
          {m.branches.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      </Field>
      <Field name={t('用时（分钟）')}>
        <input name="minutes" type="number" min={0} max={10080} step="1" defaultValue="0" required />
      </Field>
      <Field name={t('工作内容')} full>
        <textarea
          name="note"
          data-focus
          defaultValue=""
          required
          maxLength={12000}
          rows={4}
          placeholder={t('记录来电、沟通结果或已完成的工作…')}
        />
      </Field>
      <details className="sa-details full" key={id}>
        <summary>
          {t('同步调整下一步和回看日')}
          <ChevronDown size={15} />
        </summary>
        <div className="sa-grid">
          <Field name={t('下一步')} full>
            <input name="next" maxLength={800} defaultValue={current?.next} />
          </Field>
          <Field name={t('交给谁')}>
            <OwnerField initial={current?.owner} />
          </Field>
          <When label={t('内部回看')} name="reviewAt" value={current?.reviewAt} />
        </div>
      </details>
    </>
  )
}
export default function MatterForm({ form, execute, close, finished, demo }: FormOps) {
  const m = 'm' in form ? form.m : undefined
  const adopt = form.kind === 'edit' && m?.revision === 0
  const initialNew = form.kind === 'new' || adopt
  const [kind, setKind] = useState<Matter['kind']>(m?.kind || '诉讼')
  const [path, setPath] = useState(form.kind === 'connect' ? form.path || '' : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ text: string; localize: boolean }>()
  const request = useRef({ intent: '', id: '' })
  const title = {
    new: '新建事项',
    edit: adopt ? '接管原卷' : '事项与委托',
    connect: '连接已有案卷',
    branch: form.kind === 'branch' && form.b ? '更新进度' : '新增程序',
    log: '记工作',
  }[form.kind]
  const button = {
    new: '建立案卷',
    edit: adopt ? '在原卷建台账' : '保存变更',
    connect: '连接并查看',
    branch: '保存进度',
    log: '保存记录',
  }[form.kind]
  async function browse() {
    try {
      const f = await pick({
        directory: true,
        multiple: false,
        title: t(form.kind === 'new' ? '选择新案卷的上级目录' : '选择一个案件文件夹'),
      })
      if (f) setPath(f)
    } catch (e) {
      setError({ text: errorText(e), localize: false })
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const d = new FormData(e.currentTarget),
      s = (k: string) => String(d.get(k) ?? '').trim()
    const args: Record<string, unknown> = m ? { id: m.id, revision: m.revision } : {}
    let op = '',
      message = ''
    if (form.kind === 'connect') {
      if (!path) return setError({ text: '请先选一个已有案卷目录', localize: true })
      op = 'matter.connect'
      args.path = path
      message = t('已连接原案卷')
    } else if (form.kind === 'new' || form.kind === 'edit') {
      args.name = s('name')
      args.client = s('client')
      if (!args.name) return setError({ text: '请填写案件或事项名称', localize: true })
      if (initialNew) {
        op = adopt ? 'matter.adopt' : 'matter.create'
        args.kind = kind
        args.branchName = s('branchName')
        if (!args.branchName) return setError({ text: '请填写第一条程序或工作线', localize: true })
        if (path && !adopt) args.baseDir = path
        message = adopt ? t('已在原卷建立台账') : t('已建档，受托状态可在案内确认')
      } else {
        op = 'matter.update'
        args.status = s('status')
        args.engagement = { contract: s('contract'), payment: s('payment'), firm: s('firm') }
        message = t('已更新事项与委托')
      }
    } else if (form.kind === 'branch') {
      op = form.b ? 'branch.update' : 'branch.add'
      if (form.b) args.branchId = form.b.id
      for (const key of ['name', 'stage', 'owner', 'next', 'blocker', 'reviewAt', 'due']) args[key] = s(key)
      args.done = d.has('done')
      if (!args.name) return setError({ text: '请输入程序名称', localize: true })
      message = form.b ? t('已更新进度') : t('已新增程序')
    } else {
      op = 'work.record'
      args.branchId = s('branchId')
      args.minutes = Number(s('minutes'))
      args.note = s('note')
      if (!args.branchId) return setError({ text: '请选择归属程序', localize: true })
      if (!args.note) return setError({ text: '请填写工作内容', localize: true })
      if (form.ref) args.reference = form.ref
      const prev = form.m.branches.find((x) => x.id === args.branchId)
      for (const key of ['next', 'owner', 'reviewAt'] as const)
        if (d.has(key) && s(key) !== prev?.[key]) args[key] = s(key)
      message = t('已记入{name} · {branch}', { name: form.m.name, branch: prev?.name || '' })
    }
    const intent = JSON.stringify({ op, args })
    if (intent !== request.current.intent) request.current = { intent, id: makeId() }
    setError(undefined)
    setBusy(true)
    try {
      const saved = await execute<Matter>(op, { ...args, requestId: request.current.id })
      await finished(saved, message)
    } catch (e) {
      setError({ text: errorText(e), localize: false })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={t(title)} subtitle={m?.name} close={close} blocked={busy} wide>
      <form onSubmit={submit}>
        <div className="sa-modal-body sa-scroll">
          <div className="sa-grid">
            {(form.kind === 'new' || form.kind === 'edit') && (
              <>
                <Field name={t('案件或事项名称')} full>
                  <input
                    data-focus
                    name="name"
                    required
                    maxLength={120}
                    placeholder={t('例如 青禾设备采购争议')}
                    defaultValue={m?.name}
                  />
                </Field>
                <Field name={t('客户名称')} full>
                  <input
                    name="client"
                    maxLength={160}
                    placeholder={t('可稍后补充')}
                    defaultValue={m?.client}
                  />
                </Field>
                {initialNew ? (
                  <>
                    <Field name={t('类型')}>
                      <select value={kind} onChange={(e) => setKind(e.target.value as Matter['kind'])}>
                        <option value="诉讼">{t('诉讼')}</option>
                        <option value="非诉">{t('非诉')}</option>
                      </select>
                    </Field>
                    <Field name={t('首条程序或工作线')}>
                      <input
                        name="branchName"
                        key={kind}
                        defaultValue={kind === '诉讼' ? '一审' : '咨询'}
                        required
                        maxLength={80}
                      />
                    </Field>
                    {!adopt && (
                      <div className="sa-field full">
                        <span>{t('保存位置')}</span>
                        <div className="sa-between">
                          <span className="sa-cut" title={path}>
                            {path || t('当前工作区 / 案卷')}
                          </span>
                          {!demo && (
                            <button type="button" className="sa-link" onClick={browse}>
                              {t('更换目录')}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                    <p className="sa-note full">
                      {adopt
                        ? t('在原文件夹添加一份案卷台账。已有材料保持原位。')
                        : t('以事项名创建一个独立文件夹。只建档，签约、收费和受托分别记录。')}
                    </p>
                  </>
                ) : (
                  <>
                    <Field name={t('事项状态')} full>
                      <select name="status" defaultValue={m?.status}>
                        {Object.entries(statusNames).map(([k, v]) => (
                          <option key={k} value={k}>
                            {t(v)}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <div className="sa-third full">
                      {(
                        [
                          ['contract', '签约'],
                          ['payment', '付款'],
                          ['firm', '律所立案'],
                        ] as const
                      ).map(([k, label]) => (
                        <Field name={t(label)} key={k}>
                          <select name={k} defaultValue={m?.engagement?.[k] || '待核'}>
                            {['待核', '未完成', '已完成', '不适用'].map((x) => (
                              <option key={x} value={x}>
                                {t(x)}
                              </option>
                            ))}
                          </select>
                        </Field>
                      ))}
                    </div>
                    <div className="sa-note full">
                      {t('归档后保留原卷和工作记录，恢复为办理中即可续办。修改名称不会移动文件夹。')}
                    </div>
                  </>
                )}
              </>
            )}
            {form.kind === 'branch' && <BranchFields b={form.b} />}
            {form.kind === 'log' && <LogFields m={form.m} b={form.b} referral={form.ref} />}
            {form.kind === 'connect' && (
              <>
                <button type="button" onClick={browse} className="sa-pick full">
                  <FolderOpen size={23} />
                  {path || t('选择一宗案件的文件夹')}
                </button>
                <p className="sa-note full">
                  {t(
                    '不移动原文件。找到有效的 SuitAgent 台账会接续原进展，没有台账的目录先只读连接，稍后可自行接管。',
                  )}
                </p>
              </>
            )}
          </div>
          {error && (
            <div role="alert" className="sa-error">
              {error.localize ? t(error.text) : error.text}
            </div>
          )}
        </div>
        <footer className="sa-actions">
          <button type="button" className="sa-btn" onClick={close} disabled={busy}>
            {t('取消')}
          </button>
          <button type="submit" className="sa-btn primary" disabled={busy}>
            {busy ? t('正在保存…') : t(button)}
            <ArrowRight size={15} />
          </button>
        </footer>
      </form>
    </Modal>
  )
}
