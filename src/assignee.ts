// Status filters share these aliases. Never replace an owner's name in a case file.
export function isSelfOwner(owner: string) {
  return ['我', '本人', 'me', 'myself', '私', '自分'].includes(owner.trim().toLowerCase())
}
