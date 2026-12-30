import type { Role } from '../agents'

const roleIds = ['manager', 'research', 'writer'] as const
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function isRole(value: unknown): value is Role {
  return (
    record(value) &&
    roleIds.includes(value.roleId as Role['roleId']) &&
    typeof value.name === 'string' &&
    !!value.name.trim() &&
    typeof value.instruction === 'string' &&
    Number.isSafeInteger(value.revision) &&
    typeof value.revision === 'number' &&
    value.revision > 0
  )
}

export function sameRole(value: unknown, expected: Role) {
  return (
    isRole(value) &&
    value.roleId === expected.roleId &&
    value.revision === expected.revision &&
    value.name === expected.name &&
    value.instruction === expected.instruction
  )
}

export function validRoleSaveReceipt(value: unknown, submitted: Role): value is Role {
  return (
    isRole(submitted) &&
    submitted.revision < Number.MAX_SAFE_INTEGER &&
    sameRole(value, { ...submitted, revision: submitted.revision + 1 })
  )
}

export function roleList(value: unknown): Role[] | undefined {
  if (!record(value) || !Array.isArray(value.roles) || !value.roles.every(isRole)) return undefined
  const roles = value.roles as Role[]
  return new Set(roles.map((role) => role.roleId)).size === roles.length ? roles : undefined
}

export function currentSavedRole(
  value: unknown,
  saved: Role,
): { kind: 'confirmed' | 'changed'; role: Role } | { kind: 'unconfirmed' } {
  const role = roleList(value)?.find((entry) => entry.roleId === saved.roleId)
  if (role && sameRole(role, saved)) return { kind: 'confirmed', role }
  if (role && role.revision > saved.revision) return { kind: 'changed', role }
  return { kind: 'unconfirmed' }
}
