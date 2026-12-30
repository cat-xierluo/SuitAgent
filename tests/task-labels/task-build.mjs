import { rolldown } from 'rolldown'
if (!process.env.TASK_LABEL_BUNDLE) throw Error('Set TASK_LABEL_BUNDLE inside an isolated test copy')
const build = await rolldown({
  input: 'desktop/tests/task-labels/task-entry.ts',
  platform: 'node',
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  plugins: [
    {
      name: 'offline-dom-no-css',
      resolveId(source) {
        if (source.endsWith('.css')) return '\0task-label-css:' + source + '.js'
      },
      load(id) {
        if (id.startsWith('\0task-label-css:')) return ''
      },
    },
  ],
})
await build.write({ file: process.env.TASK_LABEL_BUNDLE, format: 'esm' })
await build.close()
