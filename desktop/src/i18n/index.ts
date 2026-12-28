import { useSyncExternalStore } from 'react'
import { messages } from './catalog.ts'

export const languages = ['zh-CN', 'en-US', 'ja-JP', 'system'] as const
export type Language = (typeof languages)[number]
export type Locale = Exclude<Language, 'system'>
const key = 'suitagent.language.v1'
const subscribers = new Set<() => void>()

function valid(value: unknown): value is Language {
  return typeof value === 'string' && languages.some((id) => id === value)
}

function read(): Language {
  try {
    const stored = window.localStorage.getItem(key)
    if (valid(stored)) return stored
  } catch {
    // Sandboxed previews can have no persistent storage.
  }
  return 'zh-CN'
}

export function resolveLocale(pref: Language, locales: readonly string[]): Locale {
  if (pref !== 'system') return pref
  for (const tag of locales) {
    const code = tag.toLowerCase().split(/[-_]/)[0]
    if (code === 'ja') return 'ja-JP'
    if (code === 'en') return 'en-US'
    if (code === 'zh') return 'zh-CN'
  }
  return 'zh-CN'
}

function determine(pref: Language) {
  return resolveLocale(
    pref,
    typeof navigator === 'undefined'
      ? []
      : navigator.languages?.length
        ? navigator.languages
        : [navigator.language],
  )
}
let preference = read()
let current = determine(preference)
const snapshot = () => preference + '/' + current
export const locale = (): Locale => current

function syncDocument() {
  if (typeof document !== 'undefined') document.documentElement.lang = current
}
function update(value: Language) {
  const prev = snapshot()
  preference = value
  current = determine(value)
  syncDocument()
  if (snapshot() !== prev) subscribers.forEach((listener) => listener())
}
function storage(event: StorageEvent) {
  if (event.storageArea && event.storageArea !== window.localStorage) return
  if (event.key === key || event.key === null) update(read())
}
const languageChange = () => update(preference)
function subscribe(listener: () => void) {
  if (!subscribers.size && typeof window !== 'undefined') {
    window.addEventListener('languagechange', languageChange)
    window.addEventListener('storage', storage)
    languageChange()
  }
  subscribers.add(listener)
  return () => {
    subscribers.delete(listener)
    if (!subscribers.size && typeof window !== 'undefined') {
      window.removeEventListener('languagechange', languageChange)
      window.removeEventListener('storage', storage)
    }
  }
}

export function setLanguage(value: string): boolean {
  if (!valid(value)) return false
  update(value)
  try {
    window.localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

// Rerender in place. Remounting workspaces would discard pending forms and editor state.
export function useLanguage() {
  useSyncExternalStore(subscribe, snapshot, snapshot)
  return { language: preference, locale: current }
}

// Only pass trusted UI text as source. Values (including case data) are inserted exactly once.
export function t(source: string, values?: Readonly<Record<string, string | number>>): string {
  const value = current === 'zh-CN' ? source : messages[source]?.[current === 'en-US' ? 0 : 1] || source
  if (!values) return value
  return value.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (token, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : token,
  )
}
syncDocument()
