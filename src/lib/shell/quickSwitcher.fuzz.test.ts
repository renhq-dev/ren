import type { RenAgent, RenProject, RenWorkspace } from "@ren/client";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import { describe, expect, it } from "vitest";
import { catalog as pseudoCatalog } from "../i18n/generated/catalogs/en-XA.ts";
import { createTranslator } from "../i18n/messages.ts";
import type { HarnessSubagentInfo } from "../daemon/daemon";
import type { LocationKind } from "../locations/location";
import { buildNewThreadCatalog } from "../locations/locationCatalog";
import { buildSidebarSections } from "../sidebar/sidebar";
import type { TerminalInfo } from "../terminals/terminalProtocol";
import { makeLocation, makeProject, makeThread } from "../../test/builders";
import { runSeeded, type SeededPrng } from "../../test/prng";
import {
  buildQuickSwitcherItems,
  searchQuickSwitcher,
  type QuickSwitcherGroup,
  type QuickSwitcherItem,
  type QuickSwitcherTerminal,
} from "./quickSwitcher";

const SWITCHER_SEEDS = Array.from({ length: 30 }, (_, i) => 0x9c0a_0001 + i * 7919);

const PSEUDO_TRANSLATOR = createTranslator({ locale: "en-XA", catalog: pseudoCatalog });

const TITLE_SAMPLES = [
  "",
  "   ",
  "Review",
  "Fix login",
  "Auth overhaul",
  "Ren",
  "Rename files",
  "Deploy 🚀",
  "Café résumé",
  "İnfo panel",
  "日本語テスト",
  "𠮷野家 ren",
  "😀🤁",
  "fix [.*+?^${}()|[\\]\\\\]",
  "a/b/c/d/e/f",
  "Very long title ".repeat(18).trim(),
  "😀".repeat(20),
] as const;

const BRANCH_SAMPLES = [
  "main",
  "feat-auth",
  "feature/design-system-contrast-buttons",
  "feature/design-system-contrast-tables",
  "feature/design-system-spacing-buttons",
  "aaaaaaaaaaaaaaaaaaaa😀😀😀😀😀😀",
  "aaaaaaaaaaaaaaaaaaaa😀😀😀😀😀😁",
  "日本語/ブランチ",
] as const;

const ADVERSARIAL_QUERIES = [
  "",
  "   ",
  "\t\n  ",
  "[.*+?^${}()|[\\]\\\\]",
  "(",
  "\\",
  "^$",
  "a+b*c?",
  "a",
  "ren",
  "fix login",
  "  FIX   LOGIN  ",
  "café",
  "CAFÉ",
  "İnfo",
  "日本語",
  "🚀",
  "𠮷",
  "🔁",
  "gpu box",
  "subagent",
  "settings",
  "z".repeat(500),
  `${"alpha ".repeat(84)}beta`,
  "[.*+?^${}()|]".repeat(40),
] as const;

function isWellFormedUtf16(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
        continue;
      }
      return false;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`quickSwitcher fuzz invariant failed (${context}): ${detail}`);
  }
}

function normalizeQueryPhrase(query: string): string {
  return query.toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

function shuffleCopy<T>(items: readonly T[], rng: SeededPrng): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

function buildRandomInput(rng: SeededPrng, seed: number) {
  const usePseudo = rng.bool(0.25);
  const translator = usePseudo ? PSEUDO_TRANSLATOR : undefined;

  const workspaceCount = 1 + rng.int(8);
  const workspaces: RenWorkspace[] = [];
  for (let i = 0; i < workspaceCount; i++) {
    const projectId = `proj-${i % Math.max(1, Math.min(4, workspaceCount))}`;
    workspaces.push(
      makeLocation(`ws-${seed}-${i}`, {
        projectId,
        projectDisplayName: rng.bool(0.4) ? rng.pick(TITLE_SAMPLES) : `proj-${i}`,
        branch: rng.pick(BRANCH_SAMPLES),
      }),
    );
  }

  const projectCount = rng.int(8);
  const projects: RenProject[] = [];
  for (let i = 0; i < projectCount; i++) {
    const isDir = rng.bool(0.35);
    const ghost = isDir && rng.bool(0.2);
    projects.push(
      makeProject(`p-${seed}-${i}`, {
        projectDisplayName: rng.bool(0.5) ? rng.pick(TITLE_SAMPLES) : `project-${i}`,
        projectKind: isDir ? "directory" : "git",
        projectRootPath: ghost
          ? ""
          : `/Users/dev/${rng.pick(["ren", "日本語", "my-app", "work"])}/${i}`,
      }),
    );
  }

  const remoteProjectCount = rng.int(5);
  const remoteProjects: RenProject[] = [];
  for (let i = 0; i < remoteProjectCount; i++) {
    remoteProjects.push(
      makeProject(`rp-${seed}-${i}`, {
        projectDisplayName: rng.bool(0.5) ? rng.pick(TITLE_SAMPLES) : `remote-proj-${i}`,
        projectRootPath: `/home/gpu/repos/${i}`,
      }),
    );
  }

  const folderCount = rng.int(5);
  const folders = Array.from({ length: folderCount }, (_, i) => ({
    id: `f-${seed}-${i}`,
    name: rng.bool(0.6) ? rng.pick(TITLE_SAMPLES) : `Folder ${i}`,
  }));

  const threadCount = 1 + rng.int(65);
  const agents: RenAgent[] = [];
  const pinnedIds: string[] = [];
  const agentFolders: Record<string, string> = {};
  const remotePrefix = "srv_gpu:";

  for (let i = 0; i < threadCount; i++) {
    const isRemote = rng.bool(0.25);
    const idBase = `${String(i).padStart(8, "0")}-${String(seed % 9999).padStart(4, "0")}-4000-8000-000000000000`;
    const id = isRemote ? `${remotePrefix}${idBase}` : idBase;
    const minute = rng.int(60);
    const hour = 10 + rng.int(12);
    const updatedAt = `2026-12-14T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`;
    const canHaveParent = agents.length > 0 && rng.bool(0.2);
    const parent = canHaveParent ? rng.pick(agents) : null;
    const sameHostParent =
      parent && parent.id.startsWith(remotePrefix) === id.startsWith(remotePrefix) ? parent : null;
    const labels: Record<string, string> = {};
    if (sameHostParent) {
      labels["ren.parent-agent-id"] = sameHostParent.id.replace(remotePrefix, "");
    }
    const ws = rng.bool(0.8) ? rng.pick(workspaces) : null;
    const status = rng.pick<RenAgent["status"]>(["idle", "running", "error"]);
    const requiresAttention = rng.bool(0.2);
    const title = rng.bool(0.75) ? rng.pick(TITLE_SAMPLES) : `Thread ${i}`;
    agents.push(
      makeThread(id, {
        title,
        workspaceId: ws?.id,
        status,
        requiresAttention,
        attentionReason: requiresAttention ? "permission" : undefined,
        updatedAt,
        labels,
      }),
    );
    if (!sameHostParent && rng.bool(0.2)) pinnedIds.push(id);
    if (!sameHostParent && folders.length > 0 && rng.bool(0.45)) {
      agentFolders[id] = rng.pick(folders).id;
    }
  }

  const harnessByThread = new Map<string, HarnessSubagentInfo[]>();
  for (const agent of agents) {
    if (!rng.bool(0.2)) continue;
    const subCount = 1 + rng.int(4);
    const subs: HarnessSubagentInfo[] = [];
    for (let j = 0; j < subCount; j++) {
      subs.push({
        id: `${agent.id.slice(0, 8)}-sub-${j}`,
        title: rng.pick(TITLE_SAMPLES),
        subtitle: rng.bool(0.4) ? rng.pick(TITLE_SAMPLES) : null,
        status: rng.pick<HarnessSubagentInfo["status"]>(["running", "completed", "error"]),
        cwd: null,
        provider: "claude",
        model: null,
        createdAt: `2026-12-14T10:${String(rng.int(60)).padStart(2, "0")}:00.000Z`,
      });
    }
    harnessByThread.set(agent.id, subs);
  }

  const terminalCount = rng.int(10);
  const terminals: QuickSwitcherTerminal[] = [];
  for (let i = 0; i < terminalCount; i++) {
    const isRemote = rng.bool(0.25);
    const id = `${isRemote ? remotePrefix : ""}term-${seed}-${i}`;
    const kind: LocationKind = rng.pick(["main", "worktree", "directory"]);
    const terminal: TerminalInfo = {
      id,
      name: rng.bool(0.5) ? rng.pick(TITLE_SAMPLES) : `term-${i}`,
      title: rng.bool(0.6) ? rng.pick(TITLE_SAMPLES) : undefined,
      cwd: `/Users/dev/${rng.pick(["ren", "日本語", "app"])}`,
      createdAt: `2026-12-14T10:${String(rng.int(60)).padStart(2, "0")}:00.000Z`,
    };
    terminals.push({
      terminal,
      location: rng.bool(0.7) ? { label: rng.pick(BRANCH_SAMPLES), kind } : null,
    });
  }

  const sidebarState: SidebarState = {
    ...DEFAULT_SIDEBAR_STATE,
    folders,
    agentFolders,
    pinnedIds,
  };

  const hostLabelFor = (key: string) => (key.startsWith(remotePrefix) ? "GPU Box" : null);
  const sections = buildSidebarSections(agents, workspaces, sidebarState);
  const catalog = buildNewThreadCatalog(projects, workspaces, agents);
  const remoteCatalog = buildNewThreadCatalog(remoteProjects, [], [], "srv_gpu");

  return {
    input: {
      sections,
      threadFolders: agentFolders,
      catalog,
      remoteCatalogs:
        remoteProjects.length > 0
          ? [{ serverId: "srv_gpu", hostLabel: "GPU Box", catalog: remoteCatalog }]
          : undefined,
      hostLabelFor,
      harnessSubagentsFor: (id: string) => harnessByThread.get(id) ?? [],
      terminals,
      hasRightSidebarContent: rng.bool(0.5),
      hasGit: rng.bool(0.5),
      hasThread: rng.bool(0.8),
      canFocusComposer: rng.bool(0.8),
      mac: rng.bool(0.5),
      translator,
    },
    agents,
    translator,
  };
}

function assertGroupInvariants(
  groups: readonly QuickSwitcherGroup[],
  items: readonly QuickSwitcherItem[],
  itemByKey: ReadonlyMap<string, QuickSwitcherItem>,
  query: string,
  currentThreadId: string | null,
  context: string,
): void {
  const seenKeys = new Set<string>();
  const seenGroupIds = new Set<string>();

  for (const group of groups) {
    assertInvariant(group.items.length > 0, context, `empty group ${group.id} returned`);
    assertInvariant(!seenGroupIds.has(group.id), context, `duplicate group id ${group.id}`);
    seenGroupIds.add(group.id);
    for (const item of group.items) {
      assertInvariant(
        itemByKey.has(item.key),
        context,
        `returned unknown item key ${item.key} not in built pool`,
      );
      assertInvariant(!seenKeys.has(item.key), context, `duplicate returned item key ${item.key}`);
      seenKeys.add(item.key);
      if (item.compactDetail !== undefined && item.compactDetail !== null) {
        assertInvariant(
          isWellFormedUtf16(item.compactDetail),
          context,
          `compactDetail for ${item.key} is ill-formed UTF-16: ${JSON.stringify(item.compactDetail)}`,
        );
      }
    }
  }

  const phrase = normalizeQueryPhrase(query);
  if (phrase.length === 0) {
    for (const group of groups) {
      if (group.id === "threads") {
        assertInvariant(
          group.items.length <= 6,
          context,
          `threads group exceeded cap: ${group.items.length}`,
        );
        for (const item of group.items) {
          assertInvariant(item.kind === "thread", context, `non-thread in threads group`);
          if (item.kind === "thread") {
            assertInvariant(
              item.parentTitle === null && item.threadId !== currentThreadId,
              context,
              `threads group included child or current thread ${item.threadId}`,
            );
          }
        }
      } else if (group.id === "terminals") {
        assertInvariant(
          group.items.length <= 4,
          context,
          `terminals group exceeded cap: ${group.items.length}`,
        );
        assertInvariant(
          group.items.every((item) => item.kind === "terminal"),
          context,
          `non-terminal in terminals group`,
        );
      } else if (group.id === "actions") {
        assertInvariant(
          group.items.every((item) => item.kind === "action"),
          context,
          `non-action in actions group`,
        );
      } else if (group.id.startsWith("thread-tree:")) {
        for (const item of group.items) {
          assertInvariant(
            item.kind === "thread" || item.kind === "harnessSubagent",
            context,
            `unexpected kind ${item.kind} in ${group.id}`,
          );
          if (item.kind === "thread") {
            assertInvariant(
              item.threadId !== currentThreadId,
              context,
              `currentThreadId ${currentThreadId} leaked into ${group.id}`,
            );
          }
        }
      } else {
        assertInvariant(false, context, `unexpected empty-query group id ${group.id}`);
      }
    }
    return;
  }

  if (groups.length === 0) {
    const exactOrPrefix = items.filter((item) => {
      const lower = item.title.toLowerCase();
      return lower === phrase || lower.startsWith(phrase);
    });
    assertInvariant(
      exactOrPrefix.length === 0,
      context,
      `empty search result dropped ${exactOrPrefix.length} exact/prefix matches for ${JSON.stringify(phrase)}`,
    );
    return;
  }

  assertInvariant(
    groups.length === 1 && groups[0]!.id === "results",
    context,
    `non-empty query returned unexpected groups: ${groups.map((g) => g.id).join(",")}`,
  );
  const results = groups[0]!.items;
  assertInvariant(results.length <= 50, context, `results exceeded MAX_RESULTS: ${results.length}`);

  const exactKeys = items
    .filter((item) => item.title.toLowerCase() === phrase)
    .map((item) => item.key);
  const prefixKeys = items
    .filter((item) => {
      const lower = item.title.toLowerCase();
      return lower !== phrase && lower.startsWith(phrase);
    })
    .map((item) => item.key);
  const returnedKeySet = new Set(results.map((item) => item.key));

  if (exactKeys.length <= 50) {
    for (const key of exactKeys) {
      assertInvariant(
        returnedKeySet.has(key),
        context,
        `exact-title match ${key} dropped for query ${JSON.stringify(query)}`,
      );
    }
    for (let i = 0; i < exactKeys.length; i++) {
      assertInvariant(
        results[i]!.title.toLowerCase() === phrase,
        context,
        `non-exact item ${results[i]!.key} ranked ahead of exact-title match at index ${i}`,
      );
    }
  }

  if (exactKeys.length + prefixKeys.length <= 50) {
    for (const key of prefixKeys) {
      assertInvariant(
        returnedKeySet.has(key),
        context,
        `exact-prefix match ${key} dropped for query ${JSON.stringify(query)}`,
      );
    }
    for (let i = exactKeys.length; i < exactKeys.length + prefixKeys.length; i++) {
      assertInvariant(
        results[i]!.title.toLowerCase().startsWith(phrase),
        context,
        `non-prefix item ${results[i]!.key} ranked ahead of prefix match at index ${i}`,
      );
    }
  }
}

describe("quickSwitcher adversarial pool and search fuzz", () => {
  it("builds unique items and preserves ranking, filtering, determinism, and UTF-16 invariants across randomized pools and queries", async () => {
    let totalQueries = 0;
    let hitResultCap = 0;
    let hitThreadTree = 0;
    let hitCompactDetail = 0;
    let hitExactMatch = 0;

    for (const seed of SWITCHER_SEEDS) {
      await runSeeded("quickSwitcher", seed, (rng) => {
        const { input, agents, translator } = buildRandomInput(rng, seed);
        const items = buildQuickSwitcherItems(input);
        const itemsRepeat = buildQuickSwitcherItems(input);
        expect(itemsRepeat).toEqual(items);

        const itemByKey = new Map<string, QuickSwitcherItem>();
        for (const item of items) {
          assertInvariant(
            !itemByKey.has(item.key),
            `seed=${seed} build`,
            `buildQuickSwitcherItems emitted duplicate key ${item.key}`,
          );
          itemByKey.set(item.key, item);
        }

        const queries: string[] = [...ADVERSARIAL_QUERIES];
        for (let k = 0; k < 8; k++) {
          const picked = rng.pick(items);
          queries.push(picked.title);
          if (picked.title.length >= 2) {
            let cut = Math.max(1, Math.floor(picked.title.length / 2));
            const prev = picked.title.charCodeAt(cut - 1);
            const next = picked.title.charCodeAt(cut);
            if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) cut++;
            queries.push(picked.title.slice(0, cut));
          }
          if (picked.keywords.length > 0) {
            queries.push(rng.pick(picked.keywords));
          }
        }

        const currentThreadId = rng.bool(0.7) && agents.length > 0 ? rng.pick(agents).id : null;

        for (let qIdx = 0; qIdx < queries.length; qIdx++) {
          totalQueries++;
          const query = queries[qIdx]!;
          const ctx = `seed=${seed} qIdx=${qIdx} query=${JSON.stringify(query.slice(0, 60))} current=${currentThreadId}`;

          const first = searchQuickSwitcher(items, query, currentThreadId, translator);
          const second = searchQuickSwitcher(items, query, currentThreadId, translator);
          assertInvariant(
            JSON.stringify(first) === JSON.stringify(second),
            ctx,
            `non-deterministic searchQuickSwitcher output for identical inputs`,
          );

          assertGroupInvariants(first, items, itemByKey, query, currentThreadId, ctx);

          if (first.some((g) => g.id === "results" && g.items.length === 50)) hitResultCap++;
          if (first.some((g) => g.id.startsWith("thread-tree:"))) hitThreadTree++;
          if (first.some((g) => g.items.some((i) => Boolean(i.compactDetail)))) hitCompactDetail++;
          const phrase = normalizeQueryPhrase(query);
          if (phrase.length > 0 && first[0]?.items[0]?.title.toLowerCase() === phrase) {
            hitExactMatch++;
          }

          if (normalizeQueryPhrase(query).length > 0 && qIdx % 4 === 0) {
            const shuffled = shuffleCopy(items, rng);
            const fromShuffled = searchQuickSwitcher(shuffled, query, currentThreadId, translator);
            assertInvariant(
              JSON.stringify(fromShuffled.map((g) => g.items.map((i) => i.key))) ===
                JSON.stringify(first.map((g) => g.items.map((i) => i.key))),
              ctx,
              `searchQuickSwitcher order depended on input array order`,
            );
          }
        }
      });
    }

    expect(totalQueries).toBeGreaterThan(SWITCHER_SEEDS.length * ADVERSARIAL_QUERIES.length);
    expect(hitResultCap).toBeGreaterThan(0);
    expect(hitThreadTree).toBeGreaterThan(0);
    expect(hitCompactDetail).toBeGreaterThan(0);
    expect(hitExactMatch).toBeGreaterThan(0);
  });

  it("regression: does not splice surrogate pairs, splits compact prefixes on UTF-16 boundaries, and respects astral word boundaries", () => {
    const emojiItems = buildQuickSwitcherItems({
      sections: buildSidebarSections(
        [makeThread("t-emoji", { title: "😀🤁" })],
        [],
        DEFAULT_SIDEBAR_STATE,
      ),
      threadFolders: {},
      catalog: buildNewThreadCatalog([], [], []),
      terminals: [],
      hasRightSidebarContent: false,
      hasGit: false,
    });
    expect(searchQuickSwitcher(emojiItems, "🔁")).toEqual([]);

    const astralBoundaryItems = buildQuickSwitcherItems({
      sections: buildSidebarSections(
        [
          makeThread("t-astral-mid", { title: "𠮷ren", updatedAt: "2026-12-14T10:05:00.000Z" }),
          makeThread("t-word", { title: "fix ren", updatedAt: "2026-12-14T10:00:00.000Z" }),
        ],
        [],
        DEFAULT_SIDEBAR_STATE,
      ),
      threadFolders: {},
      catalog: buildNewThreadCatalog([], [], []),
      terminals: [],
      hasRightSidebarContent: false,
      hasGit: false,
    });
    expect(
      searchQuickSwitcher(astralBoundaryItems, "ren").flatMap((g) => g.items.map((i) => i.key)),
    ).toEqual(["thread:t-word", "thread:t-astral-mid"]);

    const compactItems = buildQuickSwitcherItems({
      sections: buildSidebarSections(
        [
          makeThread("t-a", { title: "Same", workspaceId: "wa" }),
          makeThread("t-b", { title: "Same", workspaceId: "wb" }),
        ],
        [
          makeLocation("wa", { branch: "aaaaaaaaaaaaaaaaaaaa😀😀😀😀😀😀" }),
          makeLocation("wb", { branch: "aaaaaaaaaaaaaaaaaaaa😀😀😀😀😀😁" }),
        ],
        DEFAULT_SIDEBAR_STATE,
      ),
      threadFolders: {},
      catalog: buildNewThreadCatalog([], [], []),
      terminals: [],
      hasRightSidebarContent: false,
      hasGit: false,
    });
    const compactResults = searchQuickSwitcher(compactItems, "same").flatMap((g) => g.items);
    expect(compactResults).toHaveLength(2);
    for (const item of compactResults) {
      expect(item.compactDetail).toBeTruthy();
      expect(isWellFormedUtf16(item.compactDetail!)).toBe(true);
    }

    const root = makeThread("root", { title: "Root" });
    const harnessItems = buildQuickSwitcherItems({
      sections: buildSidebarSections([root], [], DEFAULT_SIDEBAR_STATE),
      threadFolders: {},
      catalog: buildNewThreadCatalog([], [], [root]),
      harnessSubagentsFor: (id) =>
        id === "root"
          ? [
              {
                id: "s-b",
                title: "Beta",
                subtitle: null,
                status: "running",
                cwd: null,
                provider: "claude",
                model: null,
                createdAt: "2026-12-14T10:00:00.000Z",
              },
              {
                id: "s-a",
                title: "Alpha",
                subtitle: null,
                status: "running",
                cwd: null,
                provider: "claude",
                model: null,
                createdAt: "2026-12-14T10:00:00.000Z",
              },
            ]
          : [],
      terminals: [],
      hasRightSidebarContent: false,
      hasGit: false,
    });
    expect(
      searchQuickSwitcher(harnessItems.toReversed(), "", "root")[0]?.items.map((i) => i.key),
    ).toEqual(searchQuickSwitcher(harnessItems, "", "root")[0]?.items.map((i) => i.key));
  });
});
