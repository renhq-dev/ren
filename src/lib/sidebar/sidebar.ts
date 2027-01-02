import type { Thread, Location } from "../daemon/domain";
import {
  hostIdFromKey,
  type HostId,
  type HostIdInput,
  type HostKeyInput,
  type HostKey,
} from "../daemon/hostRef";
import {
  applyThreadStatusFloors,
  compareIsoDesc,
  threadDisplayName,
  getThreadStatusKind,
  readParentThreadId,
  statusRank,
  type ThreadStatusFloors,
  type ThreadStatusKind,
} from "../daemon/threads";

import {
  locationKey,
  type NewThreadLocation,
  type HarnessDraftPref,
  type ProjectDefault,
  type ProjectLocationMode,
  type SidebarFolder,
  type SidebarSortMode,
  type SidebarState,
} from "@ren/protocol/ren/sidebar";

export type {
  HarnessDraftPref,
  ProjectDefault,
  SidebarSortMode,
  SidebarState,
} from "@ren/protocol/ren/sidebar";

export function addSidebarFolder(
  state: SidebarState,
  name: string,
  id = crypto.randomUUID().slice(0, 8),
): { state: SidebarState; folder: SidebarFolder | null } {
  const trimmed = name.trim().slice(0, 48);
  if (!trimmed) return { state, folder: null };
  const existing = state.folders.find((f) => f.id === id);
  if (existing) return { state, folder: existing };
  const folder: SidebarFolder = { id, name: trimmed };
  return {
    folder,
    state: {
      ...state,
      folders: [...state.folders, folder],
    },
  };
}

export function renameSidebarFolder(
  state: SidebarState,
  folderId: string,
  name: string,
): SidebarState {
  const trimmed = name.trim().slice(0, 48);
  if (!trimmed || !state.folders.some((f) => f.id === folderId)) return state;
  return {
    ...state,
    folders: state.folders.map((f) => (f.id === folderId ? { ...f, name: trimmed } : f)),
  };
}

export function deleteSidebarFolder(state: SidebarState, folderId: string): SidebarState {
  const nextThreadFolders: Record<string, string> = {};
  for (const [threadId, fid] of Object.entries(state.agentFolders)) {
    if (fid !== folderId) nextThreadFolders[threadId] = fid;
  }
  return {
    ...state,
    folders: state.folders.filter((f) => f.id !== folderId),
    agentFolders: nextThreadFolders,
  };
}

export interface FolderMovePlacement {
  beforeFolderId: string | null;
  afterFolderId: string | null;
  prefer: "before" | "after";
}

export function resolveFolderMovePlacement(
  folders: readonly SidebarFolder[],
  folderId: string,
  toIndex: number,
): FolderMovePlacement | null {
  if (!Number.isFinite(toIndex) || folders.length < 2) return null;
  const fromIndex = folders.findIndex((f) => f.id === folderId);
  if (fromIndex === -1) return null;
  const clamped = Math.max(0, Math.min(folders.length - 1, Math.trunc(toIndex)));
  if (clamped === fromIndex) return null;
  const rest = folders.filter((f) => f.id !== folderId);
  return {
    beforeFolderId: rest[clamped]?.id ?? null,
    afterFolderId: rest[clamped - 1]?.id ?? null,
    prefer: clamped < fromIndex ? "before" : "after",
  };
}

export function moveSidebarFolder(
  state: SidebarState,
  folderId: string,
  placement: FolderMovePlacement,
): SidebarState {
  if (state.folders.length < 2) return state;
  const fromIndex = state.folders.findIndex((f) => f.id === folderId);
  if (fromIndex === -1) return state;
  const rest = state.folders.filter((f) => f.id !== folderId);
  const resolveBefore = (): number | null => {
    if (placement.beforeFolderId === null) return rest.length;
    const idx = rest.findIndex((f) => f.id === placement.beforeFolderId);
    return idx !== -1 ? idx : null;
  };
  const resolveAfter = (): number | null => {
    if (placement.afterFolderId === null) return 0;
    const idx = rest.findIndex((f) => f.id === placement.afterFolderId);
    return idx !== -1 ? idx + 1 : null;
  };
  const targetIndex =
    placement.prefer === "before"
      ? (resolveBefore() ?? resolveAfter())
      : (resolveAfter() ?? resolveBefore());
  const moving = state.folders[fromIndex];
  if (!moving || targetIndex === null || targetIndex === fromIndex) return state;
  rest.splice(targetIndex, 0, moving);
  return { ...state, folders: rest };
}

export function moveThreadToFolder(
  state: SidebarState,
  threadId: HostKeyInput,
  folderId: string | null,
): SidebarState {
  if (folderId === null) {
    if (!Object.hasOwn(state.agentFolders, threadId)) return state;
    const next = { ...state.agentFolders };
    delete next[threadId];
    return { ...state, agentFolders: next };
  }
  if (!state.folders.some((f) => f.id === folderId)) return state;
  if (state.agentFolders[threadId] === folderId) return state;
  return { ...state, agentFolders: { ...state.agentFolders, [threadId]: folderId } };
}

export function setThreadPinned(
  state: SidebarState,
  threadId: HostKeyInput,
  pinned: boolean,
): SidebarState {
  const exists = state.pinnedIds.includes(threadId);
  if (pinned && !exists) return { ...state, pinnedIds: [...state.pinnedIds, threadId] };
  if (!pinned && exists) {
    return { ...state, pinnedIds: state.pinnedIds.filter((id) => id !== threadId) };
  }
  return state;
}

export function moveAndUnpinThread(
  state: SidebarState,
  threadId: HostKeyInput,
  folderId: string | null,
): SidebarState {
  if (folderId !== null && !state.folders.some((f) => f.id === folderId)) return state;
  return setThreadPinned(moveThreadToFolder(state, threadId, folderId), threadId, false);
}

export function setThreadUnread(
  state: SidebarState,
  threadId: HostKeyInput,
  unread: boolean,
): SidebarState {
  const exists = state.unreadIds.includes(threadId);
  if (unread && !exists) {
    return { ...state, unreadIds: [...state.unreadIds, threadId] };
  }
  if (!unread && exists) {
    return { ...state, unreadIds: state.unreadIds.filter((id) => id !== threadId) };
  }
  return state;
}

export function setSidebarSortMode(state: SidebarState, sortMode: SidebarSortMode): SidebarState {
  return { ...state, sortMode };
}

export function landDetachedThread(state: SidebarState, threadId: HostKeyInput): SidebarState {
  return {
    ...moveThreadToFolder(state, threadId, null),
    pinnedIds: state.pinnedIds.filter((id) => id !== threadId),
  };
}

export const DEFAULT_PROJECT_LOCATION: ProjectLocationMode = "worktree";

export interface ProjectLocationDefaults {
  defaultProjectId: string | null;
  locations: Record<string, ProjectLocationMode>;
  setDefaultProject: (projectId: string | null) => void;
  setProjectLocation: (projectId: string, mode: ProjectLocationMode) => void;
}

export function setDefaultProject(state: SidebarState, projectId: string | null): SidebarState {
  const id = projectId?.trim() || undefined;
  if (state.defaultProjectId === id) return state;
  if (id) return { ...state, defaultProjectId: id };
  const { defaultProjectId: _, ...rest } = state;
  return rest;
}

export function setProjectLocation(
  state: SidebarState,
  projectId: string,
  mode: ProjectLocationMode,
): SidebarState {
  const id = projectId.trim();
  if (!id || (state.projectLocationDefaults?.[id] ?? DEFAULT_PROJECT_LOCATION) === mode)
    return state;
  const { projectLocationDefaults, ...rest } = state;
  const next = { ...projectLocationDefaults };
  if (mode === "main") next[id] = mode;
  else delete next[id];
  return Object.keys(next).length ? { ...rest, projectLocationDefaults: next } : rest;
}

export function clearProjectDefaults(state: SidebarState, projectId: string): SidebarState {
  const next = setProjectLocation(setProjectDefault(state, projectId, null), projectId, "worktree");
  return next.defaultProjectId === projectId ? setDefaultProject(next, null) : next;
}

export function sameProjectDefault(
  a: ProjectDefault | null | undefined,
  b: ProjectDefault | null | undefined,
): boolean {
  return a?.profileId === b?.profileId;
}

export function setProjectDefault(
  state: SidebarState,
  projectId: string,
  value: ProjectDefault | null,
): SidebarState {
  const id = projectId.trim();
  if (!id) return state;
  const profileId = value?.profileId.trim();
  const clean: ProjectDefault | null = profileId ? { kind: "profile", profileId } : null;
  const current = state.projectDefaults ?? {};
  if (sameProjectDefault(current[id], clean)) return state;
  const next = { ...current };
  if (clean) next[id] = clean;
  else delete next[id];
  if (Object.keys(next).length > 0) return { ...state, projectDefaults: next };
  const { projectDefaults: _, ...rest } = state;
  return rest;
}

export interface NewThreadChoiceInput {
  location: NewThreadLocation | null;
  threadId?: HostKeyInput | null;
  folderId?: string | null;
  harness?: string | null;
  pref?: HarnessDraftPref | null;
}

export function recordNewThreadChoice(
  state: SidebarState,
  input: NewThreadChoiceInput,
): SidebarState {
  let next = state;
  const validFolder =
    input.folderId && state.folders.some((f) => f.id === input.folderId) ? input.folderId : null;
  if (input.threadId && validFolder) {
    next = moveThreadToFolder(next, input.threadId, validFolder);
  }
  const recentLocation = input.location;
  const recentLocations = recentLocation
    ? [
        recentLocation,
        ...next.recentDestinations.filter((d) => locationKey(d) !== locationKey(recentLocation)),
      ].slice(0, 8)
    : next.recentDestinations;
  const harnessId = input.harness?.trim();
  if (harnessId && input.pref) {
    next = recordHarnessPref(next, harnessId, input.pref);
  } else if (harnessId) {
    next = { ...next, lastProvider: harnessId };
  }
  return {
    ...next,
    recentDestinations: recentLocations,
  };
}

export function recordHarnessPref(
  state: SidebarState,
  harnessId: string,
  pref: HarnessDraftPref,
): SidebarState {
  const cleanHarnessId = harnessId.trim();
  if (!cleanHarnessId) return state;
  return {
    ...state,
    lastProvider: cleanHarnessId,
    providerPrefs: {
      ...state.providerPrefs,
      [cleanHarnessId]: pref,
    },
  };
}

export interface SidebarNode {
  thread: Thread;
  location: Location | null;
  parentId: HostKey | null;
  contextLabel: string | null;
  ownStatus: ThreadStatusKind;
  effectiveStatus: ThreadStatusKind;
  latestActivityAt: string;
  children: SidebarNode[];
}

export interface SidebarFolderGroup {
  folder: SidebarFolder;
  nodes: SidebarNode[];
}

export type SidebarSectionKey = keyof SidebarSections;

type SidebarVisibilityInput = Record<SidebarSectionKey, number>;

interface SidebarVisibility extends Record<SidebarSectionKey, boolean> {
  sortOn: SidebarSectionKey | null;
  newFolderOn: SidebarSectionKey | null;
  empty: boolean;
}

export function resolveSidebarVisibility(input: SidebarVisibilityInput): SidebarVisibility {
  const pinned = input.pinned > 0;
  const folders = input.folders > 0;
  const inbox = input.inbox > 0;
  const sortOn: SidebarSectionKey | null = pinned
    ? "pinned"
    : folders
      ? "folders"
      : inbox
        ? "inbox"
        : null;
  const newFolderOn: SidebarSectionKey | null = folders ? "folders" : sortOn;
  return { pinned, folders, inbox, sortOn, newFolderOn, empty: !pinned && !folders && !inbox };
}

export interface SidebarSections {
  pinned: SidebarNode[];
  inbox: SidebarNode[];
  folders: SidebarFolderGroup[];
}

export interface SearchableSidebarSections extends SidebarSections {
  held?: SidebarNode[];
}

export interface BuiltSidebarSections extends SearchableSidebarSections {
  bucketOrder: SidebarSections;
  leadThreadId: HostKeyInput | null;
  nodeById: ReadonlyMap<HostKeyInput, SidebarNode>;
}

interface SidebarBuildOptions extends ThreadStatusFloors {
  leadThreadId?: HostKeyInput | null;
  primaryHostId?: HostIdInput | null;
  isParentHostUnavailable?: (hostId: HostId) => boolean;
  selectedThreadId?: HostKeyInput | null;
  getSelectedThreadId?: () => HostKeyInput | null;
  previousSections?: BuiltSidebarSections | undefined;
}

export interface LockedFocusTier {
  threadId: HostKeyInput;
  rank: number;
}

export function sortSubagents(subagents: readonly SidebarNode[]): SidebarNode[] {
  return subagents.toSorted((a, b) => compareIsoDesc(a.thread.createdAt, b.thread.createdAt));
}

function rollUpStatus(own: ThreadStatusKind, subagents: readonly SidebarNode[]): ThreadStatusKind {
  if (own === "needs_input" || subagents.some((c) => c.effectiveStatus === "needs_input")) {
    return "needs_input";
  }
  if (own === "failed" || subagents.some((c) => c.effectiveStatus === "failed")) {
    return "failed";
  }
  return own;
}

function computeRollups(node: SidebarNode): void {
  let latest = node.thread.updatedAt;

  for (const subagent of node.children) {
    computeRollups(subagent);
    if (subagent.latestActivityAt > latest) latest = subagent.latestActivityAt;
  }

  node.effectiveStatus = rollUpStatus(node.ownStatus, node.children);
  node.latestActivityAt = latest;
}

function lastPromptedAt(thread: Thread): string {
  return thread.lastUserMessageAt ?? thread.createdAt;
}

const NAME_ORDER = new Intl.Collator(undefined, { sensitivity: "base" });

function compareNodes(
  a: SidebarNode,
  b: SidebarNode,
  mode: SidebarSortMode,
  lockedFocusTier: LockedFocusTier | null,
): number {
  if (mode === "name") {
    return NAME_ORDER.compare(threadDisplayName(a.thread), threadDisplayName(b.thread));
  }
  if (mode === "attention") {
    const aRank =
      lockedFocusTier && lockedFocusTier.threadId === a.thread.id
        ? lockedFocusTier.rank
        : statusRank(a.effectiveStatus);
    const bRank =
      lockedFocusTier && lockedFocusTier.threadId === b.thread.id
        ? lockedFocusTier.rank
        : statusRank(b.effectiveStatus);
    if (aRank !== bRank) return aRank - bRank;
    return compareIsoDesc(lastPromptedAt(a.thread), lastPromptedAt(b.thread));
  }
  return compareIsoDesc(a.latestActivityAt, b.latestActivityAt);
}

function sortChildren(nodes: readonly SidebarNode[], mode: SidebarSortMode): void {
  for (const node of nodes) {
    if (node.children.length < 2) continue;
    node.children.sort((a, b) => compareNodes(a, b, mode, null));
    sortChildren(node.children, mode);
  }
}

function sameNodeArray(a: readonly SidebarNode[], b: readonly SidebarNode[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameSidebarNode(prev: SidebarNode, next: SidebarNode): boolean {
  return (
    prev.thread === next.thread &&
    prev.location === next.location &&
    prev.parentId === next.parentId &&
    prev.contextLabel === next.contextLabel &&
    prev.ownStatus === next.ownStatus &&
    prev.effectiveStatus === next.effectiveStatus &&
    prev.latestActivityAt === next.latestActivityAt &&
    sameNodeArray(prev.children, next.children)
  );
}

function reconcileSidebarNode(
  node: SidebarNode,
  previousNodes: ReadonlyMap<HostKeyInput, SidebarNode>,
  nodeById: Map<HostKeyInput, SidebarNode>,
): SidebarNode {
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    if (child) node.children[i] = reconcileSidebarNode(child, previousNodes, nodeById);
  }
  const prev = previousNodes.get(node.thread.id);
  const chosen = prev && sameSidebarNode(prev, node) ? prev : node;
  nodeById.set(chosen.thread.id, chosen);
  return chosen;
}

function reuseSections(prev: SidebarSections | undefined, next: SidebarSections): SidebarSections {
  if (!prev) return next;
  const pinned = sameNodeArray(prev.pinned, next.pinned) ? prev.pinned : next.pinned;
  const inbox = sameNodeArray(prev.inbox, next.inbox) ? prev.inbox : next.inbox;
  let foldersChanged = prev.folders.length !== next.folders.length;
  const folders: SidebarFolderGroup[] = [];
  for (let i = 0; i < next.folders.length; i++) {
    const nextGroup = next.folders[i];
    if (!nextGroup) continue;
    const prevGroup = prev.folders[i];
    if (
      prevGroup &&
      prevGroup.folder.id === nextGroup.folder.id &&
      prevGroup.folder.name === nextGroup.folder.name &&
      sameNodeArray(prevGroup.nodes, nextGroup.nodes)
    ) {
      folders.push(prevGroup);
    } else {
      foldersChanged = true;
      folders.push(nextGroup);
    }
  }
  const reusedFolders = foldersChanged ? folders : prev.folders;
  if (pinned === prev.pinned && inbox === prev.inbox && reusedFolders === prev.folders) {
    return prev;
  }
  return { pinned, inbox, folders: reusedFolders };
}

function sortRoots(
  sections: SidebarSections,
  mode: SidebarSortMode,
  lock: LockedFocusTier | null,
  leadThreadId: HostKeyInput | null,
  previous?: SidebarSections,
): SidebarSections {
  const sorted = (nodes: readonly SidebarNode[]) =>
    nodes.toSorted((a, b) => compareNodes(a, b, mode, lock));
  const led = (nodes: SidebarNode[]) => {
    const lead = leadThreadId ? nodes.findIndex((n) => n.thread.id === leadThreadId) : -1;
    if (lead > 0) nodes.unshift(...nodes.splice(lead, 1));
    return nodes;
  };
  return reuseSections(previous, {
    pinned: sorted(sections.pinned),
    inbox: led(sorted(sections.inbox)),
    folders: sections.folders.map((g) => ({ folder: g.folder, nodes: led(sorted(g.nodes)) })),
  });
}

function locationContextLabel(thread: Thread, location: Location | null): string | null {
  if (!location) return null;
  const label = (location.projectDisplayName || location.name || "").trim();
  if (!label) return null;
  const title = threadDisplayName(thread).toLowerCase();
  if (label.toLowerCase() === title) return null;
  return label;
}

function reuseNodeMap(
  previousNodes: ReadonlyMap<HostKeyInput, SidebarNode> | undefined,
  nodeById: Map<HostKeyInput, SidebarNode>,
): ReadonlyMap<HostKeyInput, SidebarNode> {
  if (!previousNodes || previousNodes.size !== nodeById.size) return nodeById;
  for (const [id, node] of nodeById) {
    if (previousNodes.get(id) !== node) return nodeById;
  }
  return previousNodes;
}

function finalizeBuiltSections(
  prevSections: BuiltSidebarSections | undefined,
  sorted: SidebarSections,
  held: SidebarNode[],
  bucketOrder: SidebarSections,
  leadThreadId: HostKeyInput | null,
  nodeById: Map<HostKeyInput, SidebarNode>,
): BuiltSidebarSections {
  const reusedHeld =
    prevSections?.held && sameNodeArray(prevSections.held, held) ? prevSections.held : held;
  const finalNodeById = reuseNodeMap(prevSections?.nodeById, nodeById);
  if (
    prevSections &&
    sorted === prevSections &&
    reusedHeld === prevSections.held &&
    bucketOrder === prevSections.bucketOrder &&
    leadThreadId === prevSections.leadThreadId &&
    finalNodeById === prevSections.nodeById
  ) {
    return prevSections;
  }
  return {
    ...sorted,
    held: reusedHeld,
    bucketOrder,
    leadThreadId,
    nodeById: finalNodeById,
  };
}

function reconcileRoots(
  roots: SidebarNode[],
  previousNodes: ReadonlyMap<HostKeyInput, SidebarNode> | undefined,
  nodeById: Map<HostKeyInput, SidebarNode>,
): void {
  if (!previousNodes) return;
  for (let i = 0; i < roots.length; i++) {
    const root = roots[i];
    if (root) roots[i] = reconcileSidebarNode(root, previousNodes, nodeById);
  }
}

export function buildSidebarSections(
  threads: readonly Thread[],
  locations: readonly Location[],
  state: SidebarState,
  options: SidebarBuildOptions = {},
): BuiltSidebarSections {
  const locationById = new Map<HostKeyInput, Location>();
  for (const w of locations) locationById.set(w.id, w);

  const unreadSet = new Set(state.unreadIds);

  const nodeById = new Map<HostKeyInput, SidebarNode>();
  for (const a of threads) {
    if (a.archivedAt) continue;
    const location = a.workspaceId ? (locationById.get(a.workspaceId) ?? null) : null;
    const ownStatus = applyThreadStatusFloors(
      getThreadStatusKind(a, unreadSet.has(a.id)),
      a.id,
      options,
    );
    nodeById.set(a.id, {
      thread: a,
      location,
      parentId: readParentThreadId(a, location, options.primaryHostId),
      contextLabel: locationContextLabel(a, location),
      ownStatus,
      effectiveStatus: ownStatus,
      latestActivityAt: a.updatedAt,
      children: [],
    });
  }

  const acyclic = new Map<SidebarNode, boolean>();
  const hasValidChain = (node: SidebarNode) => {
    const path: SidebarNode[] = [];
    let current: SidebarNode | undefined = node;
    while (current?.parentId && !acyclic.has(current)) {
      acyclic.set(current, false);
      path.push(current);
      current = nodeById.get(current.parentId);
    }
    if (current && acyclic.get(current) === false) return false;
    for (const entry of path) acyclic.set(entry, true);
    return true;
  };

  const roots: SidebarNode[] = [];
  for (const node of nodeById.values()) {
    const parent = node.parentId ? nodeById.get(node.parentId) : undefined;
    if (parent && hasValidChain(node)) {
      parent.children.push(node);
      continue;
    }
    const parentHostId = hostIdFromKey(node.parentId);
    if (parent || !parentHostId || !options.isParentHostUnavailable?.(parentHostId)) {
      node.parentId = null;
    }
    roots.push(node);
  }
  for (const root of roots) computeRollups(root);
  sortChildren(roots, state.sortMode);

  const prevSections = options.previousSections;
  reconcileRoots(roots, prevSections?.nodeById, nodeById);

  const pinnedSet = new Set(state.pinnedIds);
  const pinned: SidebarNode[] = [];
  for (const id of state.pinnedIds) {
    const node = nodeById.get(id);
    if (node && !node.parentId) {
      pinned.push(node);
    }
  }

  const folderBuckets = new Map<string, SidebarNode[]>();
  for (const f of state.folders) folderBuckets.set(f.id, []);

  const inbox: SidebarNode[] = [];
  const held: SidebarNode[] = [];
  let resolvedSelectedId: HostKeyInput | null | undefined;
  const getSelectedId = (): HostKeyInput | null => {
    if (resolvedSelectedId === undefined) {
      resolvedSelectedId = options.getSelectedThreadId
        ? options.getSelectedThreadId()
        : (options.selectedThreadId ?? null);
    }
    return resolvedSelectedId;
  };
  const containsSelection = (node: SidebarNode, selectedId: HostKeyInput | null): boolean =>
    selectedId !== null &&
    (node.thread.id === selectedId || node.children.some((c) => containsSelection(c, selectedId)));
  for (const node of roots) {
    if (node.parentId) {
      if (node.effectiveStatus === "needs_input" || containsSelection(node, getSelectedId())) {
        inbox.push(node);
      } else {
        held.push(node);
      }
      continue;
    }
    if (pinnedSet.has(node.thread.id)) continue;
    const fid = state.agentFolders[node.thread.id];
    const bucket = fid ? folderBuckets.get(fid) : undefined;
    if (bucket) bucket.push(node);
    else inbox.push(node);
  }

  const folders = state.folders.map((folder) => ({
    folder,
    nodes: folderBuckets.get(folder.id) ?? [],
  }));
  const bucketOrder = reuseSections(prevSections?.bucketOrder, { pinned, inbox, folders });
  const leadThreadId = options.leadThreadId ?? null;
  const sorted = sortRoots(bucketOrder, state.sortMode, null, leadThreadId, prevSections);
  return finalizeBuiltSections(prevSections, sorted, held, bucketOrder, leadThreadId, nodeById);
}

export function applyFocusLock(
  sections: BuiltSidebarSections,
  mode: SidebarSortMode,
  lock: LockedFocusTier | null,
  previous?: SidebarSections,
): SidebarSections {
  return lock && mode === "attention"
    ? sortRoots(sections.bucketOrder, mode, lock, sections.leadThreadId, previous ?? sections)
    : sections;
}

export function indexSidebarNodes(
  sections: SearchableSidebarSections,
): Map<HostKeyInput, SidebarNode> {
  const map = new Map<HostKeyInput, SidebarNode>();
  const visit = (nodes: readonly SidebarNode[]) => {
    for (const n of nodes) {
      map.set(n.thread.id, n);
      if (n.children.length > 0) visit(n.children);
    }
  };
  visit(sections.pinned);
  visit(sections.inbox);
  if (sections.held) visit(sections.held);
  for (const g of sections.folders) visit(g.nodes);
  return map;
}

export function getSidebarAncestorIds(
  nodeById: ReadonlyMap<HostKeyInput, SidebarNode>,
  threadId: HostKeyInput,
): HostKey[] {
  const ancestors: HostKey[] = [];
  const seen = new Set<string>([threadId]);
  let cur = nodeById.get(threadId)?.parentId ?? null;
  while (cur && nodeById.has(cur) && !seen.has(cur)) {
    seen.add(cur);
    ancestors.push(cur);
    cur = nodeById.get(cur)?.parentId ?? null;
  }
  return ancestors;
}
