import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const tree = resolve(process.argv[2] ?? fileURLToPath(new URL('../../', import.meta.url)))
const require = createRequire(join(tree, 'package.json'))
const { rolldown } = await import(pathToFileURL(require.resolve('rolldown')))
const dom = process.env.SKILL_PICKER_DOM
if (!dom) throw new Error('Set SKILL_PICKER_DOM to the existing LinkeDOM worker.js path')

const work = mkdtempSync(join(tmpdir(), 'suitagent-skill-picker-'))
try {
  symlinkSync(join(tree, 'node_modules'), join(work, 'node_modules'), 'dir')
  const bundle = await rolldown({
    input: {
      picker: join(tree, 'desktop/src/features/agent-home/SkillPicker.tsx'),
      locale: join(tree, 'desktop/src/i18n/index.ts'),
    },
    external: /^react(?:-dom)?(?:\/|$)/,
    transform: { jsx: { runtime: 'automatic' } },
  })
  try {
    await bundle.write({ dir: work, format: 'esm', entryFileNames: '[name].mjs' })
  } finally {
    await bundle.close()
  }

  for (const language of ['zh-CN', 'en-US', 'ja-JP']) {
    const home = join(work, language)
    mkdirSync(home)
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('picker.mjs', import.meta.url))], {
      stdio: 'inherit',
      env: {
        HOME: home,
        SKILL_PICKER_REACT_ROOT: tree,
        SKILL_PICKER_DOM: pathToFileURL(resolve(dom)).href,
        SKILL_PICKER_BUNDLE: pathToFileURL(join(work, 'picker.mjs')).href,
        SKILL_PICKER_I18N: pathToFileURL(join(work, 'locale.mjs')).href,
        SKILL_PICKER_LOCALE: language,
      },
    })
    if (result.error) throw result.error
    if (result.status !== 0) process.exitCode = 1
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
