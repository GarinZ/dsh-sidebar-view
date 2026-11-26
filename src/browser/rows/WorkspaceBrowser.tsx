/**
 * The workspace/session browsing region filling the sidebar shell's
 * `sidebar.workspaces` hole: section header (title + view options + add
 * workspace), search, the grouped tree or flat list, and the workspace
 * dialogs. Wide state renders the full browser; rail state renders the two
 * region icons (search / add workspace) as 36px controls on the shell's shared
 * rail entry path, each requesting expansion through the owner share. Adding
 * is the header button's one action, so it raises the directory flow with no
 * menu in between; the flow and its error dialog live in WorkspacePicker
 * (same package — direct composition, no slot between them). A Session row's
 * "..." menu and hover buttons are the `sidebar.workspaces.session.menu.item`
 * and `sidebar.workspaces.session.row.action` lists rendered through this
 * entry's `renderSlot`; the actions in them, this package's own included,
 * are slot entries with their own behavior, so this component threads no
 * action callbacks and hosts no action surface.
 */
import {
  Fragment, type CSSProperties, type ReactNode, useCallback, useEffect, useMemo, useRef, useState,
} from 'react'
import clsx from 'clsx'
import { AppearanceDialogs } from './AppearanceDialogs.tsx'
import { AppearanceIcon } from '../appearance-icon.tsx'
import { sessionColorHex, type TagDefinition } from '../appearance.ts'
import { WorkspaceDialogs } from './WorkspaceDialogs.tsx'
import {
  AnimatedRows, HoverCardGroup, IconArchiveCheckOutlineRegular, IconArchiveOffOutlineRegular, IconArchiveOutlineRegular,
  IconBranchOutlineRegular, IconChevronsUpDownOutlineRegular, IconClockOutlineRegular, IconCloseFillRegular, IconEyeOffOutlineRegular,
  IconEyeOutlineRegular, IconFlatListOutlineRegular, IconFolderCloseRegular, IconProjectAddOutlineRegular,
  IconQueueOutlineRegular, IconSearchOutlineRegular, IconSlidersTwoOutlineRegular,
  IconWorkspaceTreeOutlineRegular, Menu, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  SessionListState, SessionSearchResultItem,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import type { WorkspaceBrowserProps } from '../contract/slots.ts'
import type {
  ArchivedFilter, GroupNode, SessionNode, SessionOrderBy, SessionRowState, SessionStatusFilter,
  SessionTimeBucket,
} from '../tree.ts'
import {
  deriveFlat, deriveGroups, deriveSearchResults, deriveTagGroups, deriveTimeGroups, matchesStatusFilter,
  orderByRecency, owningGroupKey, owningParentFolder, pinCurrentBlank, reconcileManualOrder, sessionMemberIds,
  TIME_BUCKET_ORDER, UNGROUPED_KEY, UNTAGGED_TAG_KEY,
} from '../tree.ts'
import { useRepositoryView } from '../git.ts'
import { ProjectRowItem, SearchResultItem, SessionNodeItem, TimeBucketRowItem } from './Rows.tsx'
import { FLAT_SESSION_ORDER_KEY, TEXT_SCALE_CSS, type SessionGroupBy, type TextScale } from '../stores.ts'
import { WorkspacePickFlow } from '../WorkspacePicker.tsx'
import css from './WorkspaceBrowser.module.css'

/**
 * Column slide length (--ds-transition-duration-slow): rail-search focus waits it out —
 * focus() forces a synchronous layout and would jank the slide.
 */
const EXPAND_SLIDE_MS = 300
/**
 * Stable empty maps for the appearance selectors: a fresh object per render
 * would break every equality check downstream, and most users decorate nothing.
 */
const NO_APPEARANCE: Readonly<Record<string, string>> = {}
/** Stable empty tag list and fold map, for the same reason. */
const NO_TAGS: readonly TagDefinition[] = []
const NO_TAGS_BY_SESSION: Readonly<Record<string, TagDefinition>> = {}
const NO_FOLDS: Readonly<Record<string, boolean>> = {}

/** Pause between the latest keystroke and a Host content-search request. */
const SEARCH_DEBOUNCE_MS = 250
/** `session.search` wire bound, measured in JavaScript UTF-16 code units. */
const SEARCH_QUERY_MAX_CODE_UNITS = 500
/** Non-blank Session rows visible per Workspace while no Session raises its watermark. */
const SESSION_WATERMARK_BASE = 5
/** Highest watermark that attention-bearing Sessions raise automatically; Show more and search reveals may exceed it. */
const SESSION_WATERMARK_AUTO_MAX = 50

/** Show the blank row plus the first `watermark` non-blank rows, in list order. */
function watermarkRows(sessions: readonly SessionNode[], watermark: number): {
  rows: readonly SessionNode[]
  hiddenCount: number
} {
  let count = 0
  const rows = sessions.filter((session) => {
    if (session.blank) return true
    count += 1
    return count <= watermark
  })
  return { rows, hiddenCount: sessions.length - rows.length }
}

/**
 * Smallest watermark that covers every non-blank row within the automatic maximum that is running, has a running
 * child, awaits the user, carries an unread completion, or is current, and the reveal target at any position.
 */
function requiredWatermark(
  sessions: readonly SessionNode[],
  current: SessionId | undefined,
  revealSessionId: SessionId | undefined,
): number {
  let index = 0
  let required = 0
  for (const session of sessions) {
    if (session.blank) continue
    index += 1
    const attention = index <= SESSION_WATERMARK_AUTO_MAX && (
      session.running || session.runningSubagentCount > 0 || session.pendingInteraction !== undefined
      || session.completed || session.id === current
    )
    if (attention || session.id === revealSessionId) required = index
  }
  return required
}

/** Raise each listed group's watermark to its requirement; returns `marks` itself when nothing rises. */
function raiseWatermarks(
  marks: Readonly<Record<string, number>>,
  required: ReadonlyMap<string, number>,
): Readonly<Record<string, number>> {
  let raised = marks
  for (const [key, watermark] of required) {
    if (watermark > (raised[key] ?? SESSION_WATERMARK_BASE)) raised = { ...raised, [key]: watermark }
  }
  return raised
}

/** Keep controlled input and RPC payload inside the session.search wire contract. */
function sanitizeSearchQuery(value: string): string {
  const withoutNul = value.replaceAll('\0', '')
  if (withoutNul.length <= SEARCH_QUERY_MAX_CODE_UNITS) return withoutNul
  let end = SEARCH_QUERY_MAX_CODE_UNITS
  const last = withoutNul.charCodeAt(end - 1)
  const next = withoutNul.charCodeAt(end)
  if (last >= 0xD800 && last <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) end--
  return withoutNul.slice(0, end)
}

/**
 * Accept the native drag at document level while a row drag is active: row
 * hover still owns the insertion marker, and releasing outside the list must
 * not be rendered as a rejected drop before dragend commits that last marker.
 */
function useNativeDragAcceptance(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const acceptDrag = (event: DragEvent): void => {
      event.preventDefault()
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
    }
    const acceptDrop = (event: DragEvent): void => { event.preventDefault() }
    document.addEventListener('dragover', acceptDrag)
    document.addEventListener('drop', acceptDrop)
    return () => {
      document.removeEventListener('dragover', acceptDrag)
      document.removeEventListener('drop', acceptDrop)
    }
  }, [active])
}

/** The three type scales in menu order, with the dictionary key of each label. */
const TEXT_SCALES: readonly { value: TextScale; key: 'textSize.small' | 'textSize.normal' | 'textSize.large' }[] = [
  { value: 'small', key: 'textSize.small' },
  { value: 'normal', key: 'textSize.normal' },
  { value: 'large', key: 'textSize.large' },
]

/** Grouping, ordering, type scale, and archived-filter menu; own open state so it resets with the wide chrome. */
function ViewOptionsMenu({
  groupBy, orderBy, archivedFilter, textScale, showWorkspaceName, hideEmptyWorkspaces,
  onGroupPick, onOrderPick, onArchivedFilterPick, onTextScalePick, onShowWorkspaceNameToggle,
  onHideEmptyWorkspacesToggle, t,
}: {
  groupBy: SessionGroupBy
  orderBy: SessionOrderBy
  archivedFilter: ArchivedFilter
  textScale: TextScale
  showWorkspaceName: boolean
  hideEmptyWorkspaces: boolean
  onGroupPick: (mode: SessionGroupBy) => void
  onOrderPick: (mode: SessionOrderBy) => void
  onArchivedFilterPick: (filter: ArchivedFilter) => void
  onTextScalePick: (scale: TextScale) => void
  onShowWorkspaceNameToggle: (show: boolean) => void
  onHideEmptyWorkspacesToggle: (hide: boolean) => void
  t: WorkspaceBrowserProps['t']
}) {
  const [open, setOpen] = useState(false)
  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      items={[
        { type: 'label' as const, id: 'group-by', text: t('groupBy.label') },
        { id: 'workspace', label: t('groupBy.workspace'), icon: <IconFolderCloseRegular /> },
        { id: 'workspace-tree', label: t('groupBy.workspaceTree'), icon: <IconWorkspaceTreeOutlineRegular /> },
        { id: 'repository', label: t('groupBy.repository'), icon: <IconBranchOutlineRegular /> },
        { id: 'flat', label: t('groupBy.flat'), icon: <IconFlatListOutlineRegular /> },
        { id: 'time', label: t('groupBy.time'), icon: <IconClockOutlineRegular /> },
        { id: 'tag', label: t('groupBy.tag'), icon: <AppearanceIcon spec={{ kind: 'icon', value: 'tag' }} size={16} /> },
        { type: 'separator' as const, id: 'order-by-separator' },
        { type: 'label' as const, id: 'order-by', text: t('orderBy.label') },
        { id: 'manual', label: t('orderBy.manual'), icon: <IconChevronsUpDownOutlineRegular /> },
        { id: 'updated', label: t('orderBy.updated'), icon: <IconClockOutlineRegular /> },
        { type: 'separator' as const, id: 'display-separator' },
      ]}
      selectedIds={[
        groupBy,
        orderBy,
        ...(showWorkspaceName ? ['show-workspace-name'] : []),
        ...(hideEmptyWorkspaces ? ['hide-empty-workspaces'] : []),
        { default: 'hide-archived', show: 'show-archived', only: 'only-archived' }[archivedFilter],
      ]}
      onSelect={(id) => {
        if (id === 'workspace' || id === 'workspace-tree' || id === 'repository' || id === 'flat' || id === 'time' || id === 'tag') onGroupPick(id)
        else if (id === 'manual' || id === 'updated') onOrderPick(id)
        else if (id === 'show-workspace-name') onShowWorkspaceNameToggle(!showWorkspaceName)
        else if (id === 'hide-empty-workspaces') onHideEmptyWorkspacesToggle(!hideEmptyWorkspaces)
        else if (id === 'hide-archived') onArchivedFilterPick('default')
        else if (id === 'show-archived') onArchivedFilterPick('show')
        else if (id === 'only-archived') onArchivedFilterPick('only')
        setOpen(false)
      }}
      footer={[
        {
          id: 'show-workspace-name',
          label: t('viewOptions.showWorkspaceName'),
          icon: showWorkspaceName ? <IconEyeOutlineRegular /> : <IconEyeOffOutlineRegular />,
        },
        {
          id: 'hide-empty-workspaces',
          label: t('viewOptions.hideEmptyWorkspaces'),
          icon: hideEmptyWorkspaces ? <IconEyeOffOutlineRegular /> : <IconEyeOutlineRegular />,
        },
        { type: 'separator' as const, id: 'archived-filter-separator' },
        { type: 'label' as const, id: 'filter-by', text: t('filterBy.label') },
        { id: 'hide-archived', label: t('viewOptions.hideArchived'), icon: <IconArchiveOffOutlineRegular /> },
        { id: 'show-archived', label: t('viewOptions.showArchived'), icon: <IconQueueOutlineRegular /> },
        { id: 'only-archived', label: t('viewOptions.onlyArchived'), icon: <IconArchiveCheckOutlineRegular /> },
      ]}
      align="end"
      dense
      listClassName={css.viewOptionsMenu}
      // Portal: the section header clips overflow, so an in-place list would
      // be cut off at the header's bounds.
      portal
      anchor={(
        <Tooltip label={t('viewOptions.label')} side="bottom" delayMs={500} portal>
          <button
            type="button"
            className={clsx(css.iconButton, css.wide)}
            aria-label={t('viewOptions.label')}
            onClick={() => { setOpen(v => !v) }}
          >
            <IconSlidersTwoOutlineRegular />
          </button>
        </Tooltip>
      )}
    >
      {/* One row for the whole preference: the label on the left, the three
          sizes as a segmented track on the right. A menu row per size spent
          four rows of the panel's height on it; this spends the width that
          the sparse rows above never use, and the menu stays open so the
          list behind can be judged at the picked size. */}
      <div className={css.textScaleRow} role="group" aria-label={t('textSize.label')}>
        <span className={css.textScaleLabel}>{t('textSize.label')}</span>
        <span className={css.textScaleTrack}>
          {TEXT_SCALES.map(({ value, key }) => (
            <button
              key={value}
              type="button"
              aria-pressed={textScale === value}
              className={clsx(css.textScaleOption, textScale === value && css.textScaleOptionOn)}
              onClick={() => { onTextScalePick(value) }}
            >
              {t(key)}
            </button>
          ))}
        </span>
      </div>
    </Menu>
  )
}

/** In-flight root-row drag: source identity plus the current insert marker. */
interface DragState {
  /** Workspace id, or {@link UNGROUPED_KEY} for the browser-local loose-session account. */
  accountKey: string
  sessionId: SessionNode['id']
  /** Source row was pinned at drag start; drop targets share the pinned block. */
  pinned: boolean
  /** Row the marker sits on and which half (insert above/below it). */
  over: { id: SessionNode['id']; half: 'before' | 'after' } | null
}

/** Apply a visible drop to the complete account without removing hidden members. */
function sessionDragOrder(
  order: readonly SessionId[],
  rows: readonly SessionNode[],
  drag: DragState,
  over: NonNullable<DragState['over']>,
): SessionId[] | undefined {
  const source = rows.find(row => row.id === drag.sessionId)
  const target = rows.find(row => row.id === over.id)
  if (source === undefined || target === undefined || source.blank
    || source.pinned !== drag.pinned || target.pinned !== drag.pinned
    || source.id === target.id || !order.includes(source.id)) return
  const section = rows.filter(row => row.pinned === drag.pinned)
  const sourceIndex = section.findIndex(row => row.id === source.id)
  const withoutSource = section.filter(row => row.id !== source.id)
  const insertAt = withoutSource.findIndex(row => row.id === target.id) + (over.half === 'after' ? 1 : 0)
  if (insertAt === sourceIndex) return
  const next = order.filter(id => id !== source.id)
  const targetIndex = next.indexOf(target.id)
  if (targetIndex === -1) return
  next.splice(targetIndex + (over.half === 'after' ? 1 : 0), 0, source.id)
  return pinCurrentBlank(next, rows.find(row => row.blank)?.id)
}

/** In-flight Workspace-row drag: source identity plus the current marker. */
interface WorkspaceDragState {
  workspaceId: WorkspaceId
  over: { id: WorkspaceId; half: 'before' | 'after' } | null
}

/** Resolve an insertion side across the Workspace header, descendants, and Sessions. */
function workspaceGroupHalf(e: { clientY: number; currentTarget: HTMLElement }): 'before' | 'after' {
  const rect = e.currentTarget.getBoundingClientRect()
  return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

type SessionTreeProps = Pick<
  WorkspaceBrowserProps,
  'useSessionStatus' | 'startSession' | 'open' | 'renderFactorySlot' | 'useContextMenuTarget' | 'useContextMenu'
  | 'insertWorkspaceBefore' | 't' | 'usePanelInfo'
  | 'useSessionAccess' | 'useWorkspaceAccess'
> & PropsRenderSlots<
  | 'sidebar.workspaces.session.row.action'
  | 'sidebar.session.row.trailing'
  | 'sidebar.session.row.leading'
  | 'sidebar.session.row.hover'
> & {
  shortcuts: readonly import('@deepseek-ai/dsh-client-shortcuts/client').ShortcutCatalogEntry[]
  /** Always-mounted Session list snapshot. */
  list: SessionListState
  /** Host account home for POSIX hover-path abbreviation. */
  home?: string | undefined
  /** Workspaces in Host group order with browser-projected Session order. */
  workspaces: readonly WorkspaceView[]
  /** Browser-projected order for Sessions outside every Workspace. */
  ungroupedSessionIds: readonly SessionId[]
  /** Whether the current Workspace stream has a complete Host baseline. */
  workspaceReady: boolean
  /** Grouping, ordering, and filter changes replace the view without row motion. */
  animationResetKey: string
  /** Nest Workspaces under their nearest registered ancestors. */
  nestWorkspaces: boolean
  /** Git worktree nesting (worktree workspaceId -> owning checkout). Overrides path-prefix parents. */
  gitParents?: ReadonlyMap<string, WorkspaceId> | undefined
  /** Detected git shape per workspaceId, for the hover-card branch line. */
  gitInfos?: ReadonlyMap<string, import('../git.ts').GitInfo> | undefined
  /** Status tab narrowing every group's rows. */
  statusFilter: SessionStatusFilter
  /** Hide Workspace groups left with no visible Session. */
  hideEmptyWorkspaces: boolean
  /** Persist the hide-empty-workspaces preference. */
  setHideEmptyWorkspaces: (hide: boolean) => void
  /** Explicit persisted group expansion, including descendants in tree mode. */
  groupExpansion: Readonly<Record<string, boolean>>
  /** Persist one Workspace group's expansion. */
  setGroupExpanded: (key: string, expanded: boolean) => void
  /** Save a drag order and select Manual. */
  setSessionOrder: (accountKey: string, order: readonly string[]) => void
  /** Registry-global pin and archive sets plus the archived-visibility choice. */
  rowState: SessionRowState
  /** Switch the archived filter back to the default hide-archived view. */
  onLeaveArchivedOnly: () => void
  /** Open the rename dialog from a row title double-click. */
  onSessionRenameRequest: (sessionId: SessionNode['id'], currentTitle: string) => void
  /** One Session chosen from search that must be exposed and scrolled into view. */
  revealSessionId?: SessionId | undefined
  /** Acknowledge that the chosen Session row has been revealed. */
  onSessionRevealed: (sessionId: SessionId) => void
  /** Stored icon specs by Workspace id; absent until someone sets one. */
  workspaceIcons?: Readonly<Record<string, string>> | undefined
  /** Tag worn by each Session; absent while the Session wears none. */
  tagsBySession?: Readonly<Record<string, TagDefinition>> | undefined
}

/** The list-empty placeholder — a glyph over the text; a narrowed view names which filter emptied it. */
function EmptySessions({
  rowState, statusFilter, allWorkspacesHidden, onLeaveArchivedOnly, t,
}: Pick<SessionTreeProps, 'rowState' | 'onLeaveArchivedOnly' | 't'> & {
  /** Active status tab; anything but every Session explains an otherwise unexpected empty list. */
  statusFilter?: SessionStatusFilter
  /** Every Workspace is empty and the list is hiding them. */
  allWorkspacesHidden?: boolean
}) {
  const archivedOnly = rowState.archivedFilter === 'only'
  const filtered = !archivedOnly && statusFilter !== undefined && statusFilter !== 'all'
  const hiddenByPreference = allWorkspacesHidden === true && !archivedOnly && !filtered
  return (
    <div className={css.emptyState} data-row-key="empty">
      {archivedOnly ? <IconArchiveOutlineRegular size={24} /> : <IconQueueOutlineRegular size={24} />}
      <div>{archivedOnly ? t('empty.noneArchived') : filtered ? t('empty.noMatches') : hiddenByPreference ? t('empty.allHidden') : t('empty.none')}</div>
      {archivedOnly && (
        <button type="button" className={css.emptyAction} onClick={onLeaveArchivedOnly}>
          {t('empty.viewOthers')}
        </button>
      )}
    </div>
  )
}

/** The scrolling session tree; unmounting drops the sessions subscription and the session watermarks. */
function SessionTree({
  list, useSessionStatus, startSession, open, workspaces, ungroupedSessionIds,
  rowState, onLeaveArchivedOnly,
  workspaceReady, animationResetKey, usePanelInfo, useSessionAccess, useWorkspaceAccess,
  onSessionRenameRequest,
  renderSlot, renderFactorySlot, useContextMenuTarget, useContextMenu,
  insertWorkspaceBefore,
  nestWorkspaces, hideEmptyWorkspaces, setHideEmptyWorkspaces,
  gitParents, gitInfos, groupExpansion, setGroupExpanded, statusFilter,
  setSessionOrder, home, t,
  revealSessionId, onSessionRevealed, shortcuts,
  workspaceIcons, tagsBySession,
}: SessionTreeProps) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const statuses = useSessionStatus(s => s)
  const current = panelActive
    ? undefined
    : Object.values(list.byId).find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
  const revealGroup = revealSessionId === undefined || !workspaceReady
    ? undefined
    : owningGroupKey(workspaces, revealSessionId)
  // Per-group raised watermarks; an absent key means the base watermark.
  const [storedWatermarks, setStoredWatermarks] = useState<Readonly<Record<string, number>>>({})
  // Advances on user-driven watermark changes so AnimatedRows settles them; automatic raises animate.
  const [watermarkMotionKey, setWatermarkMotionKey] = useState(0)
  // Transient drag marker state; the selected mode owns the resulting order.
  const [drag, setDrag] = useState<DragState | null>(null)
  const sessionDropCommitted = useRef(false)
  const [workspaceDrag, setWorkspaceDrag] = useState<WorkspaceDragState | null>(null)
  const workspaceDropCommitted = useRef(false)
  const nativeDragActive = drag !== null || workspaceDrag !== null
  useNativeDragAcceptance(nativeDragActive)
  const currentGroup = current === undefined || !workspaceReady
    ? undefined
    : owningGroupKey(workspaces, current)
  useEffect(() => {
    if (current === undefined || currentGroup === undefined || Object.hasOwn(groupExpansion, currentGroup)) return
    setGroupExpanded(currentGroup, true)
  }, [current, currentGroup, setGroupExpanded, groupExpansion])
  const parents = useMemo(() => {
    if (!nestWorkspaces) return new Map<string, WorkspaceId | undefined>()
    // Git nesting and path-prefix nesting are separate answers to "what is
    // this Workspace part of"; the mode picks exactly one.
    if (gitParents !== undefined) return new Map<string, WorkspaceId | undefined>(gitParents)
    const keysByPath = new Map(workspaces.map(workspace => [workspace.path, workspace.workspaceId]))
    const paths = [...keysByPath.keys()]
    return new Map<string, WorkspaceId | undefined>(workspaces.map((workspace) => {
      const path = owningParentFolder(workspace.path, paths)
      return [workspace.workspaceId, path === undefined ? undefined : keysByPath.get(path)]
    }))
  }, [gitParents, nestWorkspaces, workspaces])
  const currentAncestors = useMemo(() => {
    const keys = new Set<string>()
    for (let key = currentGroup === undefined ? undefined : parents.get(currentGroup); key !== undefined; key = parents.get(key)) {
      keys.add(key)
    }
    return keys
  }, [currentGroup, parents])
  const expandedGroups = useMemo(() => {
    const ancestorKeys = new Set<string | undefined>(parents.values())
    return [...workspaces.map(workspace => workspace.workspaceId), UNGROUPED_KEY]
      .filter(key => groupExpansion[key] ?? ancestorKeys.has(key))
  }, [groupExpansion, parents, workspaces])
  const groups = useMemo(
    () => deriveGroups(list, workspaces, rowState, statuses, {
      expandedGroups,
      ungroupedOrder: ungroupedSessionIds,
      statusFilter,
      hideEmptyWorkspaces,
      workspaceParents: parents,
    }),
    [list, workspaces, rowState, statuses, expandedGroups, statusFilter, hideEmptyWorkspaces, parents, ungroupedSessionIds],
  )
  // Every Workspace absent from the derived list while the hide is on is an
  // empty one. Status tabs and the archived-only view narrow the list on their
  // own, so the count (and its reveal row) only speaks for the plain view.
  const hiddenEmptyWorkspaces = useMemo(() => {
    if (!hideEmptyWorkspaces || statusFilter !== 'all' || rowState.archivedFilter === 'only') return 0
    const shown = new Set(groups.map(group => group.key))
    return workspaces.filter(workspace => !shown.has(workspace.workspaceId)).length
  }, [groups, hideEmptyWorkspaces, rowState.archivedFilter, statusFilter, workspaces])
  useEffect(() => {
    for (let key = revealGroup; key !== undefined; key = parents.get(key)) {
      if (groupExpansion[key] === false || (key === revealGroup && groupExpansion[key] !== true)) {
        setGroupExpanded(key, true)
      }
    }
  }, [groupExpansion, parents, revealGroup, setGroupExpanded])
  const baselines = new Map(groups.map(group => [group.key, Math.max(SESSION_WATERMARK_BASE, requiredWatermark(
    group.sessions,
    current,
    group.key === revealGroup ? revealSessionId : undefined,
  ))]))
  const foldedKeys = new Set(groups.filter(group => !group.expanded).map(group => group.key))
  const underFoldedAncestor = (key: string): boolean => {
    for (let owner = parents.get(key); owner !== undefined; owner = parents.get(owner)) {
      if (foldedKeys.has(owner)) return true
    }
    return false
  }
  // A group hidden by a folded ancestor keeps its own expansion and rows but must not raise its watermark.
  const requiredWatermarks = new Map([...baselines].filter(([key]) => !underFoldedAncestor(key)))
  const sessionWatermarks = raiseWatermarks(storedWatermarks, requiredWatermarks)
  // Raising during render keeps the watermark monotonic without committing a lower frame first.
  if (sessionWatermarks !== storedWatermarks) setStoredWatermarks(marks => raiseWatermarks(marks, requiredWatermarks))
  const dropWatermarks = (drop: (key: string) => boolean): void => {
    if (!Object.keys(storedWatermarks).some(drop)) return
    setStoredWatermarks(marks => Object.fromEntries(Object.entries(marks).filter(([key]) => !drop(key))))
    setWatermarkMotionKey(key => key + 1)
  }
  const withinGroup = (key: string, root: string): boolean => {
    for (let owner: string | undefined = key; owner !== undefined; owner = parents.get(owner)) {
      if (owner === root) return true
    }
    return false
  }
  const now = Date.now()
  const commitSessionDrag = (activeDrag: DragState, over: NonNullable<DragState['over']>): void => {
    if (sessionDropCommitted.current) return
    sessionDropCommitted.current = true
    setDrag(null)
    const group = groups.find(candidate => candidate.key === activeDrag.accountKey)
    if (group === undefined) return
    if (over.id === activeDrag.sessionId) return
    const accountSessionIds = activeDrag.accountKey === UNGROUPED_KEY
      ? ungroupedSessionIds
      : workspaces.find(workspace => workspace.workspaceId === activeDrag.accountKey)?.sessionIds
    if (accountSessionIds === undefined) return
    const renderedSessions = watermarkRows(group.sessions, sessionWatermarks[group.key] ?? SESSION_WATERMARK_BASE).rows
    const nextOrder = sessionDragOrder(accountSessionIds, renderedSessions, activeDrag, over)
    if (nextOrder !== undefined) setSessionOrder(activeDrag.accountKey, nextOrder)
  }
  const commitWorkspaceDrag = (
    activeDrag: WorkspaceDragState,
    over: NonNullable<WorkspaceDragState['over']>,
  ): void => {
    if (workspaceDropCommitted.current) return
    workspaceDropCommitted.current = true
    setWorkspaceDrag(null)
    const owner = parents.get(activeDrag.workspaceId)
    const siblings = workspaces.filter(workspace => parents.get(workspace.workspaceId) === owner)
    const rowIndex = siblings.findIndex(workspace => workspace.workspaceId === over.id)
    if (rowIndex === -1) return
    const anchor = over.half === 'before' ? over.id : siblings[rowIndex + 1]?.workspaceId
    if (anchor === activeDrag.workspaceId) return
    const sourceIndex = siblings.findIndex(workspace => workspace.workspaceId === activeDrag.workspaceId)
    const anchorIndex = anchor === undefined
      ? siblings.length
      : siblings.findIndex(workspace => workspace.workspaceId === anchor)
    if (sourceIndex !== -1 && (anchorIndex === sourceIndex || anchorIndex === sourceIndex + 1)) return
    insertWorkspaceBefore(activeDrag.workspaceId, anchor).catch((reason: unknown) => {
      console.warn('workspace reorder rejected:', reason)
    })
  }
  const childrenByParent = useMemo(() => {
    const rendered = new Set(groups.map(group => group.key))
    const children = new Map<string | undefined, GroupNode[]>()
    for (const group of groups) {
      // The archived-only view drops empty groups, so an ancestor may be
      // absent; nest under the nearest rendered one.
      let parent = parents.get(group.key)
      while (parent !== undefined && !rendered.has(parent)) parent = parents.get(parent)
      const siblings = children.get(parent)
      if (siblings === undefined) children.set(parent, [group])
      else siblings.push(group)
    }
    return children
  }, [groups, parents])
  const rootGroups = childrenByParent.get(undefined) ?? []
  const workspaceDropAtListStart = rootGroups[0]?.workspaceId !== undefined
    && workspaceDrag?.over?.id === rootGroups[0].workspaceId
    && workspaceDrag.over.half === 'before'

  const rowKeys: string[] = groups.length === 0 ? ['empty'] : []
  const renderGroup = (group: GroupNode, depth: number): ReactNode => {
    const workspaceId = group.workspaceId
    const gitInfo = workspaceId === undefined ? undefined : gitInfos?.get(workspaceId)
    const gitDetail = gitInfo?.kind === 'worktree'
      ? `worktree · ${gitInfo.branch ?? 'detached'}`
      : undefined
    const children = childrenByParent.get(group.key) ?? []
    const compatibleDrag = workspaceDrag !== null && parents.get(workspaceDrag.workspaceId) === parents.get(group.key)
    const watermark = sessionWatermarks[group.key] ?? SESSION_WATERMARK_BASE
    const collapsed = watermarkRows(group.sessions, baselines.get(group.key) ?? SESSION_WATERMARK_BASE)
    const visible = watermarkRows(group.sessions, watermark)
    const sessionsExpanded = visible.hiddenCount === 0
    rowKeys.push(`workspace:${group.key}`)
    const childRows = group.expanded ? children.map(child => renderGroup(child, depth + 1)) : []
    const sessions = visible.rows
    for (const node of sessions) rowKeys.push(`session:${node.id}`)
    if (collapsed.hiddenCount > 0) rowKeys.push(`overflow:${group.key}`)
    const workspaceMarker = workspaceId !== undefined && workspaceDrag?.over?.id === workspaceId
      ? workspaceDrag.over.half
      : null
    const workspaceDragProps = workspaceId === undefined ? undefined : {
      start: () => {
        workspaceDropCommitted.current = false
        setWorkspaceDrag({ workspaceId, over: null })
      },
      end: () => {
        if (workspaceDrag?.over !== null && workspaceDrag?.over !== undefined) {
          commitWorkspaceDrag(workspaceDrag, workspaceDrag.over)
        } else {
          setWorkspaceDrag(null)
        }
        workspaceDropCommitted.current = false
      },
    }
    const hoverWorkspace = workspaceId === undefined || !compatibleDrag
      ? undefined
      : (half: 'before' | 'after') => {
        setWorkspaceDrag(active => active === null
          ? active
          : { ...active, over: { id: workspaceId, half } })
      }
    const dropWorkspace = workspaceId === undefined || !compatibleDrag
      ? undefined
      : (half: 'before' | 'after') => {
        commitWorkspaceDrag(workspaceDrag, { id: workspaceId, half })
      }
    return (
    // Group section: header, descendant Workspaces, and own Session rows. The
    // inter-group breathing room is the section's own margin
    // (WorkspaceBrowser.module.css).
      <div
        key={group.key}
        style={{ '--dsh-workspace-indent': `${depth * 12}px` } as CSSProperties}
        className={clsx(
          css.groupSection,
          workspaceMarker === 'before' && css.workspaceDropBefore,
          workspaceMarker === 'after' && css.workspaceDropAfter,
        )}
        onDragOver={workspaceDrag === null
          ? undefined
          : (e) => {
            e.preventDefault()
            if (hoverWorkspace === undefined && parents.get(group.key) !== undefined) return
            e.stopPropagation()
            if (hoverWorkspace === undefined) {
              e.dataTransfer.dropEffect = 'none'
              if (workspaceDrag.over !== null) setWorkspaceDrag({ ...workspaceDrag, over: null })
            } else {
              e.dataTransfer.dropEffect = 'move'
              hoverWorkspace(workspaceGroupHalf(e))
            }
          }}
        onDrop={workspaceDrag === null
          ? undefined
          : (e) => {
            e.preventDefault()
            if (dropWorkspace === undefined && parents.get(group.key) !== undefined) return
            e.stopPropagation()
            if (dropWorkspace === undefined) {
              workspaceDropCommitted.current = true
              setWorkspaceDrag(null)
            } else {
              dropWorkspace(workspaceGroupHalf(e))
            }
          }}
      >
        <ProjectRowItem
          newShortcut={shortcuts.find(row => row.id === 'session.new')}
          group={group}
          renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu} useContextMenuTarget={useContextMenuTarget}
          useWorkspaceAccess={useWorkspaceAccess}
          containsCurrentDescendant={currentAncestors.has(group.key)}
          appearanceIcon={group.workspaceId === undefined ? undefined : (workspaceIcons ?? NO_APPEARANCE)[group.workspaceId]}
          detail={gitDetail}
          home={home}
          t={t}
          onToggle={() => {
            if (group.expanded) dropWatermarks(key => withinGroup(key, group.key))
            setGroupExpanded(group.key, !group.expanded)
          }}
          onCreate={(workspaceId) => {
            setGroupExpanded(group.key, true)
            startSession(workspaceId)
          }}
          drag={workspaceDragProps}
        />
        {childRows.length > 0 && (
          <div role="group">
            {childRows}
          </div>
        )}
        {(sessions.length > 0 || collapsed.hiddenCount > 0) && (
          <div
            role="group"
            className={css.sessionBlock}
            style={nestWorkspaces
              ? { '--dsh-workspace-indent': `${(depth + 1) * 12}px` } as CSSProperties
              : undefined}
          >
        {sessions.map((node) => {
        // Session drag never leaves its browser-local account, and pinned
        // rows reorder only within their leading pinned block.
          const sameGroupDrag = drag !== null && drag.accountKey === group.key
          const compatibleTarget = sameGroupDrag && drag.pinned === node.pinned
          const normalizeHalf = (half: 'before' | 'after'): 'before' | 'after' =>
            node.blank ? 'after' : half
          const dragProps = {
            start: () => {
              sessionDropCommitted.current = false
              setDrag({ accountKey: group.key, sessionId: node.id, pinned: node.pinned, over: null })
            },
            active: compatibleTarget,
            marker: sameGroupDrag && drag.over?.id === node.id ? drag.over.half : null,
            hover: (half: 'before' | 'after') => {
            /* v8 ignore next -- narrowing guard: Rows gates hover on `active`, which is false while the drag state is null. */
              setDrag(d => (d === null ? d : {
                ...d, over: { id: node.id, half: normalizeHalf(half) },
              }))
            },
            drop: (half: 'before' | 'after') => {
            /* v8 ignore next -- narrowing guard: Rows gates drop on `active`, which is false while the drag state is null. */
              if (drag === null) return
              commitSessionDrag(drag, { id: node.id, half: normalizeHalf(half) })
            },
            end: () => {
              if (drag?.over !== null && drag?.over !== undefined) commitSessionDrag(drag, drag.over)
              else setDrag(null)
              sessionDropCommitted.current = false
            },
          }
          return (
            <SessionNodeItem
              key={node.id}
              node={node}
              currentId={current}
              now={now}
              onOpen={open}
              onRenameRequest={onSessionRenameRequest}
              renderSlot={renderSlot}
              renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
              useContextMenuTarget={useContextMenuTarget}
              onReveal={node.id === revealSessionId && group.key === revealGroup
                ? () => { onSessionRevealed(node.id) }
                : undefined}
              drag={dragProps}
              home={home}
              useSessionAccess={useSessionAccess}
              t={t}
              tag={(tagsBySession ?? NO_TAGS_BY_SESSION)[node.id]}
            />
          )
        })}
        {collapsed.hiddenCount > 0 && (
          <button
            type="button"
            className={css.sessionOverflowButton}
            data-row-key={`overflow:${group.key}`}
            aria-expanded={sessionsExpanded}
            onClick={() => {
              if (sessionsExpanded) {
                dropWatermarks(key => key === group.key)
                return
              }
              setStoredWatermarks(marks => ({
                ...marks,
                [group.key]: visible.hiddenCount <= SESSION_WATERMARK_BASE ? Infinity : watermark + SESSION_WATERMARK_BASE,
              }))
              setWatermarkMotionKey(key => key + 1)
            }}
          >
            {sessionsExpanded
              ? t('sessions.collapse')
              : t('sessions.expand', { n: visible.hiddenCount })}
          </button>
        )}
          </div>
        )}
      </div>
    )
  }

  const groupRows = rootGroups.map(group => renderGroup(group, 0))
  if (hiddenEmptyWorkspaces > 0) rowKeys.push('hidden-workspaces')
  return (
    <HoverCardGroup className={clsx(css.treeBody, css.wide)}>
      {workspaceDropAtListStart && <span className={css.listTopDropIndicator} aria-hidden="true" />}
      <AnimatedRows
        className={clsx(css.list, workspaceDropAtListStart && css.listTopDropActive)}
        role="tree"
        label={t('section.sessions')}
        rowKeys={rowKeys}
        ready={list.phase === 'ready' && workspaceReady && !nativeDragActive}
        resetKey={JSON.stringify([animationResetKey, watermarkMotionKey])}
      >
        {groups.length === 0 && (
          <EmptySessions
            rowState={rowState}
            statusFilter={statusFilter}
            allWorkspacesHidden={hiddenEmptyWorkspaces > 0}
            onLeaveArchivedOnly={onLeaveArchivedOnly}
            t={t}
          />
        )}
        {groupRows}
        {/* The toggle removes header rows, which reads like deletion without a
            breadcrumb back. The count is the only place the hidden inventory
            is still visible; one click turns the hide off. */}
        {hiddenEmptyWorkspaces > 0 && (
          <button
            type="button"
            className={css.hiddenWorkspacesRow}
            data-row-key="hidden-workspaces"
            onClick={() => { setHideEmptyWorkspaces(false) }}
          >
            <IconEyeOutlineRegular size={14} />
            <span>{t('hiddenWorkspaces.show', { n: hiddenEmptyWorkspaces })}</span>
          </button>
        )}
      </AnimatedRows>
    </HoverCardGroup>
  )
}

/** The flat "In one list" body: every session is one draggable top-level row. */
function FlatList({
  list, sessionIds, rowState, onLeaveArchivedOnly, useSessionStatus, useSessionAccess, open, onSessionRenameRequest,
  usePanelInfo, setSessionOrder, workspaceReady, animationResetKey, statusFilter, workspaceLabelOf, tagsBySession,
  revealSessionId, onSessionRevealed, renderSlot, renderFactorySlot, useContextMenuTarget, useContextMenu, home, t,
}: Pick<
  SessionTreeProps,
  | 'useSessionStatus'
  | 'useSessionAccess'
  | 'open'
  | 'onSessionRenameRequest'
  | 'renderSlot'
  | 'renderFactorySlot' | 'useContextMenuTarget' | 'useContextMenu'
  | 'usePanelInfo'
  | 'setSessionOrder'
  | 'workspaceReady'
  | 'animationResetKey'
  | 'revealSessionId'
  | 'onSessionRevealed'
  | 'rowState'
  | 'onLeaveArchivedOnly'
  | 'home'
  | 't'
  | 'statusFilter'
> & {
  list: SessionListState
  sessionIds: readonly SessionId[]
  /** Workspace name per Session; absent while the option is off. */
  workspaceLabelOf?: ((id: SessionId) => string | undefined) | undefined
  /** Tag worn by each Session; absent while the Session wears none. */
  tagsBySession?: Readonly<Record<string, TagDefinition>> | undefined
}) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const statuses = useSessionStatus(s => s)
  const rows = useMemo(
    () => deriveFlat(list, sessionIds, rowState, statuses, statusFilter),
    [list, sessionIds, rowState, statuses, statusFilter],
  )
  const [drag, setDrag] = useState<DragState | null>(null)
  const dropCommitted = useRef(false)
  useNativeDragAcceptance(drag !== null)
  const currentId = panelActive
    ? undefined
    : Object.values(list.byId).find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
  const commitDrag = (activeDrag: DragState, over: NonNullable<DragState['over']>): void => {
    if (dropCommitted.current) return
    dropCommitted.current = true
    setDrag(null)
    const nextOrder = sessionDragOrder(sessionIds, rows, activeDrag, over)
    if (nextOrder !== undefined) setSessionOrder(FLAT_SESSION_ORDER_KEY, nextOrder)
  }
  const now = Date.now()
  return (
    <HoverCardGroup className={clsx(css.treeBody, css.wide)}>
      <AnimatedRows
        className={clsx(css.list, css.flatList)}
        role="tree"
        label={t('section.sessions')}
        rowKeys={rows.length === 0 ? ['empty'] : rows.map(row => `session:${row.id}`)}
        ready={list.phase === 'ready' && workspaceReady && drag === null}
        resetKey={animationResetKey}
      >
        {rows.length === 0 && (
          <EmptySessions rowState={rowState} statusFilter={statusFilter} onLeaveArchivedOnly={onLeaveArchivedOnly} t={t} />
        )}
        {rows.map((node) => {
          const active = drag !== null && drag.pinned === node.pinned
          const normalizeHalf = (half: 'before' | 'after'): 'before' | 'after' =>
            node.blank ? 'after' : half
          return (
            <SessionNodeItem
              key={node.id}
              node={node}
              currentId={currentId}
              now={now}
              onOpen={open}
              onRenameRequest={onSessionRenameRequest}
              renderSlot={renderSlot}
              renderFactorySlot={renderFactorySlot}
              useContextMenu={useContextMenu}
              useContextMenuTarget={useContextMenuTarget}
              workspaceLabel={workspaceLabelOf?.(node.id)}
              tag={(tagsBySession ?? NO_TAGS_BY_SESSION)[node.id]}
              onReveal={node.id === revealSessionId
                ? () => { onSessionRevealed(node.id) }
                : undefined}
              useSessionAccess={useSessionAccess}
              drag={{
                start: () => {
                  dropCommitted.current = false
                  setDrag({ accountKey: FLAT_SESSION_ORDER_KEY, sessionId: node.id, pinned: node.pinned, over: null })
                },
                active,
                marker: active && drag.over?.id === node.id ? drag.over.half : null,
                hover: (half) => {
                  setDrag(current => current === null ? current : {
                    ...current, over: { id: node.id, half: normalizeHalf(half) },
                  })
                },
                drop: (half) => {
                  if (drag !== null) commitDrag(drag, { id: node.id, half: normalizeHalf(half) })
                },
                end: () => {
                  if (drag?.over !== null && drag?.over !== undefined) commitDrag(drag, drag.over)
                  else setDrag(null)
                  dropCommitted.current = false
                },
              }}
              home={home}
              t={t}
            />
          )
        })}
      </AnimatedRows>
    </HoverCardGroup>
  )
}

/**
 * The flattened cross-project body: pinned rows lead, then the days of the
 * update clock (today, yesterday, this week, earlier). Rows keep the whole
 * width for the title; which project a Session belongs to stays on its hover
 * card. Buckets fold from their own header.
 */
function TimeGroups({
  list, sessionIds, rowState, statusFilter, bucketExpansion, onToggleBucket, workspaceLabelOf, tagsBySession,
  onLeaveArchivedOnly, useSessionStatus, useSessionAccess, open, onSessionRenameRequest,
  usePanelInfo, workspaceReady, animationResetKey, revealSessionId, onSessionRevealed,
  renderSlot, renderFactorySlot, useContextMenuTarget, useContextMenu, home, t, setSessionOrder,
}: Pick<
  SessionTreeProps,
  | 'useSessionStatus'
  | 'useSessionAccess'
  | 'open'
  | 'onSessionRenameRequest'
  | 'renderSlot'
  | 'renderFactorySlot' | 'useContextMenuTarget' | 'useContextMenu'
  | 'usePanelInfo'
  | 'workspaceReady'
  | 'animationResetKey'
  | 'revealSessionId'
  | 'onSessionRevealed'
  | 'onLeaveArchivedOnly'
  | 'home'
  | 't'
  | 'setSessionOrder'
> & {
  list: SessionListState
  sessionIds: readonly SessionId[]
  /** Workspace name per Session; absent while the option is off. */
  workspaceLabelOf?: ((id: SessionId) => string | undefined) | undefined
  /** Tag worn by each Session; absent while the Session wears none. */
  tagsBySession?: Readonly<Record<string, TagDefinition>> | undefined
  rowState: SessionRowState
  statusFilter: SessionStatusFilter
  /** Folded buckets by key; an absent key stays open. */
  bucketExpansion: Readonly<Record<string, boolean>>
  onToggleBucket: (key: SessionTimeBucket, expanded: boolean) => void
}) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const statuses = useSessionStatus(s => s)
  const now = Date.now()
  const expandedBuckets = useMemo(
    () => TIME_BUCKET_ORDER.filter(key => bucketExpansion[key] !== false),
    [bucketExpansion],
  )
  const groups = useMemo(
    () => deriveTimeGroups(list, sessionIds, rowState, statuses, { expandedBuckets, now, statusFilter }),
    [expandedBuckets, list, now, rowState, sessionIds, statusFilter, statuses],
  )
  const currentId = panelActive
    ? undefined
    : Object.values(list.byId).find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
  // Bucket membership of every visible row. A drop only means something inside
  // one bucket: the bucket itself is decided by the update clock, so a
  // cross-bucket drop could only shuffle the shared account order invisibly.
  const bucketOf = useMemo(() => {
    const keys = new Map<SessionNode['id'], SessionTimeBucket>()
    for (const group of groups) for (const session of group.sessions) keys.set(session.id, group.key)
    return keys
  }, [groups])
  const rows = useMemo(() => groups.flatMap(group => group.sessions), [groups])
  const [drag, setDrag] = useState<DragState | null>(null)
  const dropCommitted = useRef(false)
  useNativeDragAcceptance(drag !== null)
  const dragBucket = drag === null ? undefined : bucketOf.get(drag.sessionId)
  // The buckets own their order; the row sequence inside one bucket is the
  // shared manual account order filtered by bucket. A drop therefore rewrites
  // that one account order, which also keeps the flat view in step.
  const commitDrag = (activeDrag: DragState, over: NonNullable<DragState['over']>): void => {
    if (dropCommitted.current) return
    dropCommitted.current = true
    setDrag(null)
    if (bucketOf.get(activeDrag.sessionId) !== bucketOf.get(over.id)) return
    const nextOrder = sessionDragOrder(sessionIds, rows, activeDrag, over)
    if (nextOrder !== undefined) setSessionOrder(FLAT_SESSION_ORDER_KEY, nextOrder)
  }
  const rowKeys: string[] = []
  for (const group of groups) {
    rowKeys.push(`bucket:${group.key}`)
    for (const session of group.sessions) rowKeys.push(`session:${session.id}`)
  }
  return (
    <HoverCardGroup className={clsx(css.treeBody, css.wide)}>
      <AnimatedRows
        className={clsx(css.list, css.flatList)}
        role="tree"
        label={t('section.sessions')}
        rowKeys={rowKeys.length === 0 ? ['empty'] : rowKeys}
        ready={list.phase === 'ready' && workspaceReady && drag === null}
        resetKey={animationResetKey}
      >
        {groups.length === 0 && (
          <EmptySessions rowState={rowState} statusFilter={statusFilter} onLeaveArchivedOnly={onLeaveArchivedOnly} t={t} />
        )}
        {groups.map(group => (
          <Fragment key={group.key}>
            <TimeBucketRowItem
              rowKey={group.key}
              label={t(`timeBucket.${group.key}`)}
              count={group.sessionCount}
              expanded={group.expanded}
              onToggle={() => { onToggleBucket(group.key, !group.expanded) }}
            />
            {group.sessions.map((node) => {
              // Only rows of the bucket the drag started in accept it, so the
              // insertion marker never invites a drop the buckets cannot show.
              const active = drag !== null && dragBucket === group.key && drag.pinned === node.pinned
              const half = (side: 'before' | 'after'): 'before' | 'after' => node.blank ? 'after' : side
              return (
                <SessionNodeItem
                  key={node.id}
                  node={node}
                  currentId={currentId}
                  now={now}
                  onOpen={open}
                  onRenameRequest={onSessionRenameRequest}
                  renderSlot={renderSlot}
                  renderFactorySlot={renderFactorySlot}
                  useContextMenu={useContextMenu}
                  useContextMenuTarget={useContextMenuTarget}
                  workspaceLabel={workspaceLabelOf?.(node.id)}
                  tag={(tagsBySession ?? NO_TAGS_BY_SESSION)[node.id]}
                  onReveal={node.id === revealSessionId ? () => { onSessionRevealed(node.id) } : undefined}
                  useSessionAccess={useSessionAccess}
                  drag={{
                    start: () => {
                      dropCommitted.current = false
                      setDrag({ accountKey: FLAT_SESSION_ORDER_KEY, sessionId: node.id, pinned: node.pinned, over: null })
                    },
                    active,
                    marker: drag !== null && active && drag.over?.id === node.id ? drag.over.half : null,
                    hover: (side) => {
                      setDrag((current) => {
                        if (current === null) return current
                        if (bucketOf.get(current.sessionId) !== group.key) {
                          return current.over === null ? current : { ...current, over: null }
                        }
                        const next = { id: node.id, half: half(side) }
                        if (current.over?.id === next.id && current.over.half === next.half) return current
                        return { ...current, over: next }
                      })
                    },
                    drop: (side) => {
                      if (drag === null) return
                      if (bucketOf.get(drag.sessionId) !== group.key) return
                      commitDrag(drag, { id: node.id, half: half(side) })
                    },
                    end: () => {
                      if (drag?.over !== null && drag?.over !== undefined) commitDrag(drag, drag.over)
                      else setDrag(null)
                      dropCommitted.current = false
                    },
                  }}
                  home={home}
                  t={t}
                />
              )
            })}
          </Fragment>
        ))}
      </AnimatedRows>
    </HoverCardGroup>
  )
}

/**
 * The flattened cross-project body, bucketed by tag: named tags in picker
 * order, the untagged bucket last. The tag colour leads its header, so a
 * folded group still says which tag it is. Rows keep the whole width for the
 * title; a Session's tag is the group it sits in. Tags fold from their own
 * header, and rows do not drag here — membership is the tag, not a position.
 */
function TagGroups({
  list, sessionIds, rowState, statusFilter, tags, sessionTags, tagExpansion, onToggleTag,
  workspaceLabelOf,
  onLeaveArchivedOnly, useSessionStatus, useSessionAccess, open, onSessionRenameRequest,
  usePanelInfo, workspaceReady, animationResetKey, revealSessionId, onSessionRevealed,
  renderSlot, renderFactorySlot, useContextMenuTarget, useContextMenu, home, t,
}: Pick<
  SessionTreeProps,
  | 'useSessionStatus'
  | 'useSessionAccess'
  | 'open'
  | 'onSessionRenameRequest'
  | 'renderSlot'
  | 'renderFactorySlot' | 'useContextMenuTarget' | 'useContextMenu'
  | 'usePanelInfo'
  | 'workspaceReady'
  | 'animationResetKey'
  | 'revealSessionId'
  | 'onSessionRevealed'
  | 'onLeaveArchivedOnly'
  | 'home'
  | 't'
> & {
  list: SessionListState
  sessionIds: readonly SessionId[]
  /** Workspace name per Session; absent while the option is off. */
  workspaceLabelOf?: ((id: SessionId) => string | undefined) | undefined
  rowState: SessionRowState
  statusFilter: SessionStatusFilter
  /** Named tags in picker order. */
  tags: readonly TagDefinition[]
  /** Tag id by Session. */
  sessionTags: Readonly<Record<string, string>>
  /** Folded tag keys; an absent key stays open. */
  tagExpansion: Readonly<Record<string, boolean>>
  onToggleTag: (key: string, expanded: boolean) => void
}) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const statuses = useSessionStatus(s => s)
  const now = Date.now()
  const expandedTags = useMemo(
    () => [...tags.map(tag => tag.id), UNTAGGED_TAG_KEY].filter(key => tagExpansion[key] !== false),
    [tagExpansion, tags],
  )
  const untaggedLabel = t('appearance.tag.untagged')
  const colorLabel = useCallback((color: string) => t('appearance.color.' + color), [t])
  const groups = useMemo(
    () => deriveTagGroups(list, sessionIds, rowState, statuses, {
      tags, sessionTags, expandedTags, statusFilter, colorLabel, untaggedLabel,
    }),
    [colorLabel, expandedTags, list, rowState, sessionIds, sessionTags, statusFilter, statuses, tags, untaggedLabel],
  )
  const currentId = panelActive
    ? undefined
    : Object.values(list.byId).find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
  const rowKeys: string[] = []
  for (const group of groups) {
    rowKeys.push(`bucket:${group.key}`)
    for (const session of group.sessions) rowKeys.push(`session:${session.id}`)
  }
  return (
    <HoverCardGroup className={clsx(css.treeBody, css.wide)}>
      <AnimatedRows
        className={clsx(css.list, css.flatList)}
        role="tree"
        label={t('section.sessions')}
        rowKeys={rowKeys.length === 0 ? ['empty'] : rowKeys}
        ready={list.phase === 'ready' && workspaceReady}
        resetKey={animationResetKey}
      >
        {groups.length === 0 && (
          <EmptySessions rowState={rowState} statusFilter={statusFilter} onLeaveArchivedOnly={onLeaveArchivedOnly} t={t} />
        )}
        {groups.map(group => (
          <Fragment key={group.key}>
            <TimeBucketRowItem
              rowKey={group.key}
              label={group.label}
              count={group.sessionCount}
              expanded={group.expanded}
              accent={group.color === undefined ? undefined : sessionColorHex(group.color)}
              onToggle={() => { onToggleTag(group.key, !group.expanded) }}
            />
            {group.sessions.map(node => (
              <SessionNodeItem
                key={node.id}
                node={node}
                currentId={currentId}
                now={now}
                onOpen={open}
                onRenameRequest={onSessionRenameRequest}
                renderSlot={renderSlot}
                renderFactorySlot={renderFactorySlot}
                useContextMenu={useContextMenu}
                useContextMenuTarget={useContextMenuTarget}
                workspaceLabel={workspaceLabelOf?.(node.id)}
                onReveal={node.id === revealSessionId ? () => { onSessionRevealed(node.id) } : undefined}
                useSessionAccess={useSessionAccess}
                home={home}
                t={t}
              />
            ))}
          </Fragment>
        ))}
      </AnimatedRows>
    </HoverCardGroup>
  )
}

/** Status tab: every Session, the working ones, the ones awaiting this user, the ones seen since finishing. */
function StatusTabs({ counts, value, onChange, t }: {
  counts: Readonly<Record<SessionStatusFilter, number>>
  value: SessionStatusFilter
  onChange: (filter: SessionStatusFilter) => void
  t: WorkspaceBrowserProps['t']
}) {
  const tabs: readonly { id: SessionStatusFilter; label: string }[] = [
    { id: 'all', label: t('statusTab.all') },
    { id: 'running', label: t('statusTab.running') },
    { id: 'pending', label: t('statusTab.pending') },
    { id: 'unread', label: t('statusTab.unread') },
  ]
  return (
    <div className={css.statusTabs} role="tablist" aria-label={t('statusTabs.label')}>
      {tabs.map(tab => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={value === tab.id}
          className={clsx(css.statusTab, value === tab.id && css.statusTabActive)}
          onClick={() => { onChange(tab.id) }}
        >
          <span>{tab.label}</span>
          <span className={css.statusTabCount}>{counts[tab.id]}</span>
        </button>
      ))}
    </div>
  )
}

interface RemoteSearchState {
  query: string
  status: 'idle' | 'loading' | 'ready' | 'error'
  items: readonly SessionSearchResultItem[]
  hasMore: boolean
}

/** Flat search body: local metadata matches plus the current Host result page. */
function SearchResults({
  useSessions,
  useSessionStatus,
  open,
  onUnarchive,
  workspaces,
  archivedSessionIds,
  archivedFilter,
  query,
  remote,
  resultLimit,
  usePanelInfo,
  useSessionAccess,
  t,
}: Pick<WorkspaceBrowserProps, 'useSessions' | 'useSessionStatus' | 'open' | 't' | 'usePanelInfo' | 'useSessionAccess'> & {
  workspaces: readonly WorkspaceView[]
  archivedSessionIds: readonly SessionNode['id'][]
  /** Search matches follow the archived filter selected for the list. */
  archivedFilter: ArchivedFilter
  /** Unarchive an archived result row in place. */
  onUnarchive: (id: SessionNode['id']) => void
  query: string
  remote: RemoteSearchState
  resultLimit: number
}) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const list = useSessions(s => s)
  const statuses = useSessionStatus(s => s)
  const currentRemote = remote.query === query
    ? remote
    : { query, status: 'loading' as const, items: [], hasMore: false }
  const results = useMemo(
    () => deriveSearchResults(
      list,
      workspaces,
      query,
      archivedSessionIds,
      archivedFilter,
      statuses,
      currentRemote,
      resultLimit,
    ),
    [list, workspaces, query, archivedSessionIds, archivedFilter, statuses, currentRemote, resultLimit],
  )
  const pending = currentRemote.status === 'loading'
  const currentId = panelActive
    ? undefined
    : Object.values(list.byId).find(session => (session.retainedBy.mainView ?? 0) > 0)?.id

  return (
    <div className={clsx(css.treeBody, css.wide)}>
      <div className={css.list}>
        <div className={css.searchTree} role="tree" aria-label={t('search.results.aria')}>
          {results.items.map(result => (
            <SearchResultItem
              key={result.id}
              result={result}
              currentId={currentId}
              onOpen={open}
              onUnarchive={onUnarchive}
              useSessionAccess={useSessionAccess}
              t={t}
            />
          ))}
        </div>
        {pending && (
          /* Two skeleton rows on an empty list, one when local matches already
             show and only the content hits are outstanding. */
          <div role="status" aria-label={t('search.pending')}>
            {(results.items.length === 0 ? [0, 1] : [0]).map(i => (
              <div key={i} className={css.skeletonRow} aria-hidden="true">
                <span className={css.skeletonDot} />
                <span className={css.skeletonBars}>
                  <span className={css.skeletonBar} />
                  <span className={clsx(css.skeletonBar, css.skeletonBarWide)} />
                </span>
              </div>
            ))}
          </div>
        )}
        {!pending && results.items.length === 0 && (
          <div className={css.empty}>{t('search.noMatches')}</div>
        )}
        {results.hasMore && (
          <div className={css.searchStatus}>
            {t('search.hasMore', { n: resultLimit })}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Render the browsing region.
 * @param props - composed slot props (shell owner share + store + injected actions).
 * @returns the region element tree.
 */
export function WorkspaceBrowser({
  wide,
  usePanelInfo,
  expandSidebar,
  useSectionScroller,
  useSessions,
  useSessionStatus,
  useSessionAccess,
  useWorkspaceAccess,
  useWorkspaces,
  useStore,
  actions,
  startSession,
  open,
  requestSessionRename,
  notifyArchivedNotOpenable,
  renameWorkspace, useWorkspaceActionRequest, settleWorkspaceAction,
  deleteWorkspace,
  insertWorkspaceBefore,
  unarchiveSession,
  createWorkspace,
  searchSessions,
  searchResultLimit,
  useDirectoryFlow,
  useHostInfo,
  useShortcuts,
  useWorkspaceShortcuts,
  requestSearch,
  requestAddWorkspace,
  closeAddWorkspace,
  setDirectoryBusy,
  renderSlot, renderFactorySlot, useContextMenuTarget, useContextMenu,
  t,
}: WorkspaceBrowserProps) {
  const home = useHostInfo(info => info.home)
  const shortcuts = useShortcuts(rows => rows)
  const searchShortcut = shortcuts.find(row => row.id === 'session.search')
  const addShortcut = shortcuts.find(row => row.id === 'workspace.add')
  const shortcutState = useWorkspaceShortcuts(state => state)
  // Ordering remains live while the rail or search replaces the list body.
  const list = useSessions(state => state)
  const storedWorkspaces = useWorkspaces(state => state.items)
  // The resolved name, not `t`, is the memo dependency: the bound seat keeps
  // its identity across a language switch.
  const defaultWorkspaceName = t('workspace.defaultName')
  const workspaces = useMemo(
    () => storedWorkspaces.map(workspace => ({
      ...workspace,
      title: workspaceDisplayTitle(workspace.title, defaultWorkspaceName),
    })),
    [storedWorkspaces, defaultWorkspaceName],
  )
  const workspacePhase = useWorkspaces(state => state.phase)
  const workspaceStreamState = useWorkspaces(state => state.state)
  const archivedSessionIds = useWorkspaces(state => state.archivedSessionIds)
  const pinnedSessionIds = useWorkspaces(state => state.pinnedSessionIds)
  // Live occupancy of this surface's directory-flow hole (the same source the
  // flow reads): a composition without a picking affordance can add nothing.
  const directoryFlowAvailable = useDirectoryFlow(occupied => occupied)
  const groupBy = useStore(s => s.groupBy)
  // Git worktrees are detected once per page for every registered Workspace;
  // the mode just chooses whether their nesting map is rendered.
  const repositoryView = useRepositoryView(workspaces)
  const orderBy = useStore(s => s.orderBy)
  // Persisted view blobs written before the archived filter existed rehydrate
  // without the field; they read as the default hide-archived view.
  const archivedFilter = useStore(s => s.archivedFilter ?? 'default')
  const statusFilter = useStore(s => s.statusFilter ?? 'all')
  const timeBucketExpansion = useStore(s => s.timeBucketExpansion ?? {})
  const textScale = useStore(s => s.textScale ?? 'normal')
  const showWorkspaceName = useStore(s => s.showWorkspaceName === true)
  const hideEmptyWorkspaces = useStore(s => s.hideEmptyWorkspaces === true)
  const workspaceIcons = useStore(s => (s.workspaceIcons ?? NO_APPEARANCE) as Readonly<Record<string, string>>)
  const tags = useStore(s => (s.tags ?? NO_TAGS) as readonly TagDefinition[])
  const sessionTags = useStore(s => (s.sessionTags ?? NO_APPEARANCE) as Readonly<Record<string, string>>)
  const tagExpansion = useStore(s => (s.tagExpansion ?? NO_FOLDS) as Readonly<Record<string, boolean>>)
  // Rows take the tag itself, so the leading tab and the hover-card label
  // resolve once here instead of threading the tag list through every list.
  const tagsBySession = useMemo<Readonly<Record<string, TagDefinition>>>(() => {
    if (tags.length === 0) return NO_TAGS_BY_SESSION
    const byId = new Map(tags.map(tag => [tag.id, tag]))
    const lookup: Record<string, TagDefinition> = {}
    for (const [sessionId, tagId] of Object.entries(sessionTags)) {
      const tag = byId.get(tagId)
      if (tag !== undefined) lookup[sessionId] = tag
    }
    return lookup
  }, [sessionTags, tags])
  // The appearance actions are this plugin's own spin on the shipped action
  // bag, so they arrive past the shipped component's type.
  const appearanceActions = actions as unknown as {
    setWorkspaceIcon?: (workspaceId: string, spec: string | null) => void
    setSessionTag?: (sessionId: string, tagId: string | null) => void
    createTag?: (sessionId: string, name: string, color: string) => void
    updateTag?: (tagId: string, name: string, color: string) => void
    deleteTag?: (tagId: string) => void
  }
  const groupExpansion = useStore(s => s.groupExpansion)
  const sessionOrderByAccount = useStore(s => s.sessionOrderByAccount)
  // Archived sessions are not openable: the row stays visible under the
  // filter but a click explains instead of navigating.
  const guardedOpen = (sessionId: SessionId): void => {
    if (archivedSessionIds.includes(sessionId)) {
      notifyArchivedNotOpenable()
      return
    }
    open(sessionId)
  }
  const leaveArchivedOnly = (): void => { actions.setArchivedFilter('default') }
  const workspaceReady = workspacePhase === 'ready' && workspaceStreamState !== 'loading'
  // Hide only once both streams have a baseline: before the summaries land,
  // every Workspace would look empty and the whole list would flash away.
  const hideEmptyActive = hideEmptyWorkspaces && list.phase === 'ready' && workspaceReady
  const mainSessionId = Object.values(list.byId)
    .find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
  const currentBlank = mainSessionId !== undefined && list.byId[mainSessionId]?.blank === true
    ? mainSessionId
    : undefined
  const ungroupedMemberIds = useMemo(() => {
    const accounted = new Set(workspaces.flatMap(workspace => workspace.sessionIds))
    return list.ids.filter(id => list.byId[id] !== undefined && !accounted.has(id))
  }, [list, workspaces])
  const orderState = useMemo(
    () => ({ pinnedSessionIds, archivedSessionIds }),
    [archivedSessionIds, pinnedSessionIds],
  )
  const rowState = useMemo<SessionRowState>(
    () => ({ ...orderState, archivedFilter }),
    [orderState, archivedFilter],
  )
  const flatMemberIds = useMemo(() => sessionMemberIds(list), [list])
  const orderedWorkspaces = useMemo(() => workspaces.map((workspace) => {
    const memberIds = workspace.sessionIds
    const baseOrder = orderBy === 'updated'
      ? orderByRecency(memberIds, list.byId)
      : reconcileManualOrder(memberIds, sessionOrderByAccount[workspace.workspaceId], list.byId, orderState)
    return {
      ...workspace,
      sessionIds: pinCurrentBlank(
        baseOrder,
        currentBlank !== undefined && memberIds.includes(currentBlank) ? currentBlank : undefined,
      ),
    }
  }), [currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, workspaces])
  const orderedUngroupedSessionIds = useMemo(() => {
    const baseOrder = orderBy === 'updated'
      ? orderByRecency(ungroupedMemberIds, list.byId)
      : reconcileManualOrder(ungroupedMemberIds, sessionOrderByAccount[UNGROUPED_KEY], list.byId, orderState)
    return pinCurrentBlank(
      baseOrder,
      currentBlank !== undefined && ungroupedMemberIds.includes(currentBlank) ? currentBlank : undefined,
    )
  }, [currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, ungroupedMemberIds])
  const orderedFlatSessionIds = useMemo(() => {
    const baseOrder = orderBy === 'updated'
      ? orderByRecency(flatMemberIds, list.byId)
      : reconcileManualOrder(flatMemberIds, sessionOrderByAccount[FLAT_SESSION_ORDER_KEY], list.byId, orderState)
    return pinCurrentBlank(
      baseOrder,
      currentBlank !== undefined && flatMemberIds.includes(currentBlank) ? currentBlank : undefined,
    )
  }, [currentBlank, flatMemberIds, list.byId, orderBy, orderState, sessionOrderByAccount])
  // Status-tab counts ride the same flat membership the tabs filter, so the
  // badge and the resulting list can never disagree.
  const sessionStatuses = useSessionStatus(state => state)
  const statusCounts = useMemo(() => {
    const rows = deriveFlat(list, orderedFlatSessionIds, rowState, sessionStatuses)
    return {
      all: rows.length,
      running: rows.filter(row => matchesStatusFilter(row, 'running')).length,
      pending: rows.filter(row => matchesStatusFilter(row, 'pending')).length,
      unread: rows.filter(row => matchesStatusFilter(row, 'unread')).length,
    }
  }, [list, orderedFlatSessionIds, rowState, sessionStatuses])
  // Workspace names for the flattened views' row context, built only while the
  // option is on: the map is one entry per Session and the default view pays
  // nothing for it.
  const workspaceLabelOf = useMemo(() => {
    if (!showWorkspaceName) return undefined
    const labels = new Map<SessionId, string>()
    for (const workspace of workspaces) {
      for (const id of workspace.sessionIds) labels.set(id, workspace.title)
    }
    return (id: SessionId): string | undefined => labels.get(id)
  }, [workspaces, showWorkspaceName])
  const typeScaleStyle = useMemo<CSSProperties>(() => {
    const preset = TEXT_SCALE_CSS[textScale]
    return {
      '--dsh-sidebar-title-size': preset.title,
      '--dsh-sidebar-title-line': preset.line,
      '--dsh-sidebar-meta-size': preset.meta,
      '--dsh-sidebar-time-size': preset.time,
      '--dsh-sidebar-row-height': preset.row,
      '--dsh-sidebar-row-gap': preset.rowGap,
      '--dsh-sidebar-group-gap': preset.groupGap,
    } as CSSProperties
  }, [textScale])
  const activeSessionOrders = useMemo<Readonly<Record<string, readonly SessionId[]>>>(() => Object.fromEntries([
    ...orderedWorkspaces.map(workspace => [workspace.workspaceId, workspace.sessionIds] as const),
    [UNGROUPED_KEY, orderedUngroupedSessionIds] as const,
    [FLAT_SESSION_ORDER_KEY, orderedFlatSessionIds] as const,
  ]), [orderedFlatSessionIds, orderedUngroupedSessionIds, orderedWorkspaces])
  useEffect(() => {
    if (workspacePhase !== 'ready') return
    actions.retainAccountKeys([
      UNGROUPED_KEY,
      FLAT_SESSION_ORDER_KEY,
      ...workspaces.map(workspace => workspace.workspaceId),
    ])
  }, [actions.retainAccountKeys, workspacePhase, workspaces])
  useEffect(() => {
    if (list.phase !== 'ready' || workspaceReady || orderBy !== 'manual' || currentBlank === undefined) return
    // A first prompt can end blank pinning before the Workspace baseline arrives.
    // Preserve saved members until that baseline can establish departures.
    const changed: Record<string, readonly string[]> = {}
    for (const [key, ids] of Object.entries(activeSessionOrders)) {
      if (key !== FLAT_SESSION_ORDER_KEY && workspacePhase !== 'ready') continue
      const saved = sessionOrderByAccount[key] ?? []
      if (ids[0] !== currentBlank || saved[0] === currentBlank) continue
      changed[key] = [currentBlank, ...saved.filter(id => id !== currentBlank)]
    }
    if (Object.keys(changed).length > 0) actions.syncSessionOrders(changed)
  }, [
    actions.syncSessionOrders,
    activeSessionOrders,
    currentBlank,
    list.phase,
    orderBy,
    sessionOrderByAccount,
    workspacePhase,
    workspaceReady,
  ])
  useEffect(() => {
    if (list.phase !== 'ready' || !workspaceReady || orderBy !== 'manual' || currentBlank === undefined) return
    const moved = Object.entries(activeSessionOrders).some(([key, ids]) =>
      ids[0] === currentBlank && sessionOrderByAccount[key]?.[0] !== currentBlank)
    if (moved) actions.syncSessionOrders(activeSessionOrders)
  }, [
    actions.syncSessionOrders,
    activeSessionOrders,
    currentBlank,
    list.phase,
    orderBy,
    sessionOrderByAccount,
    workspaceReady,
  ])
  const saveSessionOrder = (accountKey: string, order: readonly string[]): void => {
    actions.setSessionOrder(accountKey, order, activeSessionOrders)
  }
  // The query outlives the tree and the input (both wide-only) so collapsing
  // does not silently drop an in-progress filter.
  const [query, setQuery] = useState('')
  const [searchExpanded, setSearchExpanded] = useState(false)
  const [searchSpacingMotionEnabled, setSearchSpacingMotionEnabled] = useState(false)
  const [searchOnExpand, setSearchOnExpand] = useState(false)
  const [lastSearchRequest, setLastSearchRequest] = useState(0)
  // Search state must commit before the effect expands the shell's external store.
  if (lastSearchRequest !== shortcutState.searchRequest) {
    setLastSearchRequest(shortcutState.searchRequest)
    if (shortcutState.searchRequest !== 0) {
      setSearchExpanded(true)
      setSearchSpacingMotionEnabled(wide)
      if (!wide) setSearchOnExpand(true)
    }
  }
  // Search gestures animate spacing; entering wide layout from the rail lands at its final geometry.
  if (!wide && searchSpacingMotionEnabled) setSearchSpacingMotionEnabled(false)
  const changeSearchExpanded = (expanded: boolean): void => {
    setSearchSpacingMotionEnabled(wide)
    setSearchExpanded(expanded)
  }
  const [revealSessionId, setRevealSessionId] = useState<SessionId | undefined>(undefined)
  const normalizedQuery = sanitizeSearchQuery(query).trim()
  const [remoteSearch, setRemoteSearch] = useState<RemoteSearchState>({
    query: '',
    status: 'idle',
    items: [],
    hasMore: false,
  })
  const searchRoot = useRef<HTMLDivElement | null>(null)
  const searchInput = useRef<HTMLInputElement | null>(null)
  // The list area is this section's own vertical scroller; the sidebar hands wheel
  // scrolling over its viewport to it once the navigation has moved away.
  const { bindScrollerRef } = useSectionScroller()
  const focusSearch = useCallback(() => {
    searchInput.current?.focus({ preventScroll: true })
  }, [])
  // Section-header ＋ opens the picker menu (same popover in wide and rail
  // states; the menu anchors on this button).
  const wsPickerOpen = shortcutState.addRequested
  const wsPlusRef = useRef<HTMLButtonElement>(null)
  const workspaceActionRequest = useWorkspaceActionRequest(value => value)

  const openSearchResult = (sessionId: SessionId): void => {
    if (archivedSessionIds.includes(sessionId)) {
      notifyArchivedNotOpenable()
      return
    }
    setRevealSessionId(sessionId)
    setQuery('')
    changeSearchExpanded(false)
    open(sessionId)
  }
  const acknowledgeSessionReveal = (sessionId: SessionId): void => {
    setRevealSessionId(current => current === sessionId ? undefined : current)
  }
  useEffect(() => {
    if (normalizedQuery !== '') setRevealSessionId(undefined)
  }, [normalizedQuery])

  // Rail search = expand + land in the search box: the flag arms before the
  // expand request; once the shell flips wide the input mounts and takes focus.
  useEffect(() => {
    if (wide && searchOnExpand) {
      const timer = window.setTimeout(() => {
        focusSearch()
        setSearchOnExpand(false)
      }, EXPAND_SLIDE_MS)
      return () => { window.clearTimeout(timer) }
    }
  }, [wide, searchOnExpand, focusSearch])
  useEffect(() => {
    if (shortcutState.searchRequest === 0) return
    closeAddWorkspace()
    if (!wide || searchInput.current?.closest('[inert]')) {
      setSearchOnExpand(true)
      expandSidebar()
    } else focusSearch()
  }, [shortcutState.searchRequest, focusSearch])

  useEffect(() => {
    if (!wide || !searchExpanded || searchOnExpand) return
    focusSearch()
  }, [wide, searchExpanded, searchOnExpand, focusSearch])

  // Outside-click dismissal stays off while the rail gesture is in flight
  // (searchOnExpand): the rail click flips the shell wide and mounts this
  // listener during its own dispatch, then keeps bubbling to document with
  // the now-unmounted rail button as its target — outside searchRoot, so the
  // listener would dismiss the search that click just opened.
  useEffect(() => {
    if (!wide || !searchExpanded || searchOnExpand) return
    const onClick = (event: MouseEvent): void => {
      if (!(event.target instanceof Node) || searchRoot.current?.contains(event.target) === true) return
      searchInput.current?.blur()
      if (normalizedQuery !== '') return
      changeSearchExpanded(false)
    }
    document.addEventListener('click', onClick)
    return () => { document.removeEventListener('click', onClick) }
  }, [normalizedQuery, wide, searchExpanded, searchOnExpand])

  useEffect(() => {
    if (normalizedQuery === '') {
      setRemoteSearch({ query: '', status: 'idle', items: [], hasMore: false })
      return
    }
    const controller = new AbortController()
    setRemoteSearch({
      query: normalizedQuery,
      status: 'loading',
      items: [],
      hasMore: false,
    })
    const timer = window.setTimeout(() => {
      searchSessions(normalizedQuery, controller.signal).then((result) => {
        if (controller.signal.aborted) return
        setRemoteSearch({
          query: normalizedQuery,
          status: 'ready',
          items: result.items,
          hasMore: result.hasMore,
        })
      }).catch(() => {
        if (controller.signal.aborted) return
        setRemoteSearch({
          query: normalizedQuery,
          status: 'error',
          items: [],
          hasMore: false,
        })
      })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [normalizedQuery, searchSessions])

  // The search results' restore button; the row actions own the rest of the
  // Session verbs as slot entries.
  const onSessionUnarchive = (sessionId: SessionNode['id']) => {
    unarchiveSession(sessionId).catch((reason: unknown) => {
      console.warn('session unarchive rejected:', reason)
    })
  }
  return (
    <div className={clsx(css.root, !wide && css.rail)} style={typeScaleStyle}>
      <div className={clsx(css.sectionHeader, wide && searchSpacingMotionEnabled && css.searchSpacingMotion)} data-sidebar-workspace-header="">
        {wide && (
          <span className={clsx(css.sectionLabel, css.wide, searchExpanded && css.sectionLabelHidden)}>
            {groupBy === 'flat' || groupBy === 'time' ? t('section.sessions') : t('section.workspaces')}
          </span>
        )}
        {wide && (
          <div className={clsx(css.searchSlot, searchExpanded && css.searchSlotExpanded)}>
            <div
              ref={searchRoot}
              className={clsx(css.search, searchExpanded && css.searchExpanded)}
              onClick={() => {
                closeAddWorkspace()
                changeSearchExpanded(true)
                focusSearch()
              }}
            >
              <Tooltip label={t('search')} shortcutKeys={searchShortcut?.keys} side="bottom" delayMs={500} disabled={searchExpanded} portal>
                <button
                  type="button"
                  className={css.searchButton}
                  aria-label={t('search.sessions.aria')}
                  aria-keyshortcuts={searchShortcut?.aria}
                  aria-expanded={searchExpanded}
                  onClick={() => {
                    requestSearch()
                  }}
                >
                  <IconSearchOutlineRegular size={searchExpanded ? 11 : 14} />
                </button>
              </Tooltip>
              <input
                ref={searchInput}
                className={css.searchInput}
                type="text"
                placeholder={t('search.placeholder')}
                maxLength={SEARCH_QUERY_MAX_CODE_UNITS}
                value={query}
                tabIndex={searchExpanded ? 0 : -1}
                onChange={(e) => { setQuery(sanitizeSearchQuery(e.target.value)) }}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return
                  setQuery('')
                  changeSearchExpanded(false)
                }}
              />
              {searchExpanded && (
                <button
                  type="button"
                  className={css.clearButton}
                  aria-label={t('search.clear')}
                  onClick={(e) => {
                    e.stopPropagation()
                    setQuery('')
                    changeSearchExpanded(false)
                  }}
                >
                  <IconCloseFillRegular />
                </button>
              )}
            </div>
          </div>
        )}
        <div className={clsx(css.headerActions, wide && searchExpanded && css.headerActionsHidden)}>
          {wide && (
            <ViewOptionsMenu
              groupBy={groupBy}
              orderBy={orderBy}
              archivedFilter={archivedFilter}
              textScale={textScale}
              showWorkspaceName={showWorkspaceName}
              hideEmptyWorkspaces={hideEmptyWorkspaces}
              onGroupPick={actions.setGroupBy}
              onOrderPick={(mode) => { actions.setOrderBy(mode, activeSessionOrders) }}
              onArchivedFilterPick={actions.setArchivedFilter}
              onTextScalePick={actions.setTextScale}
              onShowWorkspaceNameToggle={actions.setShowWorkspaceName}
              onHideEmptyWorkspacesToggle={actions.setHideEmptyWorkspaces}
              t={t}
            />
          )}
          {/* Adding is the button's one action, so a composition with no
              picking affordance has nothing to offer here: the region hides the
              button rather than leaving a dead one in the header. */}
          {directoryFlowAvailable && (
            <Tooltip label={t('workspace.add')} shortcutKeys={addShortcut?.keys} side="bottom" delayMs={500} portal>
              <button
                ref={wsPlusRef}
                type="button"
                className={css.iconButton}
                aria-label={t('workspace.add')}
                aria-keyshortcuts={addShortcut?.aria}
                onClick={() => {
                  requestAddWorkspace()
                }}
              >
                <IconProjectAddOutlineRegular size={wide ? 16 : 18} />
              </button>
            </Tooltip>
          )}
        </div>
        {/* Add flow + its error dialog (same package — direct composition). */}
        <WorkspacePickFlow
          t={t}
          open={wsPickerOpen}
          anchorRef={wsPlusRef}
          useWorkspaces={useWorkspaces}
          createWorkspace={createWorkspace}
          useDirectoryFlow={useDirectoryFlow}
          renderDirectoryFlow={owner => renderSlot('sidebar.workspaces.directoryFlow', owner)}
          addOnly
          onBusyChange={setDirectoryBusy}
          side="right"
          onPick={(workspaceId) => {
            closeAddWorkspace()
            startSession(workspaceId, { clearPreviousDraft: false })
          }}
          onClose={() => { closeAddWorkspace() }}
        />
      </div>

      {/* Status tabs narrow every body mode, so they sit between the header
          and the list rather than inside any one view. */}
      {wide && !searchExpanded && normalizedQuery === '' && (
        <StatusTabs counts={statusCounts} value={statusFilter} onChange={actions.setStatusFilter} t={t} />
      )}

      {/* The collapsed rail keeps search as its own 36px control. */}
      {!wide && <div className={css.search}>
        <Tooltip label={t('search')} shortcutKeys={searchShortcut?.keys} portal>
          <button
            type="button"
            className={css.searchButton}
            aria-label={t('search.sessions.aria')}
            aria-keyshortcuts={searchShortcut?.aria}
            onClick={() => {
              requestSearch()
            }}
          >
            <IconSearchOutlineRegular size={18} />
          </button>
        </Tooltip>
      </div>}

      {/* Always-mounted seat keeps the region's flex slot while the list
          itself is wide-only. */}
      <div ref={wide ? bindScrollerRef : undefined} className={css.listArea} data-sidebar-list-area="">
        {wide && (normalizedQuery !== ''
          ? (
            <SearchResults
              usePanelInfo={usePanelInfo}
              useSessionAccess={useSessionAccess}
              useSessions={useSessions}
              useSessionStatus={useSessionStatus}
              open={openSearchResult}
              onUnarchive={onSessionUnarchive}
              workspaces={workspaces}
              archivedSessionIds={archivedSessionIds}
              archivedFilter={archivedFilter}
              query={normalizedQuery}
              remote={remoteSearch}
              resultLimit={searchResultLimit}
              t={t}
            />
          )
          : groupBy === 'time'
            ? (
              <TimeGroups
                useSessionAccess={useSessionAccess}
                usePanelInfo={usePanelInfo}
                list={list}
                sessionIds={orderedFlatSessionIds}
                rowState={rowState}
                statusFilter={statusFilter}
                workspaceLabelOf={workspaceLabelOf}
                tagsBySession={tagsBySession}
                bucketExpansion={timeBucketExpansion}
                onToggleBucket={actions.setTimeBucketExpanded}
                onLeaveArchivedOnly={leaveArchivedOnly}
                setSessionOrder={saveSessionOrder}
                workspaceReady={workspaceReady}
                animationResetKey={`${groupBy}/${orderBy}/${archivedFilter}/${statusFilter}`}
                useSessionStatus={useSessionStatus}
                open={guardedOpen}
                onSessionRenameRequest={requestSessionRename}
                renderSlot={renderSlot}
                renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
                useContextMenuTarget={useContextMenuTarget}
                revealSessionId={revealSessionId}
                onSessionRevealed={acknowledgeSessionReveal}
                home={home}
                t={t}
              />
            )
            : groupBy === 'tag'
              ? (
                <TagGroups
                  useSessionAccess={useSessionAccess}
                  usePanelInfo={usePanelInfo}
                  list={list}
                  sessionIds={orderedFlatSessionIds}
                  rowState={rowState}
                  statusFilter={statusFilter}
                  tags={tags}
                  sessionTags={sessionTags}
                  tagExpansion={tagExpansion}
                  onToggleTag={actions.setTagExpanded}
                  workspaceLabelOf={workspaceLabelOf}
                  onLeaveArchivedOnly={leaveArchivedOnly}
                  workspaceReady={workspaceReady}
                  animationResetKey={`${groupBy}/${orderBy}/${archivedFilter}/${statusFilter}`}
                  useSessionStatus={useSessionStatus}
                  open={guardedOpen}
                  onSessionRenameRequest={requestSessionRename}
                  renderSlot={renderSlot}
                  renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
                  useContextMenuTarget={useContextMenuTarget}
                  revealSessionId={revealSessionId}
                  onSessionRevealed={acknowledgeSessionReveal}
                  home={home}
                  t={t}
                />
              )
              : groupBy === 'flat'
              ? (
                <FlatList
                  useSessionAccess={useSessionAccess}
                  usePanelInfo={usePanelInfo}
                  list={list}
                  sessionIds={orderedFlatSessionIds}
                  rowState={rowState}
                  statusFilter={statusFilter}
                  workspaceLabelOf={workspaceLabelOf}
                  tagsBySession={tagsBySession}
                  onLeaveArchivedOnly={leaveArchivedOnly}
                  workspaceReady={workspaceReady}
                  animationResetKey={`${groupBy}/${orderBy}/${archivedFilter}/${statusFilter}`}
                  useSessionStatus={useSessionStatus}
                  open={guardedOpen}
                  onSessionRenameRequest={requestSessionRename}
                  renderSlot={renderSlot}
                  renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
                  useContextMenuTarget={useContextMenuTarget}
                  setSessionOrder={saveSessionOrder}
                  revealSessionId={revealSessionId}
                  onSessionRevealed={acknowledgeSessionReveal}
                  home={home}
                  t={t}
                />
              )
              : (
                <SessionTree
                  useSessionAccess={useSessionAccess}
                  useWorkspaceAccess={useWorkspaceAccess}
                  usePanelInfo={usePanelInfo}
                  list={list}
                  shortcuts={shortcuts}
                  useSessionStatus={useSessionStatus}
                  onSessionRenameRequest={requestSessionRename}
                  renderSlot={renderSlot}
                  renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
                  useContextMenuTarget={useContextMenuTarget}
                  workspaces={orderedWorkspaces}
                  ungroupedSessionIds={orderedUngroupedSessionIds}
                  workspaceReady={workspaceReady}
                  workspaceIcons={workspaceIcons}
                  tagsBySession={tagsBySession}
                  nestWorkspaces={groupBy === 'workspace-tree' || groupBy === 'repository'}
                  hideEmptyWorkspaces={hideEmptyActive}
                  setHideEmptyWorkspaces={actions.setHideEmptyWorkspaces}
                  gitParents={groupBy === 'repository' ? repositoryView.parents : undefined}
                  gitInfos={groupBy === 'repository' ? repositoryView.infos : undefined}
                  animationResetKey={`${groupBy}/${orderBy}/${archivedFilter}/${statusFilter}`}
                  statusFilter={statusFilter}
                  groupExpansion={groupExpansion}
                  setGroupExpanded={actions.setGroupExpanded}
                  setSessionOrder={saveSessionOrder}
                  rowState={rowState}
                  onLeaveArchivedOnly={leaveArchivedOnly}
                  startSession={startSession}
                  open={guardedOpen}
                  insertWorkspaceBefore={insertWorkspaceBefore}
                  revealSessionId={revealSessionId}
                  onSessionRevealed={acknowledgeSessionReveal}
                  home={home}
                  t={t}
                />
              ))}
      </div>

      {workspaceActionRequest !== null && <WorkspaceDialogs key={`${workspaceActionRequest.action}/${workspaceActionRequest.workspaceId}`}
        request={workspaceActionRequest} workspaces={workspaces} renameWorkspace={renameWorkspace} deleteWorkspace={deleteWorkspace}
        settleWorkspaceAction={settleWorkspaceAction} t={t} />}

      <AppearanceDialogs
        t={t}
        workspaceIcons={workspaceIcons}
        tags={tags}
        sessionTags={sessionTags}
        onWorkspaceIcon={(workspaceId, spec) => { appearanceActions.setWorkspaceIcon?.(workspaceId, spec) }}
        onAssignTag={(sessionId, tagId) => { appearanceActions.setSessionTag?.(sessionId, tagId) }}
        onCreateTag={(sessionId, name, color) => { appearanceActions.createTag?.(sessionId, name, color) }}
        onUpdateTag={(tagId, name, color) => { appearanceActions.updateTag?.(tagId, name, color) }}
        onDeleteTag={tagId => { appearanceActions.deleteTag?.(tagId) }}
      />
    </div>
  )
}
