import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { workspaceManageTool } from '../index.js'

const FIXED_CREATED = '2026-12-22T00:00:00.000Z'

function makeEntity(id, workspacePath, title, overrides = {}) {
  let stamp = 0
  const entity = {
    id,
    path: workspacePath,
    title,
    sessionIds: [],
    createdAt: FIXED_CREATED,
    updatedAt: FIXED_CREATED,
    setTitleCalls: [],
    async setTitle(next) {
      entity.setTitleCalls.push(next)
      entity.title = next
      stamp += 1
      entity.updatedAt = `2026-12-22T00:00:0${stamp}.000Z`
    },
    ...overrides,
  }
  return entity
}

function makeRegistry(initial = []) {
  const order = initial.map(entry => makeEntity(entry.id, entry.path, entry.title, entry.overrides))
  const calls = { create: [], delete: [], insertBefore: [], resolveByPath: [] }
  const registry = {
    order,
    calls,
    list() {
      return [...order]
    },
    get(id) {
      return order.find(entity => entity.id === id)
    },
    async resolveByPath(workspacePath) {
      calls.resolveByPath.push(workspacePath)
      if (!path.isAbsolute(workspacePath)) {
        throw new TypeError(`Workspace path is not fully qualified: '${workspacePath}'`)
      }
      const canonical = path.resolve(workspacePath)
      if (!registry.existingPaths?.has(canonical)) {
        const error = new Error(`ENOENT: no such file or directory, realpath '${workspacePath}'`)
        error.code = 'ENOENT'
        throw error
      }
      return order.find(entity => entity.path === canonical)
    },
    async create(workspacePath, title) {
      calls.create.push([workspacePath, title])
      if (registry.createError) throw registry.createError
      const canonical = path.resolve(workspacePath)
      const entity = makeEntity(`created-${calls.create.length}`, canonical, title ?? path.basename(canonical))
      order.unshift(entity)
      return entity
    },
    async delete(id) {
      calls.delete.push(id)
      const index = order.findIndex(entity => entity.id === id)
      if (index === -1) return false
      order.splice(index, 1)
      return true
    },
    async insertBefore(id, beforeId) {
      calls.insertBefore.push([id, beforeId])
      if (!order.some(entity => entity.id === id)) throw new Error(`Unknown workspace '${id}'`)
      if (beforeId !== undefined && !order.some(entity => entity.id === beforeId)) {
        throw new Error(`Unknown workspace '${beforeId}'`)
      }
      const ids = order.map(entity => entity.id)
      if (beforeId === id) return ids
      const moved = order.find(entity => entity.id === id)
      const without = order.filter(entity => entity.id !== id)
      const at = beforeId === undefined ? without.length : without.findIndex(entity => entity.id === beforeId)
      without.splice(at, 0, moved)
      order.splice(0, order.length, ...without)
      return without.map(entity => entity.id)
    },
  }
  return registry
}

function assertMatchesSchema(schema, value, at = 'value') {
  if (schema.enum !== undefined) {
    assert.ok(schema.enum.includes(value), `${at} should be one of ${schema.enum.join(', ')}`)
  }
  if (schema.type === 'object') {
    assert.equal(typeof value, 'object', `${at} should be an object`)
    assert.notEqual(value, null, `${at} should not be null`)
    assert.equal(Array.isArray(value), false, `${at} should not be an array`)
    for (const key of schema.required ?? []) {
      assert.ok(key in value, `${at} is missing required key ${key}`)
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        assert.ok(key in (schema.properties ?? {}), `${at} has unexpected key ${key}`)
      }
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (key in value) assertMatchesSchema(child, value[key], `${at}.${key}`)
    }
  } else if (schema.type === 'array') {
    assert.ok(Array.isArray(value), `${at} should be an array`)
    value.forEach((item, index) => assertMatchesSchema(schema.items, item, `${at}[${index}]`))
  } else if (schema.type !== undefined) {
    assert.equal(typeof value, schema.type, `${at} should be ${schema.type}`)
  }
}

async function run(registry, args) {
  const tool = workspaceManageTool(registry)
  return await tool.execute(args)
}

test('workspace_manage definition declares host, input schema, description and renderer', () => {
  const tool = workspaceManageTool(makeRegistry())
  assert.equal(tool.name, 'workspace_manage')
  assert.equal(tool.host, 'independent')
  assert.match(tool.description, /sidebar and workspace APIs update immediately/)
  assert.match(tool.description, /Never edit the workspace storage file directly/)
  assert.match(tool.description, /unregisters only and preserves directories and Session files/)
  assert.match(tool.description, /does not create or import Sessions/)
  assert.deepEqual(tool.parameters.required, ['action'])
  assert.equal(tool.parameters.additionalProperties, false)
  assert.deepEqual(tool.parameters.properties.action.enum, ['list', 'create', 'rename', 'remove', 'move'])
  assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ['action', 'beforeWorkspaceId', 'path', 'title', 'workspaceId'])
  assert.equal(tool.output.schema.required.includes('action'), true)
  assert.equal(tool.output.schema.required.includes('workspaces'), true)
  assert.equal(tool.output.schema.properties.workspaces.items.properties.createdAt.type, 'string')
  assert.equal(tool.output.schema.properties.workspaces.items.properties.updatedAt.type, 'string')
  assert.equal(tool.output.schema.properties.workspace.properties.createdAt.type, 'string')
  assert.equal(tool.output.schema.properties.workspace.properties.updatedAt.type, 'string')
  const value = { action: 'list', workspaces: [] }
  assert.deepEqual(tool.output.render({ action: 'list' }, value), [{ type: 'text', text: JSON.stringify(value, null, 2) }])
})

test('list returns workspaces in registry display order with fresh plain snapshots', async () => {
  const registry = makeRegistry([
    { id: 'b', path: '/projects/beta', title: 'Beta' },
    { id: 'a', path: '/projects/alpha', title: 'Alpha' },
  ])
  const result = await run(registry, { action: 'list' })
  assert.deepEqual(result, {
    action: 'list',
    workspaces: [
      { workspaceId: 'b', path: '/projects/beta', title: 'Beta', sessionIds: [], createdAt: FIXED_CREATED, updatedAt: FIXED_CREATED },
      { workspaceId: 'a', path: '/projects/alpha', title: 'Alpha', sessionIds: [], createdAt: FIXED_CREATED, updatedAt: FIXED_CREATED },
    ],
  })
  assert.notEqual(result.workspaces[0], registry.order[0])
  assertMatchesSchema(workspaceManageTool(registry).output.schema, result)
})

test('create registers a new absolute path with a trimmed title', async () => {
  const registry = makeRegistry([{ id: 'old', path: '/projects/old', title: 'Old' }])
  registry.existingPaths = new Set(['/projects/new'])
  const result = await run(registry, { action: 'create', path: '/projects/new', title: '  New Project  ' })
  assert.deepEqual(registry.calls.create, [['/projects/new', 'New Project']])
  assert.equal(result.action, 'create')
  assert.equal(result.created, true)
  assert.equal(result.workspaceId, 'created-1')
  assert.equal(result.workspace.title, 'New Project')
  assert.deepEqual(result.workspaces.map(item => item.title), ['New Project', 'Old'])
  assertMatchesSchema(workspaceManageTool(registry).output.schema, result)
})

test('create without a title leaves the registry to derive the default title', async () => {
  const registry = makeRegistry()
  registry.existingPaths = new Set(['/projects/default-name'])
  const result = await run(registry, { action: 'create', path: '/projects/default-name' })
  assert.deepEqual(registry.calls.create, [['/projects/default-name', undefined]])
  assert.equal(result.created, true)
  assert.equal(result.workspace.title, 'default-name')
  assertMatchesSchema(workspaceManageTool(registry).output.schema, result)
})

test('create returns an existing path unchanged and does not create or retitle it', async () => {
  const registry = makeRegistry([
    { id: 'existing', path: '/projects/existing', title: 'Original' },
    { id: 'other', path: '/projects/other', title: 'Taken' },
  ])
  registry.existingPaths = new Set(['/projects/existing'])
  const result = await run(registry, { action: 'create', path: '/projects/existing', title: 'Taken' })
  assert.deepEqual(registry.calls.create, [])
  assert.equal(result.created, false)
  assert.equal(result.workspaceId, 'existing')
  assert.equal(result.workspace.title, 'Original')
  assert.deepEqual(registry.order.map(entity => entity.title), ['Original', 'Taken'])
  assert.equal(registry.order[0].setTitleCalls.length, 0)
  assertMatchesSchema(workspaceManageTool(registry).output.schema, result)
})

test('create rejects missing, blank or non-string paths before touching the registry', async () => {
  const registry = makeRegistry()
  for (const args of [
    { action: 'create' },
    { action: 'create', path: '' },
    { action: 'create', path: '   ' },
    { action: 'create', path: 42 },
  ]) {
    await assert.rejects(run(registry, args), /Workspace create requires a non-empty absolute directory path/)
  }
  assert.deepEqual(registry.calls.resolveByPath, [])
  assert.deepEqual(registry.calls.create, [])
})

test('create rejects a blank explicit title even when the path already exists', async () => {
  const registry = makeRegistry([{ id: 'existing', path: '/projects/existing', title: 'Original' }])
  registry.existingPaths = new Set(['/projects/existing'])
  await assert.rejects(run(registry, { action: 'create', path: '/projects/existing', title: '   ' }), /Workspace create requires a non-blank title/)
  assert.deepEqual(registry.calls.create, [])
})

test('create wraps relative and nonexistent path failures from resolveByPath', async () => {
  const registry = makeRegistry()
  await assert.rejects(
    run(registry, { action: 'create', path: 'relative/project' }),
    { message: "Cannot create workspace at 'relative/project': Workspace path is not fully qualified: 'relative/project'" },
  )
  await assert.rejects(
    run(registry, { action: 'create', path: '/projects/missing' }),
    { message: "Cannot create workspace at '/projects/missing': ENOENT: no such file or directory, realpath '/projects/missing'" },
  )
  assert.deepEqual(registry.calls.create, [])
})

test('create wraps a registry create rejection for a path that resolved earlier', async () => {
  const registry = makeRegistry()
  registry.existingPaths = new Set(['/projects/vanished'])
  registry.createError = new Error("ENOENT: no such file or directory, realpath '/projects/vanished'")
  await assert.rejects(
    run(registry, { action: 'create', path: '/projects/vanished' }),
    { message: "Cannot create workspace at '/projects/vanished': ENOENT: no such file or directory, realpath '/projects/vanished'" },
  )
  assert.deepEqual(registry.order, [])
})

test('create rejects a duplicate explicit title for a new path', async () => {
  const registry = makeRegistry([{ id: 'taken', path: '/projects/taken', title: 'Taken' }])
  registry.existingPaths = new Set(['/projects/fresh'])
  await assert.rejects(run(registry, { action: 'create', path: '/projects/fresh', title: '  Taken  ' }), /Workspace name 'Taken' is already in use/)
  assert.deepEqual(registry.calls.create, [])
})

test('rename changes the title through setTitle and returns the updated snapshot', async () => {
  const registry = makeRegistry([
    { id: 'a', path: '/projects/a', title: 'Old' },
    { id: 'b', path: '/projects/b', title: 'Beta' },
  ])
  const result = await run(registry, { action: 'rename', workspaceId: 'a', title: '  Renamed  ' })
  assert.deepEqual(registry.order[0].setTitleCalls, ['Renamed'])
  assert.equal(result.action, 'rename')
  assert.equal(result.workspaceId, 'a')
  assert.equal(result.workspace.title, 'Renamed')
  assert.equal(result.workspace.updatedAt, '2026-12-22T00:00:01.000Z')
  assert.deepEqual(result.workspaces.map(item => item.title), ['Renamed', 'Beta'])
  assertMatchesSchema(workspaceManageTool(registry).output.schema, result)
})

test('rename to the current title is a no-op and does not call setTitle', async () => {
  const registry = makeRegistry([{ id: 'a', path: '/projects/a', title: 'Same' }])
  const result = await run(registry, { action: 'rename', workspaceId: 'a', title: '  Same  ' })
  assert.equal(registry.order[0].setTitleCalls.length, 0)
  assert.equal(result.workspace.title, 'Same')
  assert.equal(result.workspace.updatedAt, FIXED_CREATED)
  assertMatchesSchema(workspaceManageTool(registry).output.schema, result)
})

test('rename rejects missing ids, unknown ids and blank titles', async () => {
  const registry = makeRegistry([{ id: 'a', path: '/projects/a', title: 'Alpha' }])
  for (const args of [
    { action: 'rename', title: 'Next' },
    { action: 'rename', workspaceId: '  ', title: 'Next' },
  ]) {
    await assert.rejects(run(registry, args), /Workspace rename requires a non-empty workspaceId/)
  }
  for (const args of [
    { action: 'rename', workspaceId: 'a' },
    { action: 'rename', workspaceId: 'a', title: '   ' },
    { action: 'rename', workspaceId: 'a', title: 7 },
  ]) {
    await assert.rejects(run(registry, args), /Workspace rename requires a non-blank title/)
  }
  await assert.rejects(run(registry, { action: 'rename', workspaceId: 'ghost', title: 'Next' }), /Workspace not found: 'ghost'/)
  assert.equal(registry.order[0].setTitleCalls.length, 0)
})

test('rename rejects a title another workspace already uses but allows keeping its own', async () => {
  const registry = makeRegistry([
    { id: 'a', path: '/projects/a', title: 'Alpha' },
    { id: 'b', path: '/projects/b', title: 'Beta' },
  ])
  await assert.rejects(run(registry, { action: 'rename', workspaceId: 'a', title: '  Beta ' }), /Workspace name 'Beta' is already in use/)
  assert.equal(registry.order[0].setTitleCalls.length, 0)
  const result = await run(registry, { action: 'rename', workspaceId: 'a', title: 'Alpha' })
  assert.equal(result.workspace.title, 'Alpha')
  assert.equal(registry.order[0].setTitleCalls.length, 0)
})

test('remove unregisters a workspace, preserves its directory and files, and updates the snapshot', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-sidebar-view-remove-'))
  try {
    const projectDir = path.join(root, 'project')
    await writeFile(path.join(root, 'keep.txt'), 'kept')
    const registry = makeRegistry([
      { id: 'a', path: projectDir, title: 'Alpha' },
      { id: 'b', path: path.join(root, 'beta'), title: 'Beta' },
    ])
    const result = await run(registry, { action: 'remove', workspaceId: 'a' })
    assert.deepEqual(registry.calls.delete, ['a'])
    assert.equal(result.action, 'remove')
    assert.equal(result.removed, true)
    assert.equal(result.workspaceId, 'a')
    assert.deepEqual(result.workspaces.map(item => item.workspaceId), ['b'])
    assert.equal(await readFile(path.join(root, 'keep.txt'), 'utf8'), 'kept')
    assert.equal(registry.order.some(entity => entity.id === 'a'), false)
    assertMatchesSchema(workspaceManageTool(registry).output.schema, result)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('remove rejects missing ids and unknown registrations', async () => {
  const registry = makeRegistry([{ id: 'a', path: '/projects/a', title: 'Alpha' }])
  for (const args of [
    { action: 'remove' },
    { action: 'remove', workspaceId: '' },
  ]) {
    await assert.rejects(run(registry, args), /Workspace remove requires a non-empty workspaceId/)
  }
  await assert.rejects(run(registry, { action: 'remove', workspaceId: 'ghost' }), /Workspace not found: 'ghost'/)
  assert.deepEqual(registry.calls.delete, ['ghost'])
  assert.equal(registry.order.length, 1)
})

test('move inserts before an anchor and reports the committed order', async () => {
  const registry = makeRegistry([
    { id: 'a', path: '/projects/a', title: 'Alpha' },
    { id: 'b', path: '/projects/b', title: 'Beta' },
    { id: 'c', path: '/projects/c', title: 'Gamma' },
  ])
  const result = await run(registry, { action: 'move', workspaceId: 'c', beforeWorkspaceId: 'a' })
  assert.deepEqual(registry.calls.insertBefore, [['c', 'a']])
  assert.equal(result.action, 'move')
  assert.equal(result.workspace.workspaceId, 'c')
  assert.deepEqual(result.workspaceIds, ['c', 'a', 'b'])
  assert.deepEqual(result.workspaces.map(item => item.workspaceId), ['c', 'a', 'b'])
  assertMatchesSchema(workspaceManageTool(registry).output.schema, result)
})

test('move without an anchor appends to the end', async () => {
  const registry = makeRegistry([
    { id: 'a', path: '/projects/a', title: 'Alpha' },
    { id: 'b', path: '/projects/b', title: 'Beta' },
    { id: 'c', path: '/projects/c', title: 'Gamma' },
  ])
  const result = await run(registry, { action: 'move', workspaceId: 'a' })
  assert.deepEqual(registry.calls.insertBefore, [['a', undefined]])
  assert.deepEqual(result.workspaceIds, ['b', 'c', 'a'])
  assert.deepEqual(result.workspaces.map(item => item.workspaceId), ['b', 'c', 'a'])
  assertMatchesSchema(workspaceManageTool(registry).output.schema, result)
})

test('move before itself is a no-op that keeps the order', async () => {
  const registry = makeRegistry([
    { id: 'a', path: '/projects/a', title: 'Alpha' },
    { id: 'b', path: '/projects/b', title: 'Beta' },
  ])
  const result = await run(registry, { action: 'move', workspaceId: 'b', beforeWorkspaceId: 'b' })
  assert.deepEqual(result.workspaceIds, ['a', 'b'])
  assert.deepEqual(result.workspaces.map(item => item.workspaceId), ['a', 'b'])
})

test('move rejects missing ids, unknown workspaces and unknown anchors', async () => {
  const registry = makeRegistry([{ id: 'a', path: '/projects/a', title: 'Alpha' }])
  await assert.rejects(run(registry, { action: 'move' }), /Workspace move requires a non-empty workspaceId/)
  await assert.rejects(run(registry, { action: 'move', workspaceId: 'ghost' }), /Workspace not found: 'ghost'/)
  await assert.rejects(
    run(registry, { action: 'move', workspaceId: 'a', beforeWorkspaceId: 'missing' }),
    /Workspace not found: 'missing'/,
  )
  assert.deepEqual(registry.calls.insertBefore, [])
})

test('unsupported or missing actions reject with the list of supported actions', async () => {
  const registry = makeRegistry()
  for (const args of [{}, { action: 'delete' }, { action: '' }, undefined]) {
    await assert.rejects(run(registry, args), /Unsupported workspace action '.*':? Expected one of|Unsupported workspace action/)
  }
  await assert.rejects(run(registry, { action: 'delete' }), /Expected one of: list, create, rename, remove, move/)
})
