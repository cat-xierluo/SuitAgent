import { locale, t } from './index.ts'
import type { Role } from '../features/agents'

// Never look up a custom role name or saved instruction as a message key.
const defaults = {
  manager: ['案管', '梳理待办、缺口和日期', '案管助理'],
  research: ['研究', '提取材料并列出争议与待核问题', '研究助理'],
  writer: ['文书', '依据材料拟定工作提纲', '文书助理'],
}
export function roleLabel(role: Role | undefined, id: Role['roleId']) {
  const [name, , title] = defaults[id]
  if (role && locale() === 'zh-CN') return role.name
  if (!role) return t(name)
  return role.revision === 1 && role.name === name ? t(title) : role.name
}
export function roleHint(role: Role) {
  const source = defaults[role.roleId][1]
  return role.revision === 1 && role.instruction === source ? t(source) : role.instruction
}
