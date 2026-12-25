// Run against the locally built DSH checkout without importing its .env-loading Vitest config.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const dsh = resolve(process.env.DSH_SOURCE ?? join(import.meta.dirname, '../../deepseek-harness'))
const vitest = join(dsh, 'node_modules/vitest/vitest.mjs')
for (const file of [vitest, join(dsh, 'apps/web/dist/index.html'), join(dsh, 'apps/cli/lib/bin.js')]) {
  if (!existsSync(file)) throw new Error(`Missing ${file}. Set DSH_SOURCE to a built DSH checkout.`)
}
if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Use Node 24+ for the DSH integration tests.')
const electron = process.argv.includes('--electron') ? process.env.EVAL_ELECTRON : ''
if (process.argv.includes('--electron') && (!electron || !existsSync(electron))) throw Error('Set EVAL_ELECTRON to the Electron executable')
if (electron && process.argv.includes('--web')) throw Error('Run --web and --electron separately')
const root = mkdtempSync(join(tmpdir(), 'dsh-eval-integration-'))
const browserCache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? (process.platform === 'darwin'
  ? join(homedir(), 'Library/Caches/ms-playwright')
  : process.platform === 'win32' ? join(process.env.LOCALAPPDATA, 'ms-playwright') : join(homedir(), '.cache/ms-playwright'))
try {
  const child = spawnSync(process.execPath, [
    vitest, 'run', '--config', join(import.meta.dirname, 'vitest.config.mjs'), '--configLoader', 'native', '--no-cache',
  ], {
    cwd: import.meta.dirname,
    stdio: 'inherit',
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      HOME: root, USERPROFILE: root, TMPDIR: root, TMP: root, TEMP: root,
      DSH_HOME: join(root, 'home'), DSH_SOURCE: dsh, DSH_SNAPSHOT: 'replay',
      PLAYWRIGHT_BROWSERS_PATH: browserCache,
      DSH_TEST_WEB: process.argv.includes('--web') ? '1' : '0',
      DSH_TEST_SCREENSHOT: process.env.DSH_TEST_SCREENSHOT,
      EVAL_ELECTRON: electron,
      EVAL_BUNDLE_DIR: process.env.EVAL_BUNDLE_DIR,
    },
  })
  if (child.error) throw child.error
  process.exitCode = child.status ?? 1
} finally {
  rmSync(root, { recursive: true, force: true })
}
