// Private values are never in the generic Matter/Snapshot model or app session.
export const contactFields = [
  ['courtCaseNo', '法院案号', 160],
  ['court', '受理法院', 200],
  ['judgeName', '承办法官姓名', 100],
  ['judgePhone', '承办法官电话', 80],
  ['clerkName', '书记员姓名', 100],
  ['clerkPhone', '书记员电话', 80],
] as const

export type ContactKey = (typeof contactFields)[number][0]
export type ContactFields = Record<ContactKey, string>
export type ContactProfile = {
  id: string
  branchId: string
  revision: number
  matterToken: string
  editable: boolean
  fields: ContactFields
}
export type ContactHit = { id: string; branchId: string; name: string; courtCaseNo: string }

export function blankContacts(): ContactFields {
  return { courtCaseNo: '', court: '', judgeName: '', judgePhone: '', clerkName: '', clerkPhone: '' }
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const token = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
export function sameFields(a: ContactFields, b: ContactFields): boolean {
  return contactFields.every(([key]) => a[key] === b[key])
}
export function readProfile(v: unknown, id: string, branchId: string): ContactProfile | undefined {
  if (
    !object(v) ||
    v.id !== id ||
    v.branchId !== branchId ||
    typeof v.revision !== 'number' ||
    !Number.isSafeInteger(v.revision) ||
    v.revision < 0 ||
    !token(v.matterToken) ||
    typeof v.editable !== 'boolean' ||
    !object(v.fields) ||
    Object.keys(v.fields).length !== contactFields.length
  )
    return
  const fields = v.fields
  if (contactFields.some(([key]) => typeof fields[key] !== 'string')) return
  return {
    id,
    branchId,
    revision: v.revision,
    matterToken: v.matterToken,
    editable: v.editable,
    fields: {
      courtCaseNo: fields.courtCaseNo as string,
      court: fields.court as string,
      judgeName: fields.judgeName as string,
      judgePhone: fields.judgePhone as string,
      clerkName: fields.clerkName as string,
      clerkPhone: fields.clerkPhone as string,
    },
  }
}
export function acceptSaved(
  v: unknown,
  profile: ContactProfile,
  fields: ContactFields,
): ContactProfile | undefined {
  const saved = readProfile(v, profile.id, profile.branchId)
  return saved &&
    saved.revision === profile.revision + 1 &&
    saved.matterToken === profile.matterToken &&
    saved.editable &&
    sameFields(saved.fields, fields)
    ? saved
    : undefined
}
export function readHits(
  v: unknown,
  id: string,
  branches: readonly string[],
  query: string,
): ContactHit[] | undefined {
  if (!Array.isArray(v)) return
  const seen = new Set<string>()
  const hits: ContactHit[] = []
  for (const hit of v) {
    if (
      !object(hit) ||
      hit.id !== id ||
      typeof hit.branchId !== 'string' ||
      !branches.includes(hit.branchId) ||
      seen.has(hit.branchId) ||
      typeof hit.name !== 'string' ||
      typeof hit.courtCaseNo !== 'string' ||
      !hit.courtCaseNo.includes(query)
    )
      return
    seen.add(hit.branchId)
    hits.push({ id, branchId: hit.branchId, name: hit.name, courtCaseNo: hit.courtCaseNo })
  }
  return hits
}
