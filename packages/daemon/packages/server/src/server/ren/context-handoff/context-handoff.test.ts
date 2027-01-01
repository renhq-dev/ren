import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { TimelineHistoryChangedError } from "../../agent/timeline/index.js";
import type { AgentManager } from "../../agent/agent-manager.js";
import { createStub } from "../../test-utils/class-mocks.js";
import { scopeTimelineRowsForCutoff } from "./curate-source.js";
import type { ProjectedTimelineRow } from "../../agent/timeline-projection.js";
import {
  applyInlineHandoffToPrompt,
  buildUnifiedForkHandoff,
  captureWorkspaceGrounding,
  classifySlashPrompt,
  curateHandoffSource,
  fetchLocalAgentActivity,
  fetchRemoteAgentActivity,
  formatInlineHandoffAttachment,
  formatTimelineRevision,
  HandoffDeliveryCache,
  isSlashCommandPrompt,
  materializeHandoffBundle,
  prepareCachedProviderSwitchHandoff,
  prepareProviderSwitchHandoff,
  pruneExpiredHandoffBundles,
  quoteSlashCommands,
  removeHandoffBundlesForAgent,
  renderUniformHandoff,
  renderWorkspaceGroundingSection,
  summarizeAgentActivityRange,
} from "./index.js";

function makeRow(
  seq: number,
  item: ProjectedTimelineRow["item"],
  extra?: Partial<Pick<ProjectedTimelineRow, "seqStart" | "seqEnd" | "rejected" | "timestamp">>,
): ProjectedTimelineRow {
  const seqStart = extra?.seqStart ?? seq;
  const seqEnd = extra?.seqEnd ?? seq;
  return {
    seq: seqEnd,
    seqStart,
    seqEnd,
    timestamp: extra?.timestamp ?? "2026-12-24T00:00:00.000Z",
    ...(extra?.rejected ? { rejected: true } : {}),
    item,
    sourceSeqRanges: [{ startSeq: seqStart, endSeq: seqEnd }],
    collapsed: [],
  };
}

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  onTestFinished(() => {
    pruneExpiredHandoffBundles(path.join(dir, "handoffs"), { maxAgeMs: -1 });
    pruneExpiredHandoffBundles(dir, { maxAgeMs: -1 });
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
}

describe("escape-inline", () => {
  it("escapes quoted slash commands without altering file paths", () => {
    const input =
      "Run /compact now or /fork later, but keep /Users/dev/app and src/foo/bar intact.";
    const escaped = quoteSlashCommands(input);
    expect(escaped).toContain("/\u2060compact");
    expect(escaped).toContain("/\u2060fork");
    expect(escaped).toContain("/Users/dev/app");
    expect(escaped).toContain("src/foo/bar");
  });

  it("detects leading slash commands vs paths and honors knownCommands", () => {
    expect(isSlashCommandPrompt("/compact focus on auth")).toBe(true);
    expect(isSlashCommandPrompt("  /plan")).toBe(true);
    expect(isSlashCommandPrompt("/Users/dev/file.ts inspect this")).toBe(false);
    expect(isSlashCommandPrompt("Please run /compact later")).toBe(false);

    expect(classifySlashPrompt("/tmp inspect this").kind).toBe("ambiguous");
    expect(classifySlashPrompt("/tmp inspect this", new Set(["/tmp"])).kind).toBe("command");
    expect(classifySlashPrompt("/tmp inspect this", new Set(["tmp"])).kind).toBe("command");
    expect(
      classifySlashPrompt("/prompts:review.v2 pr-12", new Set(["/prompts:review.v2"])).kind,
    ).toBe("command");
    expect(classifySlashPrompt("/prompts:review.v2 pr-12").kind).toBe("command");
    expect(classifySlashPrompt("/prompts:レビュー pr-12").kind).toBe("ambiguous");
    expect(
      classifySlashPrompt("/prompts:レビュー pr-12", new Set(["/prompts:レビュー"])).kind,
    ).toBe("command");
    expect(classifySlashPrompt("/Users/dev/file.ts", new Set(["/users"])).kind).toBe("ordinary");
    expect(isSlashCommandPrompt("/tmp arg", new Set(["tmp"]))).toBe(true);
    expect(isSlashCommandPrompt("/tmp arg")).toBe(false);
  });

  it("wraps inline handoff attachments with escaped text", () => {
    const att = formatInlineHandoffAttachment("User said /compact");
    expect(att.contextKind).toBe("chat_history");
    expect(att.text).toBe("User said /\u2060compact");
  });
});

describe("summarizeAgentActivityRange", () => {
  const rows = [
    { seq: 1, item: { type: "user_message" as const, text: "turn 1" } },
    { seq: 2, item: { type: "assistant_message" as const, text: "reply 1" } },
    { seq: 3, item: { type: "user_message" as const, text: "turn 2" } },
    { seq: 4, item: { type: "assistant_message" as const, text: "reply 2" } },
    { seq: 5, item: { type: "user_message" as const, text: "turn 3" } },
    { seq: 6, item: { type: "assistant_message" as const, text: "reply 3" } },
  ];

  it("filters by afterSeq and beforeSeq and reports range metadata", () => {
    const summary = summarizeAgentActivityRange(rows, { afterSeq: 2, beforeSeq: 5 });
    expect(summary.firstSeq).toBe(3);
    expect(summary.lastSeq).toBe(4);
    expect(summary.hasOlder).toBe(true);
    expect(summary.hasNewer).toBe(true);
    expect(summary.content).toContain("[seq 3] [User] turn 2");
    expect(summary.content).toContain("[seq 4] reply 2");
    expect(summary.content).not.toContain("turn 1");
    expect(summary.content).not.toContain("turn 3");
  });

  it("paginates forward when afterSeq and limit are provided", () => {
    const summary = summarizeAgentActivityRange(rows, { afterSeq: 1, limit: 2 });
    expect(summary.firstSeq).toBe(2);
    expect(summary.lastSeq).toBe(3);
    expect(summary.hasOlder).toBe(true);
    expect(summary.hasNewer).toBe(true);
  });

  it("preserves seqStart order on overlapping projected rows and includes shell output on range reads", () => {
    const overlapping = [
      {
        seq: 1,
        seqStart: 1,
        seqEnd: 1,
        item: { type: "user_message" as const, text: "Run build" },
      },
      {
        seq: 4,
        seqStart: 2,
        seqEnd: 4,
        item: {
          type: "tool_call" as const,
          callId: "call-overlap-1",
          name: "shell",
          status: "completed" as const,
          error: null,
          detail: {
            type: "shell" as const,
            command: "pnpm build",
            output: "ERROR: missing export foo",
            exitCode: 1,
          },
        },
      },
      {
        seq: 3,
        seqStart: 3,
        seqEnd: 3,
        item: { type: "user_message" as const, text: "Interleaved steer" },
      },
      {
        seq: 5,
        seqStart: 5,
        seqEnd: 5,
        item: { type: "assistant_message" as const, text: "Build failed" },
      },
    ];

    const page1 = summarizeAgentActivityRange(overlapping, { afterSeq: 1, limit: 1 });
    expect(page1.firstSeq).toBe(2);
    expect(page1.lastSeq).toBe(2);
    expect(page1.hasNewer).toBe(true);
    expect(page1.content).toContain("[seq 2] [Shell] pnpm build");
    expect(page1.content).toContain("Exit code: 1");
    expect(page1.content).toContain("ERROR: missing export foo");

    const page2 = summarizeAgentActivityRange(overlapping, { afterSeq: 2, limit: 1 });
    expect(page2.firstSeq).toBe(3);
    expect(page2.lastSeq).toBe(3);
    expect(page2.content).toContain("[seq 3] [User] Interleaved steer");
  });

  it("does not invent activity past an empty window or a retired prefix", async () => {
    const fetch = (size: number, options: { beforeSeq?: number; afterSeq?: number }) =>
      fetchLocalAgentActivity(
        createStub<AgentManager>({
          describeTimeline: async () => ({
            epoch: "ep",
            seq: 6,
            size,
            retirementCount: 1,
            activeSegmentStartSeq: 0,
            rewind: null,
            providerSwitch: null,
          }),
          async *walkTimelineBack() {
            yield makeRow(6, { type: "user_message", text: "first active" });
          },
        }),
        "agent",
        { ...options, limit: 1 },
      );
    const empty = { firstSeq: null, hasOlder: false, hasNewer: false };
    expect(await fetch(0, { afterSeq: 3 })).toMatchObject(empty);
    expect(await fetch(1, { afterSeq: 4, beforeSeq: 3 })).toMatchObject(empty);
    expect(await fetch(1, { beforeSeq: 7 })).toMatchObject({ firstSeq: 6, hasOlder: false });
  });

  it("only advertises another forward activity page for a later projected row", async () => {
    const reply = makeRow(2, { type: "assistant_message", text: "answer" }, { seqEnd: 5 });
    const steer = makeRow(3, { type: "user_message", text: "steer" });
    const fetch = (later: ProjectedTimelineRow) =>
      fetchLocalAgentActivity(
        createStub<AgentManager>({
          describeTimeline: async () => ({
            epoch: "ep",
            seq: 5,
            size: 3,
            retirementCount: 0,
            activeSegmentStartSeq: 0,
            rewind: null,
            providerSwitch: null,
          }),
          async *walkTimelineForward() {
            yield reply;
            yield later;
          },
        }),
        "agent",
        { afterSeq: 1, limit: 1 },
      );
    expect(await fetch(steer)).toMatchObject({ lastSeq: 2, hasNewer: true });
    const notice = makeRow(3, { type: "notification", level: "info", message: "ping" });
    expect(await fetch(notice)).toMatchObject({ lastSeq: 2, hasNewer: false });
  });

  it.each(["after", "before"] as const)(
    "counts replacements once when paging %s a remote cursor",
    async (direction) => {
      const forward = direction === "after";
      const [one, two, three] = forward ? ([1, 2, 3] as const) : ([3, 2, 1] as const);
      const message = (seq: number) => makeRow(seq, { type: "user_message", text: String(seq) });
      const pages = [
        [message(one)],
        [makeRow(one, { type: "notification", level: "info", message: "hidden" }), message(two)],
        [message(three)],
      ];
      const client = createStub<DaemonClient>({
        fetchAgentTimeline: async (_id: string, request: { direction: string }) => {
          if (request.direction === "tail")
            return { epoch: "ep", window: { minSeq: 1, maxSeq: 4 } };
          expect(request.direction).toBe(direction);
          const entries = pages.shift();
          if (!entries) throw new Error("Unexpected extra page");
          const cursor = { epoch: "ep", seq: entries.at(-1)?.seqStart };
          return {
            entries,
            hasNewer: forward,
            hasOlder: !forward,
            startCursor: cursor,
            endCursor: cursor,
          };
        },
      });
      const range = forward ? { afterSeq: 0 } : { beforeSeq: 4 };
      const result = await fetchRemoteAgentActivity(client, "agent", { ...range, limit: 2 });
      expect(result).toMatchObject({
        firstSeq: Math.min(two, three),
        lastSeq: Math.max(two, three),
      });
      expect(pages).toHaveLength(0);
    },
  );

  it("paginates forward on two-sided afterSeq+beforeSeq ranges to match remote pagination", () => {
    const summary = summarizeAgentActivityRange(rows, { afterSeq: 0, beforeSeq: 7, limit: 2 });
    expect(summary.firstSeq).toBe(1);
    expect(summary.lastSeq).toBe(2);
    expect(summary.hasNewer).toBe(true);
  });

  it("skips non-renderable notifications before applying limit so callers can advance", () => {
    const withNotification = [
      { seq: 1, seqStart: 1, seqEnd: 1, item: { type: "user_message" as const, text: "first" } },
      {
        seq: 2,
        seqStart: 2,
        seqEnd: 2,
        item: { type: "notification" as const, level: "info" as const, message: "status ping" },
      },
      {
        seq: 3,
        seqStart: 3,
        seqEnd: 3,
        item: { type: "assistant_message" as const, text: "second" },
      },
    ];
    const page = summarizeAgentActivityRange(withNotification, { afterSeq: 1, limit: 1 });
    expect(page.firstSeq).toBe(3);
    expect(page.lastSeq).toBe(3);
    expect(page.hasNewer).toBe(false);
    expect(page.content).toContain("[seq 3] second");
  });

  it("bounds maxChars strictly without advancing lastSeq past unread rows", () => {
    const summary = summarizeAgentActivityRange(rows, { maxChars: 45 });
    expect(summary.truncated).toBe(true);
    expect(summary.lastSeq).toBe(2);
    expect(summary.hasNewer).toBe(true);
    const body = summary.content.split("\n\n").slice(1).join("\n\n");
    expect(body.length).toBeLessThanOrEqual(45);

    const tiny = summarizeAgentActivityRange(rows, { maxChars: 12 });
    const tinyBody = tiny.content.split("\n\n").slice(1).join("\n\n");
    expect(tiny.truncated).toBe(true);
    expect(tinyBody.length).toBeLessThanOrEqual(12);
    expect(tiny.hasNewer).toBe(true);
  });
});

describe("curateHandoffSource", () => {
  it("keeps partial tool history but skips malformed fields and unknown row kinds", () => {
    const tool = { type: "tool_call", name: "search", status: "done", detail: { type: "search" } };
    const items = [
      tool,
      { ...tool, agentMessage: { event: "finished" } },
      { ...tool, agentMessage: { event: "message", sender: { id: "a" } } },
      { ...tool, agentMessage: { event: "message", sender: {} } },
      { ...tool, detail: { type: "search", query: null } },
      { ...tool, metadata: [] },
      { ...tool, callId: null },
      { type: "plugin", id: "p", pluginId: "p", kind: "event", version: 1, data: null },
    ];
    const rows = items.map((item, i) => makeRow(i + 1, item as ProjectedTimelineRow["item"]));
    expect(scopeTimelineRowsForCutoff(rows)).toEqual(rows.slice(0, 3));
  });

  it("tail-truncates long shell command output and annotates seq numbers", async () => {
    const bigStdout = `${"a".repeat(3_500)}FINAL_TEST_VERDICT_PASS`;
    const rows = [
      makeRow(1, { type: "user_message", text: "Run tests" }),
      makeRow(2, {
        type: "tool_call",
        callId: "call-curate-1",
        name: "shell",
        status: "completed",
        error: null,
        detail: {
          type: "shell",
          command: "pnpm test",
          output: bigStdout,
          exitCode: 0,
        },
      }),
    ];
    const curated = await curateHandoffSource({ rows });
    expect(curated.itemCount).toBe(2);
    expect(curated.firstSeq).toBe(1);
    expect(curated.lastSeq).toBe(2);
    expect(curated.sourceTruncated).toBe(true);
    expect(curated.text).toContain("[seq 2] [Shell] pnpm test");
    expect(curated.text).toContain("Exit code: 0");
    expect(curated.text).toContain("[truncated]");
    expect(curated.text).toContain("FINAL_TEST_VERDICT_PASS");
    expect(curated.text.length).toBeLessThan(3_000);
  });

  it("bounds oversized transcripts to maxInputChars and reports omittedBeforeSeq", async () => {
    const rows = Array.from({ length: 10 }, (_, idx) =>
      makeRow(idx + 1, { type: "assistant_message", text: `msg-${idx + 1}-${"x".repeat(400)}` }),
    );
    const curated = await curateHandoffSource({ rows, maxInputChars: 1_000 });
    expect(curated.truncatedForInput).toBe(true);
    expect(curated.omittedBeforeSeq).toBeGreaterThan(1);
    expect(curated.text).toContain("msg-10");
  });
});

describe("workspace-grounding", () => {
  it("handles non-git directories gracefully", async () => {
    const dir = makeTempDir("ren-wg-nongit-");
    const grounding = await captureWorkspaceGrounding({ cwd: dir });
    expect(grounding).toBeNull();
  });

  it("captures branch, headSha, staged/unstaged/untracked files, diffStat, and diffExcerpt", async () => {
    const dir = makeTempDir("ren-wg-git-");
    initGitRepo(dir);
    writeFileSync(path.join(dir, "tracked.txt"), "line1\nline2\n");
    execFileSync("git", ["add", "tracked.txt"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });

    writeFileSync(path.join(dir, "staged.txt"), "staged\n");
    execFileSync("git", ["add", "staged.txt"], { cwd: dir });
    writeFileSync(path.join(dir, "tracked.txt"), "line1\nline2-edited\n");
    writeFileSync(path.join(dir, "untracked.txt"), "fresh\n");

    const grounding = await captureWorkspaceGrounding({ cwd: dir });
    expect(grounding?.kind).toBe("git_ready");
    const ready = grounding?.kind === "git_ready" ? grounding : null;
    expect(ready?.branch).toBe("main");
    expect(ready?.headSha).toMatch(/^[0-9a-f]{7,12}$/);
    expect(ready?.stagedFiles).toContain("staged.txt");
    expect(ready?.unstagedFiles).toContain("tracked.txt");
    expect(ready?.untrackedFiles).toContain("untracked.txt");
    expect(ready?.diffStat).toContain("tracked.txt");
    expect(ready?.diffExcerpt).toContain("+line2-edited");

    const rendered = renderWorkspaceGroundingSection(grounding!);
    expect(rendered).toContain("Git: branch main");
    expect(rendered).toContain("Staged: staged.txt");
    expect(rendered).toContain("Modified (unstaged): tracked.txt");
    expect(rendered).toContain("Untracked: untracked.txt");
  });

  it("keeps cached diffs for an unborn HEAD and caps long file lists", async () => {
    const dir = makeTempDir("ren-wg-unborn-");
    initGitRepo(dir);
    writeFileSync(path.join(dir, "first.txt"), "initial change");
    execFileSync("git", ["add", "first.txt"], { cwd: dir });
    for (let i = 0; i < 28; i++) writeFileSync(path.join(dir, `new-${i}`), "");
    const grounding = await captureWorkspaceGrounding({ cwd: dir });
    expect(grounding).toMatchObject({
      kind: "git_ready",
      branch: null,
      headSha: null,
      stagedFiles: ["first.txt"],
      diffExcerpt: expect.stringContaining("+initial change"),
      truncated: true,
    });
    const ready = grounding?.kind === "git_ready" ? grounding : null;
    expect(ready?.untrackedFiles.at(-1)).toBe("(+3 more)");
  });

  it("reports unavailable working tree status instead of clean when git status cannot run", () => {
    const rendered = renderWorkspaceGroundingSection({
      kind: "git_status_unavailable",
      repoRoot: "/tmp/repo",
      branch: "main",
      headSha: "abcdef12",
      captureMs: 5,
      timedOut: false,
    });
    expect(rendered).toContain("Working tree: unavailable");
    expect(rendered).not.toContain("Working tree: clean");
  });

  it("retains diffStat and marks truncated when the raw patch exceeds the child-process buffer", async () => {
    const dir = makeTempDir("ren-wg-bigpatch-");
    initGitRepo(dir);
    writeFileSync(path.join(dir, "big.txt"), "initial\n");
    execFileSync("git", ["add", "big.txt"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });

    writeFileSync(path.join(dir, "big.txt"), `${"x".repeat(80)}\n`.repeat(35_000));
    const grounding = await captureWorkspaceGrounding({ cwd: dir, timeoutMs: 10_000 });
    expect(grounding?.kind).toBe("git_ready");
    const ready = grounding?.kind === "git_ready" ? grounding : null;
    expect(ready?.diffStat).toContain("big.txt");
    expect(ready?.diffExcerpt).toBe("");
    expect(ready?.truncated).toBe(true);
  });
});

describe("bundle-files", () => {
  it("materializes read-only bundles, captures plain_text/plan outputs, and isolates forks at maxSeq", async () => {
    const root = makeTempDir("ren-bundle-iso-");
    const handoffsDir = path.join(root, "handoffs");
    const rows: ProjectedTimelineRow[] = [
      makeRow(1, { type: "user_message", text: "Fix pagination" }),
      makeRow(2, {
        type: "tool_call",
        callId: "c-ask",
        name: "AskUserQuestion",
        status: "completed",
        error: null,
        detail: { type: "plain_text", label: "Question", text: "Answer: cursor-based" },
      }),
      makeRow(
        3,
        {
          type: "assistant_message",
          text: "Before steer ... SECRET_POST_FORK_ASSISTANT_TEXT",
        },
        { seqStart: 3, seqEnd: 5 },
      ),
      makeRow(
        4,
        {
          type: "tool_call",
          callId: "c-span-plan",
          name: "plan",
          status: "completed",
          error: null,
          detail: { type: "plan", text: "SECRET_POST_FORK_PLAN_RESULT" },
        },
        { seqStart: 4, seqEnd: 6 },
      ),
      makeRow(7, { type: "user_message", text: "SECRET_POST_FORK_USER_TURN" }),
    ];

    const bundle = await materializeHandoffBundle({
      handoffsDir,
      agentId: "agent-fork",
      agentTitle: "  Pagination  ",
      cwd: "  ",
      surface: "fork",
      epoch: "ep-1",
      maxSeq: 4,
      rows,
    });
    expect(bundle).not.toBeNull();
    expect(statSync(bundle!.dir).mode & 0o777).toBe(0o500);
    expect(statSync(bundle!.conversationPath).mode & 0o777).toBe(0o400);

    const conversation = readFileSync(bundle!.conversationPath, "utf8");
    const index = readFileSync(bundle!.indexPath, "utf8");
    expect(conversation).toContain(
      "Title: Pagination\nTimeline epoch: ep-1\nCheckpoint cutoff: seq <= 4",
    );
    expect(conversation).toContain("Fix pagination");
    expect(conversation).not.toContain("SECRET_POST_FORK_ASSISTANT_TEXT");
    expect(conversation).not.toContain("SECRET_POST_FORK_PLAN_RESULT");
    expect(conversation).not.toContain("SECRET_POST_FORK_USER_TURN");
    expect(index).not.toContain("SECRET_POST_FORK_ASSISTANT_TEXT");
    expect(index).not.toContain("SECRET_POST_FORK_PLAN_RESULT");

    const askFile = bundle!.outputPathBySeq.get(2);
    expect(askFile).toBeDefined();
    expect(readFileSync(askFile!, "utf8")).toContain("Answer: cursor-based");
    expect(bundle!.outputPathBySeq.get(4)).toBeUndefined();
  });

  it("keeps events out of dialogue counts and only shows the latest tasks inline", async () => {
    const input = {
      handoffsDir: makeTempDir("ren-bundle-events-"),
      agentId: "events",
      surface: "provider_switch" as const,
      rows: [
        makeRow(1, { type: "user_message", text: "Plan" }),
        makeRow(2, { type: "todo", items: [{ text: "old task", completed: true }] }),
        makeRow(3, { type: "error", message: " interrupted " }),
        makeRow(4, { type: "compaction", status: "completed" }),
        makeRow(5, { type: "todo", items: [{ text: " next ", completed: false }] }),
      ],
    };
    const bundle = await materializeHandoffBundle(input);
    expect(bundle?.dialogueTurnCount).toBe(1);
    const transcript = readFileSync(bundle!.conversationPath, "utf8");
    expect(transcript).toContain("- [x] old task");
    expect(transcript).toContain("## [seq 3] Error\ninterrupted");
    expect(readFileSync(bundle!.indexPath, "utf8")).toContain("[seq 4] compaction: completed");
    const brief = await renderUniformHandoff({ ...input, bundle, budgetChars: 5000 });
    expect(brief.dialogueCount).toBe(1);
    expect(brief.text).toContain("[seq 3] [Error] interrupted");
    expect(brief.text).toContain("[seq 4] Compaction (completed).");
    expect(brief.text).toContain("- [ ] next");
    expect(brief.text).not.toContain("old task");
    expect(brief.text).not.toContain("completed task");
  });

  it("prunes only verified bundles and sentinel-tagged staging dirs, never unrelated directories", async () => {
    const root = makeTempDir("ren-bundle-gc-");
    const handoffsDir = path.join(root, "handoffs");

    const bundleA = await materializeHandoffBundle({
      handoffsDir,
      agentId: "agent-a",
      surface: "provider_switch",
      rows: [makeRow(1, { type: "user_message", text: "hello A" })],
    });
    const bundleB = await materializeHandoffBundle({
      handoffsDir,
      agentId: "agent-b",
      surface: "provider_switch",
      rows: [makeRow(1, { type: "user_message", text: "hello B" })],
    });
    expect(bundleA).not.toBeNull();
    expect(bundleB).not.toBeNull();

    const unrelatedNotes = path.join(handoffsDir, "notes");
    mkdirSync(unrelatedNotes, { recursive: true });
    writeFileSync(
      path.join(unrelatedNotes, "meta.json"),
      JSON.stringify({ version: 1, agentId: "someone", surface: "notes", createdAtMs: 1 }),
    );
    writeFileSync(path.join(unrelatedNotes, "keep.txt"), "do not delete");

    const fakeStaging = path.join(handoffsDir, ".staging-0123456789ab");
    mkdirSync(fakeStaging, { recursive: true });
    writeFileSync(path.join(fakeStaging, "keep.txt"), "do not delete");
    const oldTime = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    utimesSync(unrelatedNotes, oldTime, oldTime);
    utimesSync(fakeStaging, oldTime, oldTime);

    const realStaging = path.join(handoffsDir, ".staging-fedcba987654");
    mkdirSync(realStaging, { recursive: true });
    writeFileSync(path.join(realStaging, ".ren-handoff-staging"), "ren-handoff-staging:v1\n");
    utimesSync(realStaging, oldTime, oldTime);

    const removedForA = removeHandoffBundlesForAgent(handoffsDir, "agent-a");
    expect(removedForA).toBe(1);
    expect(existsSync(bundleA!.dir)).toBe(false);
    expect(existsSync(bundleB!.dir)).toBe(true);

    const pruned = pruneExpiredHandoffBundles(handoffsDir, { maxAgeMs: 60_000, maxBundles: 0 });
    expect(pruned).toBeGreaterThanOrEqual(2);
    expect(existsSync(bundleB!.dir)).toBe(false);
    expect(existsSync(realStaging)).toBe(false);
    expect(existsSync(path.join(unrelatedNotes, "keep.txt"))).toBe(true);
    expect(existsSync(path.join(fakeStaging, "keep.txt"))).toBe(true);
  });
});

describe("renderUniformHandoff", () => {
  it("drops inline tool stubs before truncating dialogue and preserves mid-thread instructions equally", async () => {
    const rows: ProjectedTimelineRow[] = [
      makeRow(1, { type: "user_message", text: "Turn 1 opening goal: migrate auth cleanly." }),
      makeRow(2, { type: "assistant_message", text: "Starting auth audit." }),
    ];
    let seq = 3;
    for (let i = 0; i < 40; i += 1) {
      rows.push(
        makeRow(seq++, {
          type: "tool_call",
          callId: `pre-${i}`,
          name: "shell",
          status: "completed",
          error: null,
          detail: {
            type: "shell",
            command: `grep -rn pattern_${i} src/auth/module_${i}.ts`,
            output: "x".repeat(400),
            exitCode: 0,
          },
        }),
      );
    }
    rows.push(
      makeRow(seq++, {
        type: "user_message",
        text: "MID_THREAD_RULE_7741: keep cookie HttpOnly and never add a migration flag.",
      }),
    );
    rows.push(
      makeRow(seq++, {
        type: "assistant_message",
        text: "Understood, applying MID_THREAD_RULE_7741 to cookie middleware.",
      }),
    );
    for (let i = 0; i < 80; i += 1) {
      rows.push(
        makeRow(seq++, {
          type: "tool_call",
          callId: `post-${i}`,
          name: "shell",
          status: "completed",
          error: null,
          detail: {
            type: "shell",
            command: `pnpm test --filter suite_${i}`,
            output: "y".repeat(400),
            exitCode: 0,
          },
        }),
      );
    }
    rows.push(
      makeRow(seq++, {
        type: "user_message",
        text: "Final turn: finish the tests and summarize.",
      }),
    );

    const rendered = await renderUniformHandoff({
      agentId: "agent-uniform",
      surface: "provider_switch",
      fromProvider: "claude",
      toProvider: "codex",
      rows,
      budgetChars: 3_500,
    });

    expect(rendered.text.length).toBeLessThanOrEqual(3_500);
    expect(rendered.text).toContain("Turn 1 opening goal: migrate auth cleanly.");
    expect(rendered.text).toContain(
      "MID_THREAD_RULE_7741: keep cookie HttpOnly and never add a migration flag.",
    );
    expect(rendered.text).toContain("Final turn: finish the tests and summarize.");
    expect(rendered.text).toContain("120 tool calls omitted inline");
    expect(rendered.omittedReasons).toContain("char_budget");
  });

  it("counts discarded characters from the original message after progressive clipping", async () => {
    const text = "x".repeat(100_000);
    const rendered = await renderUniformHandoff({
      agentId: "long",
      surface: "provider_switch",
      rows: [makeRow(1, { type: "assistant_message", text })],
      budgetChars: 4000,
    });
    const marker = /(x+)\n\[truncated (\d+) chars\]\n(x+)/u.exec(rendered.text);
    expect(marker).not.toBeNull();
    expect((marker?.[1]?.length ?? 0) + Number(marker?.[2]) + (marker?.[3]?.length ?? 0)).toBe(
      text.length,
    );
  });

  it("cleans staging on empty async cutoffs and propagates a changed timeline", async () => {
    const handoffsDir = makeTempDir("ren-empty-bundle-");
    const write = (rows: AsyncIterable<ProjectedTimelineRow>) =>
      materializeHandoffBundle({ handoffsDir, rows, agentId: "empty", surface: "fork", maxSeq: 1 });
    const rows = async function* (changed: boolean) {
      yield makeRow(1, { type: "assistant_message", text: "spanning" }, { seqEnd: 2 });
      if (changed) throw new TimelineHistoryChangedError();
    };
    expect(await write(rows(false))).toBeNull();
    await expect(write(rows(true))).rejects.toBeInstanceOf(TimelineHistoryChangedError);
    expect(readdirSync(handoffsDir)).toEqual([]);
  });

  it("narrows assistant messages uniformly before touching user turns, then caps all turns equally", async () => {
    const rows: ProjectedTimelineRow[] = [];
    let seq = 1;
    for (let i = 1; i <= 10; i += 1) {
      rows.push(
        makeRow(seq++, {
          type: "user_message",
          text: `USER_TURN_${i}_SPEC: keep invariant INV_${i} intact.`,
        }),
      );
      rows.push(
        makeRow(seq++, {
          type: "assistant_message",
          text: `ASSISTANT_REPLY_${i}: ${"analysis ".repeat(200)}END_${i}`,
        }),
      );
    }

    const rendered = await renderUniformHandoff({
      agentId: "agent-uniform-2",
      surface: "provider_switch",
      rows,
      budgetChars: 5_000,
    });

    expect(rendered.text.length).toBeLessThanOrEqual(5_000);
    for (let i = 1; i <= 10; i += 1) {
      expect(rendered.text).toContain(`USER_TURN_${i}_SPEC: keep invariant INV_${i} intact.`);
      expect(rendered.text).toContain(`ASSISTANT_REPLY_${i}:`);
    }
    expect(rendered.truncated).toBe(true);
    expect(rendered.text).toMatch(/\[truncated \d+ chars\]/);
  });

  it("stride-samples evenly across start, middle, and end under extreme budget pressure", async () => {
    const rows = Array.from({ length: 60 }, (_, idx) =>
      makeRow(idx + 1, {
        type: idx % 2 === 0 ? "user_message" : "assistant_message",
        text: `TURN_MARKER_${idx + 1}: ${"payload ".repeat(40)}`,
      }),
    );

    const rendered = await renderUniformHandoff({
      agentId: "agent-stride",
      surface: "provider_switch",
      rows,
      budgetChars: 2_200,
    });

    expect(rendered.text.length).toBeLessThanOrEqual(2_200);
    expect(rendered.text).toContain("TURN_MARKER_1:");
    expect(rendered.text).toContain("TURN_MARKER_60:");
    expect(rendered.text).toMatch(/Showing \d+ of 60 dialogue turns evenly/);
    const middleMatches = rendered.text.match(/TURN_MARKER_(2[0-9]|3[0-9]|4[0-9]):/g) ?? [];
    expect(middleMatches.length).toBeGreaterThan(0);
  });
});

describe("buildUnifiedForkHandoff", () => {
  it("omits future git state on historical forks and captures live git on fresh-thread continuation", async () => {
    const dir = makeTempDir("ren-fork-surface-");
    const handoffsDir = path.join(dir, "handoffs");
    const repoDir = path.join(dir, "repo");
    mkdirSync(repoDir, { recursive: true });
    initGitRepo(repoDir);
    writeFileSync(path.join(repoDir, "app.ts"), "export const v = 1;\n");
    execFileSync("git", ["add", "app.ts"], { cwd: repoDir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir });
    writeFileSync(path.join(repoDir, "app.ts"), "export const v = 2;\n");

    const rows: ProjectedTimelineRow[] = [
      makeRow(1, { type: "user_message", text: "Implement v1" }),
      makeRow(2, {
        type: "tool_call",
        callId: "c-log",
        name: "shell",
        status: "completed",
        error: null,
        detail: {
          type: "shell",
          command: "pnpm test",
          output: `${"x".repeat(4_000)}PASS_V1`,
          exitCode: 0,
        },
      }),
      makeRow(3, { type: "assistant_message", text: "v1 done" }),
      makeRow(4, { type: "user_message", text: "FUTURE_SECRET_TURN" }),
    ];

    const historicalFork = await buildUnifiedForkHandoff({
      agentId: "agent-src",
      rows,
      epoch: "ep-1",
      cursorBoundary: { timelineEpoch: "ep-1", cursor: { epoch: "ep-1", seq: 3 } },
      cwd: repoDir,
      captureWorkspace: true,
      handoffsDir,
      verbatimTokenThreshold: 10,
    });
    expect(historicalFork.surface).toBe("fork");
    expect(historicalFork.workspaceGrounded).toBe(false);
    expect(historicalFork.attachment.text).not.toContain("FUTURE_SECRET_TURN");
    expect(historicalFork.attachment.text).not.toContain("## Workspace state");
    expect(historicalFork.bundle).toBeDefined();
    expect(readFileSync(historicalFork.bundle!.conversationPath, "utf8")).not.toContain(
      "FUTURE_SECRET_TURN",
    );

    const freshThread = await buildUnifiedForkHandoff({
      agentId: "agent-src",
      rows,
      epoch: "ep-1",
      cwd: repoDir,
      captureWorkspace: true,
      handoffsDir,
      verbatimTokenThreshold: 10,
    });
    expect(freshThread.surface).toBe("fresh_thread");
    expect(freshThread.workspaceGrounded).toBe(true);
    expect(freshThread.attachment.text).toContain("## Workspace state");
    expect(freshThread.attachment.text).toContain("app.ts");
  });

  it("counts fresh thread turns while reading verbatim history once", async () => {
    let reads = 0;
    const rows = {
      async *[Symbol.asyncIterator]() {
        reads++;
        yield makeRow(1, { type: "user_message", text: "first" });
        yield makeRow(2, { type: "user_message", text: "discarded" }, { rejected: true });
        yield makeRow(3, { type: "user_message", text: "last" });
      },
    };
    const result = await buildUnifiedForkHandoff({ agentId: "fresh", rows });
    expect(result.attachment.forkSource).toMatchObject({ turnNumber: null, totalTurns: 2 });
    expect(reads).toBe(1);
  });

  it("preserves Paseo boundary validation errors", async () => {
    const rows = [makeRow(1, { type: "user_message", text: "hi" })];
    await expect(
      buildUnifiedForkHandoff({
        agentId: "agent-err",
        rows,
        cursorBoundary: { timelineEpoch: "ep-2", cursor: { epoch: "ep-1", seq: 1 } },
      }),
    ).rejects.toThrow("Selected timeline position is no longer available.");

    await expect(
      buildUnifiedForkHandoff({
        agentId: "agent-err",
        rows,
        boundaryMessageId: "missing-id",
      }),
    ).rejects.toThrow("Selected message is no longer available.");
  });

  it("omits spanning post-cutoff tool arguments and suppresses get_agent_activity fallback on historical forks", async () => {
    const dir = makeTempDir("ren-fork-span-args-");
    const handoffsDir = path.join(dir, "handoffs");
    const rows: ProjectedTimelineRow[] = [
      makeRow(1, { type: "user_message", text: "Check config" }),
      makeRow(
        2,
        {
          type: "tool_call",
          callId: "c-span-read",
          name: "read",
          status: "completed",
          error: null,
          detail: {
            type: "read",
            filePath: "/secret/post-cutoff-credentials.env",
            content: "POST_CUTOFF_SECRET_BODY",
          },
        },
        { seqStart: 2, seqEnd: 4 },
      ),
      makeRow(3, { type: "user_message", text: "Steer checkpoint" }),
    ];

    const withBundle = await buildUnifiedForkHandoff({
      agentId: "agent-span",
      rows,
      epoch: "ep-1",
      cursorBoundary: { timelineEpoch: "ep-1", cursor: { epoch: "ep-1", seq: 3 } },
      handoffsDir,
      verbatimTokenThreshold: 1,
    });
    expect(withBundle.attachment.text).not.toContain("/secret/post-cutoff-credentials.env");
    expect(withBundle.attachment.text).not.toContain("POST_CUTOFF_SECRET_BODY");
    expect(withBundle.bundle).toBeDefined();
    expect(readFileSync(withBundle.bundle!.conversationPath, "utf8")).not.toContain(
      "/secret/post-cutoff-credentials.env",
    );
    expect(readFileSync(withBundle.bundle!.indexPath, "utf8")).not.toContain(
      "/secret/post-cutoff-credentials.env",
    );

    const withoutBundle = await buildUnifiedForkHandoff({
      agentId: "agent-span",
      rows,
      epoch: "ep-1",
      cursorBoundary: { timelineEpoch: "ep-1", cursor: { epoch: "ep-1", seq: 3 } },
      verbatimTokenThreshold: 1,
    });
    expect(withoutBundle.attachment.text).not.toContain("/secret/post-cutoff-credentials.env");
    expect(withoutBundle.attachment.text).not.toContain("get_agent_activity");

    const renderedWithoutBundle = await renderUniformHandoff({
      agentId: "agent-span",
      surface: "fork",
      rows,
      maxSeq: 3,
      bundle: null,
      budgetChars: 10_000,
    });
    expect(renderedWithoutBundle.attachmentText).not.toContain("get_agent_activity");
  });

  it("unifies the default fork handoff budget with provider switches at 100 KB", async () => {
    const rows: ProjectedTimelineRow[] = [];
    for (let i = 1; i <= 15; i += 1) {
      rows.push(
        makeRow(i * 2 - 1, {
          type: "user_message",
          text: `TURN_${i}_START ${"a".repeat(2_300)} TURN_${i}_END`,
        }),
      );
      rows.push(
        makeRow(i * 2, {
          type: "assistant_message",
          text: `REPLY_${i}_START ${"b".repeat(2_300)} REPLY_${i}_END`,
        }),
      );
    }

    const result = await buildUnifiedForkHandoff({
      agentId: "agent-budget",
      rows,
    });
    expect(result.mode).toBe("masked");
    const switched = await prepareProviderSwitchHandoff({
      agentId: "agent-budget",
      rows,
      hasOlder: false,
      fromProvider: "claude",
      toProvider: "codex",
      nextPrompt: "Continue",
    });
    expect(switched.summary.budgetChars).toBe(100_000);
    expect(result.attachment.text.length).toBeGreaterThan(60_000);
    expect(result.attachment.text.length).toBeLessThanOrEqual(100_000);
    expect(result.attachment.text).toContain("TURN_15_END");
    expect(result.attachment.text).toContain("REPLY_15_END");
  });

  it("keeps portable forks strictly self-contained with zero bundle writes, host paths, git diff, or retrieval hints", async () => {
    const dir = makeTempDir("ren-fork-portable-");
    const handoffsDir = path.join(dir, "handoffs");
    const repoDir = path.join(dir, "repo");
    mkdirSync(repoDir, { recursive: true });
    initGitRepo(repoDir);
    writeFileSync(path.join(repoDir, "app.ts"), "export const v = 1;\n");
    execFileSync("git", ["add", "app.ts"], { cwd: repoDir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir });
    writeFileSync(path.join(repoDir, "app.ts"), "export const v = 2;\n");

    const rows: ProjectedTimelineRow[] = [
      makeRow(1, { type: "user_message", text: "First turn" }),
      makeRow(2, {
        type: "tool_call",
        callId: "c-log",
        name: "shell",
        status: "completed",
        error: null,
        detail: {
          type: "shell",
          command: "pnpm test",
          output: `${"x".repeat(4_000)}PASS_V1`,
          exitCode: 0,
        },
      }),
      makeRow(3, { type: "assistant_message", text: "First reply" }),
      makeRow(4, { type: "user_message", text: "Second turn" }),
      makeRow(5, { type: "assistant_message", text: "POST_CUTOFF_MARKER" }),
    ];

    const portableWhole = await buildUnifiedForkHandoff({
      agentId: "agent-portable",
      agentTitle: "  Cross-host task  ",
      rows,
      epoch: "ep-1",
      cwd: repoDir,
      captureWorkspace: true,
      handoffsDir,
      portable: true,
      verbatimTokenThreshold: 10,
    });
    expect(portableWhole.surface).toBe("fresh_thread");
    expect(portableWhole.mode).toBe("masked");
    expect(portableWhole.bundle).toBeUndefined();
    expect(portableWhole.workspaceGrounded).toBe(false);
    expect(existsSync(handoffsDir)).toBe(false);
    expect(portableWhole.attachment.text).not.toContain(handoffsDir);
    expect(portableWhole.attachment.text).not.toContain("Directory:");
    expect(portableWhole.attachment.text).not.toContain(repoDir);
    expect(portableWhole.attachment.text).not.toContain("## Workspace");
    expect(portableWhole.attachment.text).not.toContain("get_agent_activity");
    expect(portableWhole.attachment.forkSource).toEqual({
      agentId: "agent-portable",
      title: "Cross-host task",
      turnNumber: null,
      totalTurns: 2,
    });

    const portableVerbatim = await buildUnifiedForkHandoff({
      agentId: "agent-portable-v",
      agentTitle: "Short portable",
      rows: [
        makeRow(1, { type: "user_message", text: "Short prompt" }),
        makeRow(2, { type: "assistant_message", text: "Short answer" }),
      ],
      epoch: "ep-1",
      cwd: repoDir,
      captureWorkspace: true,
      handoffsDir,
      portable: true,
    });
    expect(portableVerbatim.mode).toBe("verbatim");
    expect(portableVerbatim.bundle).toBeUndefined();
    expect(portableVerbatim.workspaceGrounded).toBe(false);
    expect(existsSync(handoffsDir)).toBe(false);
    expect(portableVerbatim.attachment.text).not.toContain("Directory:");
    expect(portableVerbatim.attachment.text).not.toContain(repoDir);
    expect(portableVerbatim.attachment.text).not.toContain("## Workspace");
    expect(portableVerbatim.attachment.text).not.toContain("get_agent_activity");

    const portableCheckpoint = await buildUnifiedForkHandoff({
      agentId: "agent-portable",
      agentTitle: "Cross-host task",
      rows,
      epoch: "ep-1",
      cursorBoundary: { timelineEpoch: "ep-1", cursor: { epoch: "ep-1", seq: 3 } },
      cwd: repoDir,
      captureWorkspace: true,
      handoffsDir,
      portable: true,
      verbatimTokenThreshold: 10,
    });
    expect(portableCheckpoint.surface).toBe("fork");
    expect(portableCheckpoint.bundle).toBeUndefined();
    expect(portableCheckpoint.workspaceGrounded).toBe(false);
    expect(existsSync(handoffsDir)).toBe(false);
    expect(portableCheckpoint.attachment.text).not.toContain("POST_CUTOFF_MARKER");
    expect(portableCheckpoint.attachment.text).not.toContain(handoffsDir);
    expect(portableCheckpoint.attachment.text).not.toContain("Directory:");
    expect(portableCheckpoint.attachment.text).not.toContain("## Workspace");
    expect(portableCheckpoint.attachment.text).not.toContain("get_agent_activity");
    expect(portableCheckpoint.attachment.forkSource).toEqual({
      agentId: "agent-portable",
      title: "Cross-host task",
      turnNumber: 1,
      totalTurns: 2,
    });
  });

  it("scrubs earlier handoff bundle paths from portable tool history in both verbatim and masked modes", async () => {
    const dir = makeTempDir("ren-fork-portable-scrub-");
    const spacedRoot = path.join(dir, "Ren, Inc");
    const handoffsDir = path.join(spacedRoot, "handoffs");
    const escapedHandoffsDir = handoffsDir.replaceAll(",", "\\,").replaceAll(" ", "\\ ");
    const oldBundleReadPath = path.join(handoffsDir, "agent-old-1000-abcd1234", "conversation.md");
    const oldBundleIndexPath = path.join(handoffsDir, "agent-old-1000-abcd1234", "index.md");
    const escapedOldBundleIndexPath = `${escapedHandoffsDir}/agent-old-1000-abcd1234/index.md`;
    const siblingDashPath = path.join(spacedRoot, "handoffs-notes", "keep.md");
    const siblingDotPath = path.join(spacedRoot, "handoffs.bak", "keep.md");

    const verbatimRows: ProjectedTimelineRow[] = [
      makeRow(1, { type: "user_message", text: "Check earlier bundle" }),
      makeRow(2, {
        type: "tool_call",
        callId: "c-shell-bundle",
        name: "shell",
        status: "completed",
        error: null,
        detail: {
          type: "shell",
          command: `cat ${escapedOldBundleIndexPath}|grep failed && cat "${oldBundleIndexPath}" "${siblingDashPath}" "${siblingDotPath}"`,
          output: `read ${oldBundleIndexPath}`,
          exitCode: 0,
        },
      }),
      makeRow(3, {
        type: "assistant_message",
        text: `Checked ${oldBundleReadPath} and ${siblingDashPath} and ${siblingDotPath}.`,
      }),
    ];

    const portableVerbatim = await buildUnifiedForkHandoff({
      agentId: "agent-scrub-v",
      agentTitle: `Investigate ${escapedOldBundleIndexPath}`,
      rows: verbatimRows,
      epoch: "ep-1",
      cursorBoundary: { timelineEpoch: "ep-1", cursor: { epoch: "ep-1", seq: 3 } },
      handoffsDir,
      portable: true,
    });
    expect(portableVerbatim.mode).toBe("verbatim");
    expect(existsSync(handoffsDir)).toBe(false);
    expect(portableVerbatim.attachment.text).not.toContain(`${handoffsDir}/`);
    expect(portableVerbatim.attachment.text).not.toContain(escapedHandoffsDir);
    expect(portableVerbatim.attachment.text).not.toContain(oldBundleIndexPath);
    expect(portableVerbatim.attachment.text).not.toContain(oldBundleReadPath);
    expect(portableVerbatim.attachment.text).toContain("|grep failed");
    expect(portableVerbatim.attachment.text).toContain(siblingDashPath);
    expect(portableVerbatim.attachment.text).toContain(siblingDotPath);
    expect(portableVerbatim.attachment.forkSource?.title).not.toContain(escapedHandoffsDir);
    expect(
      verbatimRows[1]?.item.type === "tool_call" && verbatimRows[1].item.detail.type === "shell"
        ? verbatimRows[1].item.detail.command
        : "",
    ).toContain(escapedOldBundleIndexPath);

    const maskedRows: ProjectedTimelineRow[] = [
      makeRow(1, { type: "user_message", text: "Inspect earlier conversation" }),
      makeRow(2, {
        type: "tool_call",
        callId: "c-read-bundle",
        name: "read",
        status: "failed",
        error: { [oldBundleReadPath]: "EACCES", [oldBundleIndexPath]: "ENOENT" },
        detail: {
          type: "read",
          filePath: oldBundleReadPath,
          content: `content from ${oldBundleReadPath}`,
        },
      }),
      makeRow(3, {
        type: "assistant_message",
        text: `Summary from ${escapedOldBundleIndexPath} and ${siblingDotPath}`,
      }),
    ];

    const portableMasked = await buildUnifiedForkHandoff({
      agentId: "agent-scrub-m",
      agentTitle: `Review ${escapedOldBundleIndexPath}`,
      rows: maskedRows,
      epoch: "ep-1",
      cursorBoundary: { timelineEpoch: "ep-1", cursor: { epoch: "ep-1", seq: 3 } },
      handoffsDir,
      portable: true,
    });
    expect(portableMasked.mode).toBe("masked");
    expect(existsSync(handoffsDir)).toBe(false);
    expect(portableMasked.attachment.text).not.toContain(`${handoffsDir}/`);
    expect(portableMasked.attachment.text).not.toContain(escapedHandoffsDir);
    expect(portableMasked.attachment.text).not.toContain(oldBundleReadPath);
    expect(portableMasked.attachment.text).not.toContain(oldBundleIndexPath);
    expect(portableMasked.attachment.text).toContain("EACCES");
    expect(portableMasked.attachment.text).toContain("ENOENT");
    expect(portableMasked.attachment.text).toContain(siblingDotPath);
    expect(portableMasked.attachment.forkSource?.title).not.toContain(escapedHandoffsDir);
  });

  it("emits exact forkSource metadata for whole-thread and checkpoint forks on verbatim and masked paths", async () => {
    const rows: ProjectedTimelineRow[] = [
      makeRow(1, { type: "user_message", text: "Turn one" }),
      makeRow(2, { type: "assistant_message", text: "Reply one" }),
      makeRow(3, { type: "user_message", text: "   " }),
      makeRow(4, { type: "user_message", text: "Rejected turn" }, { rejected: true }),
      makeRow(5, { type: "user_message", text: "Turn two", messageId: "u-2" }),
      makeRow(6, { type: "assistant_message", text: "Reply two", messageId: "a-2" }),
      makeRow(7, { type: "user_message", text: "Turn three" }),
      makeRow(8, { type: "assistant_message", text: "Reply three" }),
    ];

    const verbatimWhole = await buildUnifiedForkHandoff({
      agentId: "agent-meta",
      agentTitle: "  Refactor login  ",
      rows,
    });
    expect(verbatimWhole.mode).toBe("verbatim");
    expect(verbatimWhole.attachment.forkSource).toEqual({
      agentId: "agent-meta",
      title: "Refactor login",
      turnNumber: null,
      totalTurns: 3,
    });

    const verbatimCheckpoint = await buildUnifiedForkHandoff({
      agentId: "agent-meta",
      agentTitle: "   ",
      rows,
      boundaryMessageId: "a-2",
    });
    expect(verbatimCheckpoint.mode).toBe("verbatim");
    expect(verbatimCheckpoint.attachment.forkSource).toEqual({
      agentId: "agent-meta",
      title: null,
      turnNumber: 2,
      totalTurns: 3,
    });

    const maskedWhole = await buildUnifiedForkHandoff({
      agentId: "agent-meta",
      agentTitle: "Refactor login",
      rows,
      verbatimTokenThreshold: 1,
    });
    expect(maskedWhole.mode).toBe("masked");
    expect(maskedWhole.attachment.forkSource).toEqual({
      agentId: "agent-meta",
      title: "Refactor login",
      turnNumber: null,
      totalTurns: 3,
    });

    const maskedCheckpoint = await buildUnifiedForkHandoff({
      agentId: "agent-meta",
      agentTitle: "Refactor login",
      rows,
      boundaryMessageId: "a-2",
      verbatimTokenThreshold: 1,
    });
    expect(maskedCheckpoint.mode).toBe("masked");
    expect(maskedCheckpoint.attachment.forkSource).toEqual({
      agentId: "agent-meta",
      title: "Refactor login",
      turnNumber: 2,
      totalTurns: 3,
    });

    const emptyTurns = await buildUnifiedForkHandoff({
      agentId: "agent-empty",
      rows: [makeRow(1, { type: "assistant_message", text: "System intro" })],
    });
    expect(emptyTurns.attachment.forkSource).toEqual({
      agentId: "agent-empty",
      title: null,
      turnNumber: null,
      totalTurns: null,
    });

    const beforeFirstUser = await buildUnifiedForkHandoff({
      agentId: "agent-pre-user",
      rows: [
        makeRow(1, { type: "assistant_message", text: "Intro", messageId: "a-intro" }),
        makeRow(2, { type: "user_message", text: "First user turn" }),
      ],
      boundaryMessageId: "a-intro",
    });
    expect(beforeFirstUser.attachment.forkSource).toEqual({
      agentId: "agent-pre-user",
      title: null,
      turnNumber: null,
      totalTurns: 1,
    });
  });
});

describe("bundle pruning symlink & extra-file safety, webResults, and non-shell truncation", () => {
  it("refuses to delete symlinked roots, symlinked metadata/dirs, or dirs with extra files in both pruners", async () => {
    const root = makeTempDir("ren-bundle-symlink-");
    const handoffsDir = path.join(root, "handoffs");
    const realBundle = await materializeHandoffBundle({
      handoffsDir,
      agentId: "agent-owned",
      surface: "provider_switch",
      rows: [makeRow(1, { type: "user_message", text: "legit bundle" })],
    });
    expect(realBundle).not.toBeNull();

    const externalMetaDir = path.join(root, "external-meta");
    mkdirSync(externalMetaDir, { recursive: true });
    writeFileSync(
      path.join(externalMetaDir, "meta.json"),
      JSON.stringify({
        kind: "ren-handoff-bundle",
        version: 1,
        dirName: "agent-owned-1000-11111111",
        agentId: "agent-owned",
        surface: "provider_switch",
        epoch: null,
        maxSeq: null,
        createdAtMs: 1,
      }),
    );

    const dirWithSymlinkMeta = path.join(handoffsDir, "agent-owned-1000-11111111");
    mkdirSync(dirWithSymlinkMeta, { recursive: true });
    symlinkSync(
      path.join(externalMetaDir, "meta.json"),
      path.join(dirWithSymlinkMeta, "meta.json"),
    );
    writeFileSync(path.join(dirWithSymlinkMeta, "conversation.md"), "c");
    writeFileSync(path.join(dirWithSymlinkMeta, "index.md"), "i");

    const badMetaStaging = path.join(handoffsDir, ".staging-111122223333");
    mkdirSync(badMetaStaging, { recursive: true });
    writeFileSync(path.join(badMetaStaging, ".ren-handoff-staging"), "ren-handoff-staging:v1\n");
    writeFileSync(
      path.join(badMetaStaging, "meta.json"),
      JSON.stringify({ kind: "other", dirName: "other" }),
    );
    const oldTime = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    utimesSync(badMetaStaging, oldTime, oldTime);

    const dirWithExtraFile = path.join(handoffsDir, "agent-owned-1000-22222222");
    mkdirSync(dirWithExtraFile, { recursive: true });
    writeFileSync(
      path.join(dirWithExtraFile, "meta.json"),
      JSON.stringify({
        kind: "ren-handoff-bundle",
        version: 1,
        dirName: "agent-owned-1000-22222222",
        agentId: "agent-owned",
        surface: "provider_switch",
        epoch: null,
        maxSeq: null,
        createdAtMs: 1,
      }),
    );
    writeFileSync(path.join(dirWithExtraFile, "conversation.md"), "c");
    writeFileSync(path.join(dirWithExtraFile, "index.md"), "i");
    writeFileSync(path.join(dirWithExtraFile, "user-notes.txt"), "keep me");

    const symlinkBundle = path.join(handoffsDir, "agent-owned-1000-33333333");
    symlinkSync(realBundle!.dir, symlinkBundle);

    const symlinkRoot = path.join(root, "handoffs-link");
    symlinkSync(handoffsDir, symlinkRoot);

    expect(pruneExpiredHandoffBundles(symlinkRoot, { maxAgeMs: -1 })).toBe(0);
    expect(removeHandoffBundlesForAgent(symlinkRoot, "agent-owned")).toBe(0);
    expect(existsSync(realBundle!.dir)).toBe(true);

    expect(removeHandoffBundlesForAgent(handoffsDir, "agent-owned")).toBe(1);
    expect(existsSync(realBundle!.dir)).toBe(false);
    expect(existsSync(dirWithSymlinkMeta)).toBe(true);
    expect(existsSync(path.join(dirWithExtraFile, "user-notes.txt"))).toBe(true);

    expect(pruneExpiredHandoffBundles(handoffsDir, { maxAgeMs: -1, maxBundles: 0 })).toBe(0);
    expect(existsSync(dirWithSymlinkMeta)).toBe(true);
    expect(existsSync(badMetaStaging)).toBe(true);
    expect(existsSync(path.join(dirWithExtraFile, "user-notes.txt"))).toBe(true);
  });

  it("keeps delivered agent messages inline and preserves count-only search and HTTP 204 fetch results", async () => {
    const root = makeTempDir("ren-bundle-structured-");
    const handoffsDir = path.join(root, "handoffs");
    const deliveredRows: ProjectedTimelineRow[] = [
      makeRow(1, { type: "user_message", text: "Wait for coordinator" }),
      makeRow(2, {
        type: "tool_call",
        callId: "c-msg-1",
        name: "agent_message",
        status: "completed",
        error: null,
        agentMessage: {
          event: "message",
          sender: { id: "coord-1", title: "coordinator" },
          text: "Use release branch",
        },
        detail: { type: "plain_text", label: "Message", text: "Use release branch" },
      }),
    ];

    const forkNoBundle = await buildUnifiedForkHandoff({
      agentId: "agent-msg",
      rows: deliveredRows,
      epoch: "ep-1",
      cursorBoundary: { timelineEpoch: "ep-1", cursor: { epoch: "ep-1", seq: 2 } },
    });
    expect(forkNoBundle.mode).toBe("verbatim");
    expect(forkNoBundle.attachment.text).toContain("Use release branch");

    const renderedMasked = await renderUniformHandoff({
      agentId: "agent-msg",
      surface: "fork",
      rows: deliveredRows,
      maxSeq: 2,
      bundle: null,
      budgetChars: 4_000,
    });
    expect(renderedMasked.attachmentText).toContain("Use release branch");

    const structuredRows: ProjectedTimelineRow[] = [
      makeRow(1, { type: "user_message", text: "Check counts and endpoint" }),
      makeRow(2, {
        type: "tool_call",
        callId: "c-grep-count",
        name: "grep",
        status: "completed",
        error: null,
        detail: {
          type: "search",
          toolName: "grep",
          query: "TODO",
          mode: "count",
          filePaths: ["a.ts"],
          numMatches: 8,
          truncated: true,
        },
      }),
      makeRow(3, {
        type: "tool_call",
        callId: "c-glob-empty",
        name: "glob",
        status: "completed",
        error: null,
        detail: { type: "search", toolName: "glob", query: "*.missing", numFiles: 0 },
      }),
      makeRow(4, {
        type: "tool_call",
        callId: "c-fetch-204",
        name: "fetch",
        status: "completed",
        error: null,
        detail: {
          type: "fetch",
          url: "https://example.com/ping",
          codeText: "No Content",
          bytes: 0,
        },
      }),
      makeRow(5, {
        type: "tool_call",
        callId: "c-malformed",
        name: "fetch",
        status: "completed",
        error: null,
        agentMessage: {
          event: "message",
          sender: { id: "s1" },
          text: undefined as unknown as string,
        },
        detail: {
          type: "fetch",
          url: "https://example.com/bad",
          codeText: 204 as unknown as string,
        },
      }),
    ];

    const prepared = await prepareProviderSwitchHandoff({
      agentId: "agent-struct",
      rows: structuredRows,
      hasOlder: false,
      fromProvider: "claude",
      toProvider: "codex",
      nextPrompt: "Continue",
      handoffsDir,
    });
    expect(prepared.summary.mode).toBe("masked");
    expect(prepared.bundle).toBeDefined();
    const grepText = readFileSync(prepared.bundle!.outputPathBySeq.get(2)!, "utf8");
    expect(grepText).toContain("matches: 8");
    expect(grepText).toContain("truncated: true");
    expect(grepText).toContain("a.ts");
    expect(readFileSync(prepared.bundle!.outputPathBySeq.get(3)!, "utf8")).toContain("files: 0");
    const fetchText = readFileSync(prepared.bundle!.outputPathBySeq.get(4)!, "utf8");
    expect(fetchText).toContain("HTTP No Content");
    expect(fetchText).toContain("(0 bytes)");
  });

  it("preserves webResults and annotations in bundles and avoids verbatim loss on non-shell outputs", async () => {
    const root = makeTempDir("ren-bundle-nonshell-");
    const handoffsDir = path.join(root, "handoffs");
    const readRows: ProjectedTimelineRow[] = [
      makeRow(1, { type: "user_message", text: "Inspect big file" }),
      makeRow(2, {
        type: "tool_call",
        callId: "c-read-big",
        name: "read",
        status: "completed",
        error: null,
        detail: {
          type: "read",
          filePath: "src/a.ts",
          content: `${"export const x = 1;\n".repeat(3_000)}READ_TAIL_MARKER_88`,
        },
      }),
    ];

    const switchPrepared = await prepareProviderSwitchHandoff({
      agentId: "agent-read",
      rows: readRows,
      hasOlder: false,
      fromProvider: "claude",
      toProvider: "codex",
      nextPrompt: "Continue",
      handoffsDir,
    });
    expect(switchPrepared.summary.mode).toBe("masked");
    expect(switchPrepared.bundle).toBeDefined();
    const readOut = switchPrepared.bundle!.outputPathBySeq.get(2);
    expect(readOut).toBeDefined();
    expect(readFileSync(readOut!, "utf8")).toContain("READ_TAIL_MARKER_88");

    const forkPrepared = await buildUnifiedForkHandoff({
      agentId: "agent-read",
      rows: readRows,
      handoffsDir,
    });
    expect(forkPrepared.mode).toBe("masked");
    expect(forkPrepared.bundle).toBeDefined();

    const searchRows: ProjectedTimelineRow[] = [
      makeRow(1, { type: "user_message", text: "Search docs" }),
      makeRow(2, {
        type: "tool_call",
        callId: "c-web-search",
        name: "web_search",
        status: "completed",
        error: null,
        detail: {
          type: "search",
          toolName: "web_search",
          query: "cursor dynamic context",
          webResults: [{ title: "Dynamic Context", url: "https://example.com/dynamic-context" }],
          annotations: ["Primary architecture post"],
        },
      }),
    ];
    const searchBundle = await materializeHandoffBundle({
      handoffsDir,
      agentId: "agent-search",
      surface: "provider_switch",
      rows: searchRows,
    });
    expect(searchBundle).not.toBeNull();
    const searchFile = searchBundle!.outputPathBySeq.get(2);
    expect(searchFile).toBeDefined();
    const searchText = readFileSync(searchFile!, "utf8");
    expect(searchText).toContain("https://example.com/dynamic-context");
    expect(searchText).toContain("Primary architecture post");
  });
});

describe("prepareProviderSwitchHandoff, cache & applyInlineHandoffToPrompt", () => {
  it("uses verbatim fast path with zero bundle writes when short and untruncated", async () => {
    const root = makeTempDir("ren-switch-short-");
    const handoffsDir = path.join(root, "handoffs");
    const prepared = await prepareProviderSwitchHandoff({
      agentId: "agent-short",
      rows: [
        makeRow(1, { type: "user_message", text: "Hello /plan" }),
        makeRow(2, { type: "assistant_message", text: "Hi there" }),
      ],
      hasOlder: false,
      fromProvider: "claude",
      toProvider: "antigravity",
      nextPrompt: "Continue working",
      handoffsDir,
    });

    expect(prepared.summary.mode).toBe("verbatim");
    expect(prepared.bundle).toBeUndefined();
    expect(existsSync(handoffsDir)).toBe(false);
    expect(prepared.attachment?.text).toContain("/\u2060plan");
    expect(prepared.text).toContain("Source thread: agent-short");
  });

  it("defers known commands before cache lookup and keeps history isolated by revision and retrieval access", async () => {
    const cache = new HandoffDeliveryCache();
    const key = { agentId: "switch", boundarySeq: 1, toProvider: "codex", toModel: null } as const;
    const prepare = (turn: string, retirement = 0, receiverHasRetrievalTools = true) => {
      const revision = formatTimelineRevision("epoch", retirement);
      return prepareCachedProviderSwitchHandoff(
        cache,
        { ...key, revision },
        {
          ...key,
          rows: [makeRow(1, { type: "user_message", text: "Earlier" })],
          hasOlder: false,
          fromProvider: "claude",
          epoch: revision,
          nextPrompt: turn,
          knownCommands: new Set(["tmp"]),
          receiverHasRetrievalTools,
          verbatimTokenThreshold: 0,
        },
      );
    };
    expect((await prepare("continue")).text).toContain("get_agent_activity");
    expect((await prepare("/tmp")).delivery).toBe("deferred");
    expect((await prepare("/tmp/file")).cacheHit).toBe(true);
    expect((await prepare("continue", 0, false)).text).not.toContain("get_agent_activity");
    expect((await prepare("continue", 1)).cacheHit).toBeFalsy();
    expect((await prepare("continue")).cacheHit).toBeFalsy();
  });

  it("materializes bundle on masked handoffs, hits cache, and rematerializes if bundle dir disappears", async () => {
    const root = makeTempDir("ren-switch-cache-");
    const handoffsDir = path.join(root, "handoffs");
    const cache = new HandoffDeliveryCache();
    const longRows = [
      makeRow(1, { type: "user_message", text: "Initial prompt" }),
      makeRow(2, {
        type: "tool_call",
        callId: "c-big",
        name: "shell",
        status: "completed",
        error: null,
        detail: {
          type: "shell",
          command: "pnpm test",
          output: `${"z".repeat(4_000)}BURIED_TOKEN_42`,
          exitCode: 0,
        },
      }),
      makeRow(3, { type: "assistant_message", text: "Summary ".repeat(200) }),
    ];

    const revision = formatTimelineRevision("ep-1", 0);
    const key = {
      agentId: "agent-cache",
      revision,
      boundarySeq: 3,
      toProvider: "codex" as const,
      toModel: "gpt-5.4",
    };

    const first = await prepareCachedProviderSwitchHandoff(cache, key, {
      agentId: "agent-cache",
      rows: longRows,
      hasOlder: false,
      fromProvider: "claude",
      toProvider: "codex",
      epoch: revision,
      nextPrompt: "Write tests",
      handoffsDir,
      verbatimTokenThreshold: 50,
    });
    expect(first.summary.mode).toBe("masked");
    expect(first.summary.truncated).toBe(false);
    expect(first.summary.omittedReasons).toEqual(["tool_outputs_externalized"]);
    expect(first.cacheHit).toBeFalsy();
    expect(first.delivery).toBe("inline");
    const firstInline = first.delivery === "inline" ? first : null;
    expect(firstInline?.bundle).toBeDefined();
    expect(existsSync(firstInline!.bundle!.dir)).toBe(true);
    expect(firstInline!.text).toContain(firstInline!.bundle!.conversationPath);
    expect(firstInline!.text).not.toContain("BURIED_TOKEN_42");
    const outputFile = firstInline!.bundle!.outputPathBySeq.get(2);
    expect(outputFile).toBeDefined();
    expect(readFileSync(outputFile!, "utf8")).toContain("BURIED_TOKEN_42");

    const second = await prepareCachedProviderSwitchHandoff(cache, key, {
      agentId: "agent-cache",
      rows: longRows,
      hasOlder: false,
      fromProvider: "claude",
      toProvider: "codex",
      epoch: revision,
      nextPrompt: "Write tests",
      handoffsDir,
      verbatimTokenThreshold: 50,
    });
    expect(second.cacheHit).toBe(true);
    expect(second.delivery === "inline" ? second.bundle?.dir : undefined).toBe(
      firstInline?.bundle?.dir,
    );

    pruneExpiredHandoffBundles(handoffsDir, { maxAgeMs: -1 });
    expect(readdirSync(handoffsDir)).toHaveLength(0);

    const third = await prepareCachedProviderSwitchHandoff(cache, key, {
      agentId: "agent-cache",
      rows: longRows,
      hasOlder: false,
      fromProvider: "claude",
      toProvider: "codex",
      epoch: revision,
      nextPrompt: "Write tests",
      handoffsDir,
      verbatimTokenThreshold: 50,
    });
    expect(third.cacheHit).toBeFalsy();
    const thirdInline = third.delivery === "inline" ? third : null;
    expect(thirdInline?.bundle).toBeDefined();
    expect(existsSync(thirdInline!.bundle!.dir)).toBe(true);
  });

  it("reports truncated=false only when masked history fits inline and bundle preserves all tool outputs", async () => {
    const root = makeTempDir("ren-switch-truncated-");
    const handoffsDir = path.join(root, "handoffs");
    const rows = [
      makeRow(1, { type: "user_message", text: "Run checks" }),
      makeRow(2, {
        type: "tool_call",
        callId: "c-out",
        name: "shell",
        status: "completed",
        error: null,
        detail: {
          type: "shell",
          command: "pnpm test",
          output: "ok ".repeat(1_200),
          exitCode: 0,
        },
      }),
      makeRow(3, { type: "assistant_message", text: "All tests passed." }),
    ];

    const intact = await prepareProviderSwitchHandoff({
      agentId: "agent-trunc-ok",
      rows,
      hasOlder: false,
      fromProvider: "claude",
      toProvider: "codex",
      nextPrompt: "Continue",
      handoffsDir,
    });
    expect(intact.summary.mode).toBe("masked");
    expect(intact.summary.truncated).toBe(false);
    expect(intact.summary.omittedReasons).toEqual(["tool_outputs_externalized"]);
    expect(intact.delivery === "inline" ? intact.bundle?.truncated : undefined).toBe(false);

    const unbacked = await prepareProviderSwitchHandoff({
      agentId: "agent-trunc-nobundle",
      rows,
      hasOlder: false,
      fromProvider: "claude",
      toProvider: "codex",
      nextPrompt: "Continue",
    });
    expect(unbacked.summary.mode).toBe("masked");
    expect(unbacked.summary.truncated).toBe(true);
    expect(unbacked.summary.omittedReasons).toContain("tool_outputs_omitted");

    const hasOlder = await prepareProviderSwitchHandoff({
      agentId: "agent-trunc-older",
      rows,
      hasOlder: true,
      fromProvider: "claude",
      toProvider: "codex",
      nextPrompt: "Continue",
      handoffsDir,
    });
    expect(hasOlder.summary.truncated).toBe(true);
    expect(hasOlder.summary.omittedReasons).toContain("tail_window_limit");

    const tightBudget = await prepareProviderSwitchHandoff({
      agentId: "agent-trunc-budget",
      rows,
      hasOlder: false,
      fromProvider: "claude",
      toProvider: "codex",
      nextPrompt: "Continue",
      handoffsDir,
      budgetChars: 900,
    });
    expect(tightBudget.summary.truncated).toBe(true);
    expect(tightBudget.summary.omittedReasons).toContain("char_budget");

    const hugeRows = [
      makeRow(1, { type: "user_message", text: "Inspect huge log" }),
      makeRow(2, {
        type: "tool_call",
        callId: "c-huge",
        name: "shell",
        status: "completed",
        error: null,
        detail: {
          type: "shell",
          command: "cat huge.log",
          output: "x".repeat(4 * 1024 * 1024 + 512),
          exitCode: 0,
        },
      }),
      makeRow(3, { type: "assistant_message", text: "Done." }),
    ];
    const capped = await prepareProviderSwitchHandoff({
      agentId: "agent-trunc-capped",
      rows: hugeRows,
      hasOlder: false,
      fromProvider: "claude",
      toProvider: "codex",
      nextPrompt: "Continue",
      handoffsDir,
    });
    expect(capped.summary.mode).toBe("masked");
    expect(capped.summary.truncated).toBe(true);
    expect(capped.summary.omittedReasons).toContain("bundle_size_limit");
    expect(capped.delivery === "inline" ? capped.bundle?.truncated : undefined).toBe(true);
  });

  it("prepends inline attachment on ordinary prompts and defers on leading slash commands", () => {
    const handoff = {
      text: "<chat-history-summary>brief</chat-history-summary>",
      attachment: formatInlineHandoffAttachment(
        "<chat-history-summary>brief</chat-history-summary>",
      ),
      summary: {
        includedItems: 2,
        truncated: false,
        charCount: 50,
        budgetChars: 100_000,
        mode: "verbatim" as const,
      },
      delivery: "inline" as const,
      workspaceGrounded: false,
    };

    const inlineDelivered = applyInlineHandoffToPrompt({
      handoff,
      prompt: "Run tests",
    });
    expect(inlineDelivered.delivery).toBe("inline");
    expect(Array.isArray(inlineDelivered.handoffPrompt)).toBe(true);

    const deferred = applyInlineHandoffToPrompt({
      handoff,
      prompt: "/compact",
    });
    expect(deferred.delivery).toBe("deferred");
    expect(deferred.handoffPrompt).toBe("/compact");

    const deferredKnown = applyInlineHandoffToPrompt({
      handoff,
      prompt: "/tmp arg",
      knownCommands: new Set(["tmp"]),
    });
    expect(deferredKnown.delivery).toBe("deferred");
    expect(deferredKnown.handoffPrompt).toBe("/tmp arg");
  });
});
