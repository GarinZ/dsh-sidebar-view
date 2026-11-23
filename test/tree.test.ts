import assert from 'node:assert/strict'
import test from 'node:test'
import { deriveFlat, deriveGroups, deriveTagGroups, deriveTimeGroups } from '../src/browser/tree.ts'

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
