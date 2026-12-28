import { isSelfOwner } from '../../assignee.ts'
import type { Branch, Matter } from '../../types'

type Criteria = { owner: string; issue: string; filter: string; query: string }
const contains = (value: string, needle: string) => value.toLocaleLowerCase().includes(needle)

// A branch-level search and all branch filters must match the same procedure.
export function caseMatchesQuery(m: Matter, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase()
  return !needle || [m.name, m.client].some((text) => contains(text, needle))
}
export function branchMatches(
  m: Matter,
  b: Branch,
  criteria: Criteria,
  hasAttention: (branch: Branch) => boolean,
): boolean {
  const needle = criteria.query.trim().toLocaleLowerCase()
  return (
    (!criteria.owner || b.owner.trim() === criteria.owner) &&
    (criteria.issue !== 'blocked' || Boolean(b.blocker.trim())) &&
    (criteria.filter !== 'mine' || isSelfOwner(b.owner)) &&
    (criteria.filter !== 'attention' || hasAttention(b)) &&
    (caseMatchesQuery(m, criteria.query) ||
      [b.name, b.stage, b.blocker, b.next, b.owner].some((text) => contains(text, needle)))
  )
}
