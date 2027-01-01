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

const entry = (
  harnessId: string,
  label: string,
  parentHarnessId?: string,
): HarnessCatalogEntry => ({
  harnessId,
  label,
  ...(parentHarnessId ? { parentHarnessId, accountLabel: label } : {}),
  models: [],
  permissions: [],
});
const HARNESSES = [
  entry("claude", "Claude"),
  entry("claude-work", "Work", "claude"),
  entry("codex", "Codex"),
];

function mount(
  harnesses: readonly HarnessCatalogEntry[],
  initial: string,
  error?: string,
  editor: "schedule" | "profile" = "schedule",
  onChange = vi.fn(),
) {
  const [harnessId, setHarnessId] = createSignal(initial);
  dispose = render(
    () => (
      <HarnessFields
        editor={editor}
        catalog={harnesses}
        draft={{ harnessId: harnessId(), model: "", reasoningId: "", permissionId: "" }}
        onChange={onChange}
        onModel={vi.fn()}
        error={error}
        onSelect={(id) => setHarnessId(id)}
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

  it.each(["profile", "schedule"] as const)(
    "keeps %s permissions keyboard-selectable with only default reasoning",
    (editor) => {
      const onChange = vi.fn();
      mount(
        [{ ...entry("claude", "Claude"), permissions: [{ id: "ask", label: "Ask" }] }],
        "claude",
        undefined,
        editor,
        onChange,
      );
      expect(Boolean(document.getElementById(editor + "-reasoning"))).toBe(editor === "profile");
      const trigger = must(document.getElementById(editor + "-permissions") ?? undefined);
      for (const key of ["ArrowDown", "End", "Enter"]) {
        trigger.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
        flushSync();
      }
      expect(onChange).toHaveBeenCalledWith({ permissionId: "ask" });
    },
  );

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
