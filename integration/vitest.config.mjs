import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const dsh = process.env.DSH_SOURCE
const fromDsh = name => import(pathToFileURL(join(dsh, name)).href)
const { default: tsconfigPaths } = await fromDsh('node_modules/vite-tsconfig-paths/dist/index.js')
const { standardDecoratorPlugin, vitestExecArgv } = await fromDsh('vitest.shared.ts')

export default {
  root: import.meta.dirname,
  envDir: false,
  cacheDir: join(process.env.TMPDIR, 'vite'),
  resolve: { alias: { 'dsh-web-scaffold': join(dsh, 'apps/web/tests/scaffold.ts') } },
  plugins: [tsconfigPaths({ root: dsh, projects: ['tsconfig.base.json'] }), standardDecoratorPlugin()],
  test: {
    globals: true,
    include: ['replay.spec.js', 'cli.spec.js'],
    execArgv: vitestExecArgv,
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 90_000,
  },
}
