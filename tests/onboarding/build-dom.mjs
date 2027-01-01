import { rolldown } from 'rolldown'

if (!process.env.ONBOARDING_DOM_BUNDLE) throw Error('Set ONBOARDING_DOM_BUNDLE in an isolated test copy')
const build = await rolldown({
  input: 'desktop/tests/onboarding/dom-entry.ts',
  platform: 'node',
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  plugins: [
    {
      name: 'offline-onboarding-no-css',
      resolveId(source) {
        if (source.endsWith('.css')) return '\0onboarding-css:' + source + '.js'
      },
      load(id) {
        if (id.startsWith('\0onboarding-css:')) return ''
      },
    },
  ],
})
await build.write({ file: process.env.ONBOARDING_DOM_BUNDLE, format: 'esm' })
await build.close()
