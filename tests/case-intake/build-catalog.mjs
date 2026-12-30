import { rolldown } from 'rolldown'
if (!process.env.CASE_INTAKE_BUNDLE) throw Error('CASE_INTAKE_BUNDLE is required')
const bundle = await rolldown({
  input: 'tests/case-intake/actual-catalog-entry.ts',
  external: ['react', 'react/jsx-runtime'],
  plugins: [
    {
      name: 'fictional-native-edges',
      resolveId(s) {
        if (s === '@tauri-apps/plugin-dialog') return '\0picker'
        if (s === '@tauri-apps/api/core') return '\0ipc'
        if (s.endsWith('.css')) return '\0css'
      },
      load(id) {
        if (id === '\0picker') return 'export const open=(...x)=>globalThis.caseIntakePicker(...x)'
        if (id === '\0ipc') return 'export const invoke=(...x)=>globalThis.caseIntakeInvoke(...x)'
        if (id === '\0css') return ''
      },
    },
  ],
})
await bundle.write({ file: process.env.CASE_INTAKE_BUNDLE, format: 'esm' })
