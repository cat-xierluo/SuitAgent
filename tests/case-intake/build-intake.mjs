import { rolldown } from 'rolldown'
const bundle = await rolldown({
  input: 'desktop/src/features/catalog/Intake.tsx',
  external: ['react', 'react/jsx-runtime'],
  plugins: [
    {
      name: 'fictional-bridges',
      resolveId(source) {
        if (source === '@tauri-apps/plugin-dialog') return '\0picker'
        if (source === '../connections/WorkspaceScope') return '\0scope'
        if (source === '../connections/scopedInvoke') return '\0scoped'
        if (source === '../../i18n') return '\0locale'
      },
      load(id) {
        if (id === '\0picker') return 'export const open = (...x) => globalThis.__picker(...x)'
        if (id === '\0scope') return 'export const useWorkspaceScope = () => globalThis.__scope'
        if (id === '\0scoped') return 'export const notIssued = e => e?.stage === "not-issued"'
        if (id === '\0locale') return 'export const locale = () => "zh-CN"'
      },
    },
  ],
})
if (!process.env.CASE_INTAKE_BUNDLE) throw Error('CASE_INTAKE_BUNDLE is required')
await bundle.write({ file: process.env.CASE_INTAKE_BUNDLE, format: 'esm' })
