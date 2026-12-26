import { describe, expect, it } from "vitest";
import type { WatchedStatus, WatchView } from "@ren/protocol/ren/pr-watch";
import { catalog as pseudoCatalog } from "../i18n/generated/catalogs/en-XA.ts";
import { createTranslator } from "../i18n/messages.ts";
import { prStateWord, prWatchRows, withoutPrWatchWork } from "./prWatchDetails";
import { must } from "../../test/assert";

function status(number: number, overrides: Partial<WatchedStatus> = {}): WatchedStatus {
  return {
    url: `https://github.com/acme/app/pull/${number}`,
    repo: "acme/app",
    number,
    title: `PR ${number}`,
    state: "open",
    isDraft: false,
    headSha: null,
    checks: { total: 0, passed: 0, pending: 0, failed: [], other: 0, ignored: 0 },
    comments: 0,
    autoMerge: false,
    inMergeQueue: false,
    workflowRun: null,
    fetchedAt: "",
    reviewDecision: null,
    mergeStateStatus: "BLOCKED",
    mergeable: "MERGEABLE",
    error: null,
    watching: true,
    afterMerge: null,
    ...overrides,
  };
}

function watch(statuses: WatchedStatus[], overrides: Partial<WatchView> = {}): WatchView {
  return {
    id: "pw_a",
    agentId: "t1",
    prs: statuses.map((entry) => entry.url),
    wakeOn: ["check_failed"],
    workflow: null,
    ignore: [],
    status: "active",
    endReason: null,
    endDetail: null,
    startedAt: "",
    endedAt: null,
    statuses,
    wakes: [],
    ...overrides,
  };
}

const failed = (...names: string[]) =>
  names.map((name) => ({ name, url: null, description: null }));
const word = (
  entry: WatchedStatus,
  rules: Pick<WatchView, "wakeOn" | "workflow"> = { wakeOn: [], workflow: null },
) => prStateWord(entry, rules);

describe("prStateWord", () => {
  it("words a PR by its most urgent state, with only failures in danger", () => {
    const checks = (extra: Partial<WatchedStatus["checks"]>) => ({ ...status(1).checks, ...extra });
    expect(word(status(1, { checks: checks({ failed: failed("test") }) }))).toEqual({
      word: "test failed",
      danger: true,
      rank: 1,
    });
    expect(word(status(1, { checks: checks({ failed: failed("test", "lint") }) }))).toEqual({
      word: "2 checks failed",
      danger: true,
      rank: 1,
    });
    expect(word(status(1, { reviewDecision: "CHANGES_REQUESTED" }))).toMatchObject({
      word: "Changes requested",
      danger: false,
    });
    expect(word(status(1, { mergeStateStatus: "DIRTY", mergeable: "CONFLICTING" }))).toMatchObject({
      word: "Conflicts",
      danger: false,
    });
    expect(word(status(1, { checks: checks({ pending: 2 }) }))).toMatchObject({
      word: "Checks running",
    });
    expect(word(status(1, { isDraft: true, mergeStateStatus: "DRAFT" }))).toMatchObject({
      word: "Draft",
    });
    expect(word(status(1))).toMatchObject({ word: "In review" });
    expect(word(status(1, { mergeStateStatus: "CLEAN" }))).toMatchObject({ word: "Ready" });
    expect(word(status(1, { mergeStateStatus: "UNSTABLE" }))).toMatchObject({ word: "Ready" });
    expect(word(status(1, { error: "gh is signed out" }))).toMatchObject({
      word: "Couldn't refresh",
      danger: true,
    });
  });

  it("names what a merged PR waits for", () => {
    expect(
      word(status(1, { state: "merged", afterMerge: ["deploy"] }), {
        wakeOn: ["after_merge"],
        workflow: null,
      }).word,
    ).toBe("Waiting for deploy");
    expect(
      word(status(1, { state: "merged" }), { wakeOn: ["workflow_finished"], workflow: "release" })
        .word,
    ).toBe("Waiting for release");
    expect(
      word(status(1, { state: "merged" }), { wakeOn: ["after_merge"], workflow: null }).word,
    ).toBe("Waiting after merge");

    const pseudo = createTranslator({ locale: "en-XA", catalog: pseudoCatalog });
    expect(prStateWord(status(1), { wakeOn: [], workflow: null }, pseudo).word).not.toBe(
      "In review",
    );
  });
});

describe("prWatchRows", () => {
  it("lists actively watched PRs in deterministic repo/number order across status changes and drops closed and finished ones", () => {
    const rows = prWatchRows([
      watch(
        [
          status(4, { mergeStateStatus: "DIRTY", mergeable: "CONFLICTING" }),
          status(10, {
            checks: { ...status(10).checks, failed: failed("test") },
            afterMerge: ["deploy"],
          }),
          status(5, { state: "closed", watching: false }),
          status(6, { state: "merged", watching: false }),
          status(9, { state: "merged", afterMerge: ["deploy"] }),
          status(2, {
            repo: "beta/svc",
            url: "https://github.com/beta/svc/pull/2",
            checks: { ...status(2).checks, failed: failed("lint") },
          }),
        ],
        {
          wakeOn: ["check_failed", "after_merge"],
          prs: [
            ...[4, 10, 5, 6, 9].map((n) => `https://github.com/Acme/App/pull/${n}`),
            "https://github.com/beta/svc/pull/2",
          ],
        },
      ),
      watch([status(11)], { id: "pw_old", status: "ended" }),
    ]);
    expect(rows.map((row) => [row.repo, row.number, row.word, row.glyph])).toEqual([
      ["acme/app", 4, "Conflicts", "open"],
      ["acme/app", 9, "Waiting for deploy", "merged"],
      ["acme/app", 10, "test failed", "open"],
      ["beta/svc", 2, "lint failed", "open"],
    ]);
    expect(rows[2]).toMatchObject({
      watchId: "pw_a",
      pr: "https://github.com/Acme/App/pull/10",
      url: "https://github.com/acme/app/pull/10",
      summary: ["Wakes on failures", "Waits for deploy after merge"],
    });
  });
});

describe("withoutPrWatchWork", () => {
  it("drops only the background work a shown row already covers", () => {
    const pr = "https://github.com/acme/app/pull/12";
    const rows = [{ watchId: "pw_a", pr }] as ReturnType<typeof prWatchRows>;
    const items = [
      `daemon:change-request-watch:pw_a:${pr}`,
      `daemon:change-request-watch:pw_a:${pr}3`,
      "bash-1",
    ].map((id) => ({ id }));
    expect(withoutPrWatchWork(items, rows).map(({ id }) => id)).toEqual([
      must(items[1]).id,
      "bash-1",
    ]);
    expect(withoutPrWatchWork(items, [])).toEqual(items);
  });
});
