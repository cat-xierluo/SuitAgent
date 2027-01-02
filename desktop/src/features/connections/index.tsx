import { Plus as AddItem, X } from '../../icons'
import { t } from '../../i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Execute } from '../../types'
import type { Connections, Detected, KeyMode, Preset, Profile, Protocol } from './types'
import { Sheet } from './RunConnection'
import { ModelPicker } from './ModelPicker'
import { ModelCapabilitySummary } from './ModelCapabilitySummary'
import { ModelShutdownAnnouncement } from './ModelShutdownAnnouncement'
import { ModelCatalogTime } from './ModelCatalogTime'
import { canTestApi, readApiTrial } from './apiTrialReceipt'
import {
  allModelsRetired,
  canReadModelCatalog,
  changedKnownRetiredModel,
  currentCatalogProfile,
  knownRetiredModel,
  readModelCatalog,
} from './modelCatalogReceipt'
import { RoleRoutes } from './RoleRoutes'
import { ready } from './types'
import './connections.css'
import { ProviderGuidance } from './ProviderGuidance'
import { matchesInspectedAddress, type Inspection } from './providerGuidanceData'
import { inspectCanonicalCredentialScope } from './apiCredentialScope'

export type { Connections, Detected, KeyMode, Preset, Profile, Protocol } from './types'
type Props = {
  active: boolean
  onDirty: (value: boolean) => void
  execute: Execute
  demo: boolean
  workspace: string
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
  execute,
  demo,
  workspace,
  onChange,
  onChoose,
}: Props) {
  const [question, ask] = useState<{
    action: string
    detail: string
    yes: () => void
    catalogScope?: object
  }>()
  const confirmStep = (action: string, detail: string, yes: () => void, catalogScope?: object) =>
    ask({ action, detail, yes, catalogScope })
  const [dataState, setDataState] = useState<{ value: Connections; source: Execute } | null>(null)
  const data = dataState?.source === execute ? dataState.value : null
  const dataRef = useRef<Connections | null>(data)
  dataRef.current = data
  const scopeRef = useRef({ execute, active })
  if (scopeRef.current.execute !== execute || scopeRef.current.active !== active)
    scopeRef.current = { execute, active }
  const scope = scopeRef.current
  const catalogPending = useRef(false)
  const catalogDataScopeRef = useRef<object | undefined>(undefined)
  const [catalogStage, setCatalogStage] = useState<{
    scope: object
    id: string
    revision: number
    stage: 'reading' | 'unconfirmed'
  }>()
  const publish = (value: Connections) => {
    // Catalog actions must be based on a list published in this exact view.
    // Other settings operations and the displayed data retain their existing contracts.
    catalogDataScopeRef.current = presetScope
    dataRef.current = value
    setDataState({ value, source: execute })
  }
  const [detected, setDetected] = useState<Detected[]>([])
  const [form, setForm] = useState<Form | null>(null)
  const formRef = useRef(form)
  formRef.current = form
  const [dirty, setDirty] = useState(false)
  const [routeDirty, setRouteDirty] = useState(false)
  // Each opening and workspace view has an independent advisory receipt.
  // The already-rendered value disappears synchronously when its form or workspace changes.
  const formGeneration = useRef(0)
  const formInspectionOrigin = useRef<{ execute: Execute; demo: boolean; workspace: string } | null>(null)
  const formInInspectionWorkspace =
    formInspectionOrigin.current?.execute === execute && formInspectionOrigin.current.demo === demo
  const formInAdvisoryWorkspace =
    formInInspectionWorkspace && formInspectionOrigin.current?.workspace === workspace
  const inspectionScopeRef = useRef({ execute, active, demo })
  if (
    inspectionScopeRef.current.execute !== execute ||
    inspectionScopeRef.current.active !== active ||
    inspectionScopeRef.current.demo !== demo
  )
    inspectionScopeRef.current = { execute, active, demo }
  const inspectionScope = inspectionScopeRef.current
  // Provider-choice confirmation and catalog operations are scoped to the exact workspace view.
  // Other form and operation lifecycles retain their original contracts.
  const presetScopeRef = useRef({ inspectionScope, workspace })
  if (
    presetScopeRef.current.inspectionScope !== inspectionScope ||
    presetScopeRef.current.workspace !== workspace
  )
    presetScopeRef.current = { inspectionScope, workspace }
  const presetScope = presetScopeRef.current
  const apiTrialPending = useRef<object | undefined>(undefined)
  const apiTrialGeneration = useRef(0)
  useLayoutEffect(
    () => () => {
      apiTrialGeneration.current++
    },
    [presetScope],
  )

  useLayoutEffect(() => {
    ask((old) => (old?.catalogScope && old.catalogScope !== presetScope ? undefined : old))
    setCatalogStage((old) => (old && old.scope !== presetScope ? undefined : old))
  }, [presetScope])
  type PresetQuestion = {
    form: Form
    data: Connections | null
    scope: typeof presetScope
    generation: number
    patch: Partial<Form>
  }
  const [presetQuestion, setPresetQuestion] = useState<PresetQuestion>()
  const presetQuestionRef = useRef<PresetQuestion | undefined>(undefined)
  const clearPresetQuestion = () => {
    presetQuestionRef.current = undefined
    setPresetQuestion(undefined)
  }
  useLayoutEffect(() => {
    clearPresetQuestion()
    return () => {
      presetQuestionRef.current = undefined
    }
  }, [presetScope])
  const generation = formGeneration.current
  const [inspectionState, setInspectionState] = useState<{
    value: Inspection | null
    scope: typeof presetScope
    generation: number
    id?: string
    revision?: number
    address: string
    protocol: Form['protocol']
    preset: string
  } | null>(null)
  const currentInspection =
    active &&
    formInAdvisoryWorkspace &&
    form?.kind === 'api' &&
    inspectionState?.scope === presetScope &&
    inspectionState.generation === generation &&
    inspectionState.id === form.id &&
    inspectionState.revision === form.revision &&
    inspectionState.address === form.baseUrl.trim() &&
    inspectionState.protocol === form.protocol &&
    inspectionState.preset === form.preset
      ? inspectionState
      : null
  const inspection = currentInspection?.value ?? null
  const inspectError = !!currentInspection && !currentInspection.value
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [discovering, setDiscovering] = useState(false)
  const [draftModels, setDraftModels] = useState<Record<string, string>>({})
  const draftModelsRef = useRef(draftModels)
  draftModelsRef.current = draftModels
  const hasModelDraft = Object.entries(draftModels).some(
    ([id, value]) => value !== data?.profiles.find((p) => p.id === id)?.model,
  )
  const blockedRetiredDrafts = new Set(
    data?.profiles.filter((p) => changedKnownRetiredModel(p, draftModels[p.id] ?? p.model)).map((p) => p.id),
  )
  const profileUnsaved = dirty || hasModelDraft
  const unsaved = profileUnsaved || routeDirty
  useEffect(() => onDirty(unsaved || busy), [onDirty, unsaved, busy])
  const inspectVersion = useRef(0)
  const loadVersion = useRef(0)
  const load = async () => {
    const version = ++loadVersion.current
    try {
      const result = await execute<Connections>('connection.list')
      if (version === loadVersion.current && scopeRef.current === scope) {
        publish(result)
        return true
      }
    } catch (e) {
      if (version === loadVersion.current && scopeRef.current === scope) setError(errorText(e))
    }
    return false
  }
  const reloadStored = async () => {
    if (busy || unsaved || form) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if ((await load()) && scopeRef.current === scope) {
        setCatalogStage(undefined)
        onChange()
        setNotice(t('已重新读取本机接入配置。未请求模型目录。'))
      }
    } finally {
      setBusy(false)
    }
  }
  const discover = async () => {
    setDiscovering(true)
    try {
      const result = await execute<{ items: Detected[] }>('connection.discover')
      setDetected(result.items)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setDiscovering(false)
    }
  }
  useEffect(() => {
    if (!active) return
    if (!unsaved && !form && (!busy || !data)) void load()
    void discover()
    return () => {
      loadVersion.current++
      inspectVersion.current++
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
    setInspectionState(null)
    if (!active || !formInAdvisoryWorkspace || !form || form.kind !== 'api' || !validAddress(form.baseUrl))
      return
    const { id, revision, protocol, preset } = form
    const address = form.baseUrl.trim()
    const current = () =>
      version === inspectVersion.current &&
      formGeneration.current === generation &&
      presetScopeRef.current === presetScope
    const publish = (value: Inspection | null) => {
      if (current())
        setInspectionState({
          value,
          scope: presetScope,
          generation,
          id,
          revision,
          address,
          protocol,
          preset,
        })
    }
    const timer = window.setTimeout(() => {
      void execute<unknown>('connection.inspect', { baseUrl: address, protocol, preset })
        .then((result) => publish(matchesInspectedAddress(address, protocol, result) ? result : null))
        .catch(() => publish(null))
    }, 450)
    return () => {
      window.clearTimeout(timer)
      inspectVersion.current++
    }
  }, [
    execute,
    active,
    presetScope,
    generation,
    formInAdvisoryWorkspace,
    form?.kind,
    form?.id,
    form?.revision,
    form?.baseUrl,
    form?.protocol,
    form?.preset,
  ])
  const change = (patch: Partial<Form>) => {
    setForm((f) => (f ? { ...f, ...patch } : f))
    setDirty(true)
    setError('')
  }
  const clearDrafts = () => {
    clearPresetQuestion()
    formGeneration.current++
    formInspectionOrigin.current = null
    setDirty(false)
    setForm(null)
    setDraftModels({})
    setError('')
  }
  const leave = (then: () => void) => {
    if (busy) return
    const done = () => {
      clearDrafts()
      then()
    }
    if (!unsaved) done()
    else confirmStep(t('放弃修改'), t('接入设置还有未保存的修改，放弃后无法恢复。'), done)
  }
  const open = (next: Form) =>
    leave(() => {
      formInspectionOrigin.current = { execute, demo, workspace }
      setForm(next)
      setNotice('')
    })
  const close = () => leave(() => {})
  const refresh = async (message: string) => {
    onChange()
    await load()
    setNotice(message)
  }
  const perform = async (fn: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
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
      setBusy(false)
    }
  }
  const save = () => {
    if (!form) return
    const formOrigin = formInspectionOrigin.current
    const currentForm = () =>
      active &&
      formRef.current === form &&
      formGeneration.current === generation &&
      formInspectionOrigin.current === formOrigin &&
      formOrigin?.execute === execute &&
      formOrigin.demo === demo &&
      formOrigin.workspace === workspace &&
      scopeRef.current === scope &&
      presetScopeRef.current === presetScope
    void perform(async () => {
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
          form.key === '' &&
          form.keyMode !== 'none' &&
          form.preset === form.original.preset &&
          form.keyMode === form.original.keyMode &&
          form.original.hasKey
        ) {
          // Advisory previews cannot authorize an edit. Check the exact current form,
          // then independently reread its original profile before the kernel save.
          const equivalent = await inspectCanonicalCredentialScope(
            {
              id: form.id,
              revision: form.revision,
              preset: form.preset,
              baseUrl: address,
              protocol: form.protocol,
              keyMode: form.keyMode,
            },
            form.original,
            {
              inspect: () =>
                execute<unknown>('connection.inspect', {
                  baseUrl: address,
                  protocol: form.protocol,
                  preset: form.preset,
                }),
              readProfiles: async () => (await execute<Connections>('connection.list'))?.profiles,
              current: currentForm,
              observedProfiles: () => dataRef.current?.profiles,
            },
          )
          if (equivalent === 'stale' || !currentForm()) return
          if (equivalent === 'same') changedEndpoint = false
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
      formGeneration.current++
      formInspectionOrigin.current = null
      setForm(null)
      setDirty(false)
      await refresh(t('已保存。保存不会连接模型服务。'))
    })
  }
  const catalogUnconfirmed = () => {
    setNotice('')
    setError(t('模型目录刷新未确认。请重新读取本机配置核对，或手动填写模型 ID。'))
  }
  const models = (p: Profile) => {
    if (catalogDataScopeRef.current !== presetScope) {
      catalogUnconfirmed()
      return
    }
    confirmStep(
      t('确认读取'),
      t('将向 {address} 请求模型目录。', { address: p.baseUrl }) +
        (p.keyMode === 'none' ? '' : t('使用已配置的密钥。')) +
        t('不会发送案情。'),
      () => {
        const modelDraftPending = () =>
          Object.entries(draftModelsRef.current).some(
            ([id, value]) => value !== dataRef.current?.profiles.find((profile) => profile.id === id)?.model,
          )
        if (
          busy ||
          catalogPending.current ||
          modelDraftPending() ||
          presetScopeRef.current !== presetScope ||
          !active
        )
          return
        if (
          catalogDataScopeRef.current !== presetScope ||
          !canReadModelCatalog(p) ||
          !currentCatalogProfile(dataRef.current?.profiles, p)
        ) {
          catalogUnconfirmed()
          return
        }
        catalogPending.current = true
        const version = ++loadVersion.current
        const viewCurrent = () => presetScopeRef.current === presetScope
        const current = () =>
          viewCurrent() &&
          catalogDataScopeRef.current === presetScope &&
          loadVersion.current === version &&
          !modelDraftPending()
        const stage = (value: 'reading' | 'unconfirmed') =>
          setCatalogStage({ scope: presetScope, id: p.id, revision: p.revision, stage: value })
        stage('reading')
        setBusy(true)
        setError('')
        setNotice('')
        void (async () => {
          try {
            const result = await readModelCatalog(p, {
              current,
              observedProfiles: () => dataRef.current?.profiles,
              request: () => execute('connection.models', { id: p.id, revision: p.revision, confirm: true }),
              readBack: () => execute('connection.list'),
            })
            if (!viewCurrent()) return
            if (result.kind !== 'confirmed' || !current()) {
              stage('unconfirmed')
              catalogUnconfirmed()
              return
            }
            setDraftModels((drafts) => {
              if (drafts[p.id] !== p.model) return drafts
              const next = { ...drafts }
              delete next[p.id]
              return next
            })
            publish(result.connections)
            setCatalogStage(undefined)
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
            catalogPending.current = false
            setBusy(false)
          }
        })()
      },
      presetScope,
    )
  }
  const select = (p: Profile, model: string) => {
    if (!model.trim()) {
      setError(t('请填写模型名称。'))
      return
    }
    if (changedKnownRetiredModel(p, model)) {
      setError(t('上次完整目录将此型号标记为已退役，不能新选。撤销更改后可重新读取目录，或选择其他型号。'))
      return
    }
    void perform(async () => {
      await execute<Profile>('connection.select', { id: p.id, revision: p.revision, model: model.trim() })
      setDraftModels((d) => {
        const n = { ...d }
        delete n[p.id]
        return n
      })
      await refresh(t('模型选择已保存。'))
    })
  }
  const testApi = (p: Profile) => {
    const unchangedDraft = () => (draftModelsRef.current[p.id] ?? p.model) === p.model
    const viewCurrent = () => presetScopeRef.current === presetScope && active
    const uncertain = () => t('试答结果未确认。请重新读取本机接入配置核对；不会自动重试。')
    if (busy || apiTrialPending.current || !viewCurrent() || !unchangedDraft()) return
    if (!canTestApi(p) || !currentCatalogProfile(dataRef.current?.profiles, p)) {
      setNotice('')
      setError(uncertain())
      return
    }
    const token = {}
    apiTrialPending.current = token
    const generation = ++apiTrialGeneration.current
    const version = ++loadVersion.current
    const sameView = () => viewCurrent() && apiTrialGeneration.current === generation
    const current = () => sameView() && loadVersion.current === version && unchangedDraft()
    setBusy(true)
    setError('')
    setNotice('')
    void (async () => {
      try {
        const result = await readApiTrial(p, {
          current,
          observedProfiles: () => dataRef.current?.profiles,
          request: () => execute('connection.test', { id: p.id, revision: p.revision, confirm: true }),
          readBack: () => execute('connection.list'),
        })
        if (!sameView()) return
        if (result.kind !== 'confirmed' || !current()) {
          setError(uncertain())
          return
        }
        publish(result.connections)
        onChange()
        setNotice(
          result.receipt.servedModel
            ? t('试答成功，服务返回型号 {model}。', { model: result.receipt.servedModel })
            : t('试答成功。'),
        )
      } finally {
        if (apiTrialPending.current === token) {
          apiTrialPending.current = undefined
          setBusy(false)
        }
      }
    })()
  }
  const test = (p: Profile) =>
    confirmStep(
      t('确认试答'),
      [
        p.name + ' · ' + (p.model || t('程序默认模型')),
        p.kind === 'harness' ? p.path : p.baseUrl,
        p.kind === 'harness' ? t(p.detail || '') : '',
        t('仅发送“仅回复 OK”的连接测试，不包含案情，可能产生费用。'),
      ]
        .filter(Boolean)
        .join('\n'),
      () => {
        if (p.kind === 'api') {
          testApi(p)
          return
        }
        void perform(async () => {
          const result = await execute<Profile>('connection.test', {
            id: p.id,
            revision: p.revision,
            confirm: true,
          })
          await refresh(
            result.servedModel
              ? t('试答成功，服务返回型号 {model}。', { model: result.servedModel })
              : t('试答成功。'),
          )
        })
      },
    )
  const remove = (p: Profile) =>
    confirmStep(
      t('确认移除'),
      t('将移除「{name}」和关联凭据。已交回的历史结果保留。', { name: p.name }),
      () => {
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
    if (!form || id === form.preset || busy || !active || !formInInspectionWorkspace) return
    const { preset, name, baseUrl, protocol, keyMode } = fromPreset(id)
    const patch = { preset, name, baseUrl, protocol, keyMode, key: '', model: '' }
    if (!dirty) {
      change(patch)
      return
    }
    const next = { form, data, scope: presetScope, generation: formGeneration.current, patch }
    presetQuestionRef.current = next
    setPresetQuestion(next)
  }
  const resolvePresetQuestion = (pending: PresetQuestion, accepted: boolean) => {
    if (presetQuestionRef.current !== pending) return
    clearPresetQuestion()
    if (
      accepted &&
      presetScopeRef.current === pending.scope &&
      formGeneration.current === pending.generation &&
      formRef.current === pending.form &&
      dataRef.current === pending.data
    )
      change(pending.patch)
  }
  return (
    <div className="cn-root">
      <div className="cn-page">
        <header className="cn-header">
          <div>
            <h2>{t('模型与 Agent')}</h2>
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
            <div>
              <span>{data ? t('{v0} 项', { v0: data.profiles.length }) : t('读取中…')}</span>
              <button disabled={busy || unsaved || !!form} onClick={() => void reloadStored()}>
                {t('重新读取配置')}
              </button>
            </div>
          </div>
          {data && data.profiles.length === 0 && (
            <div className="cn-empty">
              <strong>{t('还没有接入配置')}</strong>
              <p>{t('选一个服务预填地址与协议，或在下方启用已安装的助理。')}</p>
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
              <button disabled={busy} onClick={() => setDraftModels({})}>
                {t('撤销更改')}
              </button>
            </div>
          )}
          {data?.profiles.map((p) => (
            <article className="cn-row" key={p.id}>
              <div className="cn-row-main">
                <div className="cn-row-title">
                  <strong>{p.name}</strong>
                  <span className={'cn-badge cn-' + (allModelsRetired(p) ? 'saved' : p.status)}>
                    {allModelsRetired(p)
                      ? t('目录无可选模型')
                      : p.status === 'verified'
                        ? t('试答成功')
                        : p.status === 'listed'
                          ? t('目录可用')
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
                  {p.kind === 'api' ? p.baseUrl : p.path || t(p.detail || '本机程序')}
                  {p.model
                    ? ` · ${p.model}`
                    : p.kind === 'harness'
                      ? t(' · 使用默认模型')
                      : t(' · 尚未选择模型')}
                </div>
                {p.servedModel && (
                  <div className="cn-meta">{t('服务返回型号 {model}', { model: p.servedModel })}</div>
                )}
                {p.kind === 'api' && p.keyState === 'missing' && (
                  <div className="cn-warning">{t('密钥不可用，请编辑并重新填写。')}</div>
                )}
                {p.kind === 'api' && (
                  <div className="cn-model">
                    <label htmlFor={`model-${p.id}`}>{t('模型')}</label>
                    <input
                      disabled={busy}
                      id={`model-${p.id}`}
                      list={`models-${p.id}`}
                      aria-describedby={blockedRetiredDrafts.has(p.id) ? `retired-model-${p.id}` : undefined}
                      value={draftModels[p.id] ?? p.model}
                      placeholder={t('输入或选择模型名称')}
                      onChange={(e) => setDraftModels((d) => ({ ...d, [p.id]: e.target.value }))}
                    />
                    <datalist id={`models-${p.id}`}>
                      {p.models.map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                    <button
                      disabled={
                        busy ||
                        (draftModels[p.id] ?? p.model).trim() === p.model ||
                        blockedRetiredDrafts.has(p.id)
                      }
                      onClick={() => select(p, draftModels[p.id] ?? p.model)}
                    >
                      {t('保存模型')}
                    </button>
                  </div>
                )}
                {p.kind === 'api' && (
                  <>
                    {blockedRetiredDrafts.has(p.id) && (
                      <div
                        className="cn-warning"
                        id={`retired-model-${p.id}`}
                        data-retired-model-draft=""
                        role="status"
                      >
                        {t(
                          '上次完整目录将此型号标记为已退役，不能新选。撤销更改后可重新读取目录，或选择其他型号。',
                        )}
                      </div>
                    )}
                    <ModelCatalogTime profile={p} />
                    {knownRetiredModel(p, p.model) && (
                      <div className="cn-warning">
                        {t('原保存型号已退役，保留历史设置，不代表当前可用。')}
                      </div>
                    )}
                    {catalogStage?.scope === presetScope &&
                      catalogStage.id === p.id &&
                      catalogStage.revision === p.revision && (
                        <div className="cn-meta" role="status">
                          {t(
                            catalogStage.stage === 'reading'
                              ? '正在读取模型目录…'
                              : '本次目录未确认刷新，保留此前配置与目录。',
                          )}
                        </div>
                      )}
                    <ModelCapabilitySummary profile={p} model={draftModels[p.id] ?? p.model} />
                    <ModelShutdownAnnouncement profile={p} model={draftModels[p.id] ?? p.model} />
                  </>
                )}
                {p.kind === 'api' && p.models.length > 0 && (
                  <details className="cn-catalog">
                    <summary>{t('浏览模型目录')}</summary>
                    <ModelPicker
                      profile={p}
                      value={draftModels[p.id] ?? p.model}
                      disabled={busy}
                      onChange={(model) => setDraftModels((d) => ({ ...d, [p.id]: model }))}
                    />
                  </details>
                )}
              </div>
              <div className="cn-actions">
                <button
                  className="cn-use"
                  disabled={busy || !ready(p) || (draftModels[p.id] ?? p.model) !== p.model}
                  onClick={() => {
                    leave(() => onChoose(p))
                  }}
                >
                  {t('首页使用')}
                </button>
                {p.kind === 'api' && (
                  <button
                    disabled={busy || !canReadModelCatalog(p) || hasModelDraft}
                    onClick={() => models(p)}
                  >
                    {t('读取模型')}
                  </button>
                )}
                <button
                  disabled={busy || !ready(p) || (draftModels[p.id] ?? p.model) !== p.model}
                  onClick={() => test(p)}
                >
                  {t('试答')}
                </button>
                <button disabled={busy} onClick={() => open(editForm(p))}>
                  {t('编辑')}
                </button>
                <button disabled={busy} onClick={() => remove(p)}>
                  {t('移除')}
                </button>
              </div>
            </article>
          ))}
        </section>
        <section className="cn-section" inert={routeDirty}>
          <div className="cn-section-head">
            <div>
              <h2>{t('本机助理')}</h2>
              <p>{t('仅检测已安装程序，不会执行。外接程序使用自己的登录与权限，请只启用信任的程序。')}</p>
            </div>
            <button disabled={discovering || busy} onClick={() => void discover()}>
              {discovering ? t('检测中…') : t('刷新检测')}
            </button>
          </div>
          {!discovering && detected.length === 0 && (
            <div className="cn-empty">{t('未发现可用的本机助理。')}</div>
          )}
          {detected.map((d) => (
            <article className="cn-row" key={`${d.id}-${d.path}`}>
              <div className="cn-row-main">
                <div className="cn-row-title">
                  <strong>{d.label}</strong>
                  <span className="cn-kind">{d.canRun ? t('已发现') : t('不可启用')}</span>
                </div>
                <div className="cn-meta">{d.path}</div>
                <div className="cn-meta">{t(d.detail || '')}</div>
              </div>
              <div className="cn-actions">
                <button
                  disabled={!d.canRun || busy}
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
        {form && (
          <Sheet
            className="cn-dialog"
            label={form.id ? t('编辑接入') : form.kind === 'api' ? t('添加模型服务') : t('启用本机助理')}
            onCancel={close}
            busy={busy}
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
                <button onClick={close} disabled={busy}>
                  {t('取消')}
                </button>
                <button className="cn-primary" onClick={save} disabled={busy}>
                  {busy ? t('保存中…') : form.kind === 'harness' && !form.id ? t('确认启用') : t('保存')}
                </button>
              </div>
            </div>
          </Sheet>
        )}
        {presetQuestion && presetQuestion.scope === presetScope && (
          <Sheet
            className="cn-notice"
            label={t('确认切换服务商')}
            onCancel={() => resolvePresetQuestion(presetQuestion, false)}
            busy={false}
          >
            <header>
              <h2>{t('确认切换服务商')}</h2>
            </header>
            <p>{t('切换将覆盖未保存的名称、地址、协议、密钥和模型。取消可保留当前输入。')}</p>
            <footer>
              <small>{t('模型与 Agent')}</small>
              <button onClick={() => resolvePresetQuestion(presetQuestion, false)}>{t('取消')}</button>
              <button className="cn-action" onClick={() => resolvePresetQuestion(presetQuestion, true)}>
                {t('确认切换服务商')}
              </button>
            </footer>
          </Sheet>
        )}
        {question && (!question.catalogScope || question.catalogScope === presetScope) && (
          <Sheet className="cn-notice" label={question.action} onCancel={() => ask(undefined)} busy={false}>
            <header>
              <h2>{question.action}</h2>
            </header>
            <p>{question.detail}</p>
            <footer>
              <small>{t('模型与 Agent')}</small>
              <button onClick={() => ask(undefined)}>{t('取消')}</button>
              <button
                className="cn-action"
                onClick={() => {
                  ask(undefined)
                  question.yes()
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
