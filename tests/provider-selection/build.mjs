import { rolldown } from 'rolldown'
if (!process.env.PROVIDER_SELECTION_BUNDLE)
  throw Error('Set PROVIDER_SELECTION_BUNDLE inside an isolated test copy')
const build = await rolldown({
  input: 'desktop/tests/provider-selection/entry.ts',
  platform: 'node',
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  plugins: [
    {
      name: 'offline-dom-no-css',
      resolveId(source) {
        if (source.endsWith('.css')) return '\0provider-selection-css:' + source + '.js'
      },
      load(id) {
        if (id.startsWith('\0provider-selection-css:')) return ''
      },
    },
  ],
})
await build.write({ file: process.env.PROVIDER_SELECTION_BUNDLE, format: 'esm' })
await build.close()
