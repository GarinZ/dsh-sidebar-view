import { useEffect, useMemo, useState } from 'react'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { owningParentFolder } from './tree.ts'

/**
 * Read one text file through the Host's workspace-files service. The service
 * answers with a result object instead of rejecting, so a missing .git or a
 * directory at .git is a normal outcome here.
 */
export interface GitFileReadResult {
  ok: boolean
  value?: { text?: string }
  error?: { code?: string; details?: { kind?: string } }
}

export interface GitFileReader {
  read(
    sessionId: string,
    path: string,
    range: { offset?: number; limit?: number },
    signal?: AbortSignal,
  ): Promise<GitFileReadResult>
}

export type GitInfo =
  | { kind: 'repository'; repoPath: string; branch?: string }
  | { kind: 'worktree'; repoPath: string; branch?: string }
  | { kind: 'none' }

export interface GitWorkspace {
  workspaceId: WorkspaceId
  path: string
  sessionIds: readonly string[]
}

export interface RepositoryView {
  /** worktree workspaceId -> owning main-checkout workspaceId. Empty when nothing aggregates. */
  parents: ReadonlyMap<string, WorkspaceId>
  /** workspaceId -> detected git shape, for rows that want to show a branch. */
  infos: ReadonlyMap<string, GitInfo>
}

let readerSource: () => GitFileReader | undefined = () => undefined

/** Install (or clear) the lazy accessor for the Host file service. */
export function configureGitReader(source: () => GitFileReader | undefined): void {
  readerSource = source
}

const cache = new Map<string, GitInfo>()
const inflight = new Map<string, Promise<GitInfo>>()
const CACHE_LIMIT = 400

function cacheKey(workspace: GitWorkspace): string {
  return `${workspace.workspaceId}\u0000${workspace.path}`
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '')
}

function joinPath(dir: string, name: string): string {
  return dir.endsWith('/') || dir.endsWith('\\') ? dir + name : `${dir}/${name}`
}

/** Resolve a possibly-relative path from git metadata against the workspace root. */
function resolvePath(base: string, target: string): string {
  const raw = target.replace(/\\/g, '/')
  if (raw.startsWith('/') || /^[A-Za-z]:\//.test(raw)) return normalizePath(raw)
  const stack = normalizePath(base).split('/')
  for (const part of raw.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') stack.pop()
    else stack.push(part)
  }
  return stack.join('/')
}

/**
 * `.git/worktrees/<name>` -> owning checkout root. Any other gitdir location
 * (submodule, unusual layout) does not name a DSH-registered repository.
 */
function repoRootOf(gitDir: string): string | undefined {
  const match = /^(.*)\/\.git\/worktrees\/[^/]+$/.exec(normalizePath(gitDir))
  return match?.[1]
}

interface ReadLine {
  ok: boolean
  text?: string
  code?: string
  kind?: string
}

async function readFirstLine(reader: GitFileReader, sessionId: string, path: string): Promise<ReadLine> {
  try {
    const result = await reader.read(sessionId, path, { offset: 1, limit: 1 })
    if (result.ok !== true) {
      return { ok: false, code: result.error?.code, kind: result.error?.details?.kind }
    }
    const text = result.value?.text ?? ''
    return { ok: true, text: text.split(/\r?\n/, 1)[0] ?? '' }
  } catch {
    return { ok: false }
  }
}

async function readBranch(reader: GitFileReader, sessionId: string, headPath: string): Promise<string | undefined> {
  const head = await readFirstLine(reader, sessionId, headPath)
  if (!head.ok || head.text === undefined) return undefined
  const match = /^ref:\s*refs\/heads\/(.+)$/.exec(head.text.trim())
  return match?.[1]
}

async function detect(workspace: GitWorkspace): Promise<GitInfo> {
  const reader = readerSource()
  const sessionId = workspace.sessionIds[0]
  if (reader === undefined || sessionId === undefined) return { kind: 'none' }
  const dotGit = joinPath(workspace.path, '.git')
  const head = await readFirstLine(reader, sessionId, dotGit)
  if (head.ok) {
    const match = /^gitdir:\s*(.+)$/.exec(head.text?.trim() ?? '')
    if (match?.[1] === undefined) return { kind: 'none' }
    const gitDir = resolvePath(workspace.path, match[1].trim())
    const repoPath = repoRootOf(gitDir)
    if (repoPath === undefined) return { kind: 'none' }
    return {
      kind: 'worktree',
      repoPath,
      branch: await readBranch(reader, sessionId, joinPath(gitDir, 'HEAD')),
    }
  }
  if (head.code === 'workspace-file/not-regular-file' && head.kind === 'directory') {
    return {
      kind: 'repository',
      repoPath: normalizePath(workspace.path),
      branch: await readBranch(reader, sessionId, joinPath(workspace.path, '.git/HEAD')),
    }
  }
  return { kind: 'none' }
}

async function probe(workspace: GitWorkspace): Promise<GitInfo> {
  const key = cacheKey(workspace)
  const known = cache.get(key)
  if (known !== undefined) return known
  const flying = inflight.get(key)
  if (flying !== undefined) return flying
  const run = detect(workspace).then(info => {
    if (cache.size >= CACHE_LIMIT) cache.clear()
    cache.set(key, info)
    return info
  }).finally(() => { inflight.delete(key) })
  inflight.set(key, run)
  return run
}

/**
 * Resolve the nesting map for repository mode. Git worktrees nest under their
 * owning checkout. A Workspace without a git shape that sits inside a
 * registered repository falls back to that repository, so an empty or
 * unreadable worktree directory is still grouped with its repo instead of
 * becoming a stray root row.
 * @param workspaces - registered Workspaces.
 * @param infos - detected git shape per Workspace id.
 * @returns worktree/child workspaceId -> owning repository workspaceId.
 */
export function computeParents(
  workspaces: readonly GitWorkspace[],
  infos: ReadonlyMap<string, GitInfo>,
): ReadonlyMap<string, WorkspaceId> {
  const byPath = new Map<string, WorkspaceId>()
  const paths: string[] = []
  for (const workspace of workspaces) {
    byPath.set(normalizePath(workspace.path), workspace.workspaceId)
    paths.push(workspace.path)
  }
  const parents = new Map<string, WorkspaceId>()
  for (const workspace of workspaces) {
    const info = infos.get(workspace.workspaceId)
    if (info?.kind !== 'worktree') continue
    const parent = byPath.get(normalizePath(info.repoPath))
    if (parent === undefined || parent === workspace.workspaceId) continue
    parents.set(workspace.workspaceId, parent)
  }
  for (const workspace of workspaces) {
    if (parents.has(workspace.workspaceId)) continue
    const info = infos.get(workspace.workspaceId)
    // A detected repository is a group root of its own; only an unknown or
    // plain-folder Workspace inherits a repository ancestor by path.
    if (info !== undefined && info.kind !== 'none') continue
    const ownerPath = owningParentFolder(workspace.path, paths)
    if (ownerPath === undefined) continue
    const owner = byPath.get(normalizePath(ownerPath))
    if (owner === undefined || owner === workspace.workspaceId) continue
    if (infos.get(owner)?.kind !== 'repository') continue
    parents.set(workspace.workspaceId, owner)
  }
  return parents
}

/**
 * Detect git worktrees for the registered workspaces and return the nesting
 * map the sidebar renders. Detection is lazy, cached in memory, and degrades
 * to a flat list whenever the Host offers no file service. A Workspace with
 * no Session cannot be probed; computeParents() still nests it when it sits
 * inside a registered repository.
 */
export function useRepositoryView(workspaces: readonly GitWorkspace[]): RepositoryView {
  const [revision, setRevision] = useState(0)
  const [waited, setWaited] = useState(0)

  // The file service can mount after this plugin activates on older Hosts.
  // Retry twice, then stay flat for the rest of the page lifetime.
  useEffect(() => {
    if (readerSource() !== undefined || waited >= 2) return
    const timer = setTimeout(() => setWaited(value => value + 1), waited === 0 ? 1200 : 3000)
    return () => { clearTimeout(timer) }
  }, [waited])

  useEffect(() => {
    let live = true
    const pending = workspaces.filter(workspace =>
      workspace.sessionIds.length > 0 && !cache.has(cacheKey(workspace)) && !inflight.has(cacheKey(workspace)))
    if (readerSource() === undefined || pending.length === 0) return
    void Promise.all(pending.map(probe)).then(() => { if (live) setRevision(value => value + 1) })
    return () => { live = false }
  }, [workspaces, waited])

  const infos = useMemo(() => {
    const detected = new Map<string, GitInfo>()
    for (const workspace of workspaces) {
      const info = cache.get(cacheKey(workspace))
      if (info !== undefined) detected.set(workspace.workspaceId, info)
    }
    return detected
  }, [workspaces, revision])

  const parents = useMemo(() => computeParents(workspaces, infos), [workspaces, infos])
  return { parents, infos }
}
