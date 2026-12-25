import { describe, expect, it } from "vitest";
import type { RenAgent } from "@ren/client";
import { catalog as pseudoCatalog } from "../i18n/generated/catalogs/en-XA.ts";
import { createTranslator } from "../i18n/messages.ts";
import {
  activeStatusLabel,
  formatDocumentTitle,
  formatThreadStatusLabel,
  getThreadStatusKind,
  normalizeThreadTitle,
  sortThreads,
  upsertThread,
} from "./threads";

function fakeAgent(overrides: Partial<RenAgent> & { id: string }): RenAgent {
  return {
    status: "idle",
    title: null,
    createdAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:00:00.000Z",
    pendingPermissions: [],
    ...overrides,
  } as RenAgent;
}

describe("threads helpers", () => {
  it("shows a status label on every row except idle ones", () => {
    expect(activeStatusLabel("needs_input")).toBe("needs input");
    expect(activeStatusLabel("failed")).toBe("failed");
    expect(activeStatusLabel("finished")).toBe("finished");
    expect(activeStatusLabel("idle")).toBeNull();
  });

  it("classifies the 6 user-facing thread states and collapses idle/closed", () => {
    expect(getThreadStatusKind(fakeAgent({ id: "1", status: "running" }))).toBe("working");
    expect(
      getThreadStatusKind(
        fakeAgent({
          id: "2",
          status: "running",
          pendingPermissions: [{ requestId: "p1" } as never],
        }),
      ),
    ).toBe("needs_input");
    expect(getThreadStatusKind(fakeAgent({ id: "3", status: "error" }))).toBe("failed");
    expect(getThreadStatusKind(fakeAgent({ id: "4", status: "idle", waitingOn: 2 }))).toBe(
      "waiting",
    );
    expect(
      getThreadStatusKind(
        fakeAgent({
          id: "5",
          status: "idle",
          requiresAttention: true,
          attentionReason: "finished",
        }),
      ),
    ).toBe("finished");
    expect(getThreadStatusKind(fakeAgent({ id: "6", status: "closed" }), true)).toBe("finished");
    expect(getThreadStatusKind(fakeAgent({ id: "7", status: "closed" }))).toBe("idle");
    expect(
      getThreadStatusKind(
        fakeAgent({
          id: "8",
          status: "idle",
          waitingOn: 0,
          backgroundWork: { count: 1, runningCount: 0, heartbeatCount: 1 },
        }),
      ),
    ).toBe("idle");
  });

  it("sorts needs_input -> error -> unread -> working or waiting -> idle, then newest first", () => {
    const sorted = sortThreads([
      fakeAgent({ id: "idle-old", status: "idle", updatedAt: "2026-12-13T09:00:00.000Z" }),
      fakeAgent({ id: "closed-new", status: "closed", updatedAt: "2026-12-13T12:00:00.000Z" }),
      fakeAgent({
        id: "waiting",
        status: "idle",
        waitingOn: 1,
        updatedAt: "2026-12-13T11:00:00.000Z",
      }),
      fakeAgent({ id: "working", status: "running", updatedAt: "2026-12-13T10:00:00.000Z" }),
      fakeAgent({
        id: "unread",
        status: "idle",
        requiresAttention: true,
        attentionReason: "finished",
      }),
      fakeAgent({ id: "err", status: "error" }),
      fakeAgent({
        id: "perm",
        status: "running",
        pendingPermissions: [{ requestId: "p1" } as never],
      }),
    ]);
    expect(sorted.map((a) => a.id)).toEqual([
      "perm",
      "err",
      "unread",
      "waiting",
      "working",
      "closed-new",
      "idle-old",
    ]);
  });

  it("upserts an existing agent and re-sorts", () => {
    const initial = [
      fakeAgent({ id: "a", status: "idle" }),
      fakeAgent({ id: "b", status: "closed" }),
    ];
    const next = upsertThread(initial, fakeAgent({ id: "b", status: "running" }));
    expect(next.map((a) => a.id)).toEqual(["b", "a"]);
  });

  it("normalizes thread titles by trimming without truncating", () => {
    expect(normalizeThreadTitle("   ")).toBeNull();
    expect(normalizeThreadTitle("  Fix auth race  ")).toBe("Fix auth race");
    const longTitle = `${"a".repeat(150)}🚀`;
    expect(normalizeThreadTitle(`  ${longTitle}  `)).toBe(longTitle);
  });

  it("formats document titles for active threads, drafts, and empty selection", () => {
    expect(formatDocumentTitle(null, false)).toBe("ren");
    expect(formatDocumentTitle(null, true)).toBe("New thread – ren");
    expect(formatDocumentTitle({ id: "abcdef123456", title: "strategy" }, false)).toBe(
      "strategy – ren",
    );
    expect(formatDocumentTitle({ id: "abcdef123456", title: "strategy" }, true)).toBe(
      "New thread – ren",
    );
    expect(formatDocumentTitle({ id: "abcdef123456", title: "  " }, false)).toBe("abcdef12 – ren");
    const pseudo = createTranslator({ locale: "en-XA", catalog: pseudoCatalog });
    expect(formatThreadStatusLabel("needs_input", pseudo)).toBe(
      pseudo.t("threads.status.needsInput"),
    );
    expect(formatDocumentTitle(null, true, pseudo)).toBe(
      pseudo.t("threads.documentTitle.newThread"),
    );
    expect(formatDocumentTitle({ id: "abcdef123456", title: "strategy" }, false, pseudo)).toBe(
      pseudo.t("threads.documentTitle.thread", { title: "strategy" }),
    );
  });
});
