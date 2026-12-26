import type { WakeEvent, WatchedStatus } from "@ren/protocol/ren/pr-watch";
import { describe, expect, it } from "vitest";
import { catalog as pseudoCatalog } from "../i18n/generated/catalogs/en-XA.ts";
import { createTranslator } from "../i18n/messages.ts";
import { prWakeEvent as event } from "../../test/prWakeEvent";
import { prWakeCards } from "./prWakeCards";
import { must } from "../../test/assert";

const check = (name: string) => ({ name, url: `https://ci.test/${name}`, description: null });
const cards = (...events: WakeEvent[]) => prWakeCards({ events });
const line = (...events: WakeEvent[]) =>
  cards(...events).map((card) => [card.number, card.verb, card.preview, card.danger]);

describe("prWakeCards", () => {
  it("makes one card per PR, failures first, with the most significant event as the verb", () => {
    const result = cards(
      event("ready_to_merge", 3),
      event("check_failed", 10, { check: check("test"), pending: 2 }),
      event("check_failed", 10, { check: check("lint"), pending: 2 }),
      event("review_or_comment", 10, { type: "comment", author: "octo", excerpt: "nit" }),
    );
    expect(
      result.map((card) => [card.number, card.title, card.verb, card.preview, card.danger]),
    ).toEqual([
      [10, "PR 10", "failed a check", "test and lint failed, 2 running, comment from octo", true],
      [3, "PR 3", "is ready to merge", "", false],
    ]);
    expect(result[0]).toMatchObject({ url: "https://github.com/acme/app/pull/10", glyph: "open" });
    expect(must(result[0]).body).toEqual({
      author: "octo",
      where: null,
      text: "nit",
      summary: "test and lint failed, 2 running",
      links: [
        { label: "View test log", url: "https://ci.test/test" },
        { label: "View lint log", url: "https://ci.test/lint" },
      ],
    });
  });

  it("uses the latest check_failed pending count instead of stale earlier counts", () => {
    expect(
      line(
        event("check_failed", 10, { check: check("test"), pending: 2 }),
        event("check_failed", 10, { check: check("lint"), pending: 0 }),
      ),
    ).toEqual([[10, "failed a check", "test and lint failed", true]]);
    expect(
      line(
        event("check_failed", 10, { check: check("test"), pending: 3 }),
        event("check_failed", 10, { check: check("lint"), pending: 1 }),
      ),
    ).toEqual([[10, "failed a check", "test and lint failed, 1 running", true]]);
  });

  it("words check results, reviews, conflicts, merges and closes", () => {
    expect(line(event("checks_finished", 1, { passed: 3, failed: [check("test")] }))).toEqual([
      [1, "failed checks", "test failed, 3 passed", true],
    ]);
    expect(line(event("checks_finished", 1, { passed: 3 }))).toEqual([
      [1, "passed checks", "3 passed", false],
    ]);
    expect(
      line(event("review_or_comment", 1, { type: "review", state: "APPROVED", author: "bob" })),
    ).toEqual([[1, "was approved", "From bob", false]]);
    expect(
      line(
        event("review_or_comment", 1, {
          type: "review",
          state: "CHANGES_REQUESTED",
          author: "alice",
          excerpt: "Keep it",
        }),
      ),
    ).toEqual([[1, "has changes requested", "alice: Keep it", false]]);
    expect(
      must(
        line(
          event("review_or_comment", 1, {
            type: "review",
            state: "COMMENTED",
            author: "c",
            excerpt: "x",
          }),
        )[0],
      )[1],
    ).toBe("got a review");
    expect(
      must(
        line(
          event("review_or_comment", 1, { type: "review_comment", author: "c", excerpt: "x" }),
        )[0],
      )[1],
    ).toBe("got a comment");
    expect(line(event("conflicts", 1))).toEqual([[1, "has conflicts", "", false]]);
    expect(line(event("merged_or_closed", 1, { state: "merged" }), event("conflicts", 1))).toEqual([
      [1, "was merged", "conflicts", false],
    ]);
    expect(cards(event("merged_or_closed", 1, { state: "closed" }))[0]).toMatchObject({
      verb: "was closed",
      glyph: "closed",
    });
    expect(line(event("watch_error", 1, { message: "Couldn't reach GitHub" }))).toEqual([
      [1, "stopped watching", "Couldn't reach GitHub", true],
    ]);
  });

  it("words after-merge results by failures, then names that didn't start, then the target", () => {
    const done = event("after_merge", 9, {
      target: "deploy",
      sha: "72cb7bd3aa",
      finished: [{ name: "deploy", url: "https://gh.test/run" }],
    });
    expect(line(done)).toEqual([[9, "deploy finished", "Merged as 72cb7bd", false]]);
    expect(cards(done)[0]).toMatchObject({
      glyph: "merged",
      body: { links: [{ label: "View deploy run", url: "https://gh.test/run" }] },
    });
    expect(
      line(
        event("after_merge", 9, {
          target: "deploy",
          sha: "4be19c0aa",
          failed: [{ name: "deploy", url: null }],
        }),
      ),
    ).toEqual([[9, "deploy failed", "Merged as 4be19c0", true]]);
    expect(
      line(event("after_merge", 9, { target: "deploy", sha: "9a0e2d1ff", missing: ["deploy"] })),
    ).toEqual([[9, "deploy didn't start", "No deploy run on 9a0e2d1 after 30 minutes", false]]);
    expect(
      line(event("after_merge", 9, { sha: "9a0e2d1ff", missing: ["deploy", "smoke"] })),
    ).toEqual([
      [
        9,
        "deploy and smoke didn't start",
        "No deploy and smoke runs on 9a0e2d1 after 30 minutes",
        false,
      ],
    ]);
    expect(line(event("after_merge", 9, { sha: "72cb7bd3aa" }))).toEqual([
      [9, "post-merge checks finished", "Merged as 72cb7bd", false],
    ]);
    expect(
      line(
        event("after_merge", 9, {
          target: "deploy and 2 more",
          sha: "9a0e2d1ff",
          finished: [{ name: "deploy", url: null }],
          failed: [{ name: "docs", url: null }],
          missing: ["pages"],
        }),
      ),
    ).toEqual([[9, "docs failed", "pages didn't start, deploy finished, merged as 9a0e2d1", true]]);
    expect(
      line(
        event("workflow_finished", 9, {
          workflow: "deploy",
          conclusion: "failure",
          sha: "abcdef12",
        }),
      ),
    ).toEqual([[9, "deploy failed", "Merged as abcdef1", true]]);
  });

  it("expands only when there's more to read", () => {
    const review = cards(
      event("review_or_comment", 4, {
        type: "review",
        state: "CHANGES_REQUESTED",
        author: "alice",
        excerpt: "Keep the old heading",
        path: "README.md",
        line: 3,
        url: "https://gh.test/review",
      }),
    )[0];
    expect(must(review).body).toEqual({
      author: "alice",
      where: "README.md:3",
      text: "Keep the old heading",
      summary: null,
      links: [{ label: "View review", url: "https://gh.test/review" }],
    });
    const mixed = cards(
      event("review_or_comment", 4, {
        type: "comment",
        author: "alice",
        excerpt: "Nice",
        url: "https://gh.test/comment",
      }),
      event("review_or_comment", 4, {
        type: "review",
        state: "CHANGES_REQUESTED",
        author: "bob",
        excerpt: "Rename it",
        url: "https://gh.test/bob",
      }),
    )[0];
    expect(mixed).toMatchObject({
      verb: "has changes requested",
      body: { author: "bob", text: "Rename it" },
    });
    expect(must(cards(event("conflicts", 4))[0]).body).toBeNull();
  });

  it("keeps the summary and folded events the expanded body doesn't already show", () => {
    const [card] = cards(
      event("review_or_comment", 4, {
        type: "review",
        state: "CHANGES_REQUESTED",
        author: "bob",
        excerpt: "Rename it",
        url: "https://gh.test/bob",
      }),
      event("conflicts", 4),
    );
    expect(must(card).preview).toBe("bob: Rename it, conflicts");
    expect(must(card).body).toMatchObject({ text: "Rename it", summary: "conflicts" });
    const [links] = cards(
      event("check_failed", 10, { check: check("test"), pending: 2 }),
      event("conflicts", 10),
    );
    expect(must(links).body).toMatchObject({
      text: null,
      summary: "test failed, 2 running, conflicts",
    });
    const [decided] = cards(
      event("check_failed", 12, { check: check("test"), pending: 0 }),
      event("review_or_comment", 12, {
        type: "review",
        state: "APPROVED",
        author: "bob",
        excerpt: "Ship it",
        url: "https://gh.test/bob",
      }),
    );
    expect(must(decided).body).toMatchObject({
      author: "bob",
      text: "Ship it",
      summary: "test failed, approved by bob",
    });
  });

  it("names a PR from its status when an older wake has no title, else by number, and shows drafts", () => {
    const status = {
      url: "https://github.com/acme/app/pull/7",
      title: "From status",
      state: "open",
      isDraft: true,
    } as WatchedStatus;
    const result = prWakeCards({ events: [event("conflicts", 7, { title: "" })] }, () => status);
    expect(result[0]).toMatchObject({ title: "From status", glyph: "draft" });
    expect(must(prWakeCards({ events: [event("conflicts", 7, { title: "" })] })[0]).title).toBe("");

    const pseudo = createTranslator({ locale: "en-XA", catalog: pseudoCatalog });
    const [pseudoCard] = prWakeCards(
      { events: [event("check_failed", 10, { check: check("test"), pending: 2 })] },
      undefined,
      pseudo,
    );
    expect(must(pseudoCard).verb).not.toBe("failed a check");
    expect(must(pseudoCard).preview).not.toBe("test failed, 2 running");
  });
});
