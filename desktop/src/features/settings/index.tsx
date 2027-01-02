import { t, useLanguage, setLanguage } from '../../i18n'
import Channels from '../channels'
import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Cable,
  ChevronRight,
  FolderOpen,
  Grid3X3,
  KeyRound,
  Inbox,
  Info,
  Layers3,
  PanelLeft,
  Terminal,
  UserRound,
} from '../../icons'
import { ReminderSettings, type useReminders } from '../../Reminders'
import type { Features } from '../../types'
import type { Snapshot } from '../../model'
import ConnectionsPage, { type Profile } from '../connections'
import { SidebarSettings, type useSidebar } from './navigation'
import RoleSettings from './RoleSettings'
import About from './About'
import Extensions from './Extensions'
import './settings.css'

import { ConnectorSettings } from '../filing/Connector'
const CliGuide = lazy(() => import('./CliGuide'))
export const sections = [
  { id: 'workspace', label: '工作区与提醒', icon: Layers3 },
  { id: 'sidebar', label: '侧栏与导航', icon: PanelLeft },
  { id: 'models', label: '模型与 Agent', icon: Cable },
  { id: 'roles', label: '助理岗位', icon: Bot },
  { id: 'channels', label: '消息与 Claw', icon: Inbox },
  { id: 'office', label: '外部办理', icon: FolderOpen },
  { id: 'extensions', label: '扩展中心', icon: Grid3X3 },
  { id: 'cli', label: '高级 · CLI', icon: Terminal },
  { id: 'about', label: '关于', icon: Info },
] as const
export type Section = (typeof sections)[number]['id']
type Props = Features & {
  data: Snapshot
  section: Section
  inboxRequest: number
  active: boolean
  select: (section: Section) => void
  back: () => void
  sidebar: ReturnType<typeof useSidebar>
  reminders: ReturnType<typeof useReminders>
  switchWorkspace: () => void
  reveal: () => void
  manageGrants: () => void
  onChoose: (p: Profile) => void
  onModelsChanged: () => void
  onModelDirty: (dirty: boolean) => void
  onRoleDirty: (dirty: boolean) => void
  onRoleSaved: () => void
  onChannelTask: (target: { id: string; branchId: string; taskId: string }) => void
  onChannelCount: (n: number) => void
}
type Location = {
  platform: 'macos' | 'windows' | 'other'
  home?: string
  executable?: string
}

function useCliLocation(active: boolean) {
  const [location, setLocation] = useState<Location>()
  useEffect(() => {
    if (!active) return
    let current = true
    const fallback = {
      platform: navigator.platform.includes('Mac')
        ? 'macos'
        : navigator.platform.includes('Win')
          ? 'windows'
          : 'other',
    } as const
    void invoke<Location>('cli_location')
      .then((result) => {
        if (current)
          setLocation({
            platform: result.platform,
            executable: result.executable ?? undefined,
            home: result.home ?? undefined,
          })
      })
      .catch(() => {
        if (current) setLocation(fallback)
      })
    return () => {
      current = false
    }
  }, [active])
  return location
}

function CliEntry({ active, data, location }: { active: boolean; data: Snapshot; location?: Location }) {
  const loading = <p className="st-loading">{t('正在读取本机命令目录…')}</p>
  if (!location) return active ? loading : null
  return (
    <Suspense fallback={loading}>
      <CliGuide demo={data.demo} version={data.version} {...location} />
    </Suspense>
  )
}

function General({ data, reminders, switchWorkspace, reveal, manageGrants }: Props) {
  const demo = data.demo
  return (
    <div className="st-general">
      <section className="st-space" aria-label={t('当前工作区')}>
        <header>
          <span className="st-symbol">{demo ? <Layers3 size={21} /> : <UserRound size={21} />}</span>
          <div>
            <h2>{demo ? t('演示工作区') : t('个人工作区')}</h2>
            <p>
              {demo
                ? t('虚构案卷与个人工作区分开保存。')
                : t('案件材料保留在原目录，跨案登记和偏好放在本工作区。')}
            </p>
          </div>
          <button
            type="button"
            className="sa-btn st-switch"
            onClick={switchWorkspace}
            disabled={reminders.busy}
          >
            {t(demo ? '切换到个人工作区' : '切换到演示工作区')}
            <ArrowRight size={14} />
          </button>
        </header>
        <div className="st-path">
          <div>
            <h3>{t('工作区位置')}</h3>
            <p>{data.workspace}</p>
          </div>
          <button type="button" onClick={reveal} className="sa-link">
            <FolderOpen size={15} />
            {t('打开目录')}
          </button>
        </div>
      </section>
      <ReminderSettings state={reminders} />
      <button type="button" className="st-grants" onClick={manageGrants}>
        <KeyRound size={17} />
        <span>
          <b>{t('受托 Agent 授权')}</b>
          <small>{t('按案件查看、授予或撤销读取与登记权限')}</small>
        </span>
        <ChevronRight size={16} />
      </button>
    </div>
  )
}

export default function SettingsView(props: Props) {
  const { active, section, select, data, back } = props
  const tabs = useRef<HTMLDivElement>(null)
  const { language } = useLanguage()
  const sectionActive = (id: Section) => active && section === id
  const location = useCliLocation(
    sectionActive('cli') || (data.demo && (sectionActive('office') || sectionActive('channels'))),
  )
  useEffect(() => {
    if (!active) return
    const tab = tabs.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')
    tab?.focus({ preventScroll: true })
    tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, section])
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (
      !['Home', 'End', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'].includes(e.key) ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey
    )
      return
    e.preventDefault()
    const index = sections.findIndex((s) => s.id === section)
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? sections.length - 1
          : (index + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1) + sections.length) %
            sections.length
    select(sections[next].id)
  }
  return (
    <div className="sa-view sa-settings" hidden={!active}>
      <header className="st-header">
        <div className="st-width">
          <div className="st-title">
            <button
              type="button"
              className="sa-icon st-back"
              onClick={back}
              title={t('返回上一页')}
              aria-label={t('返回上一页')}
            >
              <ArrowLeft size={18} />
            </button>
            <h1>{t('设置')}</h1>
            <label className="st-language">
              <span>{t('界面语言')}</span>
              <select
                aria-label={t('界面语言')}
                data-testid="language"
                value={language}
                onChange={(e) => {
                  if (!setLanguage(e.target.value)) props.notify(t('语言选择仅在本次打开时有效。'), 'info')
                }}
              >
                <option value="zh-CN" lang="zh-CN">
                  简体中文
                </option>
                <option value="en-US" lang="en">
                  English
                </option>
                <option value="ja-JP" lang="ja">
                  日本語
                </option>
                <option value="system">{t('跟随系统')}</option>
              </select>
            </label>
          </div>
        </div>
      </header>
      <div className="st-layout">
        <div
          className="st-tabs sa-scroll"
          ref={tabs}
          role="tablist"
          aria-orientation="vertical"
          aria-label={t('设置分类')}
          onKeyDown={onKey}
        >
          {sections.map(({ id, label, icon: Icon }) => (
            <button
              type="button"
              key={id}
              role="tab"
              id={'st-tab-' + id}
              aria-controls={'st-panel-' + id}
              aria-selected={section === id}
              tabIndex={section === id ? 0 : -1}
              onClick={() => select(id)}
            >
              <Icon size={17} />
              <span>{t(label)}</span>
            </button>
          ))}
        </div>
        {sections.map(({ id }) => (
          <div
            className="st-panel sa-scroll"
            key={id}
            role="tabpanel"
            id={'st-panel-' + id}
            aria-labelledby={'st-tab-' + id}
            tabIndex={0}
            hidden={section !== id}
          >
            <div className="st-body">
              {id === 'workspace' && <General {...props} />}
              {id === 'sidebar' && <SidebarSettings sidebar={props.sidebar} />}
              {id === 'models' && (
                <ConnectionsPage
                  execute={props.execute}
                  demo={data.demo}
                  workspace={data.workspace}
                  active={sectionActive(id)}
                  onChange={props.onModelsChanged}
                  onDirty={props.onModelDirty}
                  onChoose={props.onChoose}
                />
              )}
              {id === 'channels' && (
                <Channels
                  execute={props.execute}
                  notify={props.notify}
                  refresh={props.refresh}
                  demo={data.demo}
                  active={sectionActive(id)}
                  pending={data.channelPending}
                  inboxRequest={props.inboxRequest}
                  matters={data.matters}
                  {...location}
                  onTasks={props.onChannelTask}
                  onPending={props.onChannelCount}
                />
              )}
              {id === 'office' && (
                <ConnectorSettings
                  execute={props.execute}
                  demo={data.demo}
                  active={sectionActive(id)}
                  {...location}
                />
              )}
              {id === 'extensions' && sectionActive(id) && (
                <Extensions key={data.workspace} execute={props.execute} demo={data.demo} />
              )}
              {id === 'roles' && (
                <RoleSettings
                  execute={props.execute}
                  notify={props.notify}
                  refresh={props.refresh}
                  active={sectionActive(id)}
                  onDirty={props.onRoleDirty}
                  onSaved={props.onRoleSaved}
                />
              )}
              {id === 'about' && <About version={data.version} />}
              {id === 'cli' && <CliEntry active={sectionActive(id)} data={data} location={location} />}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
