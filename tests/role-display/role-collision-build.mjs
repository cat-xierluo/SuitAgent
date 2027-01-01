import { rolldown } from 'rolldown'
import path from 'node:path'

if (!process.env.ROLE_DISPLAY_BUNDLE) throw Error('Set ROLE_DISPLAY_BUNDLE inside an isolated test copy')
const display = path.resolve('desktop/src/features/connections/displayLabel.ts')
const build = await rolldown({
  input: 'tests/role-display/entry.ts',
  platform: 'node',
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  plugins: [
    {
      name: 'offline-simulated-marker-collision',
      resolveId(source, importer) {
        if (source === './displayLabel' && importer?.endsWith('/RoleRoutes.tsx'))
          return '\0role-collision-double'
        if (source.endsWith('.css')) return '\0offline-css:' + source + '.js'
      },
      load(id) {
        if (id.startsWith('\0offline-css:')) return ''
        if (id === '\0role-collision-double')
          return `
        import { connectionMarker as realMarker, connectionLabel as realLabel, connectionLabelConflict as realConflict } from ${JSON.stringify(display)};
        const fixed = ['fiction-collision-a', 'fiction-collision-b', 'fiction-collision-c'];
        export const connectionMarker = id => fixed.includes(id) || (id.startsWith('role:') && fixed.some(x => id.endsWith(':' + x))) ? '00000000' : realMarker(id);
        export const connectionLabel = (p, ps) => realLabel(p, ps).replace(realMarker(p.id), connectionMarker(p.id));
        export const connectionLabelConflict = (p, ps) => realConflict(p, ps, connectionMarker);
      `
      },
    },
  ],
})
await build.write({ file: process.env.ROLE_DISPLAY_BUNDLE, format: 'esm' })
await build.close()
