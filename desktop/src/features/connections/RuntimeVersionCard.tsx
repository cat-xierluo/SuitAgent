import { useEffect, useMemo, useRef, useState } from 'react'
import { locale, t } from '../../i18n'
import type { Execute } from '../../types'
import type { Profile } from './types'
import { Sheet } from './RunConnection'
import { useWorkspaceScope } from './WorkspaceScope'
import './runtime-version.css'

const TTL = 5 * 60 * 1000
const sources = {
  codex: 'https://releases.openai.com/codex/channels/latest',
  claude: 'https://downloads.claude.ai/claude-code-releases/latest',
} as const
type Vendor = keyof typeof sources
type State =
  | 'notRequested'
  | 'referenceHigher'
  | 'referenceEqual'
  | 'referenceLower'
  | 'missing'
  | 'changed'
  | 'unavailable'
  | 'unknown'
type Receipt = {
  profileId: string
  revision: number
  harnessId: Vendor
  state: State
  current: string | null
  sourceHint: 'codexStandaloneLayout' | 'claudeNativeLayout' | null
  sourceVerified: false
  managedUpdate: false
  referenceChannel: 'latest' | null
  referenceSource: string | null
  officialReferenceVersion: string | null
  checkedAt: string
}
type Version = { parts: bigint[]; pre: string[]; build: boolean }
function version(value: unknown): Version | null {
  if (typeof value !== 'string' || value.length > 128) return null
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
      value,
    )
  if (!match || match[0] !== value) return null
  const pre = match[4]?.split('.') ?? []
  if (pre.some((part) => /^0\d+$/.test(part))) return null
  return { parts: match.slice(1, 4).map(BigInt), pre, build: value.includes('+') }
}
function compare(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) {
    if (a.parts[i] !== b.parts[i]) return a.parts[i] > b.parts[i] ? 1 : -1
  }
  if (!a.pre.length || !b.pre.length) return Number(!a.pre.length) - Number(!b.pre.length)
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i],
      y = b.pre[i]
    if (x === y) continue
    const xn = /^\d+$/.test(x),
      yn = /^\d+$/.test(y)
    if (xn && yn) return BigInt(x) > BigInt(y) ? 1 : -1
    if (xn !== yn) return xn ? -1 : 1
    return x > y ? 1 : -1
  }
  return a.pre.length - b.pre.length
}

// Only a matching, fresh observation can be displayed; malformed responses
// cannot be mistaken for a successful version or applicable update.
export function validatedRuntimeReference(
  raw: unknown,
  profile: Profile,
  latest: boolean,
  started: number,
  now = Date.now(),
): Receipt | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Receipt
  if (
    r.profileId !== profile.id ||
    r.revision !== profile.revision ||
    r.harnessId !== profile.harnessId ||
    (r.harnessId !== 'codex' && r.harnessId !== 'claude') ||
    r.sourceVerified !== false ||
    r.managedUpdate !== false ||
    typeof r.checkedAt !== 'string' ||
    !Number.isFinite(Date.parse(r.checkedAt)) ||
    Date.parse(r.checkedAt) < started - 5000 ||
    Date.parse(r.checkedAt) > now + 5000
  )
    return null
  const current = version(r.current)
  const reference = version(r.officialReferenceVersion)
  if ((r.current !== null && !current) || (r.officialReferenceVersion !== null && !reference)) return null
  if (
    r.sourceHint !== null &&
    (!current || r.sourceHint !== (r.harnessId === 'codex' ? 'codexStandaloneLayout' : 'claudeNativeLayout'))
  )
    return null
  if (
    r.referenceChannel !== null &&
    (!latest || r.referenceChannel !== 'latest' || r.referenceSource !== sources[r.harnessId])
  )
    return null
  if (r.referenceChannel === null && r.referenceSource !== null) return null
  switch (r.state) {
    case 'notRequested':
      return !latest && !!current && r.referenceChannel === null && r.officialReferenceVersion === null
        ? r
        : null
    case 'referenceHigher':
    case 'referenceEqual':
    case 'referenceLower': {
      if (
        !latest ||
        !current ||
        !reference ||
        reference.pre.length ||
        reference.build ||
        r.referenceChannel !== 'latest'
      )
        return null
      const ordering = compare(reference, current)
      return r.state ===
        (ordering > 0 ? 'referenceHigher' : ordering < 0 ? 'referenceLower' : 'referenceEqual')
        ? r
        : null
    }
    case 'unknown':
      return r.officialReferenceVersion === null &&
        ((!current && r.referenceChannel === null) ||
          (!!current && latest && r.referenceChannel === 'latest'))
        ? r
        : null
    case 'changed':
    case 'missing':
    case 'unavailable':
      return r.current === null && r.officialReferenceVersion === null && r.referenceChannel === null
        ? r
        : null
    default:
      return null
  }
}

type Props = {
  profile: Profile
  label: string
  execute: Execute
  scopeIdentity: object
  active: boolean
  available: boolean
  disabled: boolean
  beginBusy: () => object | undefined
  endBusy: (owner: object) => void
  onIdentityFailure: () => void
}

export function RuntimeVersionCard({
  profile,
  label,
  execute,
  scopeIdentity,
  active,
  available,
  disabled,
  beginBusy,
  endBusy,
  onIdentityFailure,
}: Props) {
  const shared = useWorkspaceScope()
  const supported = profile.harnessId === 'codex' || profile.harnessId === 'claude'
  const origin = useMemo(
    () => ({}),
    [scopeIdentity, profile.id, profile.revision, profile.harnessId, profile.path, active, available],
  )
  const latestOrigin = useRef(origin)
  latestOrigin.current = origin
  const controls = useRef({ active, available, disabled })
  controls.current = { active, available, disabled }
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [question, ask] = useState<{ origin: object; latest: boolean }>()
  const [receipt, record] = useState<{ origin: object; scope: object; path?: string; value: Receipt }>()
  const [error, fail] = useState<object>()
  const [pending, setPending] = useState<object>()
  const pendingOwner = useRef<object | undefined>(undefined)
  const [, tick] = useState(0)
  const read = receipt?.origin === origin ? receipt.value : undefined
  const expired = !!read && Date.now() >= Date.parse(read.checkedAt) + TTL
  useEffect(() => {
    if (!read) return
    const timer = setTimeout(
      () => tick((n) => n + 1),
      Math.max(0, Date.parse(read.checkedAt) + TTL - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [read])
  const live = () =>
    mounted.current &&
    latestOrigin.current === origin &&
    controls.current.active &&
    controls.current.available &&
    (!shared || shared.isCurrent())
  const availableNow =
    supported && active && available && !disabled && !pendingOwner.current && pending !== origin
  const action = (checkLatest: boolean) => (checkLatest ? t('确认查询官方参考版本') : t('确认读取本机版本'))
  const confirm = async (selected: NonNullable<typeof question>) => {
    if (selected.origin !== origin || !live() || controls.current.disabled || pendingOwner.current) return
    const owner = beginBusy()
    if (!owner) return
    pendingOwner.current = owner
    ask(undefined)
    record(undefined)
    fail(undefined)
    setPending(origin)
    const started = Date.now()
    try {
      const params = {
        id: profile.id,
        revision: profile.revision,
        confirm: true,
        checkLatest: selected.latest,
      }
      const raw = shared
        ? await shared.executeTracked<unknown>('connection.update.inspect', params, () => {}, live)
        : await execute<unknown>('connection.update.inspect', params)
      if (!live()) return
      const result = validatedRuntimeReference(raw, profile, selected.latest, started)
      if (!result) throw Error('unconfirmed reference')
      record({ origin, scope: scopeIdentity, path: profile.path, value: result })
      if (['missing', 'changed', 'unavailable'].includes(result.state)) onIdentityFailure()
    } catch {
      if (live()) fail(origin)
    } finally {
      if (pendingOwner.current === owner) {
        pendingOwner.current = undefined
        setPending(undefined)
      }
      endBusy(owner)
    }
  }
  const visible = read && !expired && active && available ? read : undefined
  // Retain the verified identity-failure reason for the same locked row, not
  // any stale version. Never carry that reason to another scope or revision.
  const rejected =
    !available &&
    active &&
    receipt?.scope === scopeIdentity &&
    receipt?.path === profile.path &&
    receipt.value.profileId === profile.id &&
    receipt.value.revision === profile.revision &&
    receipt.value.harnessId === profile.harnessId &&
    ['changed', 'missing', 'unavailable'].includes(receipt.value.state)
      ? receipt.value.state
      : undefined
  const failureState = rejected ?? visible?.state
  const actionLabel = (name: string) => t('{action} · {name}', { action: name, name: label })
  return (
    <section className="cn-version-card" aria-label={t('本机程序版本')}>
      <div className="cn-version-title">{t('本机程序版本')}</div>
      {!supported ? (
        <p>{t('该工具尚不支持版本核对。')}</p>
      ) : (
        <>
          <div className="cn-version-status" role="status">
            {pending === origin
              ? t('正在核对版本…')
              : error === origin
                ? t('版本读取结果无法确认，请重新核对；不会自动重试。')
                : failureState === 'changed'
                  ? t('读取期间程序身份或版本已变化，请刷新检测。')
                  : failureState === 'missing'
                    ? t('本次未发现原程序，请刷新检测。')
                    : failureState === 'unavailable'
                      ? t('该程序当前不可读取，请刷新检测。')
                      : receipt && !visible
                        ? t('上次版本观察已失效，请重新读取。')
                        : visible?.current
                          ? t('本机版本：{version}', { version: visible.current })
                          : failureState === 'unknown'
                            ? t('当前程序版本无法确认。')
                            : t('尚未读取本机版本。')}
          </div>
          {visible && (
            <>
              <p className="cn-meta">
                {t('观察时间：{time}', { time: new Date(visible.checkedAt).toLocaleString(locale()) })}
              </p>
              {visible.current && (
                <p className="cn-meta">
                  {visible.sourceHint === 'codexStandaloneLayout'
                    ? t('安装布局提示：Codex 独立安装外观，未认证。')
                    : visible.sourceHint === 'claudeNativeLayout'
                      ? t('安装布局提示：Claude 原生安装外观，未认证。')
                      : t('安装来源未确认。')}
                </p>
              )}
              {visible.officialReferenceVersion && (
                <p className="cn-meta">
                  {t('官方 latest 参考（非安装渠道）：{version}', {
                    version: visible.officialReferenceVersion,
                  })}
                </p>
              )}
              {visible.referenceSource && (
                <p className="cn-meta cn-version-source">{visible.referenceSource}</p>
              )}
              {visible.state === 'referenceHigher' && (
                <p className="cn-warning">{t('官方上游参考版本较高，仅供比对。')}</p>
              )}
              {visible.state === 'referenceEqual' && (
                <p className="cn-meta">{t('本机版本与官方 latest 参考版本相同，不代表安装渠道已是最新。')}</p>
              )}
              {visible.state === 'referenceLower' && (
                <p className="cn-meta">
                  {t('本机版本高于官方 latest 参考版本；这不是降级或切换渠道的建议。')}
                </p>
              )}
              {visible.state === 'unknown' && visible.current && (
                <p className="cn-warning">
                  {t('官方参考版本未能确认。')} {t('无法判断是否存在更新；如需再次核对，请手动查询。')}
                </p>
              )}
              {visible.current && (
                <p className="cn-meta">
                  {t(
                    '如需维护程序，请先核实原安装来源，沿原正式渠道操作。维护完成后刷新检测、重新确认程序身份、读取版本并试答。',
                  )}
                </p>
              )}
            </>
          )}
          <p className="cn-meta">
            {t('版本可读不证明登录或模型可用；上游参考不证明本机可升级，不会安装、更新或切换渠道。')}
          </p>
          <div className="cn-version-actions">
            <button
              type="button"
              disabled={!availableNow}
              aria-label={actionLabel(t('读取本机版本'))}
              onClick={() => ask({ origin, latest: false })}
            >
              {t('读取本机版本')}
            </button>
            <button
              type="button"
              disabled={!availableNow}
              aria-label={actionLabel(t('查询官方参考'))}
              onClick={() => ask({ origin, latest: true })}
            >
              {t('查询官方参考')}
            </button>
          </div>
        </>
      )}
      {question && question.origin === origin && (
        <Sheet
          label={action(question.latest)}
          onCancel={() => ask(undefined)}
          busy={false}
          className="cn-notice"
        >
          <header>
            <h2>{action(question.latest)}</h2>
          </header>
          <p>{label}</p>
          <p>
            {question.latest
              ? t(
                  '将读取已启用程序版本，并查询固定厂商 latest 参考。不上传本机路径、版本、案情或凭据，不下载或安装软件。外部程序仍有独立权限。',
                )
              : t('将对已启用程序读取版本，不传案情、不查询官方参考、不更新。外部程序仍有独立权限。')}
          </p>
          <footer>
            <button type="button" onClick={() => ask(undefined)}>
              {t('取消')}
            </button>
            <button
              type="button"
              className="cn-action"
              disabled={!availableNow}
              onClick={() => void confirm(question)}
            >
              {action(question.latest)}
            </button>
          </footer>
        </Sheet>
      )}
    </section>
  )
}
