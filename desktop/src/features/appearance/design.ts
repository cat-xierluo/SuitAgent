export const skins = [
  {
    id: 'matrix',
    title: '蓝色点阵',
    short: '点阵',
    caption: '钴蓝 · 细圆点',
    face: 'dots',
    art: 'sphere',
    ink: '#132541',
    accent: '#194de0',
    focus: '#225bdc',
    chars: '0123456789+·',
  },
  {
    id: 'ascii',
    title: '墨蓝字符',
    short: '字符',
    caption: '墨蓝 · 铅字',
    face: 'type',
    art: 'ascii',
    ink: '#19344b',
    accent: '#173e62',
    focus: '#94691a',
    chars: '/<>_+*#[]',
  },
  {
    id: 'jade',
    title: '青瓷光栅',
    short: '青瓷',
    caption: '松绿 · 方格',
    face: 'blocks',
    art: 'mesh',
    ink: '#123e38',
    accent: '#00695c',
    focus: '#007666',
    chars: '·✚/:+;',
  },
  {
    id: 'seal',
    title: '朱砂印点',
    short: '朱砂',
    caption: '朱红 · 印格',
    face: 'cut',
    art: 'seal',
    ink: '#332622',
    accent: '#a72b26',
    focus: '#b13929',
    chars: '〇十丨一口',
  },
  {
    id: 'amber',
    title: '琥珀终端',
    short: '琥珀',
    caption: '炭黑 · 等宽字',
    face: 'type',
    art: 'terminal',
    ink: '#392718',
    accent: '#86470c',
    focus: '#a15505',
    chars: '01+=%$@#',
  },
  {
    id: 'nebula',
    title: '紫夜星图',
    short: '星图',
    caption: '靛紫 · 星芒',
    face: 'dots',
    art: 'stars',
    ink: '#2d2752',
    accent: '#5940b7',
    focus: '#6544cc',
    chars: '·+*:⋆',
  },
] as const
export const timings = [
  { id: 'still', title: '静止' },
  { id: 'brief', title: '短动效' },
  { id: 'loop', title: '持续' },
] as const
export const pointers = [
  { id: 'off', title: '关闭' },
  { id: 'click', title: '仅点击' },
  { id: 'follow', title: '跟随与点击' },
  { id: 'vivid', title: '增强' },
] as const
export type Skin = (typeof skins)[number]
export type Look = Skin['id']
export type Timing = (typeof timings)[number]['id']
export type PointerMode = (typeof pointers)[number]['id']
export type AppearanceChoice = { look: Look; timing: Timing; pointer: PointerMode }
export const initial: AppearanceChoice = { look: 'matrix', timing: 'brief', pointer: 'follow' }
export function preference(raw: string | null): AppearanceChoice {
  try {
    const p = JSON.parse(raw || '{}')
    return {
      look: skins.find((s) => s.id === p?.look)?.id ?? initial.look,
      timing: timings.find((s) => s.id === p?.timing)?.id ?? initial.timing,
      pointer: pointers.find((s) => s.id === p?.pointer)?.id ?? initial.pointer,
    }
  } catch {
    return { ...initial }
  }
}
export function skinFor(id: Look) {
  return skins.find((l) => l.id === id) ?? skins[0]
}
