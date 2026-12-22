import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as storageJson from '@deepseek-ai/dsh-storage-json'
import * as storageDomain from '@deepseek-ai/dsh-storage-domain'
import { WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'
import * as sidebarPlugin from '../index.js'

async function boot(home, config = {}) {
  const ctx = new Context()
  const events = []
  const registered = []
  ctx.provide('sessionPersistence', { list: async () => [] })
  ctx.provide('tools', {
    register(definition) {
      registered.push(definition)
      return () => {
        const index = registered.indexOf(definition)
        if (index >= 0) registered.splice(index, 1)
      }
    },
  })
  ctx.on('domain/changed', (change) => events.push(change))
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: join(home, 'storages') })
  await ctx.plugin(storageDomain, { backend: 'json' })
  await ctx.plugin(WorkspaceRegistry)
  await ctx.plugin(sidebarPlugin, config)
  const tool = registered.find((definition) => definition.name === 'workspace_manage')
  return {
    ctx,
    events,
    registered,
    tool,
    registry: ctx.workspaceRegistry,
    async dispose() {
      await ctx.fiber.dispose()
    },
  }
}

function viewOf(workspace) {
  return {
    workspaceId: String(workspace.id),
    path: workspace.path,
    title: workspace.title,
    sessionIds: [...workspace.sessionIds],
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
  }
}

function assertViews(actual, registry) {
  assert.deepEqual(actual, registry.list().map(viewOf))
  for (const view of actual) {
    assert.equal(typeof view.workspaceId, 'string')
    assert.equal(typeof view.path, 'string')
    assert.equal(typeof view.title, 'string')
    assert.ok(Array.isArray(view.sessionIds))
    assert.match(view.createdAt, /^\d{4}-\d{2}-\d{2}T/)
    assert.match(view.updatedAt, /^\d{4}-\d{2}-\d{2}T/)
  }
}

test('restricted host exposes workspace_manage by default for real registry storage', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-sidebar-manage-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const booted = await boot(home)
  t.after(() => booted.dispose())
  assert.equal(booted.registered.length, 1)
  assert.equal(booted.tool.name, 'workspace_manage')
  assert.equal(booted.tool.host, 'independent')
})

test('workspace_manage mutates the real WorkspaceRegistry, emits domain/changed, persists JSON and survives reload', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-sidebar-manage-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const rawAlpha = join(home, 'alpha')
  const rawBeta = join(home, 'beta')
  const rawGamma = join(home, 'gamma')
  await Promise.all([mkdir(rawAlpha), mkdir(rawBeta), mkdir(rawGamma)])
  const [alpha, beta, gamma] = await Promise.all([realpath(rawAlpha), realpath(rawBeta), realpath(rawGamma)])
  const first = await boot(home)
  const tool = first.tool
  assert.ok(tool)
  const storageFile = join(home, 'storages', 'workspace.json')

  try {
    const initial = await tool.execute({ action: 'list' })
    assert.equal(initial.action, 'list')
    assert.deepEqual(initial.workspaces, [])

    const createdAlpha = await tool.execute({ action: 'create', path: alpha, title: '  Alpha Project  ' })
    assert.equal(createdAlpha.action, 'create')
    assert.equal(createdAlpha.created, true)
    assert.equal(createdAlpha.workspace.title, 'Alpha Project')
    assert.equal(createdAlpha.workspace.path, alpha)
    assert.equal(createdAlpha.workspaceId, createdAlpha.workspace.workspaceId)
    assertKeys(createdAlpha.workspace, ['workspaceId', 'path', 'title', 'sessionIds', 'createdAt', 'updatedAt'])

    const createdBeta = await tool.execute({ action: 'create', path: beta })
    assert.equal(createdBeta.created, true)
    assert.equal(createdBeta.workspace.title, 'beta')

    const createdGamma = await tool.execute({ action: 'create', path: gamma, title: 'Gamma' })
    assert.equal(createdGamma.created, true)
    assert.deepEqual(first.registry.list().map((item) => item.path), [gamma, beta, alpha])

    const duplicate = await tool.execute({ action: 'create', path: alpha, title: 'Ignored Title' })
    assert.equal(duplicate.created, false)
    assert.equal(duplicate.workspace.workspaceId, createdAlpha.workspace.workspaceId)
    assert.equal(duplicate.workspace.title, 'Alpha Project')
    assert.equal(first.registry.list().length, 3)

    const diskBeforeMove = JSON.parse(await readFile(storageFile, 'utf8'))
    assert.equal(typeof diskBeforeMove, 'object')
    const rawDisk = await readFile(storageFile, 'utf8')
    assert.match(rawDisk, /Alpha Project/)
    assert.match(rawDisk, /Gamma/)
    assert.ok(first.events.length >= 6)
    assert.ok(first.events.every((event) => event.domain === 'workspace'))
    assert.deepEqual(
      first.events.filter((event) => event.table === 'workspaces' && event.operation === 'put').map((event) => event.key),
      [createdAlpha.workspaceId, createdBeta.workspaceId, createdGamma.workspaceId],
    )
    assert.ok(first.events.some((event) => event.table === '' && event.operation === 'put'))

    const alphaId = createdAlpha.workspace.workspaceId
    const betaId = createdBeta.workspace.workspaceId
    const gammaId = createdGamma.workspace.workspaceId

    const movedBefore = await tool.execute({ action: 'move', workspaceId: gammaId, beforeWorkspaceId: alphaId })
    assert.deepEqual(movedBefore.workspaces.map((item) => item.workspaceId), [betaId, gammaId, alphaId])
    assert.deepEqual(movedBefore.workspaceIds, [betaId, gammaId, alphaId])
    assert.equal(movedBefore.workspace.workspaceId, gammaId)
    assertViews(movedBefore.workspaces, first.registry)
    assert.equal(first.events.at(-1).domain, 'workspace')
    assert.equal(first.events.at(-1).table, '')
    assert.equal(first.events.at(-1).operation, 'put')

    const movedToEnd = await tool.execute({ action: 'move', workspaceId: betaId })
    assert.deepEqual(movedToEnd.workspaces.map((item) => item.workspaceId), [gammaId, alphaId, betaId])
    assert.equal(movedToEnd.workspaces.at(-1).workspaceId, betaId)

    const noopMove = await tool.execute({ action: 'move', workspaceId: betaId })
    assert.deepEqual(noopMove.workspaces.map((item) => item.workspaceId), [gammaId, alphaId, betaId])

    const renamed = await tool.execute({ action: 'rename', workspaceId: betaId, title: '  Beta Renamed  ' })
    assert.equal(renamed.workspace.title, 'Beta Renamed')
    assert.equal(renamed.workspaceId, betaId)
    assert.equal(renamed.workspace.title, 'Beta Renamed')
    assert.equal(first.registry.get(betaId).title, 'Beta Renamed')

    const renamedNoop = await tool.execute({ action: 'rename', workspaceId: betaId, title: 'Beta Renamed' })
    assert.equal(renamedNoop.workspace.title, 'Beta Renamed')

    await assert.rejects(tool.execute({ action: 'rename', workspaceId: betaId, title: 'Gamma' }), /already in use/)
    await assert.rejects(tool.execute({ action: 'rename', workspaceId: 'missing', title: 'Valid' }), /Workspace not found/)
    await assert.rejects(tool.execute({ action: 'create', path: 'relative/project' }), /not fully qualified/)
    await assert.rejects(tool.execute({ action: 'create', path: join(home, 'does-not-exist') }), /Cannot create workspace/)
    await assert.rejects(tool.execute({ action: 'rename', workspaceId: betaId, title: '   ' }), /non-blank/)
    await assert.rejects(tool.execute({ action: 'rename', workspaceId: null, title: 'Valid' }), /requires a non-empty workspaceId/)
    await assert.rejects(tool.execute({ action: 'move', workspaceId: 'missing' }), /Workspace not found/)
    await assert.rejects(tool.execute({ action: 'move', workspaceId: betaId, beforeWorkspaceId: 'missing' }), /Workspace not found/)
    await assert.rejects(tool.execute({ action: 'explode' }), /Unsupported workspace action/)
    assert.equal(first.registry.list().length, 3)

    const eventCountBeforeRemove = first.events.length
    const removed = await tool.execute({ action: 'remove', workspaceId: gammaId })
    assert.equal(removed.removed, true)
    assert.deepEqual(removed.workspaces.map((item) => item.workspaceId), [alphaId, betaId])
    assert.equal(first.registry.get(gammaId), undefined)
    assert.equal((await stat(gamma)).isDirectory(), true)
    await assert.rejects(tool.execute({ action: 'remove', workspaceId: gammaId }), /Workspace not found/)
    assert.equal(first.registry.list().length, 2)
    const removalEvents = first.events.slice(eventCountBeforeRemove)
    assert.ok(removalEvents.length >= 2)
    assert.ok(removalEvents.every((event) => event.domain === 'workspace'))
    assert.ok(removalEvents.some((event) => event.table === 'workspaces' && event.operation === 'deleted' && event.key === gammaId))
    assert.ok(removalEvents.some((event) => event.table === '' && event.operation === 'put'))

    const finalList = await tool.execute({ action: 'list' })
    assertViews(finalList.workspaces, first.registry)
    const finalEvents = first.events.length
    assert.equal(finalEvents > 0, true)
  } finally {
    await first.dispose()
  }

  const rawAfterClose = await readFile(storageFile, 'utf8')
  assert.match(rawAfterClose, /Beta Renamed/)
  assert.doesNotMatch(rawAfterClose, /Gamma/)

  const second = await boot(home)
  try {
    const restored = await second.tool.execute({ action: 'list' })
    assert.deepEqual(restored.workspaces.map((item) => item.path), [alpha, beta])
    assert.deepEqual(restored.workspaces.map((item) => item.title), ['Alpha Project', 'Beta Renamed'])
    assertViews(restored.workspaces, second.registry)
    const persisted = await second.tool.execute({ action: 'list' })
    assert.equal(persisted.workspaces.length, 2)
  } finally {
    await second.dispose()
  }
})

test('workspaceTool:false leaves the isolated host without the tool while registry stays usable', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-sidebar-manage-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const booted = await boot(home, { workspaceTool: false })
  t.after(() => booted.dispose())
  assert.deepEqual(booted.registered, [])
  assert.equal(booted.tool, undefined)
  assert.equal(booted.registry.list().length, 0)
})

function assertKeys(value, keys) {
  assert.deepEqual(Object.keys(value).sort(), [...keys].sort())
}
