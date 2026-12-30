import { Plus as AddItem, X } from '../../icons'
import { t } from '../../i18n'
import { makeId } from '../../model'
import { useEffect, useRef, useState } from 'react'
import type { Execute } from '../../types'
import type { Connections, Detected, KeyMode, Preset, Profile, Protocol, RuntimeIdentity } from './types'
import { Sheet } from './RunConnection'
import { ModelPicker } from './ModelPicker'
import { connectionLabel, connectionLabelConflict } from './displayLabel'
import { RoleRoutes } from './RoleRoutes'
import { ready } from './types'
import { createScanGate, runtimeStatus } from './runtimeStatus'
import { useWorkspaceScope } from './WorkspaceScope'
import { notIssued } from './scopedInvoke'
import { observedApiTrialReceipt, validApiTrialReceipt } from './apiTrialReceipt'
import { inspectCanonicalCredentialScope } from './apiCredentialScope'
import {
  allModelsRetired,
  canReadModelCatalog,
  currentCatalogProfile,
  knownRetiredModel,
  readModelCatalog,
} from './modelCatalogReceipt'
import { ModelCatalogTime } from './ModelCatalogTime'
import { ModelShutdownAnnouncement } from './ModelShutdownAnnouncement'
import { ModelCapabilitySummary } from './ModelCapabilitySummary'
import { ProviderGuidance } from './ProviderGuidance'
import type { Inspection } from './providerGuidanceData'
import './connections.css'

export type { Connections, Detected, KeyMode, Preset, Profile, Protocol } from './types'
type Props = {
  active: boolean
  onDirty: (value: boolean) => void
  execute: Execute
  demo: boolean
  onChange: () => void
  onChoose: (profile: Profile) => void
}
type Form = {
  id?: string
  revision?: number
  kind: 'api' | 'harness'
  name: string
  preset: string
  baseUrl: string
  protocol: Protocol | 'auto'
  model: string
  keyMode: KeyMode
  key: string
  original?: Profile
  detected?: Detected
}
type ClassifiedFailure = { testFailure: { stage: 'identity' | 'execution'; message: string } }

// Kernel timestamps are UTC RFC3339; legacy responses can have whole-second precision.
function validTrialReceipt(value: Profile, prior: Profile, started: number) {
  if (
    value.id !== prior.id ||
    value.kind !== 'harness' ||
    typeof prior.harnessId !== 'string' ||
    !prior.harnessId ||
    typeof prior.path !== 'string' ||
    !prior.path ||
    value.harnessId !== prior.harnessId ||
    value.path !== prior.path ||
    !Number.isSafeInteger(value.revision) ||
    value.revision !== prior.revision + 1 ||
    value.status !== 'verified' ||
    typeof value.verifiedAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|\+00:00)$/.test(value.verifiedAt)
  )
    return false
  const time = Date.parse(value.verifiedAt)
  return (
    Number.isFinite(time) &&
    new Date(time).toISOString().slice(0, 19) === value.verifiedAt.slice(0, 19) &&
    time >= Math.floor(started / 1000) * 1000 &&
    time <= Date.now() + 5000
  )
}

const protocolNames: Record<Protocol | 'auto', string> = {
  auto: '自动识别',
  chat: 'Chat Completions',
  responses: 'Responses',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
}
const errorText = (e: unknown) =>
  e instanceof Error ? e.message : typeof e === 'string' ? e : t('操作未完成，请检查配置后重试。')
const blank = (): Form => ({
  kind: 'api',
  name: '',
  preset: 'custom',
  baseUrl: '',
  protocol: 'auto',
  model: '',
  keyMode: 'session',
  key: '',
})
const editForm = (p: Profile): Form => ({
  id: p.id,
  revision: p.revision,
  kind: p.kind,
  name: p.name,
  preset: p.preset,
  baseUrl: p.baseUrl,
  protocol: p.protocol === 'harness' ? 'auto' : p.protocol,
  model: p.model,
  keyMode: p.keyMode,
  key: '',
  original: p,
})
const validAddress = (value: string) => {
  try {
    const u = new URL(value)
    return (u.protocol === 'https:' || u.protocol === 'http:') && !!u.hostname && !u.username && !u.password
  } catch {
    return false
  }
}
const loopback = (value: string) => {
  try {
    const h = new URL(value).hostname.toLowerCase()
    return h === 'localhost' || h === '[::1]' || h === '127.0.0.1'
  } catch {
    return false
  }
}

export default function ConnectionsPage({
  active,
  onDirty,
  execute: originalExecute,
  demo,
  onChange,
  onChoose,
}: Props) {
  const shared = useWorkspaceScope()
  const execute = shared?.execute ?? originalExecute
  const scopeKey = shared?.key ?? 'standalone'
  const scopeIdentity = shared?.identity ?? execute
  const formOrigin = useRef<{ key: string; identity: object } | undefined>(undefined)
  const questionOrigin = useRef<object | undefined>(undefined)
  const formTrigger = useRef<HTMLElement | null>(null)
  const pageHeading = useRef<HTMLHeadingElement>(null)
  const [question, ask] = useState<{
    action: string
    detail: string
    yes: () => void
    valid?: () => boolean
    current?: () => boolean
  }>()
  const questionRef = useRef(question)
  questionRef.current = question
  const confirmStep = (
    action: string,
    detail: string,
    yes: () => void,
    valid?: () => boolean,
    current?: () => boolean,
  ) => {
    questionOrigin.current = scopeIdentity
    ask({ action, detail, yes, valid, current })
  }
  const dismissQuestion = (current: NonNullable<typeof question>) => {
    if (current.current && !current.current()) return
    if (current.current) questionRef.current = undefined
    ask(undefined)
  }
  const [dataState, setDataState] = useState<{ value: Connections; source: Execute } | null>(null)
  const data = dataState?.source === execute ? dataState.value : null
  const dataRef = useRef<Connections | null>(null)
  const hasConflict = (profile: Profile) => connectionLabelConflict(profile, dataRef.current?.profiles ?? [])
  const [detectedState, setDetected] = useState<Detected[]>([])
  const [runtime, setRuntime] = useState<RuntimeIdentity[]>([])
  const [invalidated, setInvalidated] = useState<Set<string>>(new Set())
  const [form, setForm] = useState<Form | null>(null)
  const formRef = useRef(form)
  formRef.current = form
  const scopeIdentityRef = useRef(scopeIdentity)
  scopeIdentityRef.current = scopeIdentity
  const formInWorkspace = !!form && formOrigin.current?.key === scopeKey
  const formCurrent = formInWorkspace && formOrigin.current?.identity === scopeIdentity
  const [dirty, setDirty] = useState(false)
  const [routeDirty, setRouteDirty] = useState(false)
  const [inspectionState, setInspection] = useState<{
    value: Inspection
    origin: object
    source: Execute
    address: string
    protocol: Form['protocol']
    preset: string
  } | null>(null)
  const origin = formOrigin.current
  const inspection =
    active &&
    formCurrent &&
    form?.kind === 'api' &&
    inspectionState?.origin === origin &&
    inspectionState?.source === execute &&
    inspectionState?.address === form.baseUrl.trim() &&
    inspectionState?.protocol === form.protocol &&
    inspectionState?.preset === form.preset
      ? inspectionState.value
      : null
  const [inspectError, setInspectError] = useState(false)
  const [errorState, setErrorState] = useState('')
  const errorWorkspace = useRef(scopeKey)
  const error = errorWorkspace.current === scopeKey ? errorState : ''
  const errorSource = useRef<{ kind: 'other' | 'load' | 'trial'; profileId?: string }>({ kind: 'other' })
  const setError = (message: string, kind: 'other' | 'load' | 'trial' = 'other', profileId?: string) => {
    if (shared && !shared.isCurrent()) return
    errorWorkspace.current = scopeKey
    errorSource.current = { kind, profileId }
    setErrorState(message)
  }
  const executeRef = useRef(execute)
  executeRef.current = execute
  const [noticeState, setNoticeState] = useState('')
  const noticeWorkspace = useRef(scopeKey)
  const notice = noticeWorkspace.current === scopeKey ? noticeState : ''
  const setNotice = (message: string) => {
    if (shared && !shared.isCurrent()) return
    noticeWorkspace.current = scopeKey
    setNoticeState(message)
  }
  const [busyByWorkspace, setBusyByWorkspace] = useState<
    Record<string, { identity: object; owner: object } | undefined>
  >({})
  const busy = busyByWorkspace[scopeKey]?.identity === scopeIdentity
  const busyOwners = useRef(new Map<string, { identity: object; owner: object }>())
  const beginBusy = () => {
    if (busyOwners.current.get(scopeKey)?.identity === scopeIdentity) return undefined
    const owner = {}
    const entry = { identity: scopeIdentity, owner }
    busyOwners.current.set(scopeKey, entry)
    setBusyByWorkspace((all) => ({ ...all, [scopeKey]: entry }))
    return owner
  }
  const endBusy = (owner: object) => {
    if (busyOwners.current.get(scopeKey)?.owner !== owner) return
    busyOwners.current.delete(scopeKey)
    setBusyByWorkspace((all) => ({ ...all, [scopeKey]: undefined }))
  }
  const [discovering, setDiscovering] = useState(true)
  const [discoveryFailed, setDiscoveryFailed] = useState(false)
  const scanSource = useRef<Execute | undefined>(undefined)
  const detected = scanSource.current === execute ? detectedState : []
  const discoveryGate = useRef(createScanGate())
  const [draftModels, setDraftModels] = useState<Record<string, string>>({})
  const draftModelsRef = useRef(draftModels)
  draftModelsRef.current = draftModels
  const [catalogReads, setCatalogReads] = useState<
    Record<string, { identity: object; revision: number; attempt: number; stage: 'reading' | 'unconfirmed' }>
  >({})

  const modelOrigin = useRef<{ key: string; identity: object } | undefined>(undefined)
  const modelRevisions = useRef<Record<string, number>>({})
  const visibleModels = !modelOrigin.current || modelOrigin.current.key === scopeKey ? draftModels : {}
  const modelCurrent = !modelOrigin.current || modelOrigin.current.identity === scopeIdentity
  const hasModelDraft = Object.entries(draftModels).some(
    ([id, value]) =>
      modelOrigin.current?.key !== scopeKey || value !== data?.profiles.find((p) => p.id === id)?.model,
  )
  const updateModelDraft = (profile: Profile, model: string) => {
    if (hasConflict(profile)) return
    if (modelOrigin.current && modelOrigin.current.identity !== scopeIdentity) return
    if (
      modelRevisions.current[profile.id] !== undefined &&
      modelRevisions.current[profile.id] !== profile.revision
    )
      return
    modelOrigin.current = { key: scopeKey, identity: scopeIdentity }
    modelRevisions.current[profile.id] = profile.revision
    setDraftModels((d) => ({ ...d, [profile.id]: model }))
  }
  const profileUnsaved = dirty || hasModelDraft
  const unsaved = profileUnsaved || routeDirty
  useEffect(() => onDirty(unsaved || busy || !!form), [onDirty, unsaved, busy, form])
  const inspectVersion = useRef(0)
  const loadVersion = useRef(0)
  const appliedLoadVersion = useRef(0)
  const trialVersion = useRef(0)
  const catalogVersion = useRef(0)
  useEffect(() => {
    setInvalidated(new Set())
  }, [execute])
  const load = async (relatedProfile?: string) => {
    const version = ++loadVersion.current
    try {
      const result = await execute<Connections>('connection.list')
      if (
        !result ||
        !Array.isArray(result.profiles) ||
        !Array.isArray(result.presets) ||
        typeof result.secureSupported !== 'boolean'
      )
        throw new Error(t('操作未完成，请检查配置后重试。'))
      if (version === loadVersion.current && executeRef.current === execute) {
        dataRef.current = result
        appliedLoadVersion.current = version
        setDataState({ value: result, source: execute })
        return result
      }
      return null
    } catch (e) {
      if (version === loadVersion.current && executeRef.current === execute)
        setError(errorText(e), 'load', relatedProfile)
      return null
    }
  }
  const discover = async (manual = false) => {
    scanSource.current = execute
    shared?.publish([], true, false, invalidated)
    if (manual) setNotice('')
    const version = discoveryGate.current.begin()
    const current = () => discoveryGate.current.current(version) && executeRef.current === execute
    setDiscovering(true)
    setDiscoveryFailed(false)
    setDetected([])
    setRuntime([])
    try {
      // A user refresh pairs the current configuration with this scan.
      const loaded = manual ? await load() : null
      if (!current()) return
      if (manual && !loaded) {
        setDiscoveryFailed(true)
        return
      }
      const loadedVersion = appliedLoadVersion.current
      if (manual && loadedVersion !== loadVersion.current) {
        setDiscoveryFailed(true)
        return
      }
      const result = await execute<{ items: Detected[]; runtime?: RuntimeIdentity[] }>(
        'connection.discover',
        { includeRuntime: true },
      )
      if (!current()) return
      if (manual && (dataRef.current !== loaded || loadVersion.current !== loadedVersion)) {
        setDiscoveryFailed(true)
        return
      }
      if (!result || !Array.isArray(result.items)) throw new Error('invalid discovery')
      setDetected(result.items)
      const states = Array.isArray(result.runtime) ? result.runtime : []
      setRuntime(states)
      if (manual) {
        const profiles = loaded!.profiles
        const matched = new Set(
          states
            .filter(
              (item) =>
                item?.state === 'matched' &&
                profiles.some((p) => p.id === item.profileId && p.revision === item.revision),
            )
            .map((item) => item.profileId),
        )
        shared?.unlock(matched, states)
        setInvalidated((old) => new Set([...old].filter((id) => !matched.has(id))))
        const source = errorSource.current
        if (
          (source.kind === 'trial' && source.profileId && matched.has(source.profileId)) ||
          (source.kind === 'load' &&
            (source.profileId
              ? matched.has(source.profileId)
              : Array.isArray(result.runtime) &&
                (matched.size > 0 || !profiles.some((p) => p.kind === 'harness'))))
        )
          setError('')
      }
    } catch {
      if (current()) setDiscoveryFailed(true)
    } finally {
      if (current()) setDiscovering(false)
    }
  }

  useEffect(() => {
    if (shared && scanSource.current === execute && dataState?.source === execute)
      shared.publish(runtime, discovering, discoveryFailed, invalidated)
  }, [execute, runtime, discovering, discoveryFailed, invalidated, dataState])

  useEffect(() => {
    if (!active) return
    if (!unsaved && !form && !busy) void load()
    void discover()
    return () => {
      loadVersion.current++
      trialVersion.current++
      catalogVersion.current++
      inspectVersion.current++
      discoveryGate.current.begin()
    }
  }, [execute, active])
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (unsaved || busy) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [unsaved, busy])
  useEffect(() => {
    const version = ++inspectVersion.current
    setInspection(null)
    setInspectError(false)
    if (!active || !origin || !formCurrent || !form || form.kind !== 'api' || !validAddress(form.baseUrl))
      return
    const address = form.baseUrl.trim(),
      protocol = form.protocol,
      preset = form.preset
    const timer = window.setTimeout(() => {
      void execute<Inspection>('connection.inspect', {
        baseUrl: address,
        protocol,
        preset,
      })
        .then((result) => {
          if (version === inspectVersion.current)
            setInspection({ value: result, origin, source: execute, address, protocol, preset })
        })
        .catch(() => {
          if (version === inspectVersion.current) setInspectError(true)
        })
    }, 450)
    return () => window.clearTimeout(timer)
  }, [execute, active, origin, formCurrent, form?.kind, form?.baseUrl, form?.protocol, form?.preset])
  const change = (patch: Partial<Form>) => {
    if (!formCurrent) return
    setForm((f) => (f ? { ...f, ...patch } : f))
    setDirty(true)
    setError('')
  }
  const clearDrafts = () => {
    setDirty(false)
    setForm(null)
    formOrigin.current = undefined
    setDraftModels({})
    modelOrigin.current = undefined
    modelRevisions.current = {}
    setError('')
  }
  const leave = (then: () => void) => {
    if (busy) return
    if ((form && !formInWorkspace) || (modelOrigin.current && modelOrigin.current.key !== scopeKey)) return
    const done = () => {
      if (shared && !shared.isCurrent()) return
      clearDrafts()
      then()
    }
    if (!unsaved) done()
    else confirmStep(t('放弃修改'), t('接入设置还有未保存的修改，放弃后无法恢复。'), done)
  }
  const open = (next: Form) => {
    if (form && !formInWorkspace) return
    formTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    leave(() => {
      formOrigin.current = { key: scopeKey, identity: scopeIdentity }
      setForm(next)
      setNotice('')
    })
  }
  const close = () => leave(() => {})
  const refresh = async (message: string) => {
    onChange()
    await load()
    setNotice(message)
  }
  const perform = async (fn: () => Promise<void>) => {
    if (busy) return
    const busyOwner = beginBusy()
    if (!busyOwner) return
    setError('')
    setNotice('')
    try {
      await fn()
    } catch (e) {
      const message = errorText(e)
      setError(form?.key ? message.split(form.key).join('••••') : message)
      if (!form) {
        onChange()
        await load()
      }
    } finally {
      endBusy(busyOwner)
    }
  }
  const save = () => {
    if (!form || !formCurrent || busy) return
    const inspectEpoch = inspectVersion.current
    const currentForm = () =>
      formRef.current === form &&
      formOrigin.current?.key === scopeKey &&
      formOrigin.current?.identity === scopeIdentity &&
      scopeIdentityRef.current === scopeIdentity &&
      executeRef.current === execute &&
      inspectVersion.current === inspectEpoch &&
      (!shared || shared.isCurrent())
    let staleInspection = false
    discoveryGate.current.begin()
    setDiscovering(true)
    setRuntime([])
    void perform(async () => {
      try {
        if (!form.name.trim()) throw new Error(t('请填写名称。'))
        let params: Record<string, unknown>
        if (form.kind === 'api') {
          const address = form.baseUrl.trim()
          if (!validAddress(address) || (new URL(address).protocol === 'http:' && !loopback(address)))
            throw new Error(t('请使用 HTTPS 地址，或使用明确的本机回环 HTTP 地址。'))
          if (form.keyMode === 'none' && !loopback(address))
            throw new Error(t('仅本机回环地址可以不使用密钥。'))
          if (form.keyMode === 'system' && !data?.secureSupported)
            throw new Error(t('当前系统不支持系统凭据存储。'))
          let changedEndpoint =
            !!form.original &&
            (address !== form.original.baseUrl ||
              form.preset !== form.original.preset ||
              form.protocol !== form.original.protocol)
          if (
            changedEndpoint &&
            form.original &&
            form.keyMode !== 'none' &&
            !form.key.trim() &&
            form.preset === form.original.preset &&
            form.keyMode === form.original.keyMode &&
            form.original.hasKey
          ) {
            // The debounced preview is advisory only; inspect the current form and reread its profile.
            const equivalence = await inspectCanonicalCredentialScope(
              {
                id: form.id,
                revision: form.revision,
                preset: form.preset,
                protocol: form.protocol,
                keyMode: form.keyMode,
              },
              form.original,
              {
                inspect: () =>
                  execute<Inspection>('connection.inspect', { baseUrl: address, protocol: form.protocol }),
                readProfiles: async () => (await execute<Connections>('connection.list'))?.profiles,
                current: currentForm,
                observedProfiles: () => dataRef.current?.profiles,
              },
            )
            if (equivalence === 'stale') {
              staleInspection = true
              return
            }
            if (equivalence === 'same') changedEndpoint = false
          }
          const needsKey =
            form.keyMode !== 'none' &&
            (!form.original ||
              changedEndpoint ||
              form.keyMode !== form.original.keyMode ||
              !form.original.hasKey)
          if (needsKey && !form.key.trim())
            throw new Error(t('请重新填写密钥。更换地址、供应商或存储方式后需要重新填写。'))
          params = {
            kind: 'api',
            name: form.name.trim(),
            preset: form.preset,
            baseUrl: address,
            protocol: form.protocol,
            model: form.model.trim(),
            keyMode: form.keyMode,
          }
          if (form.key) params.key = form.key
        } else {
          params = { kind: 'harness', name: form.name.trim(), model: form.id ? form.model.trim() : '' }
          if (!form.id && form.detected)
            Object.assign(params, { harnessId: form.detected.id, path: form.detected.path, confirm: true })
        }
        if (form.id) Object.assign(params, { id: form.id, revision: form.revision })
        await execute<Profile>('connection.save', params)
        setForm(null)
        setDirty(false)
        await refresh(t('已保存。保存不会连接模型服务。'))
      } finally {
        if (!staleInspection) await discover()
      }
    })
  }
  const models = (p: Profile) =>
    confirmStep(
      t('确认读取'),
      t('将向 {address} 请求模型目录。', { address: p.baseUrl }) +
        (p.keyMode === 'none' ? '' : t('使用已配置的密钥。')) +
        t('不会发送案情。'),
      () => {
        const modelDraftPending = () =>
          Object.entries(draftModelsRef.current).some(
            ([id, value]) =>
              modelOrigin.current?.key !== scopeKey ||
              value !== dataRef.current?.profiles.find((item) => item.id === id)?.model,
          )
        if (busy || hasConflict(p) || modelDraftPending() || !canReadModelCatalog(p)) return
        if (!currentCatalogProfile(dataRef.current?.profiles, p)) {
          setError(t('服务已更改或移除，请重新选择。'))
          return
        }
        const busyOwner = beginBusy()
        if (!busyOwner) return
        const attempt = ++catalogVersion.current
        let readVersion: number | undefined
        const viewCurrent = () =>
          catalogVersion.current === attempt &&
          executeRef.current === execute &&
          scopeIdentityRef.current === scopeIdentity &&
          (!shared || shared.isCurrent())
        const current = () =>
          viewCurrent() &&
          !modelDraftPending() &&
          (readVersion === undefined || readVersion === loadVersion.current)
        const invoke: Execute = (op, params = {}) =>
          shared ? shared.executeTracked(op, params, () => {}, current) : execute(op, params)
        const stage = (value: 'reading' | 'unconfirmed') =>
          setCatalogReads((old) => ({
            ...old,
            [p.id]: { identity: scopeIdentity, revision: p.revision, attempt, stage: value },
          }))
        stage('reading')
        setError('')
        setNotice('')
        void (async () => {
          try {
            const result = await readModelCatalog(p, {
              current,
              observedProfiles: () => dataRef.current?.profiles,
              request: () => invoke('connection.models', { id: p.id, revision: p.revision, confirm: true }),
              readBack: () => {
                readVersion = ++loadVersion.current
                return invoke('connection.list')
              },
            })
            if (!viewCurrent()) return
            if (result.kind !== 'confirmed' || !current() || readVersion === undefined) {
              stage('unconfirmed')
              const detail = result.kind === 'failed' && result.error ? ' ' + errorText(result.error) : ''
              setError(t('模型目录刷新未确认。请刷新检测核对配置，或手动填写模型 ID。') + detail)
              return
            }
            // Drop only the no-op draft that was deliberately reverted to the saved value.
            if (
              draftModelsRef.current[p.id] === p.model &&
              modelOrigin.current?.identity === scopeIdentity &&
              modelRevisions.current[p.id] === p.revision
            ) {
              delete modelRevisions.current[p.id]
              if (Object.keys(draftModelsRef.current).length === 1) modelOrigin.current = undefined
              setDraftModels((drafts) => {
                const next = { ...drafts }
                if (next[p.id] === p.model) delete next[p.id]
                return next
              })
            }
            dataRef.current = result.connections
            appliedLoadVersion.current = readVersion
            setDataState({ value: result.connections, source: execute })
            setCatalogReads((old) => {
              const next = { ...old }
              if (next[p.id]?.attempt === attempt) delete next[p.id]
              return next
            })
            onChange()
            const refreshed = result.connections.profiles.find((profile) => profile.id === p.id)
            setNotice(
              t(
                refreshed && allModelsRetired(refreshed)
                  ? '目录已刷新，但没有可选择的模型。已保留原设置，请核对服务。'
                  : '模型目录已读取，请核对选中的模型。可通过试答检查连通性。',
              ),
            )
          } finally {
            endBusy(busyOwner)
          }
        })()
      },
    )
  const select = (p: Profile, model: string) => {
    if (hasConflict(p)) return
    if (!modelCurrent || (modelOrigin.current && modelOrigin.current.key !== scopeKey)) return
    if (modelRevisions.current[p.id] !== undefined && modelRevisions.current[p.id] !== p.revision) return
    if (!model.trim()) {
      setError(t('请填写模型名称。'))
      return
    }
    if (model.trim() !== p.model && knownRetiredModel(p, model.trim())) {
      setError(t('上次完整目录已明确标记此型号退役，请选择其他型号。'))
      return
    }
    void perform(async () => {
      await execute<Profile>('connection.select', { id: p.id, revision: p.revision, model: model.trim() })
      setDraftModels((d) => {
        const n = { ...d }
        delete n[p.id]
        delete modelRevisions.current[p.id]
        return n
      })
      await refresh(t('模型选择已保存。'))
    })
  }
  const test = (p: Profile) =>
    confirmStep(
      t('确认试答'),
      [
        connectionLabel(p, dataRef.current?.profiles ?? []) + ' · ' + (p.model || t('程序默认模型')),
        p.kind === 'harness' ? p.path : p.baseUrl,
        p.kind === 'harness' ? t(p.detail || '') : '',
        t('仅发送“仅回复 OK”的连接测试，不包含案情，可能产生费用。'),
      ]
        .filter(Boolean)
        .join('\n'),
      () => {
        if (busy || hasConflict(p)) return
        const isHarness = p.kind === 'harness'
        const busyOwner = beginBusy()
        if (!busyOwner) return
        const attemptId = makeId()
        const started = Date.now()
        const uncertain = () => new Error(t('试答结果无法确认，请主动刷新检测并核对试答历史。'))
        if (shared && !shared.beginTrial(p.id, p.revision, attemptId)) {
          endBusy(busyOwner)
          return
        }
        const trial = ++trialVersion.current
        if (isHarness) {
          shared?.publish([], true, false, invalidated)
          discoveryGate.current.begin()
          setDiscovering(true)
          setRuntime([])
        }
        setError('')
        setNotice('')
        void (async () => {
          try {
            const result = await execute<Profile | ClassifiedFailure>('connection.test', {
              id: p.id,
              revision: p.revision,
              confirm: true,
              ...(isHarness ? { classifyTestFailure: true } : {}),
            })
            if (trial !== trialVersion.current || executeRef.current !== execute) throw uncertain()
            if (!result || typeof result !== 'object' || Array.isArray(result)) throw uncertain()
            let success: Profile | undefined
            if ('testFailure' in result) {
              const failure = result.testFailure
              if (
                !isHarness ||
                Object.keys(result).length !== 1 ||
                !failure ||
                Object.keys(failure).some((key) => key !== 'stage' && key !== 'message') ||
                !['identity', 'execution'].includes(failure.stage) ||
                typeof failure.message !== 'string' ||
                !failure.message.trim()
              )
                throw uncertain()
              if (failure.stage === 'identity') {
                shared?.finishTrial(p.id, attemptId)
                shared?.invalidate(p.id)
                setInvalidated((old) => new Set(old).add(p.id))
              }
              setError(
                failure.stage === 'identity' || !shared
                  ? failure.message
                  : t('本次试答结果无法确认，请核对试答历史与服务记录，不会自动重试。'),
                failure.stage === 'identity' ? 'trial' : 'other',
                p.id,
              )
            } else {
              if (
                isHarness ? !validTrialReceipt(result, p, started) : !validApiTrialReceipt(result, p, started)
              )
                throw uncertain()
              success = result
            }
            onChange()
            const loaded = await load(isHarness ? p.id : undefined)
            if (trial !== trialVersion.current || executeRef.current !== execute) throw uncertain()
            if (!isHarness && success && !observedApiTrialReceipt(loaded?.profiles, success))
              throw uncertain()
            if (isHarness && success) {
              const observed = loaded?.profiles.find((item) => item.id === p.id)
              if (
                !observed ||
                observed.revision !== success.revision ||
                observed.kind !== 'harness' ||
                observed.harnessId !== p.harnessId ||
                observed.path !== p.path ||
                observed.status !== 'verified' ||
                observed.model !== success.model ||
                observed.servedModel !== success.servedModel ||
                observed.verifiedAt !== success.verifiedAt
              )
                throw uncertain()
            }
            if (isHarness) {
              if (loaded) await discover()
              else {
                setDiscoveryFailed(true)
                setDiscovering(false)
              }
            }
            if (trial !== trialVersion.current || executeRef.current !== execute) throw uncertain()
            if (success) {
              shared?.finishTrial(p.id, attemptId)
              setNotice(
                success.servedModel
                  ? t('试答成功，服务返回型号 {model}。', { model: success.servedModel })
                  : t('试答成功。'),
              )
            }
          } catch (e) {
            if (notIssued(e)) shared?.markTrialNotIssued(p.id, attemptId)
            if (executeRef.current !== execute) return
            const message = errorText(e)
            // Unknown failure stages (including older backends) fail closed.
            if (isHarness) {
              shared?.invalidate(p.id)
              setInvalidated((old) => new Set(old).add(p.id))
            }
            setError(
              notIssued(e)
                ? t('来源核对未通过，本次试答未发出。')
                : trial !== trialVersion.current
                  ? t('试答结果无法确认，请主动刷新检测并核对试答历史。')
                  : message,
              isHarness ? 'trial' : 'other',
              isHarness ? p.id : undefined,
            )
            if (trial !== trialVersion.current) return
            onChange()
            const loaded = await load(isHarness ? p.id : undefined)
            if (isHarness) {
              if (loaded) await discover()
              else {
                setDiscoveryFailed(true)
                setDiscovering(false)
              }
            }
          } finally {
            endBusy(busyOwner)
          }
        })()
      },
    )
  const remove = (p: Profile) =>
    confirmStep(
      t('确认移除'),
      t('将移除「{name}」和关联凭据。已交回的历史结果保留。', {
        name: connectionLabel(p, dataRef.current?.profiles ?? []),
      }),
      () => {
        if (hasConflict(p)) return
        void perform(async () => {
          await execute('connection.remove', { id: p.id, revision: p.revision, confirm: true })
          await refresh(t('已移除。'))
        })
      },
    )
  const fromPreset = (id: string): Form => {
    const p = data?.presets.find((item) => item.id === id)
    return {
      ...blank(),
      preset: id,
      name: p?.name || '',
      baseUrl: p?.baseUrl || '',
      protocol: id === 'custom' ? 'auto' : p?.protocol || 'auto',
      keyMode: id === 'ollama' || id === 'magpie' ? 'none' : 'session',
      key: '',
    }
  }
  const presetChange = (id: string) => {
    if (!form || !formCurrent || id === form.preset) return
    const { preset, name, baseUrl, protocol, keyMode } = fromPreset(id)
    const patch = { preset, name, baseUrl, protocol, keyMode, key: '', model: '' }
    if (!dirty) {
      change(patch)
      return
    }
    const originalForm = form
    const originalIdentity = scopeIdentity
    const originalData = data
    let used = false
    const current = () =>
      questionRef.current?.yes === apply &&
      (!shared || shared.isCurrent()) &&
      scopeIdentityRef.current === originalIdentity &&
      formOrigin.current?.identity === originalIdentity
    const valid = () =>
      !used && current() && formRef.current === originalForm && dataRef.current === originalData
    const apply = () => {
      if (!valid()) return
      used = true
      change(patch)
    }
    confirmStep(
      t('确认切换服务商'),
      t('切换将覆盖未保存的名称、地址、协议、密钥和模型。取消可保留当前输入。'),
      apply,
      valid,
      current,
    )
  }
  const localStatus = (p: Profile) =>
    invalidated.has(p.id)
      ? 'recheckRequired'
      : shared
        ? shared.status(p)
        : runtimeStatus(p, discovering, discoveryFailed, runtime)
  return (
    <div className="cn-root">
      <div className="cn-page">
        <header className="cn-header">
          <div>
            <h2 ref={pageHeading} tabIndex={-1}>
              {t('模型与 Agent')}
            </h2>
            <p>{t('配置模型服务和本机助理，交办时选择使用的方式。')}</p>
          </div>
          <button className="cn-primary" disabled={busy || routeDirty} onClick={() => open(blank())}>
            <AddItem size={14} /> {t('添加模型服务')}
          </button>
        </header>
        <div className="cn-note">
          {demo && t('演示区单独保存配置，读取模型和试答仍会发出真实请求。')}
          {t('本机网关也可能转发到外部服务。发送案情前，请先核对预览。')}
        </div>
        {error && (
          <div className="cn-alert" role="alert">
            {error}
          </div>
        )}
        {notice && (
          <div className="cn-success" role="status">
            {notice}
          </div>
        )}
        <section className="cn-section" inert={routeDirty}>
          <div className="cn-section-head">
            <div>
              <h2>{t('已保存的接入')}</h2>
              <p>{t('保存、读取目录和试答是三个独立步骤。')}</p>
            </div>
            <span>{data ? t('{v0} 项', { v0: data.profiles.length }) : t('读取中…')}</span>
          </div>
          {data && data.profiles.length === 0 && (
            <div className="cn-empty">
              <strong>{t('还没有接入配置')}</strong>
              <p>{t('选一个服务预填地址与协议，或在下方启用已安装的助理。')}</p>
              <p>{t('请手动选择接入方式；发现程序和保存配置不代表调用已验证。')}</p>
              <div className="cn-quick">
                {data.presets.map((p) => (
                  <button type="button" key={p.id} disabled={busy} onClick={() => open(fromPreset(p.id))}>
                    {t(p.name)}
                  </button>
                ))}
              </div>
            </div>
          )}
          {hasModelDraft && (
            <div className="cn-unsaved">
              {t('模型名称尚未保存。')}
              {modelOrigin.current?.key === scopeKey && !modelCurrent && (
                <button
                  type="button"
                  onClick={async () => {
                    const loaded = await load()
                    if (!loaded || (shared && !shared.isCurrent())) return
                    if (
                      Object.keys(draftModels).some(
                        (id) =>
                          loaded.profiles.find((p) => p.id === id)?.revision !== modelRevisions.current[id],
                      )
                    ) {
                      setError(t('服务已更改或移除，请重新选择。'))
                      return
                    }
                    modelOrigin.current = { key: scopeKey, identity: scopeIdentity }
                    setDraftModels({ ...draftModels })
                  }}
                >
                  {t('恢复表单并重新核对')}
                </button>
              )}
              <button
                disabled={busy || modelOrigin.current?.key !== scopeKey}
                onClick={() => {
                  modelOrigin.current = undefined
                  modelRevisions.current = {}
                  setDraftModels({})
                }}
              >
                {t('撤销更改')}
              </button>
            </div>
          )}
          {data?.profiles.map((p) => {
            const label = connectionLabel(p, data.profiles)
            const conflict = connectionLabelConflict(p, data.profiles)
            const catalogRead = catalogReads[p.id]
            const catalogStage =
              catalogRead?.identity === scopeIdentity &&
              catalogRead.revision === p.revision &&
              (catalogRead.stage !== 'reading' || catalogRead.attempt === catalogVersion.current)
                ? catalogRead.stage
                : undefined
            const noSelectable = allModelsRetired(p)
            const priorRetired = knownRetiredModel(p, p.model)
            const newRetired =
              (visibleModels[p.id] ?? p.model).trim() !== p.model &&
              knownRetiredModel(p, (visibleModels[p.id] ?? p.model).trim())
            const actionLabel = (action: string) => t('{action} · {name}', { action: t(action), name: label })
            return (
              <article className="cn-row" key={p.id}>
                <div className="cn-row-main">
                  <div className="cn-row-title">
                    <strong>{label}</strong>
                    <span className={'cn-badge cn-' + p.status}>
                      {p.status === 'verified'
                        ? p.kind === 'harness' || priorRetired || noSelectable
                          ? t('历史试答成功')
                          : t('试答成功')
                        : p.status === 'listed'
                          ? noSelectable
                            ? t('目录无可选模型')
                            : t('目录可用')
                          : t('已保存')}
                    </span>
                    <span className="cn-kind">
                      {p.kind === 'api' ? t(protocolNames[p.protocol as Protocol]) : t('本机助理')}
                    </span>
                    {p.kind === 'api' && (
                      <span className="cn-kind">
                        {p.keyMode === 'system'
                          ? t('系统凭据 · 调用时读取')
                          : p.keyMode === 'session'
                            ? t('当前会话')
                            : t('无密钥')}
                      </span>
                    )}
                  </div>
                  <div className="cn-meta">
                    {p.kind === 'api' ? t('列表隐藏服务地址') : t('列表隐藏程序路径')}
                    {p.model
                      ? t(' · 已选择模型')
                      : p.kind === 'harness'
                        ? t(' · 使用默认模型')
                        : t(' · 尚未选择模型')}
                  </div>
                  {conflict && (
                    <div className="cn-warning" role="status">
                      {t('接入标记冲突，请先核对设置。')}
                    </div>
                  )}
                  {p.kind === 'harness' && (
                    <div className="cn-warning" role="status">
                      {t(
                        {
                          checking: '正在检测本机助理，当前可用性待核。',
                          failed: '检测失败，当前可用性待核。请刷新检测。',
                          missing: '本次未发现原助理，配置和历史仍保留。请刷新检测。',
                          changed: '程序路径或内容已变化，请核对后重新启用。',
                          recheckRequired: '程序身份需要重新核对，请主动刷新检测；若程序已变化，请重新启用。',
                          unavailable: '发现的程序目前不可启用，请核对后重新检测。',
                          matched: '本次已核对程序身份；调用仍需逐次确认。',
                          identityUnknown: '当前无法核验程序身份，请刷新检测。',
                        }[localStatus(p)],
                      )}
                    </div>
                  )}
                  {shared?.trialPending(p.id) !== undefined && (
                    <div className="cn-warning" role="status">
                      {t(
                        shared.trialNotIssued(p.id)
                          ? '来源核对未通过，本次试答未发出。'
                          : '本次试答结果无法确认，请核对试答历史与服务记录，不会自动重试。',
                      )}{' '}
                      {label} · {shared.trialPending(p.id)}{' '}
                      <button
                        type="button"
                        onClick={((token) => () => {
                          if (token) shared.finishTrial(p.id, token)
                        })(shared.trialToken(p.id))}
                      >
                        {t('我已核对试答记录')}
                      </button>
                    </div>
                  )}
                  {p.servedModel && (
                    <div className="cn-meta">{t('服务返回型号 {model}', { model: p.servedModel })}</div>
                  )}
                  {p.kind === 'api' && p.keyState === 'missing' && (
                    <div className="cn-warning">{t('密钥不可用，请编辑并重新填写。')}</div>
                  )}
                  {noSelectable && (
                    <div className="cn-warning" role="status">
                      {t('目录已刷新，但没有可选择的模型。已保留原设置，请核对服务。')}
                    </div>
                  )}
                  {priorRetired && (
                    <div className="cn-warning" role="status">
                      {t('原保存型号已退役，保留历史设置，不代表当前可用。')}
                    </div>
                  )}
                  {newRetired && (
                    <div className="cn-warning" role="status">
                      {t('上次完整目录已明确标记此型号退役，请选择其他型号。')}
                    </div>
                  )}
                  {p.kind === 'api' && catalogStage && (
                    <div className={catalogStage === 'reading' ? 'cn-meta' : 'cn-warning'} role="status">
                      {t(
                        catalogStage === 'reading'
                          ? '正在读取模型目录…'
                          : '本次目录未确认刷新，保留此前配置与目录。',
                      )}
                    </div>
                  )}
                  {p.kind === 'api' && (
                    <div className="cn-model">
                      <label htmlFor={`model-${p.id}`}>{t('模型')}</label>
                      <input
                        disabled={
                          busy ||
                          conflict ||
                          !modelCurrent ||
                          (modelRevisions.current[p.id] !== undefined &&
                            modelRevisions.current[p.id] !== p.revision)
                        }
                        id={`model-${p.id}`}
                        list={`models-${p.id}`}
                        value={visibleModels[p.id] ?? p.model}
                        placeholder={t('输入或选择模型名称')}
                        onChange={(e) => updateModelDraft(p, e.target.value)}
                      />
                      <datalist id={`models-${p.id}`}>
                        {p.models.map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                      <button
                        disabled={
                          busy ||
                          conflict ||
                          !modelCurrent ||
                          (modelRevisions.current[p.id] !== undefined &&
                            modelRevisions.current[p.id] !== p.revision) ||
                          (visibleModels[p.id] ?? p.model).trim() === p.model ||
                          newRetired
                        }
                        onClick={() => select(p, visibleModels[p.id] ?? p.model)}
                      >
                        {t('保存模型')}
                      </button>
                    </div>
                  )}
                  {p.kind === 'api' && <ModelCatalogTime profile={p} />}
                  {p.kind === 'api' && (
                    <ModelCapabilitySummary profile={p} model={visibleModels[p.id] ?? p.model} />
                  )}
                  {p.kind === 'api' && (
                    <ModelShutdownAnnouncement profile={p} model={visibleModels[p.id] ?? p.model} />
                  )}
                  {p.kind === 'api' && p.models.length > 0 && (
                    <details className="cn-catalog">
                      <summary>{t('浏览模型目录')}</summary>
                      <ModelPicker
                        profile={p}
                        value={visibleModels[p.id] ?? p.model}
                        disabled={
                          busy ||
                          conflict ||
                          !modelCurrent ||
                          (modelRevisions.current[p.id] !== undefined &&
                            modelRevisions.current[p.id] !== p.revision)
                        }
                        onChange={(model) => updateModelDraft(p, model)}
                      />
                    </details>
                  )}
                </div>
                <div className="cn-actions">
                  <button
                    className="cn-use"
                    aria-label={actionLabel('本次在首页使用')}
                    disabled={
                      busy ||
                      conflict ||
                      (p.kind === 'harness' && localStatus(p) !== 'matched') ||
                      !ready(p) ||
                      (visibleModels[p.id] ?? p.model) !== p.model
                    }
                    onClick={() => {
                      if (hasConflict(p)) return
                      leave(() => {
                        if (
                          !hasConflict(p) &&
                          dataRef.current?.profiles.some(
                            (current) => current.id === p.id && current.revision === p.revision,
                          )
                        )
                          onChoose(p)
                      })
                    }}
                  >
                    {t('本次在首页使用')}
                  </button>
                  {p.kind === 'api' && (
                    <button
                      aria-label={actionLabel(catalogStage === 'reading' ? '读取中…' : '读取模型')}
                      disabled={busy || conflict || !canReadModelCatalog(p) || hasModelDraft}
                      onClick={() => {
                        if (!hasConflict(p)) models(p)
                      }}
                    >
                      {t(catalogStage === 'reading' ? '读取中…' : '读取模型')}
                    </button>
                  )}
                  <button
                    aria-label={actionLabel('试答')}
                    disabled={
                      busy ||
                      conflict ||
                      (p.kind === 'harness' && localStatus(p) !== 'matched') ||
                      !ready(p) ||
                      (visibleModels[p.id] ?? p.model) !== p.model
                    }
                    onClick={() => {
                      if (hasConflict(p)) return
                      const token = shared?.trialToken(p.id)
                      token && shared
                        ? confirmStep(
                            t('我已核对试答记录'),
                            t('本次试答结果无法确认，请核对试答历史与服务记录，不会自动重试。'),
                            () => shared.finishTrial(p.id, token),
                          )
                        : test(p)
                    }}
                  >
                    {t('试答')}
                  </button>
                  <button
                    aria-label={actionLabel('编辑')}
                    disabled={busy || conflict}
                    onClick={() => {
                      if (!hasConflict(p)) open(editForm(p))
                    }}
                  >
                    {t('编辑')}
                  </button>
                  <button
                    aria-label={actionLabel('移除')}
                    disabled={busy || conflict}
                    onClick={() => {
                      if (!hasConflict(p)) remove(p)
                    }}
                  >
                    {t('移除')}
                  </button>
                </div>
              </article>
            )
          })}
        </section>
        <section className="cn-section" inert={routeDirty}>
          <div className="cn-section-head">
            <div>
              <h2>{t('本机助理')}</h2>
              <p>{t('仅检测已安装程序，不会执行。外接程序使用自己的登录与权限，请只启用信任的程序。')}</p>
            </div>
            <button disabled={discovering || busy} onClick={() => void discover(true)}>
              {discovering ? t('检测中…') : t('刷新检测')}
            </button>
          </div>
          {discoveryFailed && (
            <div className="cn-alert" role="alert">
              {t('检测失败，请刷新检测；也可添加模型服务。')}
            </div>
          )}
          {!discovering && !discoveryFailed && detected.length === 0 && (
            <div className="cn-empty" role="status">
              {t('未发现本机助理。可刷新检测，或添加模型服务。')}
            </div>
          )}
          <p className="cn-meta">
            {t('发现路径不代表依赖完整或调用已验证。请手动启用受支持的程序，或添加模型服务。')}
          </p>
          {detected.map((d) => (
            <article className="cn-row" key={`${d.id}-${d.path}`}>
              <div className="cn-row-main">
                <div className="cn-row-title">
                  <strong>{d.label}</strong>
                  <span className="cn-kind">
                    {d.canRun ? t('已发现，可手动启用') : t('仅发现，不可启用')}
                  </span>
                </div>
                <div className="cn-meta">{d.path}</div>
                <div className="cn-meta">
                  {d.id === 'dsh' && d.detail === '仅发现：尚无固定启动器'
                    ? t('已发现 DSH，但 SuitAgent 尚未支持启用；重新安装不能解决客户端适配缺口。')
                    : t(d.detail || '')}
                </div>
              </div>
              <div className="cn-actions">
                <button
                  disabled={!d.canRun || busy}
                  aria-label={t('启用 {name}', { name: d.label })}
                  onClick={() => open({ ...blank(), kind: 'harness', name: d.label, detected: d })}
                >
                  {t('启用')}
                </button>
              </div>
            </article>
          ))}
        </section>
        <RoleRoutes
          execute={execute}
          active={active}
          profiles={data?.profiles ?? []}
          blocked={profileUnsaved || busy || !!form}
          onDirty={setRouteDirty}
        />
        {form && formInWorkspace && (
          <Sheet
            className="cn-dialog"
            label={form.id ? t('编辑接入') : form.kind === 'api' ? t('添加模型服务') : t('启用本机助理')}
            onCancel={close}
            busy={busy}
            returnFocus={formTrigger}
            fallbackFocus={pageHeading}
          >
            <div className="cn-dialog-head">
              <div>
                <div className="cn-eyebrow">{form.kind === 'api' ? t('模型服务') : t('本机助理')}</div>
                <h2 id="cn-dialog-title">
                  {form.id ? t('编辑接入') : form.kind === 'api' ? t('添加模型服务') : t('启用本机助理')}
                </h2>
              </div>
              <button aria-label={t('关闭')} disabled={busy} onClick={close}>
                <X size={17} />
              </button>
            </div>
            <div className="cn-fields">
              <fieldset className="cn-form" disabled={busy}>
                {dirty && <div className="cn-unsaved">{t('修改尚未保存。')}</div>}
                {error && (
                  <div className="cn-alert" role="alert">
                    {error}
                  </div>
                )}
                {form.kind === 'api' && (
                  <label>
                    {t('服务商')}
                    <select value={form.preset} onChange={(e) => presetChange(e.target.value)}>
                      <option value="custom">{t('自定义')}</option>
                      {data?.presets
                        .filter((p) => p.id !== 'custom')
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {t(p.name)}
                          </option>
                        ))}
                    </select>
                    <small>{t(data?.presets.find((p) => p.id === form.preset)?.hint || '')}</small>
                  </label>
                )}
                <label>
                  {t('名称')}
                  <input
                    value={form.name}
                    onChange={(e) => change({ name: e.target.value })}
                    placeholder={t('方便识别的名称')}
                  />
                </label>
                {form.kind === 'api' ? (
                  <>
                    <label>
                      {t('服务地址')}
                      <input
                        value={form.baseUrl}
                        onChange={(e) => change({ baseUrl: e.target.value, key: '' })}
                        placeholder="https://api.example.com/v1"
                        autoComplete="off"
                      />
                    </label>
                    {inspectError && (
                      <div className="cn-warning">{t('请检查地址、接口协议与服务商是否一致。')}</div>
                    )}
                    {inspection && (
                      <div className="cn-inspect">
                        {t('将使用 {protocol} · {address}', {
                          protocol: t(protocolNames[inspection.protocol]),
                          address: inspection.baseUrl,
                        })}
                        {inspection.local ? t(' · 本机地址') : ''}
                      </div>
                    )}
                    {inspection && (
                      <ProviderGuidance
                        inspection={inspection}
                        address={form.baseUrl}
                        protocol={form.protocol}
                      />
                    )}
                    <label>
                      {t('接口协议')}
                      <select
                        value={form.protocol}
                        onChange={(e) => change({ protocol: e.target.value as Protocol | 'auto', key: '' })}
                      >
                        <option value="auto">{t('自动识别')}</option>
                        <option value="chat">Chat Completions</option>
                        <option value="responses">Responses</option>
                        <option value="anthropic">Anthropic</option>
                        <option value="gemini">Gemini</option>
                      </select>
                    </label>
                    <label>
                      {t('密钥存储')}
                      <select
                        value={form.keyMode}
                        onChange={(e) => change({ keyMode: e.target.value as KeyMode, key: '' })}
                      >
                        <option value="session">{t('当前会话暂存')}</option>
                        <option value="system" disabled={!data?.secureSupported}>
                          {t('系统凭据')}
                          {!data?.secureSupported ? t('（不可用）') : ''}
                        </option>
                        <option value="none">{t('无密钥（仅本机回环）')}</option>
                      </select>
                    </label>
                    {form.keyMode !== 'none' && (
                      <label>
                        {t('密钥')}
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={form.key}
                          onChange={(e) => change({ key: e.target.value })}
                          placeholder={form.original?.hasKey ? t('已配置，留空沿用原密钥') : t('填写密钥')}
                        />
                        <small>{t('密钥不会回显。更换地址、供应商或存储方式时需重新填写。')}</small>
                      </label>
                    )}
                    <label>
                      {t('模型名称')}
                      <span className="cn-optional">{t('可留空')}</span>
                      <input
                        value={form.model}
                        onChange={(e) => change({ model: e.target.value })}
                        placeholder={t('也可保存后读取或手动填写')}
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <div className="cn-note">
                      {form.detected?.path || form.original?.path}
                      <br />
                      {t(form.detected?.detail || form.original?.detail || '')}
                    </div>
                    {form.id && (
                      <label>
                        {t('模型名称')}
                        <span className="cn-optional">{t('留空使用程序默认值')}</span>
                        <input value={form.model} onChange={(e) => change({ model: e.target.value })} />
                      </label>
                    )}
                  </>
                )}
              </fieldset>
            </div>
            <div className="cn-dialog-foot">
              <span>{t('保存不会发送测试请求')}</span>
              <div>
                {!formCurrent && (
                  <button
                    type="button"
                    onClick={async () => {
                      const loaded = await load()
                      if (!loaded || (shared && !shared.isCurrent())) return
                      if (
                        form.id &&
                        loaded.profiles.find((p) => p.id === form.id)?.revision !== form.revision
                      ) {
                        setError(t('服务已更改或移除，请重新选择。'))
                        return
                      }
                      formOrigin.current = { key: scopeKey, identity: scopeIdentity }
                      setForm({ ...form })
                    }}
                  >
                    {t('恢复表单并重新核对')}
                  </button>
                )}
                <button onClick={close} disabled={busy}>
                  {t('取消')}
                </button>
                <button className="cn-primary" onClick={save} disabled={busy || !formCurrent}>
                  {busy ? t('保存中…') : form.kind === 'harness' && !form.id ? t('确认启用') : t('保存')}
                </button>
              </div>
            </div>
          </Sheet>
        )}
        {question && questionOrigin.current === scopeIdentity && (
          <Sheet
            className="cn-notice"
            label={question.action}
            onCancel={() => dismissQuestion(question)}
            busy={false}
          >
            <header>
              <h2>{question.action}</h2>
            </header>
            <p>{question.detail}</p>
            <footer>
              <small>{t('模型与 Agent')}</small>
              <button onClick={() => dismissQuestion(question)}>{t('取消')}</button>
              <button
                className="cn-action"
                onClick={() => {
                  if (questionOrigin.current !== scopeIdentity || (shared && !shared.isCurrent())) return
                  if (question.valid) {
                    if (!question.valid()) return
                    question.yes()
                    questionRef.current = undefined
                  }
                  questionOrigin.current = undefined
                  ask(undefined)
                  if (!question.valid) question.yes()
                }}
              >
                {question.action}
              </button>
            </footer>
          </Sheet>
        )}
      </div>
    </div>
  )
}
