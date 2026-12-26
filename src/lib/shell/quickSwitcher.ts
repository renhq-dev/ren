import type { HarnessSubagentInfo } from "../daemon/daemon";
import { isInsideSurrogatePair } from "../records";
import type { PlainMessageKey } from "../i18n/generated/types.ts";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { sortHarnessSubagents } from "../threads/harnessSubagents";
import { threadDisplayName, statusRank, type ThreadStatusKind } from "../daemon/threads";
import type { LocationKind } from "../locations/location";
import {
  computeUniqueShortIds,
  findCollidingIds,
  formatMentionContext,
} from "../composer/mentions";
import {
  projectNewThreadLocation,
  shortDisplayPath,
  type NewThreadCatalog,
} from "../locations/locationCatalog";
import { isMac, shortcutKeysFor, type ShortcutId } from "../interaction/keyboardShortcuts";
import { findNextAttentionTarget } from "../sidebar/sidebarNavigation";
import type { SidebarNode, SidebarSections } from "../sidebar/sidebar";
import type { NewThreadLocation, SidebarState } from "@ren/protocol/ren/sidebar";
import type { TerminalLocationSummary } from "../terminals/terminalLocations";
import type { TerminalInfo } from "../terminals/terminalProtocol";
import { terminalAlias, terminalLabel, terminalLocationTag } from "../terminals/terminalsStore";

export type QuickSwitcherAction =
  | "newThread"
  | "nextAttention"
  | "focusThreads"
  | "focusTimeline"
  | "focusComposer"
  | "focusDetails"
  | "toggleLeftSidebar"
  | "toggleRightSidebar"
  | "openGitChanges"
  | "openTerminals"
  | "openSchedules"
  | "openShortcuts"
  | "openWhatsNew"
  | "checkForUpdates"
  | "openSettings";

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

export function defersQuickSwitcherClose(item: QuickSwitcherItem): boolean {
  return (
    item.kind === "thread" ||
    item.kind === "project" ||
    (item.kind === "action" && (item.action === "newThread" || item.action === "nextAttention"))
  );
}

export function claimsQuickSwitcherFocus(item: QuickSwitcherItem): boolean {
  return (
    item.kind === "folder" ||
    (item.kind === "action" &&
      (item.action === "focusThreads" ||
        item.action === "focusTimeline" ||
        item.action === "focusComposer" ||
        item.action === "focusDetails"))
  );
}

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

interface QuickSwitcherInput {
  sections: SidebarSections;
  threadFolders: SidebarState["agentFolders"];
  catalog: NewThreadCatalog;
  remoteCatalogs?: readonly QuickSwitcherRemoteCatalog[] | undefined;
  hostLabelFor?: ((key: string) => string | null) | undefined;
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

type SwitcherZeroArgKey = {
  [K in PlainMessageKey]: K extends `switcher.${string}` ? K : never;
}[PlainMessageKey];

const SUBAGENT_ENGLISH_ALIASES = ["subagent", "in"] as const;
const CHILD_SUBAGENT_ENGLISH_ALIASES = ["subagent", "of"] as const;
const TERMINAL_ENGLISH_ALIASES = ["terminal"] as const;

const ACTION_ENGLISH_ALIASES: Readonly<Record<QuickSwitcherAction, readonly string[]>> = {
  newThread: ["new", "thread"],
  nextAttention: ["jump", "to", "next", "finished", "or", "needs", "input", "unread"],
  focusThreads: ["focus", "threads", "left", "sidebar", "list"],
  focusTimeline: ["focus", "timeline", "messages", "reading"],
  focusComposer: ["focus", "composer", "message", "reply", "input"],
  focusDetails: ["focus", "right", "sidebar", "details", "inspector"],
  toggleLeftSidebar: ["toggle", "left", "sidebar"],
  toggleRightSidebar: ["toggle", "right", "sidebar"],
  openGitChanges: ["git", "changes", "diff", "uncommitted", "branch", "commits"],
  openTerminals: ["terminals", "terminal"],
  openSchedules: ["schedules", "scheduled", "threads", "recurring", "cron"],
  openShortcuts: ["shortcuts", "keyboard", "keys", "hotkeys"],
  openWhatsNew: ["what's", "new", "whats", "changelog", "release", "notes", "version"],
  checkForUpdates: ["check", "for", "updates", "update", "version", "upgrade", "restart"],
  openSettings: ["settings", "profile"],
};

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

function buildThreadItems(
  nodes: readonly SidebarNode[],
  folderName: string | null,
  parentTitle: string | null,
  rootThreadId: string | null,
  translator: Translator,
  hostLabelFor?: (key: string) => string | null,
): QuickSwitcherThreadItem[] {
  return nodes.flatMap((node) => {
    const { thread } = node;
    const title = threadDisplayName(thread);
    const hostLabel = hostLabelFor?.(thread.id) ?? null;
    const described = describeThread(node, folderName, parentTitle, translator);
    const owningRootId = rootThreadId ?? thread.id;
    return [
      {
        kind: "thread" as const,
        key: `thread:${thread.id}`,
        title,
        detail: described.detail,
        keywords: hostLabel ? [...described.keywords, hostLabel] : described.keywords,
        threadId: thread.id,
        rootThreadId: owningRootId,
        shortId: null,
        parentTitle,
        branch: described.branch,
        locationLabel: described.locationLabel,
        status: node.effectiveStatus,
        model: thread.model ?? null,
        harness: thread.provider,
        latestActivityAt: node.latestActivityAt,
        ...(hostLabel ? { hostLabel } : {}),
      },
      ...buildThreadItems(node.children, folderName, title, owningRootId, translator, hostLabelFor),
    ];
  });
}

function buildHarnessSubagentItems(
  nodes: readonly SidebarNode[],
  rootThreadId: string | null,
  translator: Translator,
  harnessSubagentsFor?: (threadId: string) => readonly HarnessSubagentInfo[],
  hostLabelFor?: (key: string) => string | null,
): QuickSwitcherHarnessSubagentItem[] {
  if (!harnessSubagentsFor) return [];
  const subagentKeyword = translator.t("switcher.keyword.subagent");
  return nodes.flatMap((node) => {
    const { thread } = node;
    const owningRootId = rootThreadId ?? thread.id;
    const ownerTitle = threadDisplayName(thread);
    const hostLabel = hostLabelFor?.(thread.id) ?? null;
    const subs = sortHarnessSubagents(harnessSubagentsFor(thread.id));
    const ownItems: QuickSwitcherHarnessSubagentItem[] = subs.map((sub) => ({
      kind: "harnessSubagent",
      key: `harness:${thread.id}:${sub.id}`,
      title: sub.title,
      detail: translator.t("switcher.item.inThread", { thread: ownerTitle }),
      keywords: mergeKeywords(
        [ownerTitle, sub.subtitle, sub.status, hostLabel, subagentKeyword],
        SUBAGENT_ENGLISH_ALIASES,
      ),
      parentThreadId: thread.id,
      rootThreadId: owningRootId,
      subagentId: sub.id,
      shortId: null,
      status: sub.status,
      createdAt: sub.createdAt,
      ...(hostLabel ? { hostLabel } : {}),
    }));
    return [
      ...ownItems,
      ...buildHarnessSubagentItems(
        node.children,
        owningRootId,
        translator,
        harnessSubagentsFor,
        hostLabelFor,
      ),
    ];
  });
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
  hostLabelFor?: (key: string) => string | null,
): QuickSwitcherTerminalItem[] {
  const terminalKeyword = translator.t("switcher.keyword.terminal");
  return terminals.map(({ terminal, location }) => {
    const detail = location ? terminalLocationTag(terminal, location.label) || null : null;
    const hostLabel = hostLabelFor?.(terminal.id) ?? null;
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
  const hasAttention = findNextAttentionTarget(input.sections, null, new Map()) !== null;
  const actions: [
    QuickSwitcherAction,
    SwitcherZeroArgKey,
    ShortcutId | null,
    boolean,
    SwitcherZeroArgKey?,
  ][] = [
    ["newThread", "switcher.action.newThread.title", "newThread", true],
    [
      "nextAttention",
      "switcher.action.nextAttention.title",
      "nextAttention",
      hasAttention,
      "switcher.action.nextAttention.keywords",
    ],
    [
      "focusThreads",
      "switcher.action.focusThreads.title",
      null,
      true,
      "switcher.action.focusThreads.keywords",
    ],
    [
      "focusTimeline",
      "switcher.action.focusTimeline.title",
      null,
      input.hasThread ?? true,
      "switcher.action.focusTimeline.keywords",
    ],
    [
      "focusComposer",
      "switcher.action.focusComposer.title",
      "focusComposer",
      input.canFocusComposer ?? true,
      "switcher.action.focusComposer.keywords",
    ],
    [
      "focusDetails",
      "switcher.action.focusDetails.title",
      null,
      input.hasRightSidebarContent,
      "switcher.action.focusDetails.keywords",
    ],
    ["toggleLeftSidebar", "switcher.action.toggleLeftSidebar.title", "toggleLeftSidebar", true],
    [
      "toggleRightSidebar",
      "switcher.action.toggleRightSidebar.title",
      "toggleRightSidebar",
      input.canToggleRightSidebar ?? input.hasRightSidebarContent,
    ],
    [
      "openGitChanges",
      "switcher.action.openGitChanges.title",
      null,
      input.hasGit,
      "switcher.action.openGitChanges.keywords",
    ],
    ["openTerminals", "switcher.action.openTerminals.title", "toggleTerminals", true],
    [
      "openSchedules",
      "switcher.action.openSchedules.title",
      null,
      true,
      "switcher.action.openSchedules.keywords",
    ],
    [
      "openShortcuts",
      "switcher.action.openShortcuts.title",
      null,
      true,
      "switcher.action.openShortcuts.keywords",
    ],
    [
      "openWhatsNew",
      "switcher.action.openWhatsNew.title",
      null,
      Boolean(input.hasWhatsNew),
      "switcher.action.openWhatsNew.keywords",
    ],
    [
      "checkForUpdates",
      "switcher.action.checkForUpdates.title",
      null,
      true,
      "switcher.action.checkForUpdates.keywords",
    ],
    [
      "openSettings",
      "switcher.action.openSettings.title",
      "toggleSettings",
      true,
      "switcher.action.openSettings.keywords",
    ],
  ];
  return actions
    .filter(([, , , available]) => available)
    .map(([action, titleKey, shortcutId, , keywordsKey]) => {
      const keys = shortcutId ? shortcutKeysFor(shortcutId, mac) : [];
      const localizedKeywords = keywordsKey ? splitKeywords(translator.formatKey(keywordsKey)) : [];
      return {
        kind: "action",
        key: `action:${action}`,
        title: translator.formatKey(titleKey),
        detail: null,
        keywords: mergeKeywords(localizedKeywords, ACTION_ENGLISH_ALIASES[action]),
        action,
        shortcut: keys.length > 0 ? keys : null,
      };
    });
}

function disambiguateThreads(items: QuickSwitcherThreadItem[]): QuickSwitcherThreadItem[] {
  const colliding = findCollidingIds(
    items,
    (item) => item.threadId,
    (item) => `${item.title}\n${item.detail ?? ""}\n${item.hostLabel ?? ""}`,
  );
  if (colliding.size === 0) return items;
  const shortIds = computeUniqueShortIds(items.map((item) => item.threadId));
  return items.map((item) => {
    const shortId = colliding.has(item.threadId) ? (shortIds.get(item.threadId) ?? null) : null;
    return shortId ? { ...item, shortId, keywords: [...item.keywords, shortId] } : item;
  });
}

function disambiguateHarnessSubagents(
  items: QuickSwitcherHarnessSubagentItem[],
): QuickSwitcherHarnessSubagentItem[] {
  const colliding = findCollidingIds(
    items,
    (item) => item.key,
    (item) => `${item.title}\n${item.detail ?? ""}\n${item.hostLabel ?? ""}`,
  );
  if (colliding.size === 0) return items;
  const shortIds = computeUniqueShortIds(items.map((item) => item.subagentId));
  return items.map((item) => {
    const shortId = colliding.has(item.key) ? (shortIds.get(item.subagentId) ?? null) : null;
    return shortId ? { ...item, shortId, keywords: [...item.keywords, shortId] } : item;
  });
}

export function buildQuickSwitcherItems(input: QuickSwitcherInput): QuickSwitcherItem[] {
  const translator = input.translator ?? i18n();
  const { pinned, inbox, folders } = input.sections;
  const folderNames = new Map(folders.map(({ folder }) => [folder.id, folder.name]));
  return [
    ...disambiguateThreads([
      ...pinned.flatMap((node) => {
        const folderId = input.threadFolders[node.thread.id];
        const folderName = folderId !== undefined ? (folderNames.get(folderId) ?? null) : null;
        return buildThreadItems([node], folderName, null, null, translator, input.hostLabelFor);
      }),
      ...buildThreadItems(inbox, null, null, null, translator, input.hostLabelFor),
      ...folders.flatMap((group) =>
        buildThreadItems(
          group.nodes,
          group.folder.name,
          null,
          null,
          translator,
          input.hostLabelFor,
        ),
      ),
    ]),
    ...disambiguateHarnessSubagents(
      buildHarnessSubagentItems(
        [...pinned, ...inbox, ...folders.flatMap((group) => group.nodes)],
        null,
        translator,
        input.harnessSubagentsFor,
        input.hostLabelFor,
      ),
    ),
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
    ...buildTerminalItems(input.terminals, translator, input.hostLabelFor),
    ...buildActionItems(input, translator),
  ];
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
    if (!WORD_CHAR_RE.test(prevCodePointString(text, index))) return MATCH_WORD;
    index = text.indexOf(needle, index + 1);
  }
  return MATCH_SUBSTRING;
}

function isSubsequence(text: string, needle: string): boolean {
  const needlePoints = Array.from(needle, (ch) => ch.codePointAt(0) ?? -1);
  let matched = 0;
  for (let i = 0; i < text.length && matched < needlePoints.length;) {
    const cp = text.codePointAt(i);
    if (cp === undefined) break;
    const step = cp > 0xffff ? 2 : 1;
    if (cp === needlePoints[matched]) {
      if (matched > 0 || i === 0 || !WORD_CHAR_RE.test(prevCodePointString(text, i))) {
        matched++;
      }
    }
    i += step;
  }
  return matched === needlePoints.length;
}

function matchToken(title: string, keywords: readonly string[], token: string): number | null {
  const titleMatch = matchText(title, token);
  if (titleMatch !== null) return titleMatch;
  const keywordMatches = keywords
    .map((keyword) => matchText(keyword, token))
    .filter((match) => match !== null);
  if (keywordMatches.length > 0) return KEYWORD_OFFSET + Math.min(...keywordMatches);
  return isSubsequence(title, token) ? MATCH_SUBSEQUENCE : null;
}

function scoreItem(item: QuickSwitcherItem, tokens: readonly string[]): number | null {
  const title = item.title.toLowerCase();
  const phraseMatch = matchText(title, tokens.join(" "));
  if (phraseMatch !== null) return phraseMatch;
  const keywords = item.keywords.map((keyword) => keyword.toLowerCase());
  let score = tokens.length > 1 ? KEYWORD_OFFSET : 0;
  for (const token of tokens) {
    const match = matchToken(title, keywords, token);
    if (match === null) return null;
    score += match;
  }
  return score;
}

function compareIdentity(a: QuickSwitcherItem, b: QuickSwitcherItem): number {
  const byTitle = a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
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
        .sort(
          (a, b) =>
            Number(a.status !== "running") - Number(b.status !== "running") ||
            b.createdAt.localeCompare(a.createdAt) ||
            compareIdentity(a, b),
        )
    : [];
  const inTree: QuickSwitcherItem[] = [...inTreeThreads, ...inTreeHarness];

  const threads = threadItems
    .filter((item) => item.parentTitle === null && item.threadId !== currentThreadId)
    .filter((item) => !inTreeThreads.some((entry) => entry.threadId === item.threadId))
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

function compactSharedPrefixes(
  values: Map<string, string>,
  fallbackIds?: ReadonlyMap<string, string>,
): Map<string, string> {
  const entries = [...values.entries()];
  const out = new Map<string, string>();
  for (const [key, value] of entries) {
    if (value.length <= COMPACT_PREFIX_MAX_LEN) {
      out.set(key, value);
      continue;
    }
    let maxShared = 0;
    for (const [otherKey, otherValue] of entries) {
      if (otherKey === key) continue;
      maxShared = Math.max(maxShared, commonPrefixLength(value, otherValue));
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
  for (const [key, val] of out) {
    if ((seen.get(val.trim().toLowerCase()) ?? 0) > 1) {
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
  const shortIds = computeUniqueShortIds(items.map((item) => item.threadId));
  const raw = new Map<string, string>();
  for (const item of items) {
    const val = resolved.get(item.key);
    const unique = val && (finalCounts.get(val.trim().toLowerCase()) ?? 0) === 1;
    const chosen = unique ? val : (shortIds.get(item.threadId) ?? val);
    if (chosen) raw.set(item.key, chosen);
  }
  const fallbackByKey = new Map<string, string>();
  for (const item of items) {
    const id = shortIds.get(item.threadId);
    if (id) fallbackByKey.set(item.key, id);
  }
  return compactSharedPrefixes(raw, fallbackByKey);
}

function resolveGenericCompactDetails(items: readonly QuickSwitcherItem[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!item.detail) continue;
    const norm = item.detail.trim().toLowerCase();
    counts.set(norm, (counts.get(norm) ?? 0) + 1);
  }
  const terminalIds = items.every((item) => item.kind === "terminal")
    ? computeUniqueShortIds(items.map((item) => item.terminalId))
    : null;
  const harnessIds = items.every((item) => item.kind === "harnessSubagent")
    ? computeUniqueShortIds(items.map((item) => item.subagentId))
    : null;
  const raw = new Map<string, string>();
  for (const item of items) {
    const detail = item.detail?.trim() || null;
    if (item.kind === "harnessSubagent" && item.shortId) {
      raw.set(item.key, item.shortId);
    } else if (detail && (counts.get(detail.toLowerCase()) ?? 0) === 1) {
      raw.set(item.key, detail);
    } else if (terminalIds && item.kind === "terminal") {
      const id = terminalIds.get(item.terminalId);
      if (id) raw.set(item.key, id);
    } else if (harnessIds && item.kind === "harnessSubagent") {
      const id = harnessIds.get(item.subagentId);
      if (id) raw.set(item.key, id);
    }
  }
  const fallbackByKey = new Map<string, string>();
  if (terminalIds) {
    for (const item of items) {
      if (item.kind !== "terminal") continue;
      const id = terminalIds.get(item.terminalId);
      if (id) fallbackByKey.set(item.key, id);
    }
  }
  if (harnessIds) {
    for (const item of items) {
      if (item.kind !== "harnessSubagent") continue;
      const id = harnessIds.get(item.subagentId);
      if (id) fallbackByKey.set(item.key, id);
    }
  }
  return compactSharedPrefixes(raw, fallbackByKey);
}

export function disambiguateVisibleForPhone(groups: QuickSwitcherGroup[]): QuickSwitcherGroup[] {
  const visible = groups.flatMap((group) => group.items);
  const byTitle = new Map<string, QuickSwitcherItem[]>();
  for (const item of visible) {
    const bucketKey = `${item.kind}\n${item.title.trim().toLowerCase()}\n${hostLabelOf(item).trim().toLowerCase()}`;
    byTitle.set(bucketKey, [...(byTitle.get(bucketKey) ?? []), item]);
  }
  const compactByKey = new Map<string, string>();
  for (const bucket of byTitle.values()) {
    const first = bucket[0];
    if (!first || bucket.length < 2) continue;
    const resolved =
      first.kind === "thread"
        ? resolveThreadCompactDetails(bucket as QuickSwitcherThreadItem[])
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

export function searchQuickSwitcher(
  items: readonly QuickSwitcherItem[],
  query: string,
  currentThreadId: string | null = null,
  translator: Translator = i18n(),
): QuickSwitcherGroup[] {
  const tokens = tokenize(query);
  if (tokens.length === 0)
    return disambiguateVisibleForPhone(suggestItems(items, currentThreadId, translator));

  const results = items
    .flatMap((item) => {
      const score = scoreItem(item, tokens);
      return score === null ? [] : [{ item, score }];
    })
    .sort((a, b) => a.score - b.score || compareTied(a.item, b.item))
    .slice(0, MAX_RESULTS)
    .map(({ item }) => item);
  return results.length > 0
    ? disambiguateVisibleForPhone([
        { id: "results", label: translator.t("switcher.group.results"), items: results },
      ])
    : [];
}
