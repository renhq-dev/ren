import { flush, createRoot, createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import { createSettledToggles } from "./harnessesSettingsController";

function setup() {
  return createRoot((dispose) => {
    const [pending, setPending] = createSignal<ReadonlyMap<string, boolean>>(new Map());
    const settled: string[][] = [];
    const watch = createSettledToggles(pending, (providers) => settled.push([...providers]));
    return { pending, setPending, settled, watch, dispose };
  });
}

describe("createSettledToggles", () => {
  it("waits for the host to confirm a toggle, not for the request to return", () => {
    const { setPending, settled, watch, dispose } = setup();
    setPending(new Map([["codex", false]]));
    watch("codex");
    flush();
    expect(settled).toEqual([]);
    setPending(new Map());
    flush();
    expect(settled).toEqual([["codex"]]);
    setPending(new Map([["claude", true]]));
    flush();
    setPending(new Map());
    flush();
    expect(settled).toEqual([["codex"]]);
    dispose();
  });

  it("follows every harness toggled before the host confirms, and settles each once", () => {
    const { setPending, settled, watch, dispose } = setup();
    setPending(
      new Map([
        ["codex", false],
        ["claude", false],
      ]),
    );
    watch("codex");
    watch("claude");
    watch("codex");
    flush();
    setPending(new Map([["codex", false]]));
    flush();
    expect(settled).toEqual([["claude"]]);
    setPending(new Map());
    flush();
    expect(settled).toEqual([["claude"], ["codex"]]);
    dispose();
  });
});
