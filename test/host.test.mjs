import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { apply, pruneMissingWorkspaces } from '../index.js'

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-sidebar-view-'))
  const present = path.join(root, 'present')
  const removed = path.join(root, 'removed')
  await mkdir(present)
  await mkdir(removed)
  await rm(removed, { recursive: true })
  return {
    root,
    present,
    removed,
    unmounted: path.join(root, 'unmounted-volume', 'project'),
    async cleanup() { await rm(root, { recursive: true, force: true }) },
  }
}

function registryOf(entries) {
  const alive = new Map(entries.map(entry => [entry.id, entry]))
  const registry = {
    deleted: [],
    list: () => [...alive.values()],
    delete: async (id) => {
      if (!alive.delete(id)) return false
      registry.deleted.push(id)
      return true
    },
  }
  return registry
}

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the reconcile loop')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('removes a registration whose directory is gone and whose parent remains', async () => {
  const f = await fixture()
  try {
    const registry = registryOf([
      { id: 'keep', title: 'keep', path: f.present },
      { id: 'gone', title: 'gone', path: f.removed },
      { id: 'volume', title: 'volume', path: f.unmounted },
    ])
    const removed = await pruneMissingWorkspaces(registry, { minMisses: 1 })
    assert.deepEqual(registry.deleted, ['gone'])
    assert.deepEqual(removed.map(item => item.id), ['gone'])
  } finally {
    await f.cleanup()
  }
})

test('waits for consecutive misses before removing anything', async () => {
  const f = await fixture()
  try {
    const registry = registryOf([{ id: 'gone', title: 'gone', path: f.removed }])
    const misses = new Map()
    assert.deepEqual(await pruneMissingWorkspaces(registry, { misses }), [])
    assert.deepEqual(registry.deleted, [])
    assert.equal(misses.get('gone'), 1)
    assert.deepEqual((await pruneMissingWorkspaces(registry, { misses })).map(item => item.id), ['gone'])
  } finally {
    await f.cleanup()
  }
})

test('leaves a path whose parent is missing (unmounted volume) alone across scans', async () => {
  const f = await fixture()
  try {
    const registry = registryOf([{ id: 'volume', title: 'volume', path: f.unmounted }])
    const misses = new Map()
    for (let scan = 0; scan < 3; scan += 1) {
      assert.deepEqual(await pruneMissingWorkspaces(registry, { misses, minMisses: 1 }), [])
    }
    assert.deepEqual(registry.deleted, [])
    assert.equal(misses.has('volume'), false)
  } finally {
    await f.cleanup()
  }
})

test('forgets a miss when the directory comes back', async () => {
  const f = await fixture()
  try {
    await mkdir(f.removed)
    const registry = registryOf([{ id: 'back', title: 'back', path: f.removed }])
    const misses = new Map([['back', 1]])
    assert.deepEqual(await pruneMissingWorkspaces(registry, { misses }), [])
    assert.equal(misses.has('back'), false)
  } finally {
    await f.cleanup()
  }
})

test('apply registers the workspace tool by default but only enables pruning when opted in', () => {
  const entries = [{ id: 'gone', title: 'gone', path: '/nonexistent/project' }]
  const registered = []
  const ctx = {
    workspaceRegistry: registryOf(entries),
    tools: { register(tool) { registered.push(tool); return () => {} } },
    effect() { throw new Error('prune loop should not run without opt-in') },
  }
  assert.equal(apply(ctx, {}), undefined)
  assert.deepEqual(registered.map(tool => tool.name), ['workspace_manage'])
})

test('apply can disable the workspace tool while keeping the prune loop opt-in', async () => {
  const f = await fixture()
  try {
    const registry = registryOf([{ id: 'gone', title: 'gone', path: f.removed }])
    const registered = []
    let disposer
    const ctx = {
      workspaceRegistry: registry,
      tools: { register(tool) { registered.push(tool); return () => {} } },
      effect(callback) { disposer = callback(); return () => {} },
    }
    apply(ctx, { workspaceTool: false, pruneMissingWorkspaces: true, pruneMinMisses: 1, pruneIntervalMs: 60_000 })
    assert.deepEqual(registered, [])
    await waitFor(() => registry.deleted.length > 0)
    disposer()
  } finally {
    await f.cleanup()
  }
})

test('apply can report each scan to a status file', async () => {
  const f = await fixture()
  try {
    const registry = registryOf([{ id: 'gone', title: 'gone', path: f.removed }])
    let disposer
    const ctx = {
      workspaceRegistry: registry,
      tools: { register() { return () => {} } },
      effect(callback) {
        disposer = callback()
        return () => {}
      },
    }
    const statusFile = path.join(f.root, 'prune-status.jsonl')
    apply(ctx, { pruneMissingWorkspaces: true, pruneMinMisses: 1, pruneIntervalMs: 60_000, pruneStatusFile: statusFile })
    await waitFor(() => registry.deleted.length > 0)
    const lines = (await readFile(statusFile, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    assert.equal(lines.length, 1)
    assert.equal(lines[0].scan, 1)
    assert.equal(lines[0].workspaces, 0)
    assert.deepEqual(lines[0].removed.map(item => item.id), ['gone'])
    disposer()
  } finally {
    await f.cleanup()
  }
})

test('apply installs the reconcile loop when opted in', async () => {
  const f = await fixture()
  try {
    const registry = registryOf([{ id: 'gone', title: 'gone', path: f.removed }])
    let disposer
    const ctx = {
      workspaceRegistry: registry,
      tools: { register() { return () => {} } },
      effect(callback) {
        disposer = callback()
        return () => {}
      },
    }
    apply(ctx, { pruneMissingWorkspaces: true, pruneMinMisses: 1, pruneIntervalMs: 60_000 })
    assert.equal(typeof disposer, 'function')
    await waitFor(() => registry.deleted.length > 0)
    assert.deepEqual(registry.deleted, ['gone'])
    disposer()
  } finally {
    await f.cleanup()
  }
})