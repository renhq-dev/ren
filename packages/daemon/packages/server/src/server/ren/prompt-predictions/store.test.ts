import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PromptPredictionsEvent } from "@ren/protocol/ren/prompt-predictions";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPredictionStore } from "./store.js";

describe("createPredictionStore", () => {
  let dir = "";

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ren-predictions-store-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writes privately with 0o600 permissions, serializes concurrent writes, and broadcasts snapshots and updates", async () => {
    const file = join(dir, "nested", "prompt-predictions.json");
    const store = createPredictionStore(file);
    const events: PromptPredictionsEvent[] = [];
    const unsubscribe = await store.subscribe((event) => events.push(event));

    await Promise.all([
      store.write("t1", {
        turnKey: "e:1",
        predictions: ["ship it"],
        updatedAt: "2026-12-20T00:00:01.000Z",
      }),
      store.write("t2", {
        turnKey: "e:2",
        predictions: ["a"],
        updatedAt: "2026-12-20T00:00:02.000Z",
      }),
    ]);

    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(join(dir, "nested"))).toEqual(["prompt-predictions.json"]);
    expect(events).toEqual([
      { type: "snapshot", entries: {} },
      {
        type: "update",
        changes: {
          t1: { turnKey: "e:1", predictions: ["ship it"], updatedAt: "2026-12-20T00:00:01.000Z" },
        },
      },
      {
        type: "update",
        changes: {
          t2: { turnKey: "e:2", predictions: ["a"], updatedAt: "2026-12-20T00:00:02.000Z" },
        },
      },
    ]);
    unsubscribe();
  });
});
