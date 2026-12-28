import { createContext, useContext } from 'react'
import type { SVGProps } from 'react'

// 15-unit grid for dot, type and block faces. Icon credits: docs/licenses/Lucide-Feather.txt.
// Build each outline once, keeping long lists to a single SVG path per icon.
type Shape = string
function rect(x: number, y: number, w: number, h: number) {
  return [x, y, w, y, w, h, x, h, x, y].join(' ')
}
function ring(x = 7, y = 7, r = 6) {
  return Array.from({ length: 49 }, (_, i) =>
    [Math.round(x + r * Math.sin((Math.PI * i) / 24)), Math.round(y - r * Math.cos((Math.PI * i) / 24))].join(
      ' ',
    ),
  ).join(' ')
}
const file = '2 1 9 1 12 4 12 13 2 13 2 1|9 1 9 4 12 4'
const book = '7 3 4 1 1 1 1 11 4 11 7 13 10 11 13 11 13 1 10 1 7 3 7 13'
const cal = rect(1, 3, 13, 13) + '|1 6 13 6|4 1 4 4|10 1 10 4'
const bubble = '1 2 13 2 13 10 6 10 2 13 2 10 1 10 1 2'
const plus = '7 2 7 12|2 7 12 7'
const fold = '1 12 1 2 5 2 7 4 12 4 12 6|1 12 3 6 14 6 12 12 1 12'
const folder = '1 12 1 2 5 2 7 4 13 4 13 12 1 12'
const glass = ring(6, 6, 5) + '|10 10 13 13|10 11 12 13|11 10 13 12'
const clock = ring() + '|7 3 7 7 10 9'
const menu = rect(1, 2, 13, 12) + '|5 2 5 12'
const badge = '1 3 7 1 13 3 13 7 12 10 7 14 2 10 1 7 1 3'
const tick = '1 7 5 11 13 3|1 8 5 12 13 4'
const alert = ring() + '|7 4 7 8|7 11'
const note = rect(2, 2, 12, 13) + '|5 1 9 1 9 3 5 3 5 1'
const bell = '2 10 3 8 3 5 5 3 9 3 11 5 11 8 12 10 2 10|7 1 7 3|6 13 8 13'
const smallPlus = '7 6 7 10|5 8 9 8'
const tiles = rect(1, 1, 13, 13) + '|1 5 13 5|1 9 13 9|5 5 5 13'
const roundArrow = '2 7 3 4 6 2 9 2 12 4 13 7 12 10 9 12 5 12 3 10|1 3 1 7 5 7'
const flash = '7 1 8 5 12 7 8 8 7 13 5 9 1 7 5 5 7 1'
const pin = '7 13 3 8 2 5 3 3 5 1 9 1 11 3 12 5 11 8 7 13'
const shapes = {
  AlertCircle: alert,
  CircleAlert: alert,
  Archive: rect(1, 1, 13, 4) + '|2 4 2 13 12 13 12 4|6 7 8 7',
  ArrowDown: '7 1 7 13|2 8 7 13 12 8|3 8 7 12 11 8',
  ArrowUp: '7 13 7 1|2 6 7 1 12 6|3 6 7 2 11 6',
  ArrowRight: '1 7 13 7|8 2 13 7 8 12|8 3 12 7 8 11',
  ArrowUpDown: '4 1 4 12|1 4 4 1 7 4|10 2 10 13|7 10 10 13 13 10',
  ArrowUpRight: '2 12 12 2|3 12 12 3|4 2 12 2 12 10',
  Bell: bell,
  BellOff: bell + '|1 1 13 13',
  Bookmark: '3 1 11 1 11 13 7 10 3 13 3 1',
  Columns3: rect(1, 2, 13, 12) + '|5 2 5 12|9 2 9 12',
  BookOpen: book,
  BookMarked: rect(2, 1, 12, 13) + '|2 11 12 11|6 1 6 7 8 5 10 7 10 1',
  BookOpenCheck: book + '|8 6 9 7 12 4',
  Bot: '3 4 11 4 12 5 12 12 2 12 2 5 3 4|0 7 0 9|14 7 14 9|7 4 7 1|6 1 8 1|5 7 5 8|9 7 9 8|6 10 8 10',
  BriefcaseBusiness: rect(1, 4, 13, 12) + '|5 4 5 1 9 1 9 4|1 8 13 8|6 8 6 9 8 9 8 8',
  CalendarClock:
    '1 3 12 3 12 5|1 3 1 12 5 12|1 6 7 6|4 1 4 4|9 1 9 4|' + ring(10, 10, 4) + '|10 8 10 10 12 11',
  CalendarDays: cal + '|4 8 5 8|8 8 9 8|4 11 5 11|8 11 9 11',
  CalendarPlus: cal + '|5 9 9 9|7 7 7 11',
  ChartNoAxesGantt: '1 2 6 2|1 3 6 3|4 6 12 6|4 7 12 7|2 10 8 10|2 11 8 11|10 10 13 10|10 11 13 11',
  Check: tick,
  CheckCheck: '0 8 4 12 11 3|5 9 8 12 14 4',
  ChevronDown: '2 5 7 10 12 5|2 4 7 9 12 4',
  ChevronLeft: '9 2 4 7 9 12|10 2 5 7 10 12',
  ChevronRight: '4 2 9 7 4 12|5 2 10 7 5 12',
  ChevronUp: '2 9 7 4 12 9|2 10 7 5 12 10',
  CircleDashed: '1 6 1 8|3 3 4 2|6 1 8 1|10 2 11 3|13 6 13 8|11 11 10 12|8 13 6 13|4 12 3 11',
  Clipboard: note,
  ClipboardList: note + '|4 6 4 6|7 6 10 6|4 9 4 9|7 9 10 9',
  Clock3: clock,
  Copy: rect(5, 5, 13, 13) + '|2 10 1 10 1 1 10 1 10 2',
  CornerUpLeft: '6 2 1 6 6 10|1 6 10 6 12 8 12 12',
  Eye: '0 7 4 3 10 3 14 7 10 11 4 11 0 7|' + ring(7, 7, 2) + '|7 7',
  File: file,
  FileCheck2: file + '|4 8 6 10 10 6',
  FileImage: file + '|3 10 6 7 10 11|9 7',
  FilePlus2: file + '|' + smallPlus,
  FileSpreadsheet: file + '|' + rect(4, 6, 10, 11) + '|4 8 10 8|7 6 7 11',
  FileText: file + '|4 5 6 5|4 8 10 8|4 10 8 10',
  Files: rect(5, 1, 13, 10) + '|2 4 1 4 1 13 10 13 10 12|7 4 11 4|7 7 9 7',
  FolderOpen: fold,
  FolderPlus: folder + '|' + smallPlus,
  FolderSearch: '1 12 1 2 5 2 7 4 13 4 13 6|1 12 5 12|' + ring(9, 9, 3) + '|11 11 14 14',
  Folders: '0 6 0 13 11 13|3 10 3 1 7 1 9 3 14 3 14 10 3 10',
  GitCompareArrows: '1 4 12 4|9 1 12 4 9 7|13 10 2 10|5 7 2 10 5 13',
  Grid3X3: Array.from({ length: 9 }, (_, i) => {
    const x = 1 + (i % 3) * 5,
      y = 1 + Math.floor(i / 3) * 5
    return rect(x, y, x + 2, y + 2)
  }).join('|'),
  History: roundArrow + '|7 5 7 7 9 9',
  Image: rect(1, 1, 13, 13) + '|2 11 5 8 8 11 11 8 13 10|' + ring(9, 5, 1),
  Inbox: '1 8 3 2 11 2 13 8 13 12 1 12 1 8 5 8 6 10 8 10 9 8 13 8',
  Info: ring() + '|7 4|6 7 7 7 7 10|6 10 8 10',
  KeyRound: ring(10, 4, 4) + '|6 5 1 10 1 13 5 13 5 11 7 11 7 9 9 7|10 4',
  Landmark: '0 5 7 1 14 5 0 5|2 7 2 11|5 7 5 11|9 7 9 11|12 7 12 11|0 13 14 13',
  Layers3: '0 4 7 1 14 4 7 7 0 4|1 8 7 11 13 8|1 11 7 14 13 11',
  Link2: '4 8 8 4 11 4 13 6 13 8 10 11 8 11|10 6 6 10 3 10 1 8 1 6 4 3 6 3',
  ListChecks: '0 3 2 5 5 1|7 3 13 3|0 10 2 12 5 8|7 10 13 10',
  LoaderCircle: '7 1 10 2 12 4 13 7 12 10 10 12 7 13 4 12 2 10 1 7',
  LockKeyhole: rect(2, 6, 12, 13) + '|4 6 4 3 6 1 8 1 10 3 10 6|7 9 7 10',
  MapPin: pin + '|' + ring(7, 5, 2),
  MessageSquarePlus: bubble + '|5 6 9 6|7 4 7 8',
  MessageSquareText: bubble + '|4 5 10 5|4 7 7 7',
  NotebookPen: '12 10 12 13 2 13 2 1 9 1|0 4 4 4|0 8 4 8|6 10 7 7 12 2 14 4 9 9 6 10',
  Palette: '7 1 10 2 13 5 13 8 11 10 8 10 7 13 4 12 1 9 1 5 4 2 7 1|4 6|7 4|10 6|5 9',
  PanelLeftClose: menu + '|10 5 8 7 10 9',
  PanelLeftOpen: menu + '|8 5 10 7 8 9',
  PanelsTopLeft: rect(1, 1, 13, 13) + '|1 5 13 5|6 5 6 13',
  Paperclip: '5 9 10 4 12 4 12 6 6 12 3 12 1 10 1 7 7 1 10 1 14 5 14 8 8 14',
  Pause: rect(3, 2, 5, 12) + '|' + rect(9, 2, 11, 12),
  PencilLine: '1 11 2 8 10 0 13 3 5 11 1 12|7 13 13 13|8 2 11 5',
  Play: '3 1 12 7 3 13 3 1|4 2 4 12',
  Plus: plus + '|6 2 6 12|2 6 12 6',
  RefreshCw: '1 6 2 4 5 2 9 2 13 5|13 2 13 6 9 6|13 9 10 12 5 12 1 9|1 12 1 8 5 8',
  RotateCcw: roundArrow,
  Rows3: rect(1, 1, 13, 13) + '|1 5 13 5|1 9 13 9',
  Save: '1 1 10 1 13 4 13 13 1 13 1 1|4 1 4 5 9 5 9 1|4 13 4 8 10 8 10 13',
  ScrollText:
    '2 1 11 1 13 3 13 5 10 5 10 1|2 1 1 2 1 11 3 13 10 13 12 11 12 10 4 10 4 12|10 4 10 9|4 4 7 4|4 7 7 7',
  Search: glass,
  SendHorizontal: '1 1 13 7 1 13 3 7 1 1|3 7 12 7',
  Settings2: '1 3 6 3|10 3 13 3|' + rect(6, 1, 10, 5) + '|1 11 4 11|8 11 13 11|' + rect(4, 9, 8, 13),
  Sheet: tiles + '|9 5 9 13',
  ShieldCheck: badge + '|4 7 6 9 10 5',
  SlidersHorizontal: '1 3 13 3|1 7 13 7|1 11 13 11|4 1 4 5|9 5 9 9|6 9 6 13',
  Sparkles: flash + '|11 2 14 2|13 0 13 4|0 12 3 12|1 11 1 14',
  Star: '7 0 9 5 14 5 10 9 11 14 7 11 3 14 4 9 0 5 5 5 7 0',
  SunMedium: ring(7, 7, 3) + '|7 0 7 2|7 12 7 14|0 7 2 7|12 7 14 7|2 2 3 3|11 3 12 2|11 11 12 12|2 12 3 11',
  Table2: tiles,
  Tags: '1 1 7 1 14 8 8 14 1 7 1 1|4 4|10 1 14 5',
  Terminal: '1 3 5 7 1 11|7 11 13 11',
  Undo2: '6 1 1 6 6 11|1 6 9 6 12 8 13 12',
  UserRound: ring(7, 4, 3) + '|1 13 2 10 5 9 9 9 12 10 13 13',
  X: '2 2 12 12|12 2 2 12|3 2 12 11|11 2 2 11',
  ZoomIn: glass + '|4 6 8 6|6 4 6 8',
  ZoomOut: glass + '|4 6 8 6',
  Grip: '4 2 5 2 5 3 4 3|9 2 10 2 10 3 9 3|4 6 5 6 5 7 4 7|9 6 10 6 10 7 9 7|4 10 5 10 5 11 4 11|9 10 10 10 10 11 9 11',
  Expand: '1 5 1 1 5 1|9 1 13 1 13 5|1 9 1 13 5 13|9 13 13 13 13 9',
  Minimize: '1 5 5 5 5 1|9 1 9 5 13 5|1 9 5 9 5 13|9 13 9 9 13 9',
  Minus: '2 7 12 7|2 6 12 6',
  Corner: '3 12 12 3|8 12 12 8|12 12',
  Pointer: '2 1 13 8 8 8 6 13 2 1',
  ArrowLeft: '1 7 13 7|6 2 1 7 6 12|6 3 2 7 6 11',
  Cable:
    '1 2 2 1 4 1 4 4 1 4 1 2|4 4 6 6 4 8 2 8 1 9 1 11 3 13 5 13 9 9 11 11|9 9 12 6 14 8 11 11|11 7 9 5|13 9 11 7',
  PanelLeft: menu + '|3 5 3 6|3 8 3 9',
  Pin: '5 1 11 1 10 3 10 6 12 8 12 9 3 9 3 8 5 6 5 3 4 1 5 1|7 9 7 13 8 11 8 9',
  PinOff: '5 1 11 1 10 3 10 6 12 8|5 4 5 6 3 8 3 9 9 9|7 9 7 13 8 11 8 9|1 1 13 13|1 2 12 13',
  Ellipsis: '1 7 3 7 3 8 1 8 1 7|6 7 8 7 8 8 6 8 6 7|11 7 13 7 13 8 11 8 11 7',
  Settings:
    '5 0 9 0 9 2 11 3 13 3 14 6 12 7 12 8 14 9 12 12 10 11 9 12 9 14 5 14 5 12 3 11 2 12 0 9 2 8 2 6 0 5 2 2 4 3 5 2 5 0|' +
    ring(7, 7, 2),
  Dots: '2 7 3 7|6 7 7 7|10 7 11 7',
} satisfies Record<string, Shape>
export type IconFace = 'dots' | 'blocks' | 'type' | 'cut'
export const IconStyle = createContext<IconFace>('dots')
export type GlyphName = keyof typeof shapes
type Props = SVGProps<SVGSVGElement> & { size?: number | string }
const cache = new Map<string, string>()
function ink(name: GlyphName, face: IconFace) {
  const key = name + '-' + face
  const saved = cache.get(key)
  if (saved) return saved
  const pixels = new Set<number>()
  for (const run of shapes[name].split('|')) {
    const a = run.trim().split(/\s+/).map(Number)
    for (let k = 0; k < a.length; k += 2) {
      const x = a[k],
        y = a[k + 1],
        dx = (a[k + 2] ?? x) - x,
        dy = (a[k + 3] ?? y) - y
      const length = Math.max(1, Math.abs(dx), Math.abs(dy))
      for (let step = 0; step <= length; step++) {
        const px = Math.round(x + (dx * step) / length),
          py = Math.round(y + (dy * step) / length)
        pixels.add(py * 15 + px)
      }
    }
  }
  const strokes = Array.from(pixels)
    .map((i) => {
      const x = i % 15,
        y = Math.floor(i / 15)
      if (face === 'type') {
        const h = (x > 0 && pixels.has(i - 1)) || (x < 14 && pixels.has(i + 1))
        const v = pixels.has(i - 15) || pixels.has(i + 15)
        return h && !v
          ? 'M' + (x - 0.52) + ' ' + y + 'h1.04'
          : v && !h
            ? 'M' + x + ' ' + (y - 0.42) + 'v.84'
            : 'M' + (x - 0.12) + ' ' + y + 'h.24'
      }
      if (face === 'cut') return 'M' + (x - 0.22) + ' ' + (y + 0.22) + 'l.44 -.44'
      return 'M' + x + ' ' + y + 'h.02'
    })
    .join('')
  cache.set(key, strokes)
  return strokes
}
function make(name: GlyphName) {
  function Glyph({ size = 20, className = '', fill, ...rest }: Props) {
    const face = useContext(IconStyle)
    return (
      <svg
        aria-hidden="true"
        focusable="false"
        {...rest}
        className={'sa-glyph ' + className}
        data-id={name}
        data-face={face}
        viewBox="-1 -1 16 16"
        width={size}
        height={size}
        fill="none"
      >
        {name === 'Star' && fill && fill !== 'none' && <polygon fill={fill} points={shapes.Star} />}
        <path
          d={ink(name, face)}
          stroke="currentColor"
          strokeWidth={face === 'dots' ? 1.4 : face === 'blocks' ? 1.23 : face === 'cut' ? 1.16 : 1.12}
          strokeLinecap={face === 'dots' || face === 'cut' ? 'round' : 'square'}
        />
      </svg>
    )
  }
  Glyph.displayName = name
  return Glyph
}
export const AlertCircle = make('AlertCircle')
export const CircleAlert = make('CircleAlert')
export const Archive = make('Archive')
export const ArrowDown = make('ArrowDown')
export const ArrowUp = make('ArrowUp')
export const ArrowRight = make('ArrowRight')
export const ArrowUpDown = make('ArrowUpDown')
export const ArrowUpRight = make('ArrowUpRight')
export const Bell = make('Bell')
export const BellOff = make('BellOff')
export const Bookmark = make('Bookmark')
export const Columns3 = make('Columns3')
export const BookOpen = make('BookOpen')
export const BookMarked = make('BookMarked')
export const BookOpenCheck = make('BookOpenCheck')
export const Bot = make('Bot')
export const BriefcaseBusiness = make('BriefcaseBusiness')
export const CalendarClock = make('CalendarClock')
export const CalendarDays = make('CalendarDays')
export const CalendarPlus = make('CalendarPlus')
export const ChartNoAxesGantt = make('ChartNoAxesGantt')
export const Check = make('Check')
export const CheckCheck = make('CheckCheck')
export const ChevronDown = make('ChevronDown')
export const ChevronLeft = make('ChevronLeft')
export const ChevronRight = make('ChevronRight')
export const ChevronUp = make('ChevronUp')
export const CircleDashed = make('CircleDashed')
export const Clipboard = make('Clipboard')
export const ClipboardList = make('ClipboardList')
export const Clock3 = make('Clock3')
export const Copy = make('Copy')
export const CornerUpLeft = make('CornerUpLeft')
export const Eye = make('Eye')
export const File = make('File')
export const FileCheck2 = make('FileCheck2')
export const FileImage = make('FileImage')
export const FilePlus2 = make('FilePlus2')
export const FileSpreadsheet = make('FileSpreadsheet')
export const FileText = make('FileText')
export const Files = make('Files')
export const FolderOpen = make('FolderOpen')
export const FolderPlus = make('FolderPlus')
export const FolderSearch = make('FolderSearch')
export const Folders = make('Folders')
export const GitCompareArrows = make('GitCompareArrows')
export const Grid3X3 = make('Grid3X3')
export const History = make('History')
export const Image = make('Image')
export const Inbox = make('Inbox')
export const Info = make('Info')
export const KeyRound = make('KeyRound')
export const Landmark = make('Landmark')
export const Layers3 = make('Layers3')
export const Link2 = make('Link2')
export const ListChecks = make('ListChecks')
export const LoaderCircle = make('LoaderCircle')
export const LockKeyhole = make('LockKeyhole')
export const MapPin = make('MapPin')
export const MessageSquarePlus = make('MessageSquarePlus')
export const MessageSquareText = make('MessageSquareText')
export const NotebookPen = make('NotebookPen')
export const Palette = make('Palette')
export const PanelLeftClose = make('PanelLeftClose')
export const PanelLeftOpen = make('PanelLeftOpen')
export const PanelsTopLeft = make('PanelsTopLeft')
export const Paperclip = make('Paperclip')
export const Pause = make('Pause')
export const PencilLine = make('PencilLine')
export const Play = make('Play')
export const Plus = make('Plus')
export const RefreshCw = make('RefreshCw')
export const RotateCcw = make('RotateCcw')
export const Rows3 = make('Rows3')
export const Save = make('Save')
export const ScrollText = make('ScrollText')
export const Search = make('Search')
export const SendHorizontal = make('SendHorizontal')
export const Settings2 = make('Settings2')
export const Sheet = make('Sheet')
export const ShieldCheck = make('ShieldCheck')
export const SlidersHorizontal = make('SlidersHorizontal')
export const Sparkles = make('Sparkles')
export const Star = make('Star')
export const SunMedium = make('SunMedium')
export const Table2 = make('Table2')
export const Tags = make('Tags')
export const Terminal = make('Terminal')
export const Undo2 = make('Undo2')
export const UserRound = make('UserRound')
export const ZoomIn = make('ZoomIn')
export const ZoomOut = make('ZoomOut')
export const Grip = make('Grip')
export const Expand = make('Expand')
export const Minimize = make('Minimize')
export const Minus = make('Minus')
export const Corner = make('Corner')
export const Pointer = make('Pointer')
export const Dots = make('Dots')
export const X = make('X')

export const ArrowLeft = make('ArrowLeft')
export const Cable = make('Cable')
export const PanelLeft = make('PanelLeft')
export const Pin = make('Pin')
export const PinOff = make('PinOff')
export const Ellipsis = make('Ellipsis')
export const Settings = make('Settings')
