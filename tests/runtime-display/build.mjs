import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const file = process.env.RUNTIME_LABEL_BUNDLE
if (!file) throw Error('Set RUNTIME_LABEL_BUNDLE to a temporary .mjs file in the test checkout')
await build({
  configFile: fileURLToPath(new URL('../../desktop/vite.config.ts', import.meta.url)),
  build: {
    ssr: fileURLToPath(new URL('entry.ts', import.meta.url)),
    outDir: dirname(resolve(file)),
    emptyOutDir: false,
    rolldownOptions: { output: { entryFileNames: basename(file) } },
  },
})
