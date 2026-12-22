<p align="center">
  <img src="https://raw.githubusercontent.com/GarinZ/dsh-sidebar-view/main/icon.svg" width="64" height="64" alt="Sidebar View icon">
</p>

# dsh-sidebar-view

[简体中文](README.md) | English

[![npm](https://img.shields.io/npm/v/dsh-sidebar-view)](https://www.npmjs.com/package/dsh-sidebar-view)
[![license](https://img.shields.io/npm/l/dsh-sidebar-view)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.4-4f46e5)](https://github.com/deepseek-ai)

**What the DeepSeek Harness session list does not have: grouping by repository, by time and by tag, plus filtering by status.**

When five or six sessions are open and you come back the next day, the shipped sidebar only stacks them by workspace, so you scroll until you recognize "the one that touched CI yesterday". This plugin folds a repository's main checkout and its git worktrees into two levels, regroups sessions by time or tag, and adds a row of status tabs with live counts — so you can see what is running and what finished while you were away.

It mostly changes how the sidebar is presented — a UI add-on rather than a fork. Session data and search stay native, and the sidebar itself never writes the workspace store. Workspace writes come only from the default-on `workspace_manage` Agent tool (which acts only when an Agent explicitly calls it, through the host's official registry, and never creates or imports sessions or deletes directories) and from the opt-in reconciliation switch described below (which only deletes registrations whose directory no longer exists — never files, never sessions). Any UI failure falls back to the shipped UI.

![Three views: the view-options menu, grouping by time, and the one-list view](https://raw.githubusercontent.com/GarinZ/dsh-sidebar-view/main/docs/screenshots/overview.png)

*① The new “By time” entry in View options　② Pinned → Today → Yesterday → This week, each header with a count and collapse　③ One list across projects, optionally labelled with the workspace name*

## Features

- **Group by repository (default)**: a new entry in View options that collects git worktrees. The plugin reads each workspace's `.git`: the main checkout becomes the parent row, and worktrees of the same repository hang one level below it. A child row shows the directory name; hover it to see `worktree · <branch>`. Repositories are only folded when the main checkout is also registered in DSH and at least two workspaces share the repository; a lone workspace, a non-git directory, or an unreadable `.git` stays flat. Switching to another grouping is remembered, so the plugin will not snap back.
- **Group by time**: a further entry in View options. Buckets are `Pinned → Today → Yesterday → This week (from Monday) → Earlier`; empty buckets disappear, and each header shows its count and collapses on click.
- **Flat across projects**: the time view ignores workspace boundaries, so sessions from every project share one timeline. Each row can end with its workspace name (`atlas-web`, `infra`, …) so you know where it came from without opening it.
- **Group by tag**: a grouping mode that folds every session wearing the same tag together. Each tag header carries its colour dot and count, untagged sessions collect in a final "Untagged" group, and empty groups disappear.
- **Status tabs**: `All / Running / Awaiting / Unread` with live counts, sitting right under the section title. They apply to all six grouping modes (by workspace, workspace tree, by repository, one list, by time, by tag); groups and buckets that end up empty disappear.
- **Hide empty workspaces**: a new View options toggle that removes workspace headers with no visible sessions. In workspace-tree and by-repository groupings, an empty workspace that is only the structural parent of a workspace with sessions stays, so its children are not promoted to roots; the workspace holding the blank session you are currently editing also stays. Turn the toggle off in View options to restore them. The toggle only affects the sidebar view: workspaces remain in the host registry and the workspace picker, and "empty" follows the active archived filter.
- **Type scale and workspace names**: three sizes in View options (`Small 12 px / Default 14 px / Large 16 px`, the default matching the shipped title size). A size is a density, not just a glyph: rows follow at `24 / 28 / 32 px` and the gaps at `1 / 2 / 3 px`, and workspace rows, session rows, bucket headers, counts and timestamps all move together — the small size fits about three more rows per screen than the default. A "Show workspace names" toggle labels rows in the one-list and by-time views; the by-workspace views skip it because their headers already are the workspace. In both tree views (workspace tree and by repository) session rows sit one indent deeper than their workspace header, so the session's owner is visible at a glance.
- **Workspace icons**: right-click a workspace and pick "Workspace icon" — 166 emoji grouped by work / tech / nature / life, or switch to the icon face for 207 searchable line icons (`rock`, `folder`, `code`, …). Leave it unset and the folder icon stays; "Reset" restores it.
- **Tags**: right-click a session and pick "Tag" to choose one of nine hues (red / orange / amber / green / teal / blue / violet / pink / gray) and give it a name; the row then leads with a short tab in that colour, drawn in the row's leading gutter (3×14 px, with the tag name in the hover card). Existing tags in the panel can be reused with one click. Every tag row carries a pencil and an ×: the pencil loads that tag into the editor (rename or recolour, then save, and every session wearing it follows); the × counts its references first and asks for confirmation ("Sessions using “X”: N. They will become untagged." — or "No session is using “X”." when the count is zero), and confirming removes the tag itself while its sessions fall back to untagged. "No tag" only clears the current session's binding and stays separate from deletion. The tab lives in the row's leading gutter and never takes the 16 px status slot — the unread dot, awaiting and error states, and the running spinner stay exactly as shipped, so the two cannot overlap.
- **Drag inside a bucket**: reorder rows in the time view, but only within the same bucket — dropping across buckets does nothing, because the bucket itself is decided by the last update time. The result is written back to the global manual order, so the one-list view reorders too.
- **Agent workspace management (on by default)**: the host half registers the `workspace_manage` tool so a running Agent can `list / create / rename / remove / move` workspace registrations. Every mutation goes through the official `ctx.workspaceRegistry`, is persisted, and is broadcast over the official data flow, so an open sidebar shows new, renamed, removed and reordered rows with no reload and no restart. `create` only registers an existing absolute directory (an existing path is returned unchanged with `created: false` and keeps its title), `rename` requires a non-blank unique title, `remove` only unregisters and keeps directories and Sessions, and `move` inserts before `beforeWorkspaceId` or appends when omitted. It manages registrations only — it never creates or imports Sessions. Set `workspaceTool: false` to turn it off.
- **Everything native still works**: search (local + host), context menus, rename, fork, pin, archive, manual sort, "show N more", add workspace, workspace menus, shortcuts, the collapsed 56 px rail — all delegated to the shipped implementation. The plugin only adds.

## What it solves

The shipped View options already covers by workspace, workspace tree, one list (flat), and hide-archived. What is missing is the time and status dimensions:

| Want | Shipped 0.2.2-rc.3 | This plugin |
| --- | --- | --- |
| Flat across projects | One list | Kept, plus an optional workspace name per row |
| Today / yesterday / this week | None | Group by time |
| All / running / awaiting / unread | None (archive filter only) | Status tabs with counts |
| Group by workspace | Yes | Kept |
| Git worktree aggregation | None; worktrees are siblings of the main checkout | By repository: main checkout and worktrees as two levels |
| Pinned first | Yes | Kept, and its own bucket in the time view |

## Install

```bash
# From npm
dsh plugin --profile web add dsh-sidebar-view

# From GitHub (the repo ships the built client.js, no local build needed)
dsh plugin --profile web add git+https://github.com/GarinZ/dsh-sidebar-view.git

# Local development
dsh plugin --profile web add link:/path/to/dsh-sidebar-view
```

Restart the app to take effect. Uninstall:

```bash
dsh plugin --profile web remove dsh-sidebar-view
```

The plugin never patches shipped files. The sidebar itself writes no user data; workspace registrations change only when an Agent calls the default-on `workspace_manage` tool through the official registry, plus the opt-in "remove directories that no longer exist" switch below. Remove the plugin and the sidebar is exactly the shipped one again; already-registered workspaces stay in the host.

> The desktop app runs the `desktop` profile (managed by Electron, so `--dump-config` is unavailable).
> To install there, replace `web` with `desktop` above, then quit and reopen the app.

## Compatibility

| Environment | Status |
| --- | --- |
| DeepSeek Harness `0.3.0-rc.1` · macOS · isolated `web` profile | Verified 2026-12-12: clean cold boot; 0.3.0 context-menu wiring works |
| DeepSeek Harness `0.3.0-rc.4` · macOS · isolated `web` profile | Verified 2026-12-22: `workspace_manage` is registered by default and called by a real Agent; live sidebar updates, restart persistence and `workspaceTool: false` all pass |

The manifest declares `engines.dsh: >=0.3.0-0 <0.4.0`; the host checks it on install, update, and boot. To try a newer host early, opt in explicitly with `dsh plugin --profile <p> allow-version`.

## Usage

Open **View options** (the slider icon at the top right of the sidebar):

- pick **By repository** under Grouping (it is the default); collapsing the main checkout row hides the whole worktree subtree, and hovering a worktree row shows its branch;
- click **All / Running / Awaiting / Unread** under the title to filter;
- pick **By time** to use buckets: click a bucket header to collapse it, and drag rows to reorder inside a bucket.

Status meanings:

- **Running**: the session is working (including a running subagent);
- **Awaiting**: a tool call is waiting for your confirmation;
- **Unread**: the turn finished in the background and you have not opened it yet — this is the shipped `completionUnread` flag, and it resets on reload.

The incremental state lives in `localStorage["dsh.workspace.view.sidebar-view.v1"]`; the shipped
`dsh.workspace.view.v5` key stays owned by the shipped store. Delete both to reset.

## Agent workspace management (on by default)

The host half registers the `workspace_manage` Agent tool (`host: independent`) so a running Agent can maintain sidebar workspaces without restarting DSH or reopening the GUI. It only uses the host's official workspace registry (`ctx.workspaceRegistry`): it never edits storage files directly, watches files, or creates/imports Sessions.

| action | Behaviour |
| --- | --- |
| `list` | Returns all workspaces in display order (`workspaceId / path / title / sessionIds / createdAt / updatedAt`) |
| `create` | Registers an **existing** absolute directory, optionally with `title`; an already-registered path is returned unchanged (`created: false`) without changing its title; an explicit title must be unique |
| `rename` | Renames via `workspaceId` and a non-blank (trimmed) `title`; duplicate titles are rejected; a no-op when the title is unchanged |
| `remove` | Unregisters via `workspaceId` only — **directories and Session files are kept**; an unknown id errors |
| `move` | Reorders via `workspaceId`; inserts before `beforeWorkspaceId` when given, or moves to the end when omitted |

Each successful call returns `action` and the latest `workspaces` list. Every mutation is persisted by the official registry (`<DSH_HOME>/storages/workspace.json`) and broadcast over the official domain events, so an open sidebar adds, renames, removes and reorders rows live without a reload or restart; order and titles survive a DSH restart.

The tool is on by default; disable it in the profile's `cordis.patch.yml`:

```yaml
- id: dsh-sidebar-view
  config:
    workspaceTool: false
```

Observed in an isolated DSH_HOME (DSH `0.3.0-rc.4` · macOS · `web` profile, 2026-12-22): a real Agent ran `list → create ×3 → rename → move → list`; the open sidebar showed `Beta Renamed / Gamma / Alpha / 默认工作区` live with no page reload (a page marker survived), and the on-disk registry matched that order. `remove` then dropped the `Beta Renamed` row immediately while all three directories remained; `create` on an existing path with a new title returned the original workspace unchanged, and a blank `rename` was rejected with the error message. After restarting the host the titles and order were preserved; with `workspaceTool: false` the Agent could no longer call the tool.

## Optional: clean up directories that no longer exist

DSH reads the workspace registry once at startup and never watches directories. After a git worktree
is deleted or a scratch clone is recycled, its row stays in the sidebar until the next restart. The
plugin ships an **off-by-default** reconcile switch: when enabled, the host scans registered directories
every 5 seconds and removes a registration only after two consecutive scans agree that the directory is
gone while its parent directory still exists.

It removes the **registration only** — never a directory, a session, or any file. An unmounted external
volume normally takes its parent directory with it, so that case is not treated as a removal. The removal
goes through the host's own workspace registry, so a running client receives a remove frame and the
sidebar updates live, with no reload and no restart.

Observed in an isolated DSH_HOME (DSH `0.2.3-alpha.2` · macOS · `web` profile): about 3 seconds after
two registered directories were deleted, both rows left the open sidebar with no page reload and no
host restart, and the registry held 1 workspace (2026-12-08).

```yaml
# append to the profile's cordis.patch.yml
- id: dsh-sidebar-view
  config:
    pruneMissingWorkspaces: true
    # optional: pruneIntervalMs (default 5000), pruneMinMisses (default 2)
```

## How it works: seated on the shipped component, not replacing it

The whole "sessions / workspaces" area is one component registered on the single
`sidebar.workspaces` slot. This plugin does **not** disable
`@deepseek-ai/dsh-client-ui-workspace` and does not register any service:

1. after the shipped plugin registers, wrap that entry's `component` in an error boundary;
2. the wrapper reads the shipped store snapshot, overlays incremental fields (status filter,
   collapse state, time / repository mode, icons and tags), and passes the shipped props
   (including `renderSlot`) to the ported browser component;
3. if the wrapper throws, the boundary renders the shipped component; if the bundle never loads,
   the shipped component was never touched.

Row decorations and row actions injected by other plugins keep working, and the worst case is
"the new features are missing", not "the client cannot boot".

## Limitations

- Relies on an undocumented internal contract of `0.2.2-rc.3` (`StoredEntry.component` is replaceable). If upstream changes it, the plugin goes inert instead of crashing.
- Drag only reorders inside a bucket: a bucket is decided by update time, so there is no valid cross-bucket target.
- By-repository grouping reads each workspace's `.git`: a worktree whose main checkout is not registered in DSH stays flat, and a workspace with no sessions has no session identity for the file-read API, so it stays flat too.
- A worktree row shows only its directory name; the branch lives in the hover card so it does not consume row width.
- The workspace chip takes about 72 px, so long titles truncate earlier than in the shipped UI.
- In a pure `web` profile the "add workspace" popover needs `dsh-client-ui-directory-picker-browse`; it works in the desktop app.

## Development

```bash
npm install
node build.mjs     # writes client.js (~370 KB, CSS inlined)
```

The build assembles the bundle in memory, smoke-tests it in `node:vm` (asserting that
`__ModuleLoader__.load` registers this package), then writes a temp file and `rename`s it into
place, so the host watcher can never read a half-written bundle.

The port lives in `src/browser/` (forked from the client sources of
`dsh-client-ui-workspace`); the incremental edits are commented in `src/browser/tree.ts`,
`stores.ts`, `locales.ts`, `rows/Rows.tsx` and `rows/WorkspaceBrowser.tsx`. On a DSH upgrade,
re-copy `src/browser/` from the new sources and re-apply those edits.

MIT License