import { rolldown } from 'rolldown'
if (!process.env.RUNTIME_VERSION_BUNDLE)
  throw Error('Set RUNTIME_VERSION_BUNDLE inside an isolated test copy')
const build = await rolldown({
  input: 'desktop/tests/runtime-version/entry.ts',
  platform: 'node',
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  plugins: [
    {
      name: 'offline-dom-no-css',
      resolveId(source) {
        if (source.endsWith('.css')) return '\0runtime-version-css:' + source + '.js'
      },
      load(id) {
        if (id.startsWith('\0runtime-version-css:')) return ''
      },
    },
  ],
})
await build.write({ file: process.env.RUNTIME_VERSION_BUNDLE, format: 'esm' })
await build.close()
