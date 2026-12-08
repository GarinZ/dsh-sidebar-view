/**
 * dsh-sidebar-view — node half.
 *
 * Everything this plugin shows lives in the browser: the client half occupies
 * the `sidebar.workspaces` slot and renders the browsing region itself. The
 * node row exists so the bundle patch has a plugin to load (and so the client
 * manifest is discovered).
 *
 * It also hosts one opt-in reconciliation loop. The Host Workspace registry
 * reads its durable state once at startup and never watches directories, so a
 * project whose folder was removed outside DSH (a deleted git worktree, a
 * cleaned scratch checkout) keeps its sidebar row until the next restart.
 * With `pruneMissingWorkspaces` enabled the loop removes those registrations
 * through the registry API — never a file on disk, never a Session — so a
 * running GUI receives ordinary `remove` frames on its workspace follow stream
 * and the row disappears without restarting anything.
 */
import { lstat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const name = 'dsh-sidebar-view'
export const inject = ['workspaceRegistry']

const DEFAULT_INTERVAL_MS = 5000
/** Two consecutive scans, so a volume that mounts late or a brief rename does not count as removal. */
const DEFAULT_MIN_MISSES = 2

/**
 * Start the opt-in reconciliation loop.
 * @param ctx - Host context with the Workspace registry.
 * @param config - Plugin config from the profile patch.
 */
export function apply(ctx, config = {}) {
  if (config?.pruneMissingWorkspaces !== true) return
  const intervalMs = positive(config.pruneIntervalMs, DEFAULT_INTERVAL_MS)
  const minMisses = positive(config.pruneMinMisses, DEFAULT_MIN_MISSES)
  const statusFile = typeof config.pruneStatusFile === 'string' && config.pruneStatusFile.trim() ? config.pruneStatusFile.trim() : undefined
  const misses = new Map()
  let running = false
  let disposed = false
  let scans = 0
  const scan = async () => {
    if (running || disposed) return
    running = true
    try {
      const removed = await pruneMissingWorkspaces(ctx.workspaceRegistry, { misses, minMisses })
      for (const workspace of removed) {
        console.info(`[dsh-sidebar-view] removed stale workspace '${workspace.title}' (${workspace.path})`)
      }
      if (statusFile !== undefined) {
        scans += 1
        await writeFile(statusFile, JSON.stringify({ at: new Date().toISOString(), scan: scans, workspaces: ctx.workspaceRegistry.list().length, removed }) + '\n').catch((error) => {
          console.warn('[dsh-sidebar-view] cannot write prune status file:', error)
        })
      }
    } catch (error) {
      console.warn('[dsh-sidebar-view] workspace reconcile failed:', error)
    } finally {
      running = false
    }
  }
  ctx.effect(() => {
    const timer = setInterval(() => { void scan() }, intervalMs)
    timer.unref?.()
    console.info(`[dsh-sidebar-view] pruning missing workspaces every ${intervalMs}ms (min ${minMisses} scans)`)
    void scan()
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, 'dsh-sidebar-view.workspace-prune')
}

/**
 * Remove registrations whose directory is gone while the parent directory still
 * exists. A missing parent usually means an unmounted volume or an unplugged
 * disk, which is not a removed project; those registrations stay.
 * @param registry - Host workspace registry (`ctx.workspaceRegistry`).
 * @param options - `misses` tracks consecutive missing scans; `minMisses` gates removal.
 * @returns the registrations removed by this scan.
 */
export async function pruneMissingWorkspaces(registry, options = {}) {
  const misses = options.misses ?? new Map()
  const minMisses = positive(options.minMisses, DEFAULT_MIN_MISSES)
  const removed = []
  for (const workspace of registry.list()) {
    const verdict = await probePath(workspace.path)
    if (verdict !== 'missing') {
      misses.delete(workspace.id)
      continue
    }
    const count = (misses.get(workspace.id) ?? 0) + 1
    if (count < minMisses) {
      misses.set(workspace.id, count)
      continue
    }
    misses.delete(workspace.id)
    try {
      await registry.delete(workspace.id)
      removed.push({ id: workspace.id, title: workspace.title, path: workspace.path })
    } catch (error) {
      console.warn(`[dsh-sidebar-view] could not remove stale workspace '${workspace.path}':`, error)
    }
  }
  return removed
}

/**
 * Classify a registered directory without confusing "removed" with "not
 * reachable right now". Only ENOENT on the path plus a resolvable parent
 * counts as removed; permission and I/O errors leave the record alone.
 * @param path - workspace directory recorded in the registry.
 * @returns `present`, `missing`, or `unknown`.
 */
async function probePath(path) {
  try {
    await lstat(path)
    return 'present'
  } catch (error) {
    if (error?.code !== 'ENOENT') return 'unknown'
  }
  try {
    const parent = await lstat(dirname(path))
    return parent.isDirectory() || parent.isSymbolicLink() ? 'missing' : 'unknown'
  } catch {
    return 'unknown'
  }
}

function positive(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}