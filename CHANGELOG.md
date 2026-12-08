# Changelog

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
