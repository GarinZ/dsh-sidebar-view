# Changelog

## 1.3.7 — 2026-12-12

DSH 0.3.0 removed `useContextMenuTarget` from `@deepseek-ai/dsh-client-ui-primitives`,
so the seat threw `TypeError: useContextMenuTarget is not a function` on boot and the
error boundary fell back to the shipped browser. This release moves to the 0.3.0 model
instead of guarding the old call.

### Changed

- **Context menu wiring follows the 0.3.0 opener model.** The injected hook is now
  `contextMenuOpener: ctx.contextMenus.opener` (the instance id of the element that
  opened the shared menu, `null` while none is up) instead of
  `contextMenuTarget: ctx.contextMenus.active`. Each row mints its own id with
  `useId()` and compares it — `useContextMenuOpener(opener => opener === menuOpener)`
  — for the `menuOpen` class and the title marquee, since 0.3.0 trigger props carry no
  open state.
- That id is handed to both halves of the gesture: `getTriggerProps(target, handlers,
  menuOpener)` on the row and `opener: menuOpener` on the `contextMenu.button` factory
  slot, so the trailing ⋯ button and a right-click on the same row agree on one menu.
- The button slot now passes `size: 'row'`; 0.3.0's `ContextMenuButtonProps` has no
  `className`, so the plugin's own `css.iconButton` was dropped.
- `engines.dsh` is `>=0.3.0-0 <0.4.0`; devDependencies move to `^0.3.0-rc.1` and add
  `@deepseek-ai/dsh-client-ui-context-menu`.

### Verified

- `npm test`: 30/30.
- Isolated `DSH_HOME` (`/tmp/dsh-verify`), DSH `0.3.0-rc.1`, web profile, port 54100:
  console shows only `[dsh-sidebar-view] build …` — no `seat crashed` line and no
  errors; the sidebar is the plugin's (status tabs 全部/运行中/待确认/待查看 and the
  View options button are present).
- Right-clicking a workspace row and clicking its trailing ⋯ button both open the
  plugin's menu (重命名 / 工作区图标 / 在 Finder 中显示 / 归档所有会话 / 删除工作区),
  and the row's `menuOpen` highlight clears once the menu is dismissed. A blank
  new-session row opens no menu, matching shipped 0.3.0 (its target is undefined).

## 1.3.6 — 2026-12-08

The first release after 1.2.4. Version numbers 1.3.1–1.3.5 existed only as local
iteration builds and were never published; this entry covers everything that changed
since 1.2.4.

### Added

- **Opt-in workspace reconciliation (Host half).** The Host workspace registry is read
  once at startup and never watches directories, so a deleted worktree or scratch clone
  keeps its sidebar row until restart. With `pruneMissingWorkspaces: true` under the
  plugin's patch row, the Host half scans registered paths (`pruneIntervalMs`, default
  5000 ms) and removes a registration only after `pruneMinMisses` consecutive scans
  (default 2) agree that the path is ENOENT while its parent directory still exists — an
  unmounted external volume therefore keeps its registration. Removal goes through
  `ctx.workspaceRegistry.delete()`, so a running GUI receives an ordinary `remove` frame
  and the row leaves the sidebar without a reload or restart. It never deletes a
  directory, a session, or any file. `pruneStatusFile` writes one JSON line per scan for
  troubleshooting. Off by default.
- **Hide empty workspaces** (shipped in 1.3.0). A View options toggle hides workspace
  headers without visible sessions; a workspace that is only the structural parent of a
  workspace with sessions, and the workspace of the blank session being edited, stay.
- **Repository-mode parent fallback** (shipped in 1.3.2–1.3.5 iterations). A workspace
  with no readable git shape that sits inside a registered repository is grouped under
  that repository instead of becoming a stray root row.

### Changed

- Removed the recovery row under the empty workspace list (1.3.1); the toggle in View
  options is the only way in and out.
- README (zh/en): the "never writes user data" promise is now qualified — default
  behavior is unchanged, and the only write is the opt-in reconcile switch, which only
  deletes registry entries whose directory is gone.

### Verified

- `npm test`: 30/30 (tree tests plus the new Host reconcile tests).
- Isolated DSH_HOME, DSH `0.2.3-alpha.2`, web profile, macOS: cold boot clean; deleting
  two registered directories removed both rows from the open sidebar in ~3 s with no
  page reload and no Host restart (registry went 3 → 1); broken `client.js` left the
  shipped sidebar and composer usable with one boot warning; a live rebuild logged the
  new build stamp without disturbing the page.

## 1.3.0 — 2026-11-26

- Hide empty workspaces, with a one-click restore.

## 1.2.4 — 2026-11-23

- Keep matching rows visible in folded status groups.

## 1.2.3 — 2026-11-23

- Group by repository (main checkout plus its git worktrees).
