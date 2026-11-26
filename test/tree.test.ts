import assert from 'node:assert/strict'
import test from 'node:test'
import { deriveFlat, deriveGroups, deriveTagGroups, deriveTimeGroups } from '../src/browser/tree.ts'
import { computeParents, type GitInfo, type GitWorkspace } from '../src/browser/git.ts'

function session(id: string, running: boolean, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: id,
    blank: false,
    origin: 'user',
    updatedAt: 1,
    running,
    cwd: `/tmp/${id}`,
    retainedBy: { mainView: 0 },
    ...extra,
  }
}

function workspace(id: string, sessionIds: string[]) {
  return {
    workspaceId: id,
    path: `/tmp/${id}`,
    createdAt: new Date(0).toISOString(),
    title: id,
    sessionIds,
  }
}

function listOf(sessions: ReturnType<typeof session>[], ids = sessions.map(s => s.id)) {
  return {
    phase: 'ready',
    ids,
    byId: Object.fromEntries(sessions.map(s => [s.id, s])),
    projectionsBySession: {},
  }
}

function rowState() {
  return { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' }
}

const runningId = 'session-running'
const idleId = 'session-idle'
const workspaces = [workspace('ws-a', [runningId]), workspace('ws-b', [idleId])]
const list = listOf([session(runningId, true), session(idleId, false)])

test('collapsed group with the only running Session keeps its header', () => {
  const groups = deriveGroups(
    list as never,
    workspaces as never,
    rowState() as never,
    new Map([[runningId, { running: true }]]) as never,
    { expandedGroups: ['ws-b'], statusFilter: 'running' },
  )

  assert.equal(groups.length, 1)
  assert.equal(groups[0].key, 'ws-a')
  assert.equal(groups[0].expanded, false)
  assert.equal(groups[0].sessionCount, 1)
  assert.deepEqual(groups[0].sessions, [])
})

test('expanded matching group shows the running row', () => {
  const groups = deriveGroups(
    list as never,
    workspaces as never,
    rowState() as never,
    new Map([[runningId, { running: true }]]) as never,
    { expandedGroups: ['ws-a'], statusFilter: 'running' },
  )

  assert.equal(groups.length, 1)
  assert.equal(groups[0].key, 'ws-a')
  assert.equal(groups[0].sessionCount, 1)
  assert.deepEqual(groups[0].sessions.map(row => row.id), [runningId])
})

test('a status tab without matches still yields no groups', () => {
  const groups = deriveGroups(
    list as never,
    workspaces as never,
    rowState() as never,
    new Map() as never,
    { expandedGroups: ['ws-b'], statusFilter: 'pending' },
  )

  assert.deepEqual(groups, [])
})

test('ungrouped bucket keeps a running Session while collapsed', () => {
  const stray = session('session-stray', true)
  const strayList = listOf([stray], [stray.id])
  const groups = deriveGroups(
    strayList as never,
    [] as never,
    rowState() as never,
    new Map([[stray.id, { running: true }]]) as never,
    { expandedGroups: [], statusFilter: 'running' },
  )

  assert.equal(groups.length, 1)
  assert.equal(groups[0].key, '')
  assert.equal(groups[0].sessionCount, 1)
  assert.deepEqual(groups[0].sessions, [])
})

test('every-Session tab still folds collapsed groups', () => {
  const groups = deriveGroups(
    list as never,
    workspaces as never,
    rowState() as never,
    new Map() as never,
    { expandedGroups: [], statusFilter: 'all' },
  )

  assert.deepEqual(groups.map(group => [group.key, group.sessionCount, group.sessions.length]), [
    ['ws-a', 1, 0],
    ['ws-b', 1, 0],
  ])
})

test('hideEmptyWorkspaces omits a Workspace with no visible Session', () => {
  const groups = deriveGroups(
    list as never,
    [...workspaces, workspace('ws-empty', [])] as never,
    rowState() as never,
    new Map() as never,
    { expandedGroups: [], statusFilter: 'all', hideEmptyWorkspaces: true },
  )

  assert.deepEqual(groups.map(group => group.key), ['ws-a', 'ws-b'])
})

test('hideEmptyWorkspaces off keeps an empty Workspace header', () => {
  const groups = deriveGroups(
    list as never,
    [...workspaces, workspace('ws-empty', [])] as never,
    rowState() as never,
    new Map() as never,
    { expandedGroups: [], statusFilter: 'all', hideEmptyWorkspaces: false },
  )

  assert.deepEqual(groups.map(group => group.key), ['ws-a', 'ws-b', 'ws-empty'])
})

test('hideEmptyWorkspaces keeps the Workspace of the current blank Session', () => {
  const blank = session('session-blank', false, { blank: true, retainedBy: { mainView: 1 } })
  const blankList = listOf([blank], [blank.id])
  const groups = deriveGroups(
    blankList as never,
    [workspace('ws-empty', []), workspace('ws-blank', [blank.id])] as never,
    rowState() as never,
    new Map() as never,
    { expandedGroups: [], statusFilter: 'all', hideEmptyWorkspaces: true },
  )

  assert.deepEqual(groups.map(group => group.key), ['ws-blank'])
  assert.equal(groups[0].sessionCount, 1)
})

test('hideEmptyWorkspaces keeps a structural ancestor of a kept Workspace', () => {
  const parent = workspace('ws-parent', [])
  const child = workspace('ws-child', [runningId])
  const groups = deriveGroups(
    listOf([session(runningId, true)], [runningId]) as never,
    [parent, child] as never,
    rowState() as never,
    new Map() as never,
    {
      expandedGroups: [],
      statusFilter: 'all',
      hideEmptyWorkspaces: true,
      workspaceParents: new Map([['ws-child', 'ws-parent']]) as never,
    },
  )

  assert.deepEqual(groups.map(group => [group.key, group.sessionCount]), [
    ['ws-parent', 0],
    ['ws-child', 1],
  ])
})

test('hideEmptyWorkspaces drops an empty structural chain whole', () => {
  const groups = deriveGroups(
    listOf([], []) as never,
    [workspace('ws-parent', []), workspace('ws-child', [])] as never,
    rowState() as never,
    new Map() as never,
    {
      expandedGroups: [],
      statusFilter: 'all',
      hideEmptyWorkspaces: true,
      workspaceParents: new Map([['ws-child', 'ws-parent']]) as never,
    },
  )

  assert.deepEqual(groups, [])
})

test('hideEmptyWorkspaces keeps the ungrouped bucket', () => {
  const stray = session('session-stray', false)
  const groups = deriveGroups(
    listOf([stray], [stray.id]) as never,
    [workspace('ws-empty', [])] as never,
    rowState() as never,
    new Map() as never,
    { expandedGroups: [], statusFilter: 'all', hideEmptyWorkspaces: true },
  )

  assert.deepEqual(groups.map(group => group.key), [''])
})

test('hideEmptyWorkspaces leaves the archived-only inventory unchanged', () => {
  const archivedId = 'session-archived'
  const archivedList = listOf([session(archivedId, false)], [archivedId])
  const state = {
    pinnedSessionIds: [],
    archivedSessionIds: [archivedId],
    archivedFilter: 'only',
  }
  const groups = deriveGroups(
    archivedList as never,
    [workspace('ws-empty', []), workspace('ws-archived', [archivedId])] as never,
    state as never,
    new Map() as never,
    { expandedGroups: [], statusFilter: 'all', hideEmptyWorkspaces: true },
  )

  assert.deepEqual(groups.map(group => group.key), ['ws-archived'])
})

test('status tab counts agree with every grouping mode while collapsed', () => {
  const pendingId = 'session-pending'
  const unreadId = 'session-unread'
  const mixedList = listOf([
    session(runningId, true),
    session(pendingId, false),
    session(unreadId, false),
  ])
  const mixedWorkspaces = [
    workspace('ws-running', [runningId]),
    workspace('ws-other', [pendingId, unreadId]),
  ]
  const statuses = new Map([
    [runningId, { running: true }],
    [pendingId, { pendingInteraction: { kind: 'approval' } }],
    [unreadId, { completionUnread: true }],
  ])
  const tags = [{ id: 'tag-1', name: 'Tag 1', color: 'blue' }]
  const sessionTags = { [pendingId]: 'tag-1' }

  for (const filter of ['all', 'running', 'pending', 'unread'] as const) {
    // The badge is this number; every body mode must group exactly these rows.
    const expected = deriveFlat(mixedList as never, mixedList.ids, rowState() as never, statuses as never, filter).length
    const tree = deriveGroups(
      mixedList as never,
      mixedWorkspaces as never,
      rowState() as never,
      statuses as never,
      { expandedGroups: [], statusFilter: filter },
    )
    assert.equal(tree.reduce((count, group) => count + group.sessionCount, 0), expected, `tree ${filter}`)

    const time = deriveTimeGroups(
      mixedList as never,
      mixedList.ids,
      rowState() as never,
      statuses as never,
      { expandedBuckets: [], now: 2, statusFilter: filter },
    )
    assert.equal(time.reduce((count, group) => count + group.sessionCount, 0), expected, `time ${filter}`)

    const tag = deriveTagGroups(
      mixedList as never,
      mixedList.ids,
      rowState() as never,
      statuses as never,
      {
        tags,
        sessionTags,
        expandedTags: [],
        statusFilter: filter,
        colorLabel: color => color,
        untaggedLabel: 'Untagged',
      },
    )
    assert.equal(tag.reduce((count, group) => count + group.sessionCount, 0), expected, `tag ${filter}`)
  }
})

function gitWorkspace(id: string, path: string, sessionIds: string[] = []): GitWorkspace {
  return { workspaceId: id, path, sessionIds } as GitWorkspace
}

test('repository mode nests a detected worktree under its checkout', () => {
  const workspaces = [
    gitWorkspace('repo', '/tmp/repo', ['session-repo']),
    gitWorkspace('worktree', '/tmp/repo-wt', ['session-worktree']),
  ]
  const infos = new Map<string, GitInfo>([
    ['repo', { kind: 'repository', repoPath: '/tmp/repo' }],
    ['worktree', { kind: 'worktree', repoPath: '/tmp/repo' }],
  ])
  const parents = computeParents(workspaces, infos)
  assert.equal(parents.get('worktree'), 'repo')
})

test('repository mode falls back to a containing repository without git info', () => {
  const workspaces = [
    gitWorkspace('repo', '/tmp/repo', ['session-repo']),
    gitWorkspace('nested', '/tmp/repo/packages/app'),
  ]
  const infos = new Map<string, GitInfo>([
    ['repo', { kind: 'repository', repoPath: '/tmp/repo' }],
  ])
  const parents = computeParents(workspaces, infos)
  assert.equal(parents.get('nested'), 'repo')
})

test('repository mode picks the nearest repository ancestor', () => {
  const workspaces = [
    gitWorkspace('outer', '/tmp/outer', ['session-outer']),
    gitWorkspace('inner', '/tmp/outer/packages', ['session-inner']),
    gitWorkspace('app', '/tmp/outer/packages/app'),
  ]
  const infos = new Map<string, GitInfo>([
    ['outer', { kind: 'repository', repoPath: '/tmp/outer' }],
    ['inner', { kind: 'repository', repoPath: '/tmp/outer/packages' }],
  ])
  const parents = computeParents(workspaces, infos)
  assert.equal(parents.get('app'), 'inner')
})

test('repository mode does not nest under a plain folder', () => {
  const workspaces = [
    gitWorkspace('plain', '/tmp/plain', ['session-plain']),
    gitWorkspace('nested', '/tmp/plain/sub'),
  ]
  const infos = new Map<string, GitInfo>([
    ['plain', { kind: 'none' }],
  ])
  assert.equal(computeParents(workspaces, infos).size, 0)
})

test('repository mode keeps a nested repository as its own root', () => {
  const workspaces = [
    gitWorkspace('outer', '/tmp/outer', ['session-outer']),
    gitWorkspace('inner', '/tmp/outer/inner', ['session-inner']),
  ]
  const infos = new Map<string, GitInfo>([
    ['outer', { kind: 'repository', repoPath: '/tmp/outer' }],
    ['inner', { kind: 'repository', repoPath: '/tmp/outer/inner' }],
  ])
  const parents = computeParents(workspaces, infos)
  assert.equal(parents.has('inner'), false)
})

test('repository mode leaves an external worktree without its checkout registered', () => {
  const workspaces = [
    gitWorkspace('worktree', '/tmp/worktree', ['session-worktree']),
  ]
  const infos = new Map<string, GitInfo>([
    ['worktree', { kind: 'worktree', repoPath: '/tmp/missing-repo' }],
  ])
  assert.equal(computeParents(workspaces, infos).size, 0)
})

test('repository mode leaves sibling workspaces ungrouped, like the legacy deleted paths', () => {
  const workspaces = [
    gitWorkspace('repo', '/tmp/repo', ['session-repo']),
    gitWorkspace('old-notes', '/tmp/repo-notes', ['session-notes']),
    gitWorkspace('old-qa', '/tmp/repo-qa', ['session-qa']),
  ]
  const infos = new Map<string, GitInfo>([
    ['repo', { kind: 'repository', repoPath: '/tmp/repo' }],
  ])
  const parents = computeParents(workspaces, infos)
  assert.equal(parents.size, 0)
})

const repoList = listOf([session(runningId, true)])

test('hide-empty + repository parents keeps a non-empty repo parent around an empty worktree', () => {
  const repoId = 'ws-repo'
  const worktreeId = 'ws-worktree'
  const repoWorkspaces = [
    workspace(repoId, [runningId]),
    workspace(worktreeId, []),
  ]
  const parents = new Map([[worktreeId, repoId]]) as never
  const groups = deriveGroups(
    repoList as never,
    repoWorkspaces as never,
    rowState() as never,
    new Map() as never,
    { expandedGroups: [], statusFilter: 'all', hideEmptyWorkspaces: true, workspaceParents: parents },
  )
  assert.deepEqual(groups.map(group => group.key), [repoId])
})

test('hide-empty + repository parents keeps an empty repo parent of a non-empty worktree', () => {
  const repoId = 'ws-repo'
  const worktreeId = 'ws-worktree'
  const repoWorkspaces = [
    workspace(repoId, []),
    workspace(worktreeId, [runningId]),
  ]
  const parents = new Map([[worktreeId, repoId]]) as never
  const groups = deriveGroups(
    repoList as never,
    repoWorkspaces as never,
    rowState() as never,
    new Map() as never,
    { expandedGroups: [], statusFilter: 'all', hideEmptyWorkspaces: true, workspaceParents: parents },
  )
  assert.deepEqual(groups.map(group => group.key), [repoId, worktreeId])
})

test('hide-empty off + repository parents renders an empty worktree under its repo', () => {
  const repoId = 'ws-repo'
  const worktreeId = 'ws-worktree'
  const repoWorkspaces = [
    workspace(repoId, [runningId]),
    workspace(worktreeId, []),
  ]
  const parents = new Map([[worktreeId, repoId]]) as never
  const groups = deriveGroups(
    repoList as never,
    repoWorkspaces as never,
    rowState() as never,
    new Map() as never,
    { expandedGroups: [], statusFilter: 'all', hideEmptyWorkspaces: false, workspaceParents: parents },
  )
  assert.deepEqual(groups.map(group => group.key), [repoId, worktreeId])
})
