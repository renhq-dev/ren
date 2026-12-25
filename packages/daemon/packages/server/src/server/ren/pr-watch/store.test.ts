import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultStateFile, emptyState, loadState, prune, saveState, WAKES_KEEP } from "./store.js";
import type { Watch } from "./types.js";

function watch(id: string, extra: Partial<Watch> = {}): Watch {
  return {
    id,
    agentId: "t1",
    prs: [],
    wakeOn: ["check_failed"],
    workflow: null,
    ignore: [],
    startedAt: "2026-12-01T00:00:00.000Z",
    status: "active",
    endReason: null,
    endedAt: null,
    endDetail: null,
    seq: 0,
    cursors: {},
    statuses: {},
    pending: null,
    wakes: [],
    ...extra,
  };
}

describe("pr watch store", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ren-pr-watch-store-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("round-trips the state file and starts empty when it's missing or unreadable", async () => {
    const file = join(dir, "nested", "pr-watch.json");
    expect(await loadState(file)).toEqual(emptyState());
    const state = { ...emptyState(), watches: [watch("pw_1")] };
    await saveState(file, state);
    expect(await loadState(file)).toEqual(state);
    await writeFile(file, "{nope");
    expect(await loadState(file)).toEqual(emptyState());
    await writeFile(file, "[]");
    expect(await loadState(file)).toEqual(emptyState());
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        watches: [
          null,
          { id: "incomplete" },
          watch("pw_bad_wake", { wakes: [null as unknown as Watch["wakes"][number]] }),
          watch("pw_bad_wake_event", {
            wakes: [
              {
                seq: 1,
                messageId: "pr-watch:pw_bad_wake_event:1",
                at: "",
                events: [null as unknown as Watch["wakes"][number]["events"][number]],
                ending: null,
                sent: false,
              },
            ],
          }),
          watch("pw_bad_pending_event", {
            pending: {
              events: [null as unknown as Watch["wakes"][number]["events"][number]],
              firstAt: 1,
              ending: null,
            },
          }),
          watch("pw_bad_pending", { pending: "bad" as unknown as Watch["pending"] }),
          watch("pw_valid"),
        ],
      }),
    );
    expect((await loadState(file)).watches.map((entry) => entry.id)).toEqual(["pw_valid"]);
  });

  it("keeps active watches, drops old ended ones, and caps wake history", () => {
    const now = Date.parse("2027-02-01T00:00:00.000Z");
    const wakes = Array.from({ length: WAKES_KEEP + 5 }, (_, index) => ({
      seq: index + 1,
      messageId: `pr-watch:pw_1:${index + 1}`,
      at: "",
      events: [],
      ending: null,
      sent: true,
    }));
    const active = watch("pw_1", { wakes });
    const pruned = prune(
      {
        ...emptyState(),
        watches: [
          active,
          watch("pw_old", { status: "ended", endedAt: "2026-12-01T00:00:00.000Z" }),
          watch("pw_new", { status: "ended", endedAt: "2027-01-31T00:00:00.000Z" }),
        ],
      },
      now,
    );
    expect(pruned.watches.map((entry) => entry.id)).toEqual(["pw_1", "pw_new"]);
    expect(pruned.watches[0]).toBe(active);
    expect(pruned.watches[0]?.wakes).toHaveLength(WAKES_KEEP);
    expect(pruned.watches[0]?.wakes[0]?.seq).toBe(6);
  });

  it("stores watches in ren's state directory", () => {
    vi.stubEnv("REN_STATE_DIR", "/s");
    try {
      expect(defaultStateFile()).toBe("/s/pr-watch.json");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
