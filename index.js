/**
 * dsh-sidebar-view — node half.
 *
 * The browser half renders the sidebar from the official Workspace registry
 * snapshot. This host half adds two ways to keep that registry current while
 * DSH is running:
 *
 * - the default `workspace_manage` Agent tool wraps the official
 *   `ctx.workspaceRegistry` API for list/create/rename/remove/move. Every
 *   mutation goes through the Host registry, so it persists through the
 *   storage domain and broadcasts ordinary workspace follow frames. The
 *   sidebar updates with no GUI click and no restart.
 * - the opt-in `pruneMissingWorkspaces` loop deletes registrations whose
 *   folder disappeared outside DSH, also through the registry API.
 */
import { lstat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const name = 'dsh-sidebar-view'
export const inject = ['tools', 'workspaceRegistry']

const DEFAULT_INTERVAL_MS = 5000
/** Two consecutive scans, so a volume that mounts late or a brief rename does not count as removal. */
const DEFAULT_MIN_MISSES = 2

const WORKSPACE_ACTIONS = ['list', 'create', 'rename', 'remove', 'move']

const workspaceViewSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    workspaceId: { type: 'string' },
    path: { type: 'string' },
    title: { type: 'string' },
    sessionIds: { type: 'array', items: { type: 'string' } },
    createdAt: { type: 'string' },
    updatedAt: { type: 'string' },
  },
  required: ['workspaceId', 'path', 'title', 'sessionIds', 'createdAt', 'updatedAt'],
}

/**
 * Build the `workspace_manage` tool definition without registering it.
 * @param registry - Host workspace registry (`ctx.workspaceRegistry`).
 * @returns an ordinary tool definition understood by `ctx.tools.register`.
 */
export function workspaceManageTool(registry) {
  return {
    name: 'workspace_manage',
    host: 'independent',
    description: [
      'List or change DSH workspace registrations in the running host so the sidebar and workspace APIs update immediately, without restarting DSH or reopening the GUI.',
      'Use this for workspace changes made by a task. Never edit the workspace storage file directly.',
      'Actions: list (all workspaces in display order); create (register an existing absolute directory path, optionally with a title; existing paths are returned unchanged);',
      'rename (requires workspaceId and a non-blank title); remove (requires workspaceId; unregisters only and preserves directories and Session files);',
      'move (requires workspaceId; inserts before beforeWorkspaceId, or appends when it is omitted).',
      'This tool manages workspace registrations only; it does not create or import Sessions.',
    ].join(' '),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: WORKSPACE_ACTIONS, description: 'Registration operation to perform.' },
        workspaceId: { type: 'string', description: 'Workspace id. Required for rename, remove, and move.' },
        path: { type: 'string', description: 'Existing absolute directory path to register. Required for create.' },
        title: { type: 'string', description: 'Display title, trimmed and non-blank. Required for rename; optional for create.' },
        beforeWorkspaceId: { type: 'string', description: 'Anchor workspace id for move; omit to move to the end.' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: WORKSPACE_ACTIONS },
          workspace: workspaceViewSchema,
          workspaces: { type: 'array', items: workspaceViewSchema },
          created: { type: 'boolean' },
          removed: { type: 'boolean' },
          workspaceId: { type: 'string' },
          workspaceIds: { type: 'array', items: { type: 'string' } },
        },
        required: ['action', 'workspaces'],
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args) {
      const action = args?.action
      if (!WORKSPACE_ACTIONS.includes(action)) {
        throw new Error(`Unsupported workspace action '${action}'. Expected one of: ${WORKSPACE_ACTIONS.join(', ')}.`)
      }
      const snapshot = () => registry.list().map(workspaceView)
      if (action === 'list') {
        return { action, workspaces: snapshot() }
      }
      if (action === 'create') {
        const path = args.path
        if (typeof path !== 'string' || path.trim() === '') {
          throw new Error('Workspace create requires a non-empty absolute directory path.')
        }
        let title
        if (args.title !== undefined) {
          title = requireTitle(args.title, 'create')
        }
        let existing
        try {
          existing = await registry.resolveByPath(path)
        } catch (error) {
          throw new Error(`Cannot create workspace at '${path}': ${errorMessage(error)}`, { cause: error })
        }
        if (existing !== undefined) {
          return { action, workspace: workspaceView(existing), workspaces: snapshot(), created: false, workspaceId: String(existing.id) }
        }
        if (title !== undefined) assertTitleAvailable(registry, title)
        let workspace
        try {
          workspace = await registry.create(path, title)
        } catch (error) {
          throw new Error(`Cannot create workspace at '${path}': ${errorMessage(error)}`, { cause: error })
        }
        return { action, workspace: workspaceView(workspace), workspaces: snapshot(), created: true, workspaceId: String(workspace.id) }
      }
      const workspaceId = requireWorkspaceId(args.workspaceId, action)
      if (action === 'rename') {
        const title = requireTitle(args.title, 'rename')
        const workspace = registry.get(workspaceId)
        if (workspace === undefined) throw new Error(`Workspace not found: '${workspaceId}'`)
        if (workspace.title !== title) {
          assertTitleAvailable(registry, title, workspaceId)
          await workspace.setTitle(title)
        }
        return { action, workspace: workspaceView(workspace), workspaces: snapshot(), workspaceId: String(workspace.id) }
      }
      if (action === 'remove') {
        const removed = await registry.delete(workspaceId)
        if (!removed) throw new Error(`Workspace not found: '${workspaceId}'`)
        return { action, removed: true, workspaces: snapshot(), workspaceId: String(workspaceId) }
      }
      const workspace = registry.get(workspaceId)
      if (workspace === undefined) throw new Error(`Workspace not found: '${workspaceId}'`)
      const beforeWorkspaceId = args.beforeWorkspaceId ?? undefined
      if (beforeWorkspaceId !== undefined && registry.get(beforeWorkspaceId) === undefined) {
        throw new Error(`Workspace not found: '${beforeWorkspaceId}'`)
      }
      const orderedIds = await registry.insertBefore(workspaceId, beforeWorkspaceId)
      return {
        action,
        workspace: workspaceView(workspace),
        workspaces: snapshot(),
        workspaceId: String(workspace.id),
        workspaceIds: orderedIds.map(String),
      }
    },
  }
}

/**
 * Start the Agent workspace tool and the opt-in reconciliation loop.
 * @param ctx - Host context with the Workspace registry and tools service.
 * @param config - Plugin config from the profile patch.
 */
export function apply(ctx, config = {}) {
  if (config?.workspaceTool !== false) {
    ctx.tools.register(workspaceManageTool(ctx.workspaceRegistry))
  }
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

function workspaceView(workspace) {
  return {
    workspaceId: String(workspace.id),
    path: workspace.path,
    title: workspace.title,
    sessionIds: Array.from(workspace.sessionIds, String),
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
  }
}

function requireWorkspaceId(value, action) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Workspace ${action} requires a non-empty workspaceId.`)
  }
  return value
}

function requireTitle(value, action) {
  const title = typeof value === 'string' ? value.trim() : ''
  if (title === '') throw new Error(`Workspace ${action} requires a non-blank title.`)
  return title
}

function assertTitleAvailable(registry, title, exceptId) {
  const duplicate = registry.list().find(workspace => String(workspace.id) !== exceptId && workspace.title === title)
  if (duplicate !== undefined) throw new Error(`Workspace name '${title}' is already in use.`)
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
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
