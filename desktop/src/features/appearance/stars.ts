// Pure puzzle state. Stars are identified by index. The first star is always home.
type Chart = { title: string; points: [number, number][]; lines: [number, number][] }
export const charts: Chart[] = [
  {
    title: '北斗',
    points: [
      [42, 100],
      [173, 85],
      [281, 175],
      [108, 64],
      [386, 161],
      [237, 107],
      [421, 70],
    ],
    lines: [
      [0, 3],
      [1, 3],
      [1, 5],
      [5, 2],
      [2, 4],
      [4, 6],
      [6, 5],
      [3, 2],
    ],
  },
  {
    title: '风筝',
    points: [
      [66, 163],
      [156, 59],
      [177, 125],
      [378, 169],
      [272, 77],
      [288, 150],
      [420, 68],
    ],
    lines: [
      [0, 2],
      [2, 1],
      [1, 4],
      [4, 5],
      [5, 3],
      [3, 6],
      [0, 1],
      [2, 4],
      [2, 5],
      [4, 6],
      [5, 6],
    ],
  },
  {
    title: '小舟',
    points: [
      [55, 121],
      [424, 123],
      [239, 167],
      [343, 168],
      [258, 61],
      [136, 169],
      [170, 94],
    ],
    lines: [
      [0, 6],
      [6, 5],
      [5, 2],
      [2, 3],
      [3, 1],
      [1, 4],
      [0, 5],
      [4, 3],
      [2, 6],
      [4, 6],
      [2, 4],
    ],
  },
  {
    title: '夜航',
    points: [
      [236, 68],
      [420, 120],
      [142, 175],
      [132, 87],
      [339, 178],
      [50, 127],
      [338, 82],
    ],
    lines: [
      [0, 6],
      [6, 1],
      [1, 4],
      [4, 2],
      [2, 5],
      [5, 3],
      [6, 4],
      [2, 0],
      [3, 6],
      [3, 4],
      [3, 2],
      [1, 0],
    ],
  },
]
export function choices(chart: Chart, path: number[]) {
  const current = path[path.length - 1]
  return chart.lines
    .flatMap(([a, b]) => (a === current ? [b] : b === current ? [a] : []))
    .filter((star) => !path.includes(star))
}
export function advance(chart: Chart, path: number[], star: number) {
  return choices(chart, path).includes(star) ? [...path, star] : path
}
