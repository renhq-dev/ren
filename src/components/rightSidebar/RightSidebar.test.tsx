import type { RenAgent } from "@ren/client";
import { emptyInstructions, type AppliedOpen } from "@ren/protocol/ren/instructions";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostInfo } from "../../lib/daemon/hostRef";
import { readTooltipContent } from "../../lib/interaction/tooltip";
import type { ChangesLine, RightSidebarView } from "../../lib/git/locationGitStore";
import {
  createInstructionsStore,
  InstructionsContext,
  type InstructionsStore,
} from "../../lib/settings/instructionsStore";
import type { ThreadLocationInfo } from "../../lib/locations/location";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { DraftWorktreeBase } from "../../lib/threads/newThreadSidebar";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import { isDisabled } from "../../lib/interaction/disabled";
import { ACTIVITY_ROW_SELECTOR } from "./ActivityRows";
import { RightSidebar } from "./RightSidebar";

const thread = {
  id: "t1",
  title: "Parent",
  status: "idle",
  provider: "claude",
  model: "claude-fable-5-2",
} as unknown as RenAgent;

const baseLoc: ThreadLocationInfo = {
  kind: "worktree",
  isGit: true,
  repoHost: "github",
  repoLabel: "ren",
  repoSlug: "acme/ren",
  repoUrl: "https://github.com/acme/ren",
  pathLabel: "brawny-tiger",
  rawCwd: "/Users/dev/.ren-daemon/worktrees/a1b2/brawny-tiger",
  rootPath: "/Users/dev/code/ren",
  branch: "main",
  aheadCount: 0,
  behindCount: 0,
  isDirty: null,
  diffStat: null,
};

const sub = (status: string) => ({
  id: status,
  title: `Subagent ${status}`,
  subtitle: null,
  status,
  cwd: null,
  createdAt: "2026-12-14T04:00:00.000Z",
});

const baseActivity = {
  subagents: () => [],
  harnessSubagents: () => ["running", "completed", "failed"].map(sub),
  runningHarnessSubagents: () => [sub("running")],
  subscriptions: () => ({ peers: [], quietSubagentIds: new Set<string>() }),
  bgItems: () => [],
  bgKnown: () => true,
  stoppingIds: () => ({}),
  stopWork: async () => {},
  stopError: () => null,
  clearStopError: () => {},
} as unknown as ThreadActivityStore;

let host: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(
  opts: {
    thread?: () => RenAgent;
    loc?: Partial<ThreadLocationInfo> | (() => Partial<ThreadLocationInfo>);
    changes?: () => ChangesLine;
    baseRef?: string | null;
    remote?: boolean;
    hostInfo?: HostInfo;
    activity?: Partial<ThreadActivityStore>;
    instructions?: InstructionsStore;
    error?: () => string | null;
    worktreeBase?: DraftWorktreeBase;
    pendingBranch?: string | null;
    creating?: boolean;
    onAct?: (action: string) => void;
  } = {},
) {
  dispose?.();
  const view = {
    location: () => ({ ...baseLoc, ...(typeof opts.loc === "function" ? opts.loc() : opts.loc) }),
    isGit: () => true,
    changes: opts.changes ?? (() => ({ kind: "clean" })),
    baseRef: () => (opts.baseRef === undefined ? "origin/main" : opts.baseRef),
    error: opts.error ?? (() => null),
    retry: () => opts.onAct?.("retry"),
  } as unknown as RightSidebarView;
  const activity = { ...baseActivity, ...opts.activity };
  const current = opts.thread ?? (() => thread);
  dispose = render(
    () =>
      opts.instructions ? (
        <InstructionsContext.Provider value={opts.instructions}>
          <RightSidebar
            class=""
            thread={current()}
            remote={opts.remote}
            host={opts.hostInfo}
            view={view}
            activity={activity}
            sameWorktreeThreads={[]}
            onSelectThread={() => {}}
            onOpenSubagent={(id) => opts.onAct?.(id)}
            onOpenGit={(tab) => opts.onAct?.(tab)}
            onOpenFiles={(path) => opts.onAct?.(path)}
          />
        </InstructionsContext.Provider>
      ) : (
        <RightSidebar
          class=""
          thread={current()}
          remote={opts.remote}
          host={opts.hostInfo}
          view={view}
          activity={activity}
          sameWorktreeThreads={[]}
          worktreeBase={opts.worktreeBase}
          pendingBranch={opts.pendingBranch}
          creating={opts.creating}
          onSelectThread={() => {}}
          onOpenSubagent={(id) => opts.onAct?.(id)}
          onOpenGit={(tab) => opts.onAct?.(tab)}
          onOpenFiles={(path) => opts.onAct?.(path)}
        />
      ),
    host,
  );
  return host;
}

const section = (label: string) => host.querySelector(`section[aria-label="${label}"]`);

describe("RightSidebar", () => {
  it("renders single-line Changes when clean, loading, or zero-line, and two-line stats and dual-scope summaries when dirty", () => {
    const [line, setLine] = createSignal<ChangesLine>({ kind: "clean" });
    mount({ changes: line });
    const changesRow = () =>
      [...section("Git")!.querySelectorAll("button")].find((btn) =>
        btn.textContent?.includes("Changes"),
      )!;
    const overflowTooltips = () =>
      [...changesRow().querySelectorAll("[data-tooltip-overflow]")].map((el) =>
        el.getAttribute("data-tooltip"),
      );

    expect(changesRow().textContent).toBe("Changes");
    expect(changesRow().children).toHaveLength(2);
    expect(changesRow().getAttribute("data-tooltip")).toBe(
      "Uncommitted and branch changes vs origin/main",
    );
    expect(overflowTooltips()).toEqual([]);

    setLine({ kind: "loading" });
    expect(changesRow().children).toHaveLength(2);
    expect(changesRow().querySelector('[aria-label="Loading changes"]')).not.toBeNull();

    setLine({ kind: "files", files: 1, additions: 0, deletions: 0 });
    expect(changesRow().children).toHaveLength(2);
    expect(changesRow().textContent).toBe("Changes1 file");
    expect(overflowTooltips()).toEqual(["1 file"]);

    setLine({ kind: "files", files: 1_024, additions: 12_480, deletions: 3_910 });
    expect(changesRow().children).toHaveLength(3);
    expect(changesRow().textContent).toBe("Changes1,024 files+12,480−3,910");
    expect(overflowTooltips()).toEqual(["1,024 files"]);

    setLine({ kind: "files", files: 2, additions: 5, deletions: 0 });
    expect(changesRow().children).toHaveLength(3);
    expect(changesRow().textContent).toBe("Changes2 files+5");

    setLine({ kind: "files", files: 2, additions: 0, deletions: 4 });
    expect(changesRow().children).toHaveLength(3);
    expect(changesRow().textContent).toBe("Changes2 files−4");

    setLine({ kind: "summary", text: "18 vs main", additions: 312, deletions: 48 });
    expect(changesRow().children).toHaveLength(3);
    expect(changesRow().textContent).toBe("Changes18 vs main+312−48");
    expect(changesRow().getAttribute("data-tooltip")).toBe(
      "Uncommitted and branch changes vs origin/main",
    );
    expect(overflowTooltips()).toEqual(["18 vs main"]);

    setLine({ kind: "summary", text: "2 uncommitted", additions: 0, deletions: 0 });
    expect(changesRow().children).toHaveLength(2);
    expect(changesRow().textContent).toBe("Changes2 uncommitted");

    setLine({
      kind: "summary",
      text: "5 uncommitted",
      secondary: "18 vs main",
      additions: 312,
      deletions: 48,
    });
    expect(changesRow().children).toHaveLength(3);
    expect(changesRow().textContent).toBe("Changes5 uncommitted+312−4818 vs main");
    expect(changesRow().getAttribute("data-tooltip")).toBe("5 uncommitted, 18 vs main");
    expect(overflowTooltips()).toEqual(["5 uncommitted", "18 vs main"]);

    setLine({
      kind: "summary",
      text: "2 uncommitted",
      secondary: "18 vs main",
      additions: 0,
      deletions: 0,
    });
    expect(changesRow().children).toHaveLength(3);
    expect(changesRow().textContent).toBe("Changes2 uncommitted18 vs main");
    expect(changesRow().getAttribute("data-tooltip")).toBe("2 uncommitted, 18 vs main");
    expect(overflowTooltips()).toEqual(["2 uncommitted", "18 vs main"]);

    mount({
      baseRef: null,
      changes: () => ({ kind: "files", files: 18, additions: 2_603, deletions: 412 }),
    });
    expect(changesRow().getAttribute("data-tooltip")).toBe("Changes since the last commit");
    expect(changesRow().textContent).toBe("Changes18 files+2,603−412");
  });

  it("splits ahead and behind between Commits and Branch, mirrors behind status onto Copy branch, and clears detail while copied", async () => {
    const behind = () =>
      [...section("Git")!.querySelectorAll<HTMLElement>("[data-tooltip]")].find((el) =>
        el.textContent?.endsWith("behind"),
      );
    const copyBranch = () =>
      section("Git")!.querySelector<HTMLButtonElement>(
        'button[aria-label="Copy branch"], button[aria-label="Copied branch"]',
      )!;
    const commits = () =>
      [...section("Git")!.querySelectorAll("button")].find((el) =>
        el.textContent?.startsWith("Commits"),
      )!;
    mount({
      loc: { aheadCount: 2, behindCount: 5, isDirty: true },
      baseRef: "refs/remotes/origin/main",
    });
    expect(commits().textContent).toBe("Commits2 ahead");
    expect([
      behind()!.textContent,
      behind()!.dataset.tooltip,
      behind()!.dataset.tooltipDetail,
    ]).toEqual(["5 behind", "5 commits behind main", undefined]);
    expect([
      copyBranch().dataset.tooltip,
      copyBranch().dataset.tooltipDetail,
      copyBranch().dataset.tooltipTone,
    ]).toEqual(["Copy branch", "5 commits behind main", undefined]);

    mount({ loc: { kind: "main", aheadCount: 0, behindCount: 1, isDirty: true }, baseRef: null });
    expect(commits().textContent).toBe("Commits");
    expect([behind()!.dataset.tooltip, behind()!.dataset.tooltipDetail]).toEqual([
      "1 commit behind",
      "Uncommitted changes block auto-update",
    ]);
    expect([
      copyBranch().dataset.tooltip,
      copyBranch().dataset.tooltipDetail,
      copyBranch().dataset.tooltipTone,
    ]).toEqual(["Copy branch", "Uncommitted changes block auto-update", "warn"]);

    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      copyBranch().click();
      await vi.waitFor(() => expect(copyBranch().dataset.copied).toBe("true"));
      expect([
        copyBranch().dataset.tooltip,
        copyBranch().dataset.tooltipDetail,
        copyBranch().dataset.tooltipTone,
      ]).toEqual(["Copied", undefined, undefined]);
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }

    mount({ loc: { behindCount: 0 } });
    expect(behind()).toBeUndefined();
    expect([
      copyBranch().dataset.tooltip,
      copyBranch().dataset.tooltipDetail,
      copyBranch().dataset.tooltipTone,
    ]).toEqual(["Copy branch", undefined, undefined]);
  });

  it("leaves context usage to the composer", () => {
    mount({
      thread: () => ({
        ...thread,
        lastUsage: { contextWindowMaxTokens: 200_000, contextWindowUsedTokens: 186_000 },
      }),
    });
    expect(section("Git")).not.toBeNull();
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(section("Context")).toBeNull();
  });

  it("shows only running harness subagents and hides the section when none run", () => {
    mount();
    expect([...section("Subagents")!.querySelectorAll("button")]).toHaveLength(1);
    mount({ activity: { runningHarnessSubagents: () => [] } });
    expect(section("Subagents")).toBeNull();
  });

  it("marks only the subagents that send no updates and explains it in the row tooltip", () => {
    const node = (id: string): SidebarNode => ({
      thread: { ...thread, id, title: id },
      location: null,
      parentId: thread.id,
      contextLabel: null,
      ownStatus: "finished",
      effectiveStatus: "finished",
      latestActivityAt: "2026-12-14T04:00:00.000Z",
      children: [],
    });
    mount({
      activity: {
        subagents: () => [node("bench runner"), node("cache review")],
        subagentHostLabel: () => null,
        runningHarnessSubagents: () => [],
        subscriptions: () => ({ peers: [], quietSubagentIds: new Set(["bench runner"]) }),
      },
    });
    const [quiet, subscribed] = section("Subagents")!.querySelectorAll("button");
    expect(quiet.querySelector('[role="img"][aria-label="No updates"]')).not.toBeNull();
    expect(readTooltipContent(quiet)).toMatchObject({
      text: "bench runner",
      detail: expect.any(String),
      overflowOnly: false,
    });
    expect(subscribed.querySelector('[aria-label="No updates"]')).toBeNull();
    expect(readTooltipContent(subscribed)).toMatchObject({
      text: "cache review",
      detail: null,
      overflowOnly: true,
    });
  });

  it("never offers Reveal in Finder for remote threads, with or without a host row", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    mount();
    expect(section("Location")!.querySelector('[aria-label="Reveal in Finder"]')).not.toBeNull();
    mount({ remote: true });
    expect(host.querySelector("[data-host-row]")).toBeNull();
    expect(section("Location")!.querySelector('[aria-label="Reveal in Finder"]')).toBeNull();
    expect(section("Location")!.querySelector('[aria-label="Copy path"]')).not.toBeNull();
    expect(host.firstElementChild?.getAttribute("data-host-id")).toBeNull();
    mount({ remote: true, thread: () => ({ ...thread, id: "srv_gpu:t1" }) });
    expect(host.firstElementChild?.getAttribute("data-host-id")).toBe("srv_gpu");
    mount({
      hostInfo: {
        hostId: "srv_gpu",
        label: "GPU Box",
        isPrimary: false,
        status: "online",
        enabled: true,
        nextRetryAt: null,
      },
    });
    expect(host.querySelector("[data-host-row]")?.textContent).toBe("GPU Box");
    expect(section("Location")!.querySelector('[aria-label="Reveal in Finder"]')).toBeNull();
    expect(host.firstElementChild?.getAttribute("data-host-id")).toBe("srv_gpu");
    mount({
      hostInfo: {
        hostId: "srv_local",
        label: "This Mac",
        isPrimary: true,
        status: "online",
        enabled: true,
        nextRetryAt: null,
      },
    });
    expect(host.firstElementChild?.getAttribute("data-host-id")).toBe("");
    mount();
    expect(host.firstElementChild?.getAttribute("data-host-id")).toBe("");
  });

  it("copies the absolute path and posts reveal requests to /api/open-local", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      for (const [loc, expectedPath] of [
        [{}, baseLoc.rawCwd],
        [{ kind: "main" as const, rawCwd: "/Users/dev/code/project" }, "/Users/dev/code/project"],
        [
          { kind: "directory" as const, isGit: false, rawCwd: "/Users/dev/code/dir" },
          "/Users/dev/code/dir",
        ],
      ]) {
        writeText.mockClear();
        fetchMock.mockClear();
        mount({ loc });
        section("Location")!
          .querySelector<HTMLButtonElement>('[aria-label="Reveal in Finder"]')!
          .click();
        section("Location")!.querySelector<HTMLButtonElement>('[aria-label="Copy path"]')!.click();
        await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(expectedPath));
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe("/api/open-local");
        expect(JSON.parse(init.body as string)).toEqual({ path: expectedPath, reveal: true });
      }
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("opens Files at the location's directory for repos and plain directories, but not before a worktree exists", () => {
    const acts: string[] = [];
    const onAct = (action: string) => acts.push(action);
    const files = () =>
      [...section("Location")!.querySelectorAll("button")].find((el) => el.textContent === "Files");
    mount({ onAct });
    files()!.click();
    mount({
      onAct,
      loc: {
        kind: "directory",
        isGit: false,
        repoUrl: null,
        rawCwd: "/srv/data",
        rootPath: "/srv/data",
      },
    });
    files()!.click();
    mount({ onAct, remote: true, loc: { rawCwd: "/home/ml/ren" } });
    files()!.click();
    expect(acts).toEqual([baseLoc.rawCwd, "/srv/data", "/home/ml/ren"]);

    mount({ worktreeBase: { label: "Base branch", value: "main" } });
    expect(files()).toBeUndefined();
    mount({ loc: { rawCwd: "" } });
    expect(files()).toBeUndefined();

    const creatingActs: string[] = [];
    mount({
      creating: true,
      pendingBranch: "Default branch",
      loc: { rawCwd: "", branch: null },
      onAct: (action) => creatingActs.push(action),
    });
    expect(isDisabled(files()!)).toBe(true);
    expect(files()!.matches(ACTIVITY_ROW_SELECTOR)).toBe(false);
    expect(section("Git")!.textContent).toContain("Default branch");
    expect(section("Git")!.textContent).toContain("Changes");
    expect(section("Git")!.textContent).toContain("Commits");
    for (const btn of section("Git")!.querySelectorAll("button")) {
      expect(btn.matches(ACTIVITY_ROW_SELECTOR)).toBe(false);
    }
    files()!.click();
    for (const btn of section("Git")!.querySelectorAll("button")) btn.click();
    expect(creatingActs).toEqual([]);
  });

  it("keeps instruction apply state scoped per thread and skips remote threads", async () => {
    const stamp = "2026-12-19T10:00:00.000Z";
    const file = {
      ...emptyInstructions(),
      harnesses: { claude: { text: "Prefer small commits.", updatedAt: stamp } },
      families: {
        opus: { text: "Think in steps.", updatedAt: stamp },
        fable: { text: "Write plainly.", updatedAt: stamp },
      },
    };
    const pending = new Map<string, (open: AppliedOpen | null) => void>();
    const open = vi.fn();
    const store = createInstructionsStore({
      api: {
        load: async () => file,
        save: async () => file,
        applied: (id) => new Promise((resolve) => pending.set(id, resolve)),
      },
      open,
    });
    await store.reload();
    const [current, setCurrent] = createSignal({ ...thread, id: "a" });
    mount({ thread: current, instructions: store });
    void store.loadApplied("a");
    const rows = () => [...(section("Instructions")?.querySelectorAll("button") ?? [])];
    const hasReloadNote = () =>
      rows().some((r) => r.getAttribute("data-tooltip")?.includes("next time"));

    expect(rows()).toHaveLength(2);
    expect(hasReloadNote()).toBe(false);
    pending.get("a")!({ provider: "claude", at: "2026-01-01T00:00:00.000Z" });
    await vi.waitFor(() => expect(hasReloadNote()).toBe(true));

    rows()[1].click();
    expect(open).toHaveBeenCalledWith({ scope: "family", key: "fable", edit: true }, undefined);

    setCurrent({ ...thread, id: "b" });
    await vi.waitFor(() => expect(hasReloadNote()).toBe(false));
    setCurrent({ ...thread, id: "a" });
    expect(hasReloadNote()).toBe(true);
    void store.loadApplied("a");
    pending.get("a")!({ provider: "claude", at: "2026-12-21T00:00:00.000Z" });
    await vi.waitFor(() => expect(hasReloadNote()).toBe(false));

    mount({ remote: true, instructions: store });
    await Promise.resolve();
    expect(section("Instructions")).toBeNull();
  });
});
