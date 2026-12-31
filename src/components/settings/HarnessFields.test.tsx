import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import { HarnessFields } from "./HarnessFields";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const entry = (provider: string, label: string, parentProvider?: string): HarnessCatalogEntry => ({
  provider,
  label,
  ...(parentProvider ? { parentProvider, accountLabel: label } : {}),
  models: [],
  modes: [],
});
const HARNESSES = [
  entry("claude", "Claude"),
  entry("claude-work", "Work", "claude"),
  entry("codex", "Codex"),
];

function mount(harnesses: readonly HarnessCatalogEntry[], initial: string, error?: string) {
  const [harnessId, setHarnessId] = createSignal(initial);
  dispose = render(
    () => (
      <HarnessFields
        idPrefix="schedule"
        harnesses={harnesses}
        harnessId={harnessId()}
        error={error}
        onSelect={setHarnessId}
      />
    ),
    document.body,
  );
  return harnessId;
}

const group = (labelId: string) =>
  document.querySelector<HTMLElement>(`[aria-labelledby="${labelId}"]`);
const radios = (labelId: string) => [
  ...(group(labelId)?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []),
];
const checked = (labelId: string) =>
  radios(labelId).find((radio) => radio.getAttribute("aria-checked") === "true")?.textContent;

describe("HarnessFields", () => {
  it("shows accounts only for a harness that has several, and moves between harnesses with arrows", () => {
    const harnessId = mount(HARNESSES, "claude-work");
    expect(checked("schedule-account")).toBe("Work");
    const claude = must(radios("schedule-harness-label")[0], "claude radio");
    claude.focus();
    claude.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(harnessId()).toBe("codex");
    expect(document.activeElement).toBe(radios("schedule-harness-label")[1]);
    expect(group("schedule-account")).toBeNull();
    must(radios("schedule-harness-label")[0], "claude harness radio").click();
    flushSync();
    expect(harnessId()).toBe("claude");
    must(radios("schedule-account")[1], "work account radio").click();
    flushSync();
    expect(harnessId()).toBe("claude-work");
  });

  it("checks no harness and describes the problem until one is chosen", () => {
    mount(HARNESSES, "", "Choose a harness");
    expect(checked("schedule-harness-label")).toBeUndefined();
    const harnessGroup = group("schedule-harness-label")!;
    expect(harnessGroup.getAttribute("aria-invalid")).toBe("true");
    const describedBy = harnessGroup.getAttribute("aria-describedby")!;
    expect(document.getElementById(describedBy)?.textContent).toBe("Choose a harness");

    dispose?.();
    dispose = null;
    document.body.replaceChildren();
    mount(HARNESSES, "claude");
    expect(group("schedule-harness-label")!.getAttribute("aria-invalid")).toBeNull();
  });

  it("falls back to a labelled select while the catalog is empty", () => {
    mount([], "", "Choose a harness");
    const select = document.querySelector<HTMLButtonElement>("#schedule-harness")!;
    expect(select.labels[0]?.textContent?.trim()).toBe("Harness");
    expect(select.getAttribute("aria-invalid")).toBe("true");
  });
});
