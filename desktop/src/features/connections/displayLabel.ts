import { t } from '../../i18n'
import type { Profile } from './types'

type Identity = Pick<Profile, 'id' | 'name'>
export type ConnectionSnapshot = { name: string; marker: string }

/** A display marker, never an authorization or routing identity. */
export function connectionMarker(id: string) {
  let value = 2166136261
  for (let i = 0; i < id.length; i++) value = Math.imul(value ^ id.charCodeAt(i), 16777619) >>> 0
  return String(value % 100000000).padStart(8, '0')
}

export function connectionLabelConflict(
  profile: Identity,
  profiles: readonly Identity[],
  markerFor: (id: string) => string = connectionMarker,
) {
  const marker = markerFor(profile.id)
  return profiles.filter((item) => markerFor(item.id) === marker).length > 1
}

/** The user-entered name is shown only when it does not resemble private data. */
export function safeConnectionName(name: string, id: string, profiles: readonly Identity[] = []) {
  const value = name.trim()
  const lower = value.toLowerCase()
  if (
    !value ||
    value.length > 64 ||
    value.includes('/') ||
    value.includes('\\') ||
    /[:?@#=]/.test(value) ||
    /(?:\d{1,3}\.){3}\d{1,3}/.test(value) ||
    /(?:[a-z0-9-]+\.)+[a-z]{2,}/i.test(value) ||
    /\b(?:localhost|internal|lan|local)\b/i.test(value) ||
    /\b(?:bearer|token|secret|password|api[-_ ]?key)\b/i.test(value) ||
    /(?:sk|pk|rk|api)[-_][a-z0-9_-]{4,}/i.test(value) ||
    /[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i.test(value) ||
    /[a-z0-9_-]{20,}/i.test(value) ||
    [id, ...profiles.map((item) => item.id)].some(
      (candidate) =>
        !!candidate &&
        (lower === candidate.toLowerCase() ||
          (candidate.length >= 4 && lower.includes(candidate.toLowerCase()))),
    )
  )
    return t('已保存接入')
  return value
}

export function connectionSnapshot(profile: Identity, profiles: readonly Identity[]): ConnectionSnapshot {
  const name = safeConnectionName(profile.name, profile.id, profiles)
  return { name: name === t('已保存接入') ? '' : name, marker: connectionMarker(profile.id) }
}

export function snapshotLabel(snapshot: ConnectionSnapshot) {
  return t('{name} · 接入 {number}', { name: snapshot.name || t('已保存接入'), number: snapshot.marker })
}

export function connectionLabel(profile: Identity, profiles: readonly Identity[]) {
  return snapshotLabel(connectionSnapshot(profile, profiles))
}
