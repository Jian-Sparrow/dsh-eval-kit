// Git installs resolve dependencies normally. Only the offline release bundles them.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

const root = resolve(import.meta.dirname, '..')
const output = join(root, 'dist')
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const stage = mkdtempSync(join(tmpdir(), 'dsh-eval-pack-'))
try {
  manifest.bundleDependencies = Object.keys(manifest.dependencies)
  for (const name of manifest.bundleDependencies) {
    const dir = join(root, 'node_modules', name)
    const installed = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    if (installed.version !== manifest.dependencies[name]) throw Error(`Run npm ci to install ${name}@${manifest.dependencies[name]}`)
    cpSync(dir, join(stage, 'node_modules', name), { recursive: true, dereference: true })
  }
  for (const file of manifest.files) cpSync(join(root, file), join(stage, file), { recursive: true })
  writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  mkdirSync(output, { recursive: true })
  execFileSync(process.execPath, [process.env.npm_execpath, 'pack', '--silent', '--ignore-scripts', '--pack-destination', output], {
    cwd: stage, stdio: 'inherit',
  })
} finally {
  rmSync(stage, { recursive: true, force: true })
}
