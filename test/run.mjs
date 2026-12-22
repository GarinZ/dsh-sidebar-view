import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const outfile = path.join(here, '.build', 'tree.test.mjs')

await build({
  entryPoints: [path.join(here, 'tree.test.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: ['node22'],
  packages: 'external',
  logLevel: 'warning',
})

const hostTest = path.join(here, 'host.test.mjs')
const workspaceToolTest = path.join(here, 'workspace-tool.test.mjs')
const workspaceIntegrationTest = path.join(here, 'workspace-integration.test.mjs')
const result = spawnSync(process.execPath, ['--test', outfile, hostTest, workspaceToolTest, workspaceIntegrationTest], { stdio: 'inherit' })
process.exit(result.status ?? 1)
