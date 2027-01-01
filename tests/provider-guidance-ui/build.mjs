import { rolldown } from 'rolldown'
if (!process.env.PROVIDER_GUIDANCE_BUNDLE)
  throw Error('Set PROVIDER_GUIDANCE_BUNDLE inside an isolated test copy')
const build = await rolldown({
  input: 'desktop/tests/provider-guidance-ui/entry.ts',
  platform: 'node',
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  plugins: [
    {
      name: 'offline-dom-no-css',
      resolveId(source) {
        if (source.endsWith('.css')) return '\0provider-guidance-css:' + source + '.js'
      },
      load(id) {
        if (id.startsWith('\0provider-guidance-css:')) return ''
      },
    },
  ],
})
await build.write({ file: process.env.PROVIDER_GUIDANCE_BUNDLE, format: 'esm' })
await build.close()
