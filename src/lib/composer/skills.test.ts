import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DaemonConnState } from "../daemon/daemon";
import {
  applySkill,
  createSkillCache,
  createSkills,
  detectSkillTrigger,
  findSentSkillTokens,
  findSkillTokens,
  searchSkills,
  type SkillEntry,
  type SkillSource,
} from "./skills";
import { makeThread } from "../../test/builders";
import { createThreadCache } from "../daemon/threadCache";
import { must } from "../../test/assert";

const action = (name: string, extra: Partial<SkillEntry> = {}): SkillEntry => ({
  name,
  description: "",
  argumentHint: "",
  ...extra,
});
const skill = (name: string, extra: Partial<SkillEntry> = {}): SkillEntry =>
  action(name, { kind: "skill", ...extra });
const trigger = (marked: string) =>
  detectSkillTrigger(marked.replace("|", ""), marked.indexOf("|"));

describe("skill triggers, tokens, search & apply", () => {
  it("detects start and inline triggers, handles adjacent mentions/punctuation, and rejects paths/URLs", () => {
    expect(trigger("/re|")).toEqual({ start: 0, end: 3, query: "re", position: "start" });
    expect(trigger(" \n /re|")).toEqual({ start: 3, end: 6, query: "re", position: "start" });
    expect(trigger("please run /my|")).toEqual({
      start: 11,
      end: 14,
      query: "my",
      position: "inline",
    });
    expect(trigger("then /my|-yeet it")).toEqual({
      start: 5,
      end: 13,
      query: "my",
      position: "inline",
    });
    for (const bad of [
      "|/re",
      "/review |",
      "src/lib/foo|",
      "https://|",
      "//|",
      "/Users/h|",
      "edit /Users/foo/bar|",
      "(/re|",
      "",
    ]) {
      expect(trigger(bad)).toBeNull();
    }
    const text = "ask /@Fix login about this";
    expect(
      applySkill(text, detectSkillTrigger(text, 5, [{ start: 5, end: 15 }])!, { name: "my-panel" })
        .text,
    ).toBe("ask /my-panel @Fix login about this");
    expect(
      applySkill("then run /my.", detectSkillTrigger("then run /my.", 12)!, { name: "my-yeet" }),
    ).toEqual({ inserted: "/my-yeet", text: "then run /my-yeet.", caret: 17 });
    expect(
      applySkill("/re|vert main".replace("|", ""), trigger("/re|vert main")!, { name: "review" }),
    ).toEqual({ inserted: "/review", text: "/review main", caret: 8 });
    expect(
      applySkill("ship it with /my", trigger("ship it with /my|")!, { name: "my-yeet" }),
    ).toEqual({ inserted: "/my-yeet ", text: "ship it with /my-yeet ", caret: 22 });
  });

  it("matches start-only actions and inline skills without overlapping mentions or corrupting prose", () => {
    const entries = [action("review"), skill("my-yeet"), skill("anthropic-skills:pdf")];
    const tokens = (text: string, exclude: { start: number; end: number }[] = []) =>
      findSkillTokens(text, entries, exclude).map((r) => text.slice(r.start, r.end));
    expect(tokens("/review the diff")).toEqual(["/review"]);
    expect(tokens("please /review it")).toEqual([]);
    expect(tokens("then run /my-yeet. and\n/anthropic-skills:pdf")).toEqual([
      "/my-yeet",
      "/anthropic-skills:pdf",
    ]);
    expect(tokens("src/my-yeet https://my-yeet /my-yeet/bar")).toEqual([]);
    expect(tokens("ask @Run /my-yeet", [{ start: 4, end: 17 }])).toEqual([]);
    expect(findSkillTokens("/review", [])).toEqual([]);

    expect(
      findSentSkillTokens("/compact", null).map((r) => "/compact".slice(r.start, r.end)),
    ).toEqual(["/compact"]);
    expect(
      findSentSkillTokens("run /my-yeet.", [skill("my-yeet")]).map((r) =>
        "run /my-yeet.".slice(r.start, r.end),
      ),
    ).toEqual(["/my-yeet"]);
    for (const plain of ["run /my-yeet", "/foo.ts", "/Users/sam", "/review.", "/-x", "//x", "/"]) {
      expect(findSentSkillTokens(plain, null)).toEqual([]);
    }
    expect(findSentSkillTokens("/compact", null, [{ start: 0, end: 4 }])).toEqual([]);
  });

  it("ranks exact, prefix, boundary, substring, fuzzy, then description matches", () => {
    const entries = [
      action("undo", { description: "Start a review again" }),
      action("ren-view"),
      action("preview"),
      action("code-reviewer"),
      action("code-review"),
      action("reviewer"),
      action("review-all"),
      action("review"),
    ];
    expect(searchSkills(entries, "Review").map((c) => c.name)).toEqual([
      "review",
      "review-all",
      "reviewer",
      "code-review",
      "code-reviewer",
      "preview",
      "ren-view",
      "undo",
    ]);
    expect(searchSkills([action("plan"), action("compact")], "").map((c) => c.name)).toEqual([
      "plan",
      "compact",
    ]);
  });

  it("supports acronyms, fuzzy subsequences, cross-separator queries, out-of-order parts, and rejects noisy short gaps", () => {
    const entries = [
      skill("ops-operating-principles", { description: "Applies operating principles" }),
      skill("ops-context-recovery", { description: "Reconciles context" }),
      skill("git-make-pr", { description: "Creates a pull request (body layout)" }),
      skill("git-stack", { description: "Maintains stacked PRs" }),
      skill("git-attach-images", { description: "Captures before/after screenshots" }),
      skill("sec-password", { description: "Reads secrets from local vault" }),
      skill("ren-panel", { description: "Read-only code review" }),
      skill("ren-plugin", { description: "Build plugins" }),
      skill("anthropic-skills:pdf", { description: "Work with PDFs" }),
      skill("codeReview", { description: "Camel-cased review" }),
      action("compact", { description: "Compact the thread" }),
    ];
    const names = (q: string) => searchSkills(entries, q).map((c) => c.name);

    expect(names("gitpr")).toEqual(["git-make-pr"]);
    expect(names("makepr")).toEqual(["git-make-pr"]);
    expect(names("gmp")).toEqual(["git-make-pr"]);
    expect(names("ocr")).toEqual(["ops-context-recovery"]);
    expect(names("octx")).toEqual(["ops-context-recovery"]);
    expect(names("rp")).toEqual(["ren-panel", "ren-plugin"]);
    expect(names("rpanel")).toEqual(["ren-panel"]);
    expect(names("compct")).toEqual(["compact"]);
    expect(names("anthropic-pdf")).toEqual(["anthropic-skills:pdf"]);
    expect(names("pr-make")).toEqual(["git-make-pr"]);
    expect(names("git-pr")).toEqual(["git-make-pr", "git-stack"]);
    expect(names("cr")).toEqual(["codeReview", "ops-context-recovery", "git-make-pr"]);
    expect(names("pass")).toEqual(["sec-password"]);
    expect(names("pull-request")).toEqual(["git-make-pr"]);
    expect(names("git pr")).toEqual(["git-make-pr", "git-stack"]);
    expect(names("body")).toEqual(["git-make-pr"]);
    expect(names("after")).toEqual(["git-attach-images"]);
    expect(names("shots")).toEqual(["git-attach-images"]);
    expect(names("pr").slice(0, 2)).toEqual(["git-make-pr", "ops-operating-principles"]);
    expect(names("pr")).not.toContain("sec-password");
    expect(names("--")).toEqual([]);
  });

  it("prefers tighter boundary-aligned fuzzy alignments over scattered mid-word ones", () => {
    const entries = [skill("s-more-dev"), skill("super-review"), skill("super-review-extra")];
    expect(searchSkills(entries, "srev").map((c) => c.name)).toEqual([
      "super-review",
      "super-review-extra",
      "s-more-dev",
    ]);
  });

  it("ranks split-name matches above description matches, handles CJK/camelCase descriptions, and keeps Unicode boundaries aligned", () => {
    expect(
      searchSkills(
        [
          skill("audit", { description: "Run a code-review" }),
          skill("review-code", { description: "Run a code-review" }),
        ],
        "code-review",
      ).map((c) => c.name),
    ).toEqual(["review-code", "audit"]);

    const descEntries = [
      skill("swift-helper", { description: "Build SwiftUI views" }),
      skill("ja-translate", { description: "日本語に翻訳する" }),
      skill("ship", { description: "Pushes a release." }),
    ];
    expect(searchSkills(descEntries, "UI").map((c) => c.name)).toEqual(["swift-helper"]);
    expect(searchSkills(descEntries, "翻訳").map((c) => c.name)).toEqual(["ja-translate"]);
    expect(
      searchSkills(descEntries, "ea", { matchDescriptionSubstrings: true }).map((c) => c.name),
    ).toEqual(["ship"]);

    const unicodeEntries = [
      skill("rebuild"),
      skill("İzmir-build"),
      skill("ΕΛΕΓΧΟΣ"),
      skill("𐐀-build"),
    ];
    expect(searchSkills(unicodeEntries, "build").map((c) => c.name)).toEqual([
      "𐐀-build",
      "İzmir-build",
      "rebuild",
    ]);
    expect(searchSkills(unicodeEntries, "ib").map((c) => c.name)).toEqual(["İzmir-build"]);
    expect(searchSkills(unicodeEntries, "ΕΛΕΓΧΟΣ").map((c) => c.name)).toEqual(["ΕΛΕΓΧΟΣ"]);
    expect(searchSkills(unicodeEntries, "𐐀").map((c) => c.name)).toEqual(["𐐀-build"]);
  });
});

const claude: SkillSource = { threadId: "a1", harnessId: "claude" };
const codexDraft: SkillSource = { harnessId: "codex", model: "astra", cwd: "/ren" };
let dispose = () => {};

function setup(initial: SkillSource | null = claude, cache = createSkillCache()) {
  const requests: {
    source: SkillSource;
    settle: (skills: SkillEntry[]) => Promise<void>;
    fail: () => Promise<void>;
  }[] = [];
  const drain = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    flush();
  };
  const listSkills = (source: SkillSource) =>
    new Promise<SkillEntry[]>((resolve, reject) =>
      requests.push({
        source,
        settle: (skills) => (resolve(skills), drain()),
        fail: () => (reject(new Error("Agent does not support listing commands")), drain()),
      }),
    );
  const out = createRoot((disposeRoot) => {
    dispose = disposeRoot;
    const [source, setSource] = createSignal(initial);
    const [hostId, setHostId] = createSignal<string | null>(null);
    const [client, setClient] = createSignal({ listSkills });
    const [session, setSession] = createSignal("a1");
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const skills = createSkills({
      client,
      hostId,
      connState,
      session,
      source,
      cache,
    });
    const wrap =
      <T>(setter: (v: T) => void) =>
      (v: T) => {
        setter(v);
        flush();
      };
    return {
      skills,
      requests,
      setSource: wrap(setSource),
      setHostId: wrap(setHostId),
      replaceClient: () => {
        setClient({ listSkills });
        flush();
      },
      setConnState: wrap(setConnState),
      cache,
      openThread: (threadId: string) => {
        setSession(threadId);
        setSource({ threadId, harnessId: "claude" });
        flush();
      },
      type: (text: string) => {
        skills.sync(text, text.length);
        flush();
      },
      names: () => skills.items().map((c) => c.name),
    };
  });
  flush();
  return out;
}

describe("createSkills & createSkillCache", () => {
  afterEach(() => {
    dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("prefetches on activation, caches for 60s, preserves cached skills on failed refresh, and applies background refreshes on next open", async () => {
    vi.useFakeTimers();
    const { skills, requests, type, names } = setup();
    expect(requests.map((r) => r.source)).toEqual([claude]);
    type("hello");
    type("src/lib/foo");
    type("/");
    type("/p");
    expect(requests).toHaveLength(1);
    await must(requests[0]).settle([action("rewind"), action("plan")]);
    expect([skills.open(), names()]).toEqual([true, ["plan"]]);

    vi.advanceTimersByTime(60_000);
    type("");
    type("/");
    expect([requests.length, names()]).toEqual([2, ["rewind", "plan"]]);
    await must(requests[1]).fail();
    expect([skills.open(), names()]).toEqual([true, ["rewind", "plan"]]);
    type("");
    type("/");
    expect([requests.length, names()]).toEqual([3, ["rewind", "plan"]]);
    await must(requests[2]).settle([action("goal"), action("plan")]);
    expect(names()).toEqual(["rewind", "plan"]);
    type("");
    type("/");
    expect(names()).toEqual(["goal", "plan"]);
  });

  it("opens persisted matches before the refresh returns and keeps equal thread IDs isolated", async () => {
    let stored = "";
    vi.stubGlobal("localStorage", {
      getItem: () => stored,
      setItem: (_: string, value: string) => {
        stored = value;
      },
    });
    const threads = createThreadCache();
    const primary = () => "primary";
    const cache = createSkillCache(threads, primary);
    const row = makeThread("a1");
    threads.sync(primary(), [row], row.id);
    threads.sync("peer", [row], row.id);
    const first = setup(claude, cache);
    await must(first.requests[0]).settle([skill("commit")]);
    first.openThread("peer:a1");
    await must(first.requests[1]).settle([skill("compact")]);
    threads.flush();
    dispose();
    const { type, names, requests, skills, openThread } = setup(
      claude,
      createSkillCache(createThreadCache(), primary),
    );
    expect(requests).toHaveLength(1);
    type("/com");
    expect([names(), skills.loadState()]).toEqual([["commit"], null]);
    await must(requests[0]).fail();
    expect(names()).toEqual(["commit"]);
    openThread("peer:a1");
    type("/com");
    expect([names(), skills.loadState()]).toEqual([["compact"], null]);
  });

  it("prefetches a resolved draft once and lets an explicit slash probe an unselected location", async () => {
    const { skills, type, requests, setSource, names } = setup(null);
    setSource({ ...codexDraft, cwd: "." });
    expect(requests).toHaveLength(0);
    type("/");
    expect(requests).toHaveLength(1);
    type("");
    setSource(codexDraft);
    expect(requests).toHaveLength(2);
    expect(skills.open()).toBe(false);
    type("/re");
    expect([skills.open(), skills.loadState()]).toEqual([true, "loading"]);
    await must(requests[1]).settle([skill("review")]);
    expect(names()).toEqual(["review"]);
    expect(requests).toHaveLength(2);
  });

  it("retries failed and empty lookups with the query still present", async () => {
    const { skills, requests, type, names } = setup(codexDraft);
    type("/re");
    await must(requests[0]).fail();
    expect([skills.open(), skills.loadState()]).toEqual([true, "unavailable"]);
    skills.retry();
    await must(requests[1]).settle([]);
    expect([skills.open(), skills.loadState()]).toEqual([true, "unavailable"]);
    skills.retry();
    await must(requests[2]).settle([skill("review"), skill("goal")]);
    expect(names()).toEqual(["review"]);
  });

  it("isolates identical draft paths by host and ignores replaced transports' late replies", async () => {
    const { requests, cache, type, names, setHostId, setConnState, replaceClient } =
      setup(codexDraft);
    type("/");
    await must(requests[0]).settle([skill("local")]);
    setHostId("peer");
    expect(names()).toEqual([]);
    replaceClient();
    setConnState("reconnecting");
    setConnState("connected");
    await must(requests[3]).settle([skill("remote")]);
    await must(requests[1]).settle([skill("stale")]);
    await must(requests[2]).fail();
    expect(names()).toEqual(["remote"]);
    const thread = { provider: "codex", cwd: "/ren" };
    expect(cache.forThread({ ...thread, id: "peer:t" })).toEqual([skill("remote")]);
    expect(cache.forThread({ ...thread, id: "t" })).toEqual([skill("local")]);
    setHostId(null);
    expect(names()).toEqual(["local"]);
  });

  it("isolates late replies across threads/harnesses, ignores model-only changes, and waits for connection", async () => {
    const { skills, requests, openThread, setSource, setConnState, type, names } = setup(null);
    setConnState("reconnecting");
    type("/");
    setSource(claude);
    expect(requests).toHaveLength(0);
    setConnState("connected");
    expect(requests).toHaveLength(1);

    openThread("a2");
    expect(requests[1]?.source).toEqual({ threadId: "a2", harnessId: "claude" });
    expect(skills.trigger()).toBeNull();
    await must(requests[0]).settle([action("rewind")]);
    expect(skills.open()).toBe(false);

    setSource(codexDraft);
    type("/");
    setSource({ ...codexDraft, model: "luna" });
    expect(requests).toHaveLength(3);
    setSource({ ...codexDraft, cwd: "/other" });
    expect(requests).toHaveLength(4);
    await must(requests[2]).settle([action("stale")]);
    await must(requests[3]).settle([action("goal")]);
    expect(names()).toEqual(["goal"]);
  });

  it("supports loading dismissal, caret-leave dismissal, inline skill filtering, and keyboard wrap", async () => {
    const { skills, requests, type, names } = setup();
    type("/re");
    expect(skills.open()).toBe(true);
    skills.close({ dismiss: true });
    flush();
    await must(requests[0]).settle([action("review"), skill("my-yeet"), skill("my-review")]);
    expect(skills.open()).toBe(false);
    type("");
    type("ship /");
    expect(names()).toEqual(["my-yeet", "my-review"]);
    type("/");
    expect(names()).toEqual(["review", "my-yeet", "my-review"]);
    skills.move("previous");
    flush();
    expect(skills.selectedIndex()).toBe(2);
    skills.hover(1);
    flush();
    expect([skills.selectedIndex(), skills.selectionSource()]).toEqual([1, "pointer"]);
    type("/r");
    expect([skills.selectedIndex(), skills.selectionSource()]).toEqual([0, "keyboard"]);
    skills.followSelection("/re\nmore text", 7, 7);
    flush();
    expect(skills.trigger()).toBeNull();
  });

  it("falls back from thread cache to harness draft cache at the same cwd", () => {
    const cache = createSkillCache();
    const thread = { id: "a1", provider: "codex", cwd: "/ren" };
    cache.write(cache.keyFor(codexDraft, null), [skill("draft")]);
    flush();
    expect(cache.forThread(thread)?.map((c) => c.name)).toEqual(["draft"]);
    expect(cache.forThread({ ...thread, cwd: "/other" })).toBeNull();
    cache.write(cache.keyFor({ threadId: thread.id, harnessId: thread.provider }, null), [
      skill("own"),
    ]);
    flush();
    expect(cache.forThread(thread)?.map((c) => c.name)).toEqual(["own"]);
    cache.write(cache.keyFor({ threadId: thread.id, harnessId: thread.provider }, null), []);
    flush();
    expect(cache.forThread(thread)?.map((c) => c.name)).toEqual(["draft"]);
  });

  it("keeps cached skills on screen across brief disconnects and retries after reconnect", async () => {
    vi.useFakeTimers();
    const { skills, requests, setConnState, type, names } = setup();
    type("/");
    await must(requests[0]).settle([action("plan"), action("review")]);
    expect(names()).toEqual(["plan", "review"]);

    vi.advanceTimersByTime(60_000);
    type("");
    type("/");
    expect(requests).toHaveLength(2);

    setConnState("reconnecting");
    await must(requests[1]).fail();
    expect([skills.open(), names()]).toEqual([true, ["plan", "review"]]);

    setConnState("connected");
    expect(requests).toHaveLength(3);
    await must(requests[2]).settle([action("plan"), action("goal")]);
    expect(names()).toEqual(["plan", "review"]);
    type("");
    type("/");
    expect(names()).toEqual(["plan", "goal"]);
  });

  it("preserves cached skills and retries after an independent peer transport drop", async () => {
    vi.useFakeTimers();
    const statusListeners = new Set<(state: { status: string }) => void>();
    const requests: Array<{
      settle: (skills: SkillEntry[]) => Promise<void>;
      fail: () => Promise<void>;
    }> = [];
    const drain = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
      flush();
    };
    const peerClient = {
      listSkills: () =>
        new Promise<SkillEntry[]>((resolve, reject) =>
          requests.push({
            settle: (list) => (resolve(list), drain()),
            fail: () => (reject(new Error("peer disconnected")), drain()),
          }),
        ),
      admin: {
        isConnected: true,
        subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
          statusListeners.add(listener);
          return () => statusListeners.delete(listener);
        },
      },
    };
    const skills = createRoot((d) => {
      dispose = d;
      return createSkills({
        client: () => peerClient as never,
        connState: () => "connected",
        session: () => "srv_gpu:a1",
        source: () => ({ threadId: "srv_gpu:a1", harnessId: "claude" }),
      });
    });
    flush();

    skills.sync("/", 1);
    flush();
    await must(requests[0]).settle([action("plan")]);
    expect(skills.items().map((c) => c.name)).toEqual(["plan"]);

    vi.advanceTimersByTime(60_000);
    skills.sync("", 0);
    flush();
    skills.sync("/", 1);
    flush();
    expect(requests).toHaveLength(2);

    peerClient.admin.isConnected = false;
    for (const listener of statusListeners) listener({ status: "disconnected" });
    flush();
    await must(requests[1]).fail();
    expect([skills.open(), skills.items().map((c) => c.name)]).toEqual([true, ["plan"]]);

    peerClient.admin.isConnected = true;
    for (const listener of statusListeners) listener({ status: "connected" });
    flush();
    expect(requests).toHaveLength(3);
    await must(requests[2]).settle([action("plan"), action("review")]);
    expect(skills.items().map((c) => c.name)).toEqual(["plan"]);
    skills.sync("", 0);
    flush();
    skills.sync("/", 1);
    flush();
    expect(skills.items().map((c) => c.name)).toEqual(["plan", "review"]);
  });
});
