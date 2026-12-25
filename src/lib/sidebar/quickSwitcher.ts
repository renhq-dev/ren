import { threadDisplayName, statusRank, type ThreadStatusKind } from "../threads/threads";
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
import { isMac, shortcutLabelFor } from "../interaction/keyboardShortcuts";
import { findNextAttentionThreadId } from "../interaction/shortcuts";
import type { SidebarNode, SidebarSections } from "./sidebar";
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
  | "checkForUpdates"
  | "openSettings";

interface ItemBase {
  key: string;
  title: string;
  detail: string | null;
  keywords: readonly string[];
}

interface QuickSwitcherThreadItem extends ItemBase {
  kind: "thread";
  threadId: string;
  shortId: string | null;
  parentTitle: string | null;
  status: ThreadStatusKind;
  model: string | null;
  harness: string;
  latestActivityAt: string;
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
  shortcut: string | null;
}

export type QuickSwitcherItem =
  | QuickSwitcherThreadItem
  | QuickSwitcherFolderItem
  | QuickSwitcherProjectItem
  | QuickSwitcherTerminalItem
  | QuickSwitcherActionItem;

const SHORTCUT_MODIFIERS = new Set(["⌘", "⌥", "⇧", "⌃"]);

export function splitShortcutKeys(shortcut: string): string[] {
  const trimmed = shortcut.trim();
  if (!trimmed) return [];
  const tokens: string[] = [];
  let buffer = "";
  const flush = () => {
    if (!buffer) return;
    tokens.push(buffer);
    buffer = "";
  };
  for (const char of trimmed) {
    if (/\s/.test(char)) {
      flush();
    } else if (SHORTCUT_MODIFIERS.has(char)) {
      flush();
      tokens.push(char);
    } else if (char === "+" && buffer.length > 0) {
      flush();
    } else {
      buffer += char;
    }
  }
  flush();
  return tokens;
}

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

interface QuickSwitcherGroup {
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
  remoteCatalogs?: readonly QuickSwitcherRemoteCatalog[];
  hostLabelFor?: (key: string) => string | null;
  terminals: readonly QuickSwitcherTerminal[];
  hasRightSidebarContent: boolean;
  hasGit: boolean;
  hasThread?: boolean;
  canFocusComposer?: boolean;
  mac?: boolean;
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
  folder: 1,
  project: 2,
  terminal: 3,
  action: 4,
};

function tokenize(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

function presentStrings(values: readonly (string | null | undefined)[]): string[] {
  return values.filter((value): value is string => Boolean(value));
}

function describeThread(
  node: SidebarNode,
  folderName: string | null,
  parentTitle: string | null,
): { detail: string; keywords: string[] } {
  const context = formatMentionContext(node.thread, node.location, parentTitle);
  return {
    detail: context.contextLabel,
    keywords: presentStrings([
      context.contextLabel,
      node.contextLabel,
      context.projectName,
      context.locationName,
      context.branch,
      folderName,
    ]),
  };
}

function buildThreadItems(
  nodes: readonly SidebarNode[],
  folderName: string | null,
  parentTitle: string | null,
  hostLabelFor?: (key: string) => string | null,
): QuickSwitcherThreadItem[] {
  return nodes.flatMap((node) => {
    const { thread } = node;
    const title = threadDisplayName(thread);
    const hostLabel = hostLabelFor?.(thread.id) ?? null;
    const described = describeThread(node, folderName, parentTitle);
    return [
      {
        kind: "thread" as const,
        key: `thread:${thread.id}`,
        title,
        detail: described.detail,
        keywords: hostLabel ? [...described.keywords, hostLabel] : described.keywords,
        threadId: thread.id,
        shortId: null,
        parentTitle,
        status: node.effectiveStatus,
        model: thread.model ?? null,
        harness: thread.provider,
        latestActivityAt: node.latestActivityAt,
        ...(hostLabel ? { hostLabel } : {}),
      },
      ...buildThreadItems(node.children, folderName, title, hostLabelFor),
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
  hostLabelFor?: (key: string) => string | null,
): QuickSwitcherTerminalItem[] {
  return terminals.map(({ terminal, location }) => {
    const detail = location ? terminalLocationTag(terminal, location.label) || null : null;
    const hostLabel = hostLabelFor?.(terminal.id) ?? null;
    return {
      kind: "terminal",
      key: `terminal:${terminal.id}`,
      title: terminalLabel(terminal),
      detail,
      keywords: presentStrings([
        terminalAlias(terminal),
        location?.label,
        terminal.cwd,
        hostLabel,
        "Terminal",
      ]),
      terminalId: terminal.id,
      locationKind: detail && location ? location.kind : null,
      createdAt: terminal.createdAt ?? "",
      ...(hostLabel ? { hostLabel } : {}),
    };
  });
}

function buildActionItems(input: QuickSwitcherInput): QuickSwitcherActionItem[] {
  const mac = input.mac ?? isMac();
  const hasAttention = findNextAttentionThreadId(input.sections, null, new Map()) !== null;
  const actions: [QuickSwitcherAction, string, string | null, boolean, string[]?][] = [
    ["newThread", "New thread", shortcutLabelFor("New thread", mac), true],
    [
      "nextAttention",
      "Jump to next finished or needs input",
      shortcutLabelFor("Next finished or needs input", mac),
      hasAttention,
      ["Unread"],
    ],
    ["focusThreads", "Focus threads", null, true, ["Threads", "Left sidebar", "List"]],
    [
      "focusTimeline",
      "Focus timeline",
      null,
      input.hasThread ?? true,
      ["Timeline", "Messages", "Reading"],
    ],
    [
      "focusComposer",
      "Focus message",
      shortcutLabelFor("Focus composer", mac),
      input.canFocusComposer ?? true,
      ["Message", "Composer", "Reply", "Input"],
    ],
    [
      "focusDetails",
      "Focus details",
      null,
      input.hasRightSidebarContent,
      ["Details", "Right sidebar", "Inspector"],
    ],
    [
      "toggleLeftSidebar",
      "Toggle left sidebar",
      shortcutLabelFor("Toggle left sidebar", mac),
      true,
    ],
    [
      "toggleRightSidebar",
      "Toggle right sidebar",
      shortcutLabelFor("Toggle right sidebar", mac),
      input.hasRightSidebarContent,
    ],
    [
      "openGitChanges",
      "Git changes",
      null,
      input.hasGit,
      ["Diff", "Uncommitted", "Branch", "Commits"],
    ],
    ["openTerminals", "Terminals", shortcutLabelFor("Toggle terminals", mac), true],
    ["openSchedules", "Schedules", null, true, ["Scheduled threads", "Recurring", "Cron"]],
    ["openShortcuts", "Shortcuts", null, true, ["Keyboard shortcuts", "Keys", "Hotkeys"]],
    [
      "checkForUpdates",
      "Check for updates",
      null,
      true,
      ["Update", "Version", "Upgrade", "Restart"],
    ],
    ["openSettings", "Settings", shortcutLabelFor("Open or close Settings", mac), true],
  ];
  return actions
    .filter(([, , , available]) => available)
    .map(([action, title, shortcut, , keywords = []]) => ({
      kind: "action",
      key: `action:${action}`,
      title,
      detail: null,
      keywords,
      action,
      shortcut: shortcut || null,
    }));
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

export function buildQuickSwitcherItems(input: QuickSwitcherInput): QuickSwitcherItem[] {
  const { pinned, inbox, folders } = input.sections;
  const folderNames = new Map(folders.map(({ folder }) => [folder.id, folder.name]));
  return [
    ...disambiguateThreads([
      ...pinned.flatMap((node) => {
        const folderName = folderNames.get(input.threadFolders[node.thread.id]) ?? null;
        return buildThreadItems([node], folderName, null, input.hostLabelFor);
      }),
      ...buildThreadItems(inbox, null, null, input.hostLabelFor),
      ...folders.flatMap((group) =>
        buildThreadItems(group.nodes, group.folder.name, null, input.hostLabelFor),
      ),
    ]),
    ...folders.map(({ folder, nodes }) => ({
      kind: "folder" as const,
      key: `folder:${folder.id}`,
      title: folder.name,
      detail: `${nodes.length} ${nodes.length === 1 ? "thread" : "threads"}`,
      keywords: [],
      folderId: folder.id,
    })),
    ...buildProjectItems(input.catalog),
    ...(input.remoteCatalogs ?? []).flatMap((remote) =>
      buildProjectItems(remote.catalog, { serverId: remote.serverId, hostLabel: remote.hostLabel }),
    ),
    ...buildTerminalItems(input.terminals, input.hostLabelFor),
    ...buildActionItems(input),
  ];
}

function matchText(text: string, needle: string): number | null {
  if (text === needle) return MATCH_EXACT;
  let index = text.indexOf(needle);
  if (index === 0) return MATCH_PREFIX;
  if (index < 0) return null;
  while (index > 0) {
    if (!WORD_CHAR_RE.test(text[index - 1])) return MATCH_WORD;
    index = text.indexOf(needle, index + 1);
  }
  return MATCH_SUBSTRING;
}

function isSubsequence(text: string, needle: string): boolean {
  let matched = 0;
  for (let i = 0; i < text.length && matched < needle.length; i++) {
    if (text[i] !== needle[matched]) continue;
    if (matched === 0 && i > 0 && WORD_CHAR_RE.test(text[i - 1])) continue;
    matched++;
  }
  return matched === needle.length;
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
): QuickSwitcherGroup[] {
  const threads = items
    .filter((item) => item.kind === "thread")
    .filter((item) => item.parentTitle === null && item.threadId !== currentThreadId)
    .slice()
    .sort((a, b) => attentionTier(a) - attentionTier(b) || compareRecent(a, b))
    .slice(0, MAX_RECENT_THREADS);
  const terminals = items
    .filter((item) => item.kind === "terminal")
    .slice()
    .sort(compareTerminals)
    .slice(0, MAX_SUGGESTED_TERMINALS);
  const groups: QuickSwitcherGroup[] = [
    { label: "Threads", items: threads },
    { label: "Terminals", items: terminals },
    { label: "Actions", items: items.filter((item) => item.kind === "action") },
  ];
  return groups.filter((group) => group.items.length > 0);
}

export function searchQuickSwitcher(
  items: readonly QuickSwitcherItem[],
  query: string,
  currentThreadId: string | null = null,
): QuickSwitcherGroup[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return suggestItems(items, currentThreadId);

  const results = items
    .flatMap((item) => {
      const score = scoreItem(item, tokens);
      return score === null ? [] : [{ item, score }];
    })
    .slice()
    .sort((a, b) => a.score - b.score || compareTied(a.item, b.item))
    .slice(0, MAX_RESULTS)
    .map(({ item }) => item);
  return results.length > 0 ? [{ label: "Results", items: results }] : [];
}
