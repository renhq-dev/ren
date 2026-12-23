import { describe, expect, it } from "vitest";
import {
  detect,
  detectAfterMerge,
  detectWorkflow,
  emptyCursor,
  summarize,
  WORKFLOW_GRACE_MS,
  type DetectOptions,
} from "./detect.js";
import { check, comment, run, snapshot } from "./testkit.js";
import type { WakeEventKind } from "@ren/protocol/ren/pr-watch";
import type { CommitTarget, PrCursor, PrSnapshot } from "./types.js";

const ALL: WakeEventKind[] = [
  "check_failed",
  "checks_finished",
  "review_or_comment",
  "ready_to_merge",
  "conflicts",
  "merged_or_closed",
];

function options(extra: Partial<DetectOptions> = {}): DetectOptions {
  return { wakeOn: ALL, ignore: [], workflow: null, now: 1_000, ...extra };
}

function sequence(snaps: PrSnapshot[], opts = options()) {
  let cursor: PrCursor = emptyCursor();
  const kinds: string[][] = [];
  for (const snap of snaps) {
    const result = detect(cursor, snap, opts);
    cursor = result.cursor;
    kinds.push(result.events.map((event) => event.kind));
  }
  return { cursor, kinds };
}

describe("detect", () => {
  it("baselines the first snapshot without waking, even when checks already failed or finished", () => {
    const result = detect(
      emptyCursor(),
      snapshot({ checks: [check("lint", "failure"), check("test", "success")] }),
      options(),
    );
    expect(result.events).toEqual([]);
    expect(result.cursor.baselined).toBe(true);
    expect(result.cursor.finishedChecks).toBe("aaaaaaa1111 run:lint:1 run:test:1");
  });

  it("reports a failing check once per check run on the head", () => {
    const { kinds } = sequence([
      snapshot(),
      snapshot({ checks: [check("lint", "failure"), check("test", "pending")] }),
      snapshot({ checks: [check("lint", "failure"), check("test", "pending")] }),
    ]);
    expect(kinds).toEqual([[], ["check_failed"], []]);
  });

  it("wakes again when a rerun of the same check fails on the same head", () => {
    const { kinds } = sequence([
      snapshot(),
      snapshot({ checks: [check("lint", "failure", 1), check("test", "success")] }),
      snapshot({ checks: [check("lint", "pending", 2), check("test", "success")] }),
      snapshot({ checks: [check("lint", "failure", 2), check("test", "success")] }),
    ]);
    expect(kinds).toEqual([
      [],
      ["check_failed", "checks_finished"],
      [],
      ["check_failed", "checks_finished"],
    ]);
  });

  it("stands in for a failure past the first page only when no visible check explains the rollup", () => {
    const hidden = { count: 101, state: "failure" as const };
    const opts = options({ ignore: ["code-review-bot"] });
    expect(
      sequence(
        [
          snapshot({ checks: [check("lint", "pending")] }),
          snapshot({ checks: [check("lint", "success")], hiddenChecks: hidden }),
        ],
        opts,
      ).kinds,
    ).toEqual([[], ["check_failed", "checks_finished"]]);
    expect(
      sequence(
        [
          snapshot({ checks: [check("lint", "pending")] }),
          snapshot({
            checks: [check("lint", "success"), check("Code-Review-Bot", "failure")],
            hiddenChecks: hidden,
          }),
        ],
        opts,
      ).kinds,
    ).toEqual([[], ["checks_finished"]]);
  });

  it("fires checks_finished when a rerun passes between two polls", () => {
    const { kinds } = sequence([
      snapshot({ checks: [check("lint", "pending", 1)] }),
      snapshot({ checks: [check("lint", "failure", 1)] }),
      snapshot({ checks: [check("lint", "success", 2)] }),
    ]);
    expect(kinds).toEqual([[], ["check_failed", "checks_finished"], ["checks_finished"]]);
  });

  it("fires checks_finished after a rerun passes", () => {
    const { kinds } = sequence([
      snapshot({ checks: [check("lint", "failure", 1)] }),
      snapshot({ checks: [check("lint", "pending", 2)] }),
      snapshot({ checks: [check("lint", "success", 2)] }),
    ]);
    expect(kinds).toEqual([[], [], ["checks_finished"]]);
  });

  it("starts checks_finished over on a new push and re-arms when a late check appears", () => {
    const { kinds } = sequence([
      snapshot(),
      snapshot({ checks: [check("lint", "success"), check("test", "success")] }),
      snapshot({
        checks: [
          check("lint", "success"),
          check("test", "success"),
          check("Review bot", "pending"),
        ],
      }),
      snapshot({
        checks: [
          check("lint", "success"),
          check("test", "success"),
          check("Review bot", "neutral"),
        ],
      }),
      snapshot({ headSha: "bbbbbbb2222", checks: [check("lint", "pending", 3)] }),
      snapshot({ headSha: "bbbbbbb2222", checks: [check("lint", "success", 3)] }),
    ]);
    expect(kinds).toEqual([
      [],
      ["checks_finished"],
      [],
      ["checks_finished"],
      [],
      ["checks_finished"],
    ]);
  });

  it("never treats a head with no checks yet as finished", () => {
    const { kinds } = sequence([
      snapshot({ checks: [] }),
      snapshot({ headSha: "ccc", checks: [] }),
      snapshot({ headSha: "ccc", checks: [check("lint", "success")] }),
    ]);
    expect(kinds).toEqual([[], [], ["checks_finished"]]);
  });

  it("reports the finished summary with failures and neutral checks", () => {
    let cursor = detect(emptyCursor(), snapshot(), options()).cursor;
    const result = detect(
      cursor,
      snapshot({
        checks: [
          check("lint", "failure"),
          check("test", "success"),
          check("Review bot", "neutral", 1, { description: "No issues" }),
        ],
      }),
      options(),
    );
    cursor = result.cursor;
    expect(result.events.find((event) => event.kind === "checks_finished")).toMatchObject({
      passed: 1,
      failed: [{ name: "lint" }],
      other: [{ name: "Review bot", state: "neutral", description: "No issues" }],
    });
  });

  it("skips ignored checks for failures and for holding back checks_finished", () => {
    const opts = options({ ignore: ["Code-Review-Bot"] });
    const { kinds } = sequence(
      [
        snapshot({ checks: [check("lint", "pending"), check("code-review-bot", "pending")] }),
        snapshot({ checks: [check("lint", "success"), check("code-review-bot", "pending")] }),
        snapshot({ checks: [check("lint", "success"), check("code-review-bot", "failure")] }),
      ],
      opts,
    );
    expect(kinds).toEqual([[], ["checks_finished"], []]);
  });

  it("ignores a check by its workflow name too", () => {
    const opts = options({ ignore: ["code-review-bot"] });
    const { kinds } = sequence(
      [
        snapshot({ checks: [check("lint", "pending")] }),
        snapshot({
          checks: [
            check("review", "failure", 1, { workflow: "Code-Review-Bot" }),
            check("lint", "pending"),
          ],
        }),
      ],
      opts,
    );
    expect(kinds).toEqual([[], []]);
  });

  it("wakes on new reviews and comments from others, never the author, ignored bots, or empty review shells", () => {
    const opts = options({ ignore: ["code-review-bot"] });
    const base = snapshot({ activity: [comment("comment:1", "octo")] });
    const result = sequence(
      [
        base,
        snapshot({
          activity: [
            comment("comment:1", "octo"),
            comment("comment:2", "alice"),
            comment("comment:3", "code-review-bot[bot]"),
            comment("review:4", "octo", { type: "review", state: "COMMENTED", body: "" }),
            comment("review_comment:5", "acme-review-bot[bot]", {
              type: "review_comment",
              path: "src/a.ts",
              line: 12,
            }),
            comment("review:6", "octo", {
              type: "review",
              state: "CHANGES_REQUESTED",
              body: "Please fix",
            }),
          ],
        }),
      ],
      opts,
    );
    expect(result.kinds).toEqual([[], ["review_or_comment", "review_or_comment"]]);
    const events = detect(emptyCursor(), base, opts).cursor;
    expect(events.seenActivity).toEqual(["comment:1"]);
  });

  it("strips the bot suffix from the author it reports", () => {
    let cursor = detect(emptyCursor(), snapshot(), options()).cursor;
    const result = detect(
      cursor,
      snapshot({
        activity: [comment("comment:9", "acme-review-bot[bot]", { body: "<!-- x --> Looks fine" })],
      }),
      options(),
    );
    cursor = result.cursor;
    expect(result.events[0]).toMatchObject({
      kind: "review_or_comment",
      author: "acme-review-bot",
      excerpt: "Looks fine",
    });
  });

  it("reports ready to merge and conflicts on transitions, treating UNKNOWN as no information", () => {
    const { kinds } = sequence(
      [
        snapshot({ mergeStateStatus: "BLOCKED" }),
        snapshot({ mergeStateStatus: "UNKNOWN", mergeable: "UNKNOWN" }),
        snapshot({ mergeStateStatus: "BLOCKED" }),
        snapshot({
          mergeStateStatus: "UNSTABLE",
          checks: [check("lint", "success"), check("test", "skipped")],
        }),
        snapshot({ mergeStateStatus: "UNKNOWN", mergeable: "UNKNOWN" }),
        snapshot({ mergeStateStatus: "CLEAN" }),
        snapshot({ mergeStateStatus: "DIRTY", mergeable: "CONFLICTING" }),
        snapshot({ mergeStateStatus: "DIRTY", mergeable: "CONFLICTING" }),
        snapshot({ mergeStateStatus: "HAS_HOOKS", mergeable: "MERGEABLE" }),
      ],
      options({ wakeOn: ["ready_to_merge", "conflicts"] }),
    );
    expect(kinds).toEqual([
      [],
      [],
      [],
      ["ready_to_merge"],
      [],
      [],
      ["conflicts"],
      [],
      ["ready_to_merge"],
    ]);
  });

  it("doesn't treat UNSTABLE as ready while relevant checks run or fail", () => {
    const { kinds } = sequence(
      [
        snapshot({ mergeStateStatus: "BLOCKED" }),
        snapshot({
          mergeStateStatus: "UNSTABLE",
          checks: [check("lint", "success"), check("test", "pending")],
        }),
        snapshot({
          mergeStateStatus: "UNSTABLE",
          checks: [check("lint", "success"), check("test", "failure")],
        }),
      ],
      options({ wakeOn: ["ready_to_merge"] }),
    );
    expect(kinds).toEqual([[], [], []]);
  });

  it("treats UNSTABLE as ready when only ignored checks keep it unstable", () => {
    const { kinds } = sequence(
      [
        snapshot({ mergeStateStatus: "BLOCKED" }),
        snapshot({
          mergeStateStatus: "UNSTABLE",
          checks: [check("lint", "success"), check("bot-review", "failure")],
        }),
      ],
      options({ wakeOn: ["ready_to_merge"], ignore: ["bot-review"] }),
    );
    expect(kinds).toEqual([[], ["ready_to_merge"]]);
  });

  it("wakes once when UNSTABLE turns ready after the running checks pass", () => {
    const { kinds } = sequence(
      [
        snapshot({
          mergeStateStatus: "UNSTABLE",
          checks: [check("lint", "pending"), check("bot-review", "failure")],
        }),
        snapshot({
          mergeStateStatus: "UNSTABLE",
          checks: [check("lint", "pending"), check("bot-review", "failure")],
        }),
        snapshot({
          mergeStateStatus: "UNSTABLE",
          checks: [check("lint", "success"), check("bot-review", "failure")],
        }),
        snapshot({
          mergeStateStatus: "UNSTABLE",
          checks: [check("lint", "success"), check("bot-review", "failure")],
        }),
      ],
      options({ wakeOn: ["ready_to_merge"], ignore: ["bot-review"] }),
    );
    expect(kinds).toEqual([[], [], ["ready_to_merge"], []]);
  });

  it("names the PR on every event", () => {
    const result = detect(
      detect(emptyCursor(), snapshot(), options()).cursor,
      snapshot({
        checks: [check("lint", "failure"), check("test", "pending")],
        mergeStateStatus: "DIRTY",
        mergeable: "CONFLICTING",
      }),
      options(),
    );
    expect(result.events.map((event) => [event.kind, event.title])).toEqual([
      ["check_failed", "Fix queue edit"],
      ["conflicts", "Fix queue edit"],
    ]);
  });

  it("always wakes once on a close without merging, whatever it wakes on", () => {
    const closed = sequence(
      [snapshot(), snapshot({ state: "closed" }), snapshot({ state: "closed" })],
      options({ wakeOn: ["check_failed"] }),
    );
    expect(closed.kinds).toEqual([[], ["merged_or_closed"], []]);
    expect(closed.cursor.done).toBe(true);
  });

  it("keeps a merged PR open for what runs after merge", () => {
    const merged = sequence(
      [snapshot(), snapshot({ state: "merged", mergeCommitSha: "m" })],
      options({ wakeOn: ["after_merge"] }),
    );
    expect(merged.kinds).toEqual([[], []]);
    expect(merged.cursor.done).toBe(false);
  });

  it("never reports a draft as ready to merge", () => {
    const { kinds } = sequence([
      snapshot({ isDraft: true }),
      snapshot({ isDraft: true, mergeStateStatus: "CLEAN" }),
    ]);
    expect(kinds).toEqual([[], []]);
  });

  it("reports merged and closed and marks the PR done", () => {
    const merged = sequence([
      snapshot(),
      snapshot({ state: "merged", mergeCommitSha: "merge123" }),
    ]);
    expect(merged.kinds).toEqual([[], ["merged_or_closed"]]);
    expect(merged.cursor).toMatchObject({ done: true, mergeCommitSha: "merge123" });
    const closed = sequence([snapshot(), snapshot({ state: "closed" })]);
    expect(closed.kinds).toEqual([[], ["merged_or_closed"]]);
    expect(closed.cursor.done).toBe(true);
  });

  it("ends silently on merge when merged_or_closed isn't chosen", () => {
    const result = sequence(
      [snapshot(), snapshot({ state: "merged", mergeCommitSha: "m" })],
      options({ wakeOn: ["check_failed"] }),
    );
    expect(result.kinds).toEqual([[], []]);
    expect(result.cursor.done).toBe(true);
  });

  it("keeps a merged PR open for its workflow and reports a close without merging", () => {
    const opts = options({ wakeOn: ["workflow_finished"], workflow: "deploy" });
    const merged = sequence(
      [snapshot(), snapshot({ state: "merged", mergeCommitSha: "merge123" })],
      opts,
    );
    expect(merged.kinds).toEqual([[], []]);
    expect(merged.cursor.done).toBe(false);
    const closed = sequence([snapshot(), snapshot({ state: "closed" })], opts);
    expect(closed.kinds).toEqual([[], ["merged_or_closed"]]);
    expect(closed.cursor.done).toBe(true);
  });
});

describe("detectWorkflow", () => {
  const opts = options({ wakeOn: ["workflow_finished"], workflow: "Deploy", now: 5_000 });
  const ref = { repo: "acme/app", number: 7, title: "Fix queue edit" };
  const merged = (): PrCursor => ({
    ...emptyCursor(),
    baselined: true,
    state: "merged",
    mergeCommitSha: "merge123",
    mergedAt: 1_000,
  });

  it("waits while the run on the merge commit is missing or running", () => {
    expect(detectWorkflow(merged(), ref, [], opts).events).toEqual([]);
    expect(
      detectWorkflow(merged(), ref, [run(5, { status: "in_progress", conclusion: null })], opts)
        .events,
    ).toEqual([]);
  });

  it("reports the newest finished run on the merge commit with its conclusion", () => {
    const result = detectWorkflow(
      merged(),
      ref,
      [
        run(4, { conclusion: "failure" }),
        run(9, { conclusion: "success" }),
        run(12, { headSha: "other" }),
      ],
      opts,
    );
    expect(result.done).toBe("workflow_finished");
    expect(result.events).toEqual([
      {
        kind: "workflow_finished",
        repo: "acme/app",
        number: 7,
        title: "Fix queue edit",
        workflow: "deploy",
        conclusion: "success",
        runId: 9,
        url: "https://gh.test/runs/9",
        sha: "merge123",
      },
    ]);
    expect(result.cursor.done).toBe(true);
  });

  it("errors when no run appears within the grace period after merge", () => {
    const late = detectWorkflow(merged(), ref, [], { ...opts, now: 1_000 + WORKFLOW_GRACE_MS + 1 });
    expect(late.error).toContain("No Deploy run started on merge12");
  });
});

describe("detectAfterMerge", () => {
  const opts = options({ wakeOn: ["after_merge"], ignore: ["bot-review"], now: 5_000 });
  const ref = { repo: "acme/app", number: 7, title: "Fix queue edit" };
  const target = (name: string, state: CommitTarget["state"]): CommitTarget => ({
    name,
    state,
    url: `https://gh.test/${name}`,
  });
  const base = {
    oid: "base1",
    targets: [
      target("deploy", "success"),
      target("docs", "success"),
      target("bot-review", "failure"),
    ],
  };
  const merged = (extra: Partial<PrCursor> = {}): PrCursor => ({
    ...emptyCursor(),
    baselined: true,
    state: "merged",
    mergeCommitSha: "merge123",
    mergedAt: 1_000,
    ...extra,
  });
  const commit = (targets: CommitTarget[], parent: typeof base | null = base) => ({
    oid: "merge123",
    targets,
    parent,
  });

  it("learns the names from the base commit before the merge, skipping ignored ones, and waits for them", () => {
    const waiting = detectAfterMerge(merged(), ref, commit([target("deploy", "pending")]), opts);
    expect(waiting.cursor.afterMerge).toEqual(["deploy", "docs"]);
    expect(waiting.events).toEqual([]);
    expect(waiting.done).toBeNull();
  });

  it("wakes once when every name has finished, naming failures", () => {
    const result = detectAfterMerge(
      merged(),
      ref,
      commit([target("deploy", "success"), target("docs", "failure")]),
      opts,
    );
    expect(result.done).toBe("after_merge");
    expect(result.cursor.done).toBe(true);
    expect(result.events).toEqual([
      {
        kind: "after_merge",
        repo: "acme/app",
        number: 7,
        title: "Fix queue edit",
        target: "deploy and docs",
        sha: "merge123",
        finished: [{ name: "deploy", url: "https://gh.test/deploy" }],
        failed: [{ name: "docs", url: "https://gh.test/docs" }],
        missing: [],
      },
    ]);
  });

  it("waits for names that haven't started, then reports them as not started after 30 minutes", () => {
    const early = detectAfterMerge(merged(), ref, commit([target("deploy", "success")]), opts);
    expect(early.events).toEqual([]);
    const late = detectAfterMerge(merged(), ref, commit([target("deploy", "success")]), {
      ...opts,
      now: 1_000 + WORKFLOW_GRACE_MS + 1,
    });
    expect(late.events[0]).toMatchObject({
      kind: "after_merge",
      finished: [{ name: "deploy" }],
      missing: ["docs"],
    });
  });

  it("keeps the names learned when the watch started if the base commit has none, and ends silently when nothing ran", () => {
    const kept = detectAfterMerge(
      merged({ afterMerge: ["deploy"], afterMergeBase: "old" }),
      ref,
      commit([target("deploy", "success")], { oid: "base1", targets: [] }),
      opts,
    );
    expect(kept.events[0]).toMatchObject({ target: "deploy", finished: [{ name: "deploy" }] });
    const nothing = detectAfterMerge(
      merged(),
      ref,
      commit([], { oid: "base1", targets: [] }),
      opts,
    );
    expect(nothing).toMatchObject({
      events: [],
      done: "merged",
      cursor: { done: true, afterMerge: [] },
    });
  });

  it("reads the base commit again at merge when it had no runs yet when the watch started", () => {
    const result = detectAfterMerge(
      merged({ afterMerge: [], afterMergeBase: "base1" }),
      ref,
      commit([target("deploy", "pending")]),
      opts,
    );
    expect(result).toMatchObject({
      events: [],
      done: null,
      cursor: { afterMerge: ["deploy", "docs"] },
    });
  });
});

describe("summarize", () => {
  it("counts comments, ignored checks, auto-merge, and the merge queue for Details", () => {
    const status = summarize(
      snapshot({
        checks: [
          check("lint", "failure"),
          check("bot-review", "failure"),
          check("test", "success"),
        ],
        activity: [
          comment("c1", "octo"),
          comment("c2", "octo", { type: "review_comment" }),
          comment("r1", "octo", { type: "review", state: "COMMENTED" }),
        ],
        autoMerge: true,
        inMergeQueue: true,
        commentCount: 58,
      }),
      ["bot-review"],
      null,
      "t",
    );
    expect(status.checks).toMatchObject({ total: 2, passed: 1, ignored: 1 });
    expect(status.checks.failed.map((entry) => entry.name)).toEqual(["lint"]);
    expect(status).toMatchObject({ comments: 58, autoMerge: true, inMergeQueue: true });
  });
});
