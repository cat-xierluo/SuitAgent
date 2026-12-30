import { rolldown } from 'rolldown'
if (!process.env.ROLE_DISPLAY_BUNDLE) throw Error('Set ROLE_DISPLAY_BUNDLE inside an isolated test copy')
const build = await rolldown({
  input: 'tests/role-display/entry.ts',
  platform: 'node',
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  plugins: [
    {
      name: 'offline-dom-no-css',
      resolveId(source) {
        if (source.endsWith('.css')) return '\0offline-css:' + source + '.js'
      },
      load(id) {
        if (id.startsWith('\0offline-css:')) return ''
      },
    },
  ],
})
await build.write({ file: process.env.ROLE_DISPLAY_BUNDLE, format: 'esm' })
await build.close()
