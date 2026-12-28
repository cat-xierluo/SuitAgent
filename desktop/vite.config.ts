import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))

export default defineConfig({
  root: path('.'),
  plugins: [react()],
  clearScreen: false,
  build: { target: ['es2022', 'safari16.4', 'chrome114'] },
  server: {
    host: '127.0.0.1',
    port: 14327,
    strictPort: true,
    fs: {
      allow: [
        path('.'),
        path('../node_modules'),
        path('../LICENSE'),
        path('../sdk/commands.v1.json'),
        path('../docs/licenses/Lucide-Feather.txt'),
        path('../docs/licenses/NotoSansSC-OFL.txt'),
      ],
    },
    watch: { ignored: ['**/src-tauri/**', '**/crates/**', '**/target/**'] },
  },
})
