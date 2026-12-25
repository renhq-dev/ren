import { afterEach, describe, expect, it, vi } from "vitest";
import { GRAMMAR_WAIT_MS } from "./filePreview";
import { isLanguageLoaded, raceGrammar, settleWithin } from "../timeline/highlight";

describe("grammar race", () => {
  afterEach(() => vi.useRealTimers());

  it("settles with a fast grammar before the cap", async () => {
    vi.useFakeTimers();
    let settled = false;
    void settleWithin(Promise.resolve(), GRAMMAR_WAIT_MS).then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up on a hung or failed grammar after 150ms", async () => {
    vi.useFakeTimers();
    expect(GRAMMAR_WAIT_MS).toBe(150);
    let settled = false;
    void settleWithin(new Promise(() => {}), GRAMMAR_WAIT_MS).then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(149);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    await expect(
      settleWithin(Promise.reject(new Error("offline")), GRAMMAR_WAIT_MS),
    ).resolves.toBeUndefined();
  });

  it("loads the grammar so the first paint is already highlighted", async () => {
    await expect(raceGrammar(null, GRAMMAR_WAIT_MS)).resolves.toBeUndefined();
    await raceGrammar("json", 5_000);
    expect(isLanguageLoaded("json")).toBe(true);
  });
});
