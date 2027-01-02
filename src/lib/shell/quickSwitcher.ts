import { createEffect } from "solid-js";
import { bindObserver } from "../interaction/reactive";
import { popoverOpener } from "../interaction/overlay";
import { isCoarsePointer } from "../platform/media";
import { shortDisplayPath } from "../links";
import { isRemoteHostKey, type HostKeyInput } from "../daemon/hostRef";
import type { HarnessSubagentInfo } from "../daemon/daemon";
import { isInsideSurrogatePair } from "@ren/protocol/ren/records";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { sortHarnessSubagents } from "../threads/harnessSubagents";
import { threadDisplayName, statusRank, type ThreadStatusKind } from "../daemon/threads";
import type { LocationKind } from "../locations/location";
import {
  computeUniqueShortIds,
  findCollidingIds,
  formatMentionContext,
} from "../composer/mentionPicker";
import { projectNewThreadLocation, type NewThreadCatalog } from "../locations/locationCatalog";
import { isMac, shortcutKeysFor, type ShortcutId } from "../interaction/keyboardShortcuts";
import { findNextAttentionTarget } from "../sidebar/sidebarNavigation";
import type { SidebarNode, SearchableSidebarSections } from "../sidebar/sidebar";
import type { NewThreadLocation, SidebarState } from "@ren/protocol/ren/sidebar";
import type { TerminalLocationSummary } from "../terminals/terminalLocations";
import type { TerminalInfo } from "../terminals/terminalProtocol";
import { terminalAlias, terminalLabel, terminalLocationTag } from "../terminals/terminalsStore";

export type QuickSwitcherAction = (typeof ACTIONS)[number][0];

interface ItemBase {
  key: string;
  title: string;
  detail: string | null;
  compactDetail?: string | null;
  keywords: readonly string[];
}

interface QuickSwitcherThreadItem extends ItemBase {
  kind: "thread";
  threadId: string;
  rootThreadId?: string;
  shortId: string | null;
  parentTitle: string | null;
  branch?: string | null;
  locationLabel?: string | null;
  status: ThreadStatusKind;
  model: string | null;
  harness: string;
  latestActivityAt: string;
  hostLabel?: string | null;
}

interface QuickSwitcherHarnessSubagentItem extends ItemBase {
  kind: "harnessSubagent";
  parentThreadId: string;
  rootThreadId: string;
  subagentId: string;
  shortId: string | null;
  status: HarnessSubagentInfo["status"];
  createdAt: string;
  hostLabel?: string | null;
}

interface QuickSwitcherFolderItem extends ItemBase {
  kind: "folder";
  folderId: string;
}

interface QuickSwitcherProjectItem extends ItemBase {
  kind: "project";
  location: NewThreadLocation;
  locationKind: LocationKind;
  hostLabel?: string | null;
}

interface QuickSwitcherTerminalItem extends ItemBase {
  kind: "terminal";
  terminalId: string;
  locationKind: LocationKind | null;
  createdAt: string;
  hostLabel?: string | null;
}

interface QuickSwitcherActionItem extends ItemBase {
  kind: "action";
  action: QuickSwitcherAction;
  shortcut: readonly string[] | null;
}

export type QuickSwitcherItem =
  | QuickSwitcherThreadItem
  | QuickSwitcherHarnessSubagentItem
  | QuickSwitcherFolderItem
  | QuickSwitcherProjectItem
  | QuickSwitcherTerminalItem
  | QuickSwitcherActionItem;

export interface QuickSwitcherGroup {
  id: string;
  label: string;
  items: QuickSwitcherItem[];
}

export interface QuickSwitcherTerminal {
  terminal: TerminalInfo;
  location: TerminalLocationSummary | null;
}

interface QuickSwitcherRemoteCatalog {
  serverId: string;
  hostLabel: string;
  catalog: NewThreadCatalog;
}

export interface QuickSwitcherInput {
  sections: SearchableSidebarSections;
  threadFolders: SidebarState["agentFolders"];
  catalog: NewThreadCatalog;
  remoteCatalogs?: readonly QuickSwitcherRemoteCatalog[] | undefined;
  currentThreadId?: string | null;
  keyHostLabelFor?: ((key: HostKeyInput) => string | null) | undefined;
  harnessSubagentsFor?: ((threadId: string) => readonly HarnessSubagentInfo[]) | undefined;
  terminals: readonly QuickSwitcherTerminal[];
  hasRightSidebarContent: boolean;
  canToggleRightSidebar?: boolean | undefined;
  hasGit: boolean;
  hasThread?: boolean | undefined;
  hasWhatsNew?: boolean | undefined;
  canFocusComposer?: boolean | undefined;
  mac?: boolean | undefined;
  translator?: Translator | undefined;
}

const MAX_RECENT_THREADS = 6;
const MAX_SUGGESTED_TERMINALS = 4;
const MAX_RESULTS = 50;

const MATCH_EXACT = 0;
const MATCH_PREFIX = 1;
const MATCH_WORD = 2;
const MATCH_SUBSTRING = 3;
const KEYWORD_OFFSET = 4;
const MATCH_SUBSEQUENCE = 8;

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

const KIND_ORDER: Record<QuickSwitcherItem["kind"], number> = {
  thread: 0,
  harnessSubagent: 1,
  folder: 2,
  project: 3,
  terminal: 4,
  action: 5,
};

function tokenize(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

function presentStrings(values: readonly (string | null | undefined)[]): string[] {
  return values.filter((value): value is string => Boolean(value));
}

function splitKeywords(raw: string): string[] {
  return raw
    .split(/[,、，]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function mergeKeywords(
  localized: readonly (string | null | undefined)[],
  englishAliases: readonly string[],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of [...localized, ...englishAliases]) {
    if (!entry) continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const norm = trimmed.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(trimmed);
  }
  return out;
}

const SUBAGENT_ENGLISH_ALIASES = ["subagent", "in"] as const;
const CHILD_SUBAGENT_ENGLISH_ALIASES = ["subagent", "of"] as const;
const TERMINAL_ENGLISH_ALIASES = ["terminal"] as const;

const ACTIONS = [
  ["newThread", "newThread", ["new", "thread"]],
  [
    "nextAttention",
    "nextAttention",
    ["jump", "to", "next", "finished", "or", "needs", "input", "unread"],
  ],
  ["focusThreads", null, ["focus", "threads", "left", "sidebar", "list"]],
  ["focusTimeline", null, ["focus", "timeline", "messages", "reading"]],
  ["focusComposer", "focusComposer", ["focus", "composer", "message", "reply", "input"]],
  ["focusRightSidebar", null, ["focus", "right", "sidebar", "details", "inspector"]],
  ["toggleLeftSidebar", "toggleLeftSidebar", ["toggle", "left", "sidebar"]],
  ["toggleRightSidebar", "toggleRightSidebar", ["toggle", "right", "sidebar"]],
  ["openGitChanges", null, ["git", "changes", "diff", "uncommitted", "branch", "commits"]],
  ["openTerminals", "toggleTerminals", ["terminals", "terminal"]],
  ["openSchedules", null, ["schedules", "scheduled", "threads", "recurring", "cron"]],
  ["openShortcuts", null, ["shortcuts", "keyboard", "keys", "hotkeys"]],
  ["openWhatsNew", null, ["what's", "new", "whats", "changelog", "release", "notes", "version"]],
  ["checkForUpdates", null, ["check", "for", "updates", "update", "version", "upgrade", "restart"]],
  ["openSettings", "toggleSettings", ["settings", "profile"]],
] as const satisfies readonly [string, ShortcutId | null, readonly string[]][];

function describeThread(
  node: SidebarNode,
  folderName: string | null,
  parentTitle: string | null,
  translator: Translator,
): { detail: string; branch: string | null; locationLabel: string | null; keywords: string[] } {
  const context = formatMentionContext(node.thread, node.location, parentTitle);
  const detail = parentTitle
    ? translator.t("switcher.item.subagentOf", { thread: parentTitle })
    : context.contextLabel;
  const localizedKeywords = presentStrings([
    detail,
    parentTitle ? translator.t("switcher.keyword.subagent") : null,
    parentTitle,
    node.contextLabel,
    context.projectName,
    context.locationName,
    context.branch,
    folderName,
  ]);
  return {
    detail,
    branch: context.branch,
    locationLabel: context.projectName || context.locationName || null,
    keywords: parentTitle
      ? mergeKeywords(localizedKeywords, CHILD_SUBAGENT_ENGLISH_ALIASES)
      : localizedKeywords,
  };
}

function buildThreadItems(input: QuickSwitcherInput, translator: Translator) {
  const { pinned, inbox, folders } = input.sections;
  const folderNames = new Map(folders.map(({ folder }) => [folder.id, folder.name]));
  const threads: QuickSwitcherThreadItem[] = [];
  const harness: QuickSwitcherHarnessSubagentItem[] = [];
  const subagentKeyword = translator.t("switcher.keyword.subagent");

  const visit = (
    node: SidebarNode,
    folderName: string | null,
    parentTitle: string | null = null,
    rootThreadId = node.thread.id,
  ) => {
    const { thread } = node;
    const title = threadDisplayName(thread);
    const hostLabel = isRemoteHostKey(thread.id) ? input.keyHostLabelFor?.(thread.id) : null;
    const described = describeThread(node, folderName, parentTitle, translator);
    threads.push({
      kind: "thread",
      key: `thread:${thread.id}`,
      title,
      ...described,
      keywords: hostLabel ? [...described.keywords, hostLabel] : described.keywords,
      threadId: thread.id,
      rootThreadId,
      shortId: null,
      parentTitle,
      status: node.effectiveStatus,
      model: thread.model ?? null,
      harness: thread.provider,
      latestActivityAt: node.latestActivityAt,
      ...(hostLabel ? { hostLabel } : {}),
    });
    if (input.harnessSubagentsFor) {
      for (const sub of sortHarnessSubagents(input.harnessSubagentsFor(thread.id))) {
        harness.push({
          kind: "harnessSubagent",
          key: `harness:${thread.id}:${sub.id}`,
          title: sub.title,
          detail: translator.t("switcher.item.inThread", { thread: title }),
          keywords: mergeKeywords(
            [title, sub.subtitle, sub.status, hostLabel, subagentKeyword],
            SUBAGENT_ENGLISH_ALIASES,
          ),
          parentThreadId: thread.id,
          rootThreadId,
          subagentId: sub.id,
          shortId: null,
          status: sub.status,
          createdAt: sub.createdAt,
          ...(hostLabel ? { hostLabel } : {}),
        });
      }
    }
    for (const child of node.children) visit(child, folderName, title, rootThreadId);
  };

  for (const node of pinned) {
    const folderId = input.threadFolders[node.thread.id];
    visit(node, folderId === undefined ? null : (folderNames.get(folderId) ?? null));
  }
  for (const node of inbox) visit(node, null);
  for (const node of input.sections.held ?? [])
    visit(node, null, null, node.parentId ?? node.thread.id);
  for (const { nodes, folder } of folders) {
    for (const node of nodes) visit(node, folder.name);
  }
  return { threads, harness };
}

function buildProjectItems(
  catalog: NewThreadCatalog,
  remote?: { serverId: string; hostLabel: string },
): QuickSwitcherProjectItem[] {
  const keyPrefix = remote ? `project:${remote.serverId}:` : "project:";
  return [...catalog.projectById.values()]
    .filter((project) => project.isGit || project.rootPath)
    .map((project) => {
      const { projectId, label, rootPath, isGit } = project;
      const displayPath = shortDisplayPath(rootPath);
      return {
        kind: "project",
        key: `${keyPrefix}${projectId}`,
        title: label,
        detail: displayPath,
        keywords: presentStrings([displayPath, rootPath, remote?.hostLabel]),
        location: projectNewThreadLocation(project, remote?.serverId),
        locationKind: isGit ? "main" : "directory",
        ...(remote ? { hostLabel: remote.hostLabel } : {}),
      };
    });
}

function buildTerminalItems(
  terminals: readonly QuickSwitcherTerminal[],
  translator: Translator,
  keyHostLabelFor?: (key: HostKeyInput) => string | null,
): QuickSwitcherTerminalItem[] {
  const terminalKeyword = translator.t("switcher.keyword.terminal");
  return terminals.map(({ terminal, location }) => {
    const detail = location ? terminalLocationTag(terminal, location.label) || null : null;
    const hostLabel = keyHostLabelFor?.(terminal.id) ?? null;
    return {
      kind: "terminal",
      key: `terminal:${terminal.id}`,
      title: terminalLabel(terminal),
      detail,
      keywords: mergeKeywords(
        [terminalAlias(terminal), location?.label, terminal.cwd, hostLabel, terminalKeyword],
        TERMINAL_ENGLISH_ALIASES,
      ),
      terminalId: terminal.id,
      locationKind: detail && location ? location.kind : null,
      createdAt: terminal.createdAt ?? "",
      ...(hostLabel ? { hostLabel } : {}),
    };
  });
}

function buildActionItems(
  input: QuickSwitcherInput,
  translator: Translator,
): QuickSwitcherActionItem[] {
  const mac = input.mac ?? isMac();
  const available: Partial<Record<QuickSwitcherAction, boolean>> = {
    nextAttention: findNextAttentionTarget(input.sections, null, new Map()) !== null,
    focusTimeline: input.hasThread ?? true,
    focusComposer: input.canFocusComposer ?? true,
    focusRightSidebar: input.hasRightSidebarContent,
    toggleRightSidebar: input.canToggleRightSidebar ?? input.hasRightSidebarContent,
    openGitChanges: input.hasGit,
    openWhatsNew: Boolean(input.hasWhatsNew),
  };
  return ACTIONS.filter(([action]) => available[action] !== false).map(
    ([action, shortcut, aliases]) => {
      const localized =
        action === "newThread" ||
        action === "toggleLeftSidebar" ||
        action === "toggleRightSidebar" ||
        action === "openTerminals"
          ? []
          : splitKeywords(translator.t(`switcher.action.${action}.keywords`));
      return {
        kind: "action",
        key: `action:${action}`,
        title: translator.t(`switcher.action.${action}.title`),
        detail: null,
        keywords: mergeKeywords(localized, aliases),
        action,
        shortcut: shortcut ? shortcutKeysFor(shortcut, mac) : null,
      };
    },
  );
}

function shortIdsByKey<T extends ItemBase>(items: readonly T[], idOf: (item: T) => string) {
  const ids = computeUniqueShortIds(items.map(idOf));
  return new Map(items.map((item) => [item.key, ids.get(idOf(item)) ?? idOf(item)]));
}

function disambiguate<T extends QuickSwitcherThreadItem | QuickSwitcherHarnessSubagentItem>(
  items: T[],
  idOf: (item: T) => string,
): T[] {
  const colliding = findCollidingIds(
    items,
    (item) => item.key,
    (item) => `${item.title}\n${item.detail ?? ""}\n${item.hostLabel ?? ""}`,
  );
  if (colliding.size === 0) return items;
  const shortIds = computeUniqueShortIds(items.map(idOf));
  return items.map((item) => {
    const shortId = colliding.has(item.key) && shortIds.get(idOf(item));
    return shortId ? { ...item, shortId, keywords: [...item.keywords, shortId] } : item;
  });
}

export function buildQuickSwitcherItems(input: QuickSwitcherInput): QuickSwitcherItem[] {
  const translator = input.translator ?? i18n();
  const { folders } = input.sections;
  const { threads, harness } = buildThreadItems(input, translator);
  return [
    ...disambiguate(threads, (item) => item.threadId),
    ...disambiguate(harness, (item) => item.subagentId),
    ...folders.map(({ folder, nodes }) => ({
      kind: "folder" as const,
      key: `folder:${folder.id}`,
      title: folder.name,
      detail: translator.t("switcher.folder.threadCount", { count: nodes.length }),
      keywords: [],
      folderId: folder.id,
    })),
    ...buildProjectItems(input.catalog),
    ...(input.remoteCatalogs ?? []).flatMap((remote) =>
      buildProjectItems(remote.catalog, { serverId: remote.serverId, hostLabel: remote.hostLabel }),
    ),
    ...buildTerminalItems(input.terminals, translator, input.keyHostLabelFor),
    ...buildActionItems(input, translator),
  ];
}

const TITLE_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });

interface LoweredQuickSwitcherItem {
  title: string;
  keywords: readonly string[];
}

const loweredQuickSwitcherCache = new WeakMap<QuickSwitcherItem, LoweredQuickSwitcherItem>();

function getLoweredItem(item: QuickSwitcherItem): LoweredQuickSwitcherItem {
  let lowered = loweredQuickSwitcherCache.get(item);
  if (!lowered) {
    const keywords: string[] = [];
    for (const kw of item.keywords) keywords.push(kw.toLowerCase());
    lowered = { title: item.title.toLowerCase(), keywords };
    loweredQuickSwitcherCache.set(item, lowered);
  }
  return lowered;
}

function isPrevWordChar(text: string, index: number): boolean {
  if (index <= 0) return false;
  const code = text.charCodeAt(index - 1);
  if (code < 0x80) {
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
  }
  return WORD_CHAR_RE.test(prevCodePointString(text, index));
}

function prevCodePointString(text: string, index: number): string {
  if (index <= 0) return "";
  if (isInsideSurrogatePair(text, index - 1)) return text.slice(index - 2, index);
  return text[index - 1] ?? "";
}

function matchText(text: string, needle: string): number | null {
  if (text === needle) return MATCH_EXACT;
  let index = text.indexOf(needle);
  if (index === 0) return MATCH_PREFIX;
  if (index < 0) return null;
  while (index > 0) {
    if (!isPrevWordChar(text, index)) return MATCH_WORD;
    index = text.indexOf(needle, index + 1);
  }
  return MATCH_SUBSTRING;
}

function toCodePoints(text: string): number[] {
  const points: number[] = [];
  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i);
    if (cp === undefined) break;
    points.push(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  return points;
}

function isSubsequence(text: string, needlePoints: readonly number[]): boolean {
  let matched = 0;
  for (let i = 0; i < text.length && matched < needlePoints.length;) {
    const cp = text.codePointAt(i);
    if (cp === undefined) break;
    const step = cp > 0xffff ? 2 : 1;
    if (cp === needlePoints[matched]) {
      if (matched > 0 || i === 0 || !isPrevWordChar(text, i)) {
        matched++;
      }
    }
    i += step;
  }
  return matched === needlePoints.length;
}

function matchToken(
  title: string,
  keywords: readonly string[],
  token: string,
  tokenPoints: readonly number[],
): number | null {
  const titleMatch = matchText(title, token);
  if (titleMatch !== null) return titleMatch;
  let bestKeyword = Infinity;
  for (const keyword of keywords) {
    const match = matchText(keyword, token);
    if (match !== null && match < bestKeyword) {
      bestKeyword = match;
      if (match === MATCH_EXACT) break;
    }
  }
  if (bestKeyword !== Infinity) return KEYWORD_OFFSET + bestKeyword;
  return isSubsequence(title, tokenPoints) ? MATCH_SUBSEQUENCE : null;
}

function scoreItem(
  item: QuickSwitcherItem,
  phrase: string,
  tokens: readonly string[],
  tokenPoints: readonly (readonly number[])[],
): number | null {
  const { title, keywords } = getLoweredItem(item);
  const phraseMatch = matchText(title, phrase);
  if (phraseMatch !== null) return phraseMatch;
  let score = tokens.length > 1 ? KEYWORD_OFFSET : 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const points = tokenPoints[i];
    if (token === undefined || points === undefined) continue;
    const match = matchToken(title, keywords, token, points);
    if (match === null) return null;
    score += match;
  }
  return score;
}

function compareIdentity(a: QuickSwitcherItem, b: QuickSwitcherItem): number {
  const byTitle = TITLE_COLLATOR.compare(a.title, b.title);
  if (byTitle !== 0) return byTitle;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function compareRecent(a: QuickSwitcherThreadItem, b: QuickSwitcherThreadItem): number {
  return b.latestActivityAt.localeCompare(a.latestActivityAt) || compareIdentity(a, b);
}

function compareTied(a: QuickSwitcherItem, b: QuickSwitcherItem): number {
  if (a.kind === "thread" && b.kind === "thread") return compareRecent(a, b);
  return KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || compareIdentity(a, b);
}

function compareTerminals(a: QuickSwitcherTerminalItem, b: QuickSwitcherTerminalItem): number {
  return b.createdAt.localeCompare(a.createdAt) || compareIdentity(a, b);
}

function compareInTreeHarness(
  a: QuickSwitcherHarnessSubagentItem,
  b: QuickSwitcherHarnessSubagentItem,
): number {
  return (
    Number(a.status !== "running") - Number(b.status !== "running") ||
    b.createdAt.localeCompare(a.createdAt) ||
    compareIdentity(a, b)
  );
}

function attentionTier(item: QuickSwitcherThreadItem): number {
  return Math.min(statusRank(item.status), statusRank("working"));
}

function suggestItems(
  items: readonly QuickSwitcherItem[],
  currentThreadId: string | null,
  translator: Translator,
): QuickSwitcherGroup[] {
  const threadItems = items.filter(
    (item): item is QuickSwitcherThreadItem => item.kind === "thread",
  );
  const currentItem = currentThreadId
    ? (threadItems.find((item) => item.threadId === currentThreadId) ?? null)
    : null;
  const currentRootId = currentItem ? (currentItem.rootThreadId ?? currentItem.threadId) : null;
  const currentRoot = currentRootId
    ? (threadItems.find((item) => item.threadId === currentRootId) ?? null)
    : null;
  const inTreeThreads = currentRootId
    ? threadItems
        .filter(
          (item) =>
            (item.rootThreadId ?? item.threadId) === currentRootId &&
            item.threadId !== currentThreadId &&
            (item.parentTitle !== null || item.threadId === currentRootId),
        )
        .sort((a, b) => attentionTier(a) - attentionTier(b) || compareRecent(a, b))
    : [];
  const inTreeHarness = currentRootId
    ? items
        .filter(
          (item): item is QuickSwitcherHarnessSubagentItem =>
            item.kind === "harnessSubagent" && item.rootThreadId === currentRootId,
        )
        .sort(compareInTreeHarness)
    : [];
  const inTree: QuickSwitcherItem[] = [...inTreeThreads, ...inTreeHarness];

  const threads = threadItems
    .filter(
      (item) =>
        item.parentTitle === null &&
        (item.rootThreadId ?? item.threadId) === item.threadId &&
        item.threadId !== currentThreadId &&
        item.threadId !== currentRootId,
    )
    .sort((a, b) => attentionTier(a) - attentionTier(b) || compareRecent(a, b))
    .slice(0, MAX_RECENT_THREADS);
  const terminals = items
    .filter((item) => item.kind === "terminal")
    .sort(compareTerminals)
    .slice(0, MAX_SUGGESTED_TERMINALS);
  const groups: QuickSwitcherGroup[] = [
    ...(currentRoot && inTree.length > 0
      ? [
          {
            id: `thread-tree:${currentRoot.threadId}`,
            label: translator.t("switcher.group.inThread", { title: currentRoot.title }),
            items: inTree,
          },
        ]
      : []),
    { id: "threads", label: translator.t("switcher.group.threads"), items: threads },
    { id: "terminals", label: translator.t("switcher.group.terminals"), items: terminals },
    {
      id: "actions",
      label: translator.t("switcher.group.actions"),
      items: items.filter((item) => item.kind === "action"),
    },
  ];
  return groups.filter((group) => group.items.length > 0);
}

function hostLabelOf(item: QuickSwitcherItem): string {
  return item.kind === "thread" ||
    item.kind === "harnessSubagent" ||
    item.kind === "project" ||
    item.kind === "terminal"
    ? (item.hostLabel ?? "")
    : "";
}

const COMPACT_PREFIX_MAX_LEN = 16;
const COMPACT_PREFIX_MIN_SHARED = 8;
const COMPACT_SEP_RE = /[/\-_\s]/;

function commonPrefixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && (a[i]?.toLowerCase() ?? "") === (b[i]?.toLowerCase() ?? "")) i++;
  if (isInsideSurrogatePair(a, i) || isInsideSurrogatePair(b, i)) i--;
  return i;
}

function commonPrefixLowered(a: string, aLower: string, b: string, bLower: string): number {
  const limit = aLower.length < bLower.length ? aLower.length : bLower.length;
  let i = 0;
  while (i < limit && aLower.charCodeAt(i) === bLower.charCodeAt(i)) i++;
  if (isInsideSurrogatePair(a, i) || isInsideSurrogatePair(b, i)) i--;
  return i;
}

function compactSharedPrefixes(
  values: Map<string, string>,
  getFallbackIds?: () => ReadonlyMap<string, string>,
): Map<string, string> {
  const entries = [...values.entries()];
  const out = new Map<string, string>();
  const loweredEntries = entries.map(([key, value]) => ({
    key,
    value,
    lower: value.toLowerCase(),
  }));
  const uniformLower = loweredEntries.every((entry) => entry.lower.length === entry.value.length);
  let maxSharedByKey: Map<string, number> | null = null;
  if (uniformLower && loweredEntries.length > 2) {
    loweredEntries.sort((a, b) => (a.lower < b.lower ? -1 : a.lower > b.lower ? 1 : 0));
    maxSharedByKey = new Map<string, number>();
    for (let i = 0; i < loweredEntries.length; i++) {
      const cur = loweredEntries[i];
      if (!cur) continue;
      let maxShared = 0;
      const prev = loweredEntries[i - 1];
      if (prev) {
        maxShared = commonPrefixLowered(cur.value, cur.lower, prev.value, prev.lower);
      }
      const next = loweredEntries[i + 1];
      if (next) {
        const nextShared = commonPrefixLowered(cur.value, cur.lower, next.value, next.lower);
        if (nextShared > maxShared) maxShared = nextShared;
      }
      maxSharedByKey.set(cur.key, maxShared);
    }
  }
  for (const [key, value] of entries) {
    if (value.length <= COMPACT_PREFIX_MAX_LEN) {
      out.set(key, value);
      continue;
    }
    let maxShared = 0;
    if (maxSharedByKey) {
      maxShared = maxSharedByKey.get(key) ?? 0;
    } else {
      for (const [otherKey, otherValue] of entries) {
        if (otherKey === key) continue;
        maxShared = Math.max(maxShared, commonPrefixLength(value, otherValue));
      }
    }
    if (maxShared < COMPACT_PREFIX_MIN_SHARED) {
      out.set(key, value);
      continue;
    }
    let cut: number;
    if (maxShared >= value.length) {
      cut = value.length - 1;
      while (cut > 0 && !COMPACT_SEP_RE.test(value[cut - 1] ?? "")) cut--;
      if (cut === 0) cut = Math.max(0, value.length - 8);
    } else if (COMPACT_SEP_RE.test(value[maxShared] ?? "")) {
      cut = maxShared + 1;
    } else {
      cut = maxShared;
      while (cut > 0 && !COMPACT_SEP_RE.test(value[cut - 1] ?? "") && maxShared - cut < 10) cut--;
    }
    if (isInsideSurrogatePair(value, cut)) cut--;
    if (cut < 3 || cut >= value.length) {
      out.set(key, value);
      continue;
    }
    const tail = value.slice(cut).replace(/^[/\-_\s]+/, "");
    out.set(key, tail ? `…${tail}` : value);
  }
  const seen = new Map<string, number>();
  for (const val of out.values()) {
    const norm = val.trim().toLowerCase();
    seen.set(norm, (seen.get(norm) ?? 0) + 1);
  }
  let fallbackIds: ReadonlyMap<string, string> | undefined;
  for (const [key, val] of out) {
    if ((seen.get(val.trim().toLowerCase()) ?? 0) > 1) {
      fallbackIds ??= getFallbackIds?.();
      out.set(key, fallbackIds?.get(key) ?? values.get(key) ?? val);
    }
  }
  return out;
}

function resolveThreadCompactDetails(
  items: readonly QuickSwitcherThreadItem[],
): Map<string, string> {
  const preferred = new Map<string, string | null>(
    items.map((item) => [
      item.key,
      item.shortId || item.parentTitle || item.branch || item.locationLabel || item.detail || null,
    ]),
  );

  const count = (map: Map<string, string | null>) => {
    const counts = new Map<string, number>();
    for (const value of map.values()) {
      if (!value) continue;
      const norm = value.trim().toLowerCase();
      counts.set(norm, (counts.get(norm) ?? 0) + 1);
    }
    return counts;
  };

  const refine = (
    current: Map<string, string | null>,
    pick: (item: QuickSwitcherThreadItem) => string | null,
  ) => {
    const counts = count(current);
    const next = new Map(current);
    for (const item of items) {
      if (item.shortId) continue;
      const val = current.get(item.key);
      if (val && (counts.get(val.trim().toLowerCase()) ?? 0) === 1) continue;
      const alt = pick(item);
      if (alt) next.set(item.key, alt);
    }
    return next;
  };

  let resolved = refine(preferred, (item) => item.locationLabel || item.detail || null);
  resolved = refine(resolved, (item) => item.detail || null);

  const finalCounts = count(resolved);
  let fallbackCache: Map<string, string> | undefined;
  const getFallback = () => (fallbackCache ??= shortIdsByKey(items, (item) => item.threadId));
  const raw = new Map<string, string>();
  for (const item of items) {
    const val = resolved.get(item.key);
    const unique = val && (finalCounts.get(val.trim().toLowerCase()) ?? 0) === 1;
    const chosen = unique ? val : (getFallback().get(item.key) ?? val);
    if (chosen) raw.set(item.key, chosen);
  }
  return compactSharedPrefixes(raw, getFallback);
}

function resolveGenericCompactDetails(items: readonly QuickSwitcherItem[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!item.detail) continue;
    const norm = item.detail.trim().toLowerCase();
    counts.set(norm, (counts.get(norm) ?? 0) + 1);
  }
  const terminalItems = items.every((item) => item.kind === "terminal") ? items : null;
  const subagentItems =
    !terminalItems && items.every((item) => item.kind === "harnessSubagent") ? items : null;
  let fallbackCache: Map<string, string> | undefined;
  const getFallback =
    terminalItems || subagentItems
      ? () =>
          (fallbackCache ??= terminalItems
            ? shortIdsByKey(terminalItems, (item) => item.terminalId)
            : shortIdsByKey(subagentItems ?? [], (item) => item.subagentId))
      : undefined;
  const raw = new Map<string, string>();
  for (const item of items) {
    const detail = item.detail?.trim() || null;
    if (item.kind === "harnessSubagent" && item.shortId) {
      raw.set(item.key, item.shortId);
    } else if (detail && (counts.get(detail.toLowerCase()) ?? 0) === 1) {
      raw.set(item.key, detail);
    } else {
      const id = getFallback?.().get(item.key);
      if (id) raw.set(item.key, id);
    }
  }
  return compactSharedPrefixes(raw, getFallback);
}

export function disambiguateVisibleForPhone(groups: QuickSwitcherGroup[]): QuickSwitcherGroup[] {
  const byTitle = new Map<string, QuickSwitcherItem[]>();
  for (const group of groups) {
    for (const item of group.items) {
      const bucketKey = `${item.kind}\n${item.title.trim().toLowerCase()}\n${hostLabelOf(item).trim().toLowerCase()}`;
      let bucket = byTitle.get(bucketKey);
      if (!bucket) {
        bucket = [];
        byTitle.set(bucketKey, bucket);
      }
      bucket.push(item);
    }
  }
  const compactByKey = new Map<string, string>();
  for (const bucket of byTitle.values()) {
    if (bucket.length < 2) continue;
    const resolved = bucket.every((item) => item.kind === "thread")
      ? resolveThreadCompactDetails(bucket)
      : resolveGenericCompactDetails(bucket);
    for (const [key, value] of resolved) compactByKey.set(key, value);
  }
  if (compactByKey.size === 0) return groups;
  return groups.map((group) => ({
    ...group,
    items: group.items.map((item) => {
      const compactDetail = compactByKey.get(item.key);
      return compactDetail ? { ...item, compactDetail } : item;
    }),
  }));
}

export function searchQuickSwitcherGroups(
  items: readonly QuickSwitcherItem[],
  query: string,
  currentThreadId: string | null = null,
  translator: Translator = i18n(),
): QuickSwitcherGroup[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return suggestItems(items, currentThreadId, translator);

  const phrase = tokens.length === 1 ? (tokens[0] ?? "") : tokens.join(" ");
  const tokenPoints = tokens.map(toCodePoints);
  const scored: { item: QuickSwitcherItem; score: number }[] = [];
  for (const item of items) {
    const score = scoreItem(item, phrase, tokens, tokenPoints);
    if (score !== null) scored.push({ item, score });
  }
  scored.sort((a, b) => a.score - b.score || compareTied(a.item, b.item));
  const limit = scored.length < MAX_RESULTS ? scored.length : MAX_RESULTS;
  const results: QuickSwitcherItem[] = [];
  for (let i = 0; i < limit; i++) {
    const entry = scored[i];
    if (entry) results.push(entry.item);
  }
  return results.length > 0
    ? [{ id: "results", label: translator.t("switcher.group.results"), items: results }]
    : [];
}

export type HydratedHarnessSubagents = ReadonlyMap<string, ReadonlySet<string>>;

export function incorporateHydratedQuickSwitcherSubagents(options: {
  groups: QuickSwitcherGroup[];
  items: readonly QuickSwitcherItem[];
  hydrated: HydratedHarnessSubagents;
  consideredKeys: ReadonlySet<string>;
  query: string;
  currentRootId: string | null;
  translator?: Translator;
}): { groups: QuickSwitcherGroup[]; consideredKeys: ReadonlySet<string> } {
  const { groups, items, hydrated, consideredKeys, query, currentRootId } = options;
  if (hydrated.size === 0) return { groups, consideredKeys };

  const candidates: QuickSwitcherHarnessSubagentItem[] = [];
  let nextConsidered: Set<string> | undefined;
  for (const item of items) {
    if (item.kind !== "harnessSubagent") continue;
    if (consideredKeys.has(item.key) || nextConsidered?.has(item.key)) continue;
    if (!hydrated.get(item.parentThreadId)?.has(item.subagentId)) continue;
    candidates.push(item);
    nextConsidered ??= new Set(consideredKeys);
    nextConsidered.add(item.key);
  }
  if (candidates.length === 0) return { groups, consideredKeys };

  const updatedConsidered = nextConsidered ?? consideredKeys;
  const translator = options.translator ?? i18n();
  const tokens = tokenize(query);

  if (tokens.length === 0) {
    if (!currentRootId) return { groups, consideredKeys: updatedConsidered };
    const currentRoot = items.find(
      (item): item is QuickSwitcherThreadItem =>
        item.kind === "thread" && item.threadId === currentRootId,
    );
    if (!currentRoot) return { groups, consideredKeys: updatedConsidered };
    const matching = candidates
      .filter((item) => item.rootThreadId === currentRootId)
      .sort(compareInTreeHarness);
    if (matching.length === 0) return { groups, consideredKeys: updatedConsidered };
    const groupId = `thread-tree:${currentRoot.threadId}`;
    const existingIndex = groups.findIndex((group) => group.id === groupId);
    if (existingIndex >= 0) {
      return {
        groups: groups.map((group, index) =>
          index === existingIndex ? { ...group, items: [...group.items, ...matching] } : group,
        ),
        consideredKeys: updatedConsidered,
      };
    }
    return {
      groups: [
        {
          id: groupId,
          label: translator.t("switcher.group.inThread", { title: currentRoot.title }),
          items: matching,
        },
        ...groups,
      ],
      consideredKeys: updatedConsidered,
    };
  }

  const phrase = tokens.length === 1 ? (tokens[0] ?? "") : tokens.join(" ");
  const tokenPoints = tokens.map(toCodePoints);
  const scored: { item: QuickSwitcherHarnessSubagentItem; score: number }[] = [];
  for (const item of candidates) {
    const score = scoreItem(item, phrase, tokens, tokenPoints);
    if (score !== null) scored.push({ item, score });
  }
  if (scored.length === 0) return { groups, consideredKeys: updatedConsidered };
  scored.sort((a, b) => a.score - b.score || compareTied(a.item, b.item));

  const existingIndex = groups.findIndex((group) => group.id === "results");
  if (existingIndex >= 0) {
    const existingGroup = groups[existingIndex];
    if (!existingGroup) return { groups, consideredKeys: updatedConsidered };
    const candidateKeys = new Set(scored.map((entry) => entry.item.key));
    const combined: { item: QuickSwitcherItem; score: number }[] = [];
    for (const item of existingGroup.items) {
      const score = scoreItem(item, phrase, tokens, tokenPoints);
      if (score !== null) combined.push({ item, score });
    }
    for (const entry of scored) combined.push(entry);
    combined.sort((a, b) => a.score - b.score || compareTied(a.item, b.item));
    const qualifyingKeys = new Set<string>();
    const limit = combined.length < MAX_RESULTS ? combined.length : MAX_RESULTS;
    for (let i = 0; i < limit; i++) {
      const entry = combined[i];
      if (entry && candidateKeys.has(entry.item.key)) qualifyingKeys.add(entry.item.key);
    }
    if (qualifyingKeys.size === 0) return { groups, consideredKeys: updatedConsidered };
    const additions = scored
      .filter((entry) => qualifyingKeys.has(entry.item.key))
      .map((entry) => entry.item);
    return {
      groups: groups.map((group, index) =>
        index === existingIndex ? { ...group, items: [...group.items, ...additions] } : group,
      ),
      consideredKeys: updatedConsidered,
    };
  }

  const additions = scored.slice(0, MAX_RESULTS).map((entry) => entry.item);
  return {
    groups: [
      {
        id: "results",
        label: translator.t("switcher.group.results"),
        items: additions,
      },
    ],
    consideredKeys: updatedConsidered,
  };
}

export function searchQuickSwitcher(
  items: readonly QuickSwitcherItem[],
  query: string,
  currentThreadId: string | null = null,
  translator: Translator = i18n(),
): QuickSwitcherGroup[] {
  return disambiguateVisibleForPhone(
    searchQuickSwitcherGroups(items, query, currentThreadId, translator),
  );
}

export function createSwitcherFocus(input: {
  open: () => boolean;
  mobile: () => boolean;
  isActionLocked: () => boolean;
  dialog: () => HTMLElement | undefined;
  field: () => HTMLInputElement | undefined;
  returnFocus?: (() => HTMLElement | null | undefined) | undefined;
  cancelClose: () => void;
}) {
  const { mobile, isActionLocked } = input;
  let openedFromEl: HTMLElement | null = null;
  let lockedFocusTarget: "input" | "dialog" | null = null;

  bindObserver(
    isActionLocked,
    () => {
      const dialogEl = input.dialog();
      const inputEl = input.field();
      const active = document.activeElement;
      if (dialogEl && active instanceof HTMLElement && dialogEl.contains(active)) {
        lockedFocusTarget = active === inputEl ? "input" : "dialog";
        if (active !== dialogEl) dialogEl.focus({ preventScroll: true });
      }
    },
    { defer: true },
  );

  bindObserver(
    () => !isActionLocked() && input.open(),
    () => {
      const target = lockedFocusTarget;
      if (!target) return;
      lockedFocusTarget = null;
      const dialogEl = input.dialog();
      const inputEl = input.field();
      const active = document.activeElement;
      if (
        (!active || active === document.body || active === dialogEl) &&
        (target === "input" || !(mobile() && isCoarsePointer()))
      ) {
        inputEl?.focus({ preventScroll: true });
      }
    },
    { defer: true },
  );

  createEffect(
    () => ({ open: input.open(), active: document.activeElement }),
    ({ open, active }) => {
      input.cancelClose();
      lockedFocusTarget = null;
      if (!open) return;
      const fallback = input.returnFocus?.() ?? null;
      const focusTarget = active instanceof HTMLElement && active !== document.body ? active : null;
      openedFromEl =
        fallback ?? (focusTarget ? popoverOpener(focusTarget) : undefined) ?? focusTarget;
    },
  );

  return () => openedFromEl;
}
