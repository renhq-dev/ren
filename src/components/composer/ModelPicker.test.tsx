import type { ProjectDefault } from "@ren/protocol/ren/sidebar";
import { createSignal, flush, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { ACTION_PENDING_DELAY_MS } from "../../lib/pending";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import * as profilesLib from "../../lib/harnesses/profiles";
import { ModelPicker } from "./ModelPicker";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";
import { makeModel } from "../../test/builders";

let dispose: (() => void) | null = null;
beforeEach(() => {
  stubMatchMedia();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

const CLAUDE: HarnessCatalogEntry = {
  harnessId: "claude",
  label: "Claude",
  models: [makeModel("opus", "Opus"), makeModel("sonnet", "Sonnet"), makeModel("haiku", "Haiku")],
  permissions: [],
};
const CLAUDE_WORK: HarnessCatalogEntry = {
  harnessId: "claude-work",
  label: "Work",
  parentHarnessId: "claude",
  models: [makeModel("sonnet", "Sonnet")],
  permissions: [],
};

const mount = (props: Partial<Parameters<typeof ModelPicker>[0]> = {}) => {
  dispose = render(
    () => (
      <ModelPicker
        harness="claude"
        currentHarness="claude"
        harnesses={[CLAUDE]}
        profiles={[]}
        matchedProfileId={null}
        pending={false}
        entry={CLAUDE}
        activeModel={must(CLAUDE.models[0], "claude opus model")}
        value="opus"
        onSelectModel={() => {}}
        onSelectProfile={() => {}}
        disabled={false}
        open
        onOpenChange={() => {}}
        {...props}
      />
    ),
    document.body,
  );
};

describe("ModelPicker contract", () => {
  it("exposes only the active view's options when browsing profiles and harnesses", () => {
    const onSelectModel = vi.fn();
    const codex = { ...CLAUDE, harnessId: "codex", models: [makeModel("gpt", "GPT")] };
    mount({
      harnesses: [CLAUDE, codex],
      profiles: [{ id: "p1", name: "Deep", harnessId: "claude", model: "opus" }],
      onSelectModel,
    });
    const options = () => document.querySelectorAll<HTMLElement>('[role="option"]');
    const tabs = () => document.querySelectorAll<HTMLElement>('[role="tab"]');
    expect(options()).toHaveLength(1);
    must(tabs()[1], "models tab").click();
    flush();
    expect(options()).toHaveLength(3);
    must(tabs()[3], "codex tab").click();
    flush();
    expect(options()).toHaveLength(1);
    must(options()[0], "codex model").click();
    expect(onSelectModel).toHaveBeenCalledExactlyOnceWith("codex", "gpt");
  });

  it("promotes and clears a matched profile only in the profiles tab", () => {
    const matchedProfileId = "p1";
    const [value, setValue] = createSignal<ProjectDefault | null>(null);
    const onOpenChange = vi.fn();
    mount({
      currentHarness: null,
      profiles: [{ id: "p1", name: "Deep", harnessId: "claude", model: "opus" }],
      matchedProfileId,
      projectDefault: {
        label: "ren",
        get value() {
          return value();
        },
        set: setValue,
      },
      onOpenChange,
    });
    const action = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.startsWith("Use "),
    )!;
    action.focus();
    action.click();
    flush();
    expect(untrack(value)).toEqual({ kind: "profile", profileId: "p1" });
    expect(document.activeElement).toBe(action);
    expect(action.textContent).toContain("Reset to last used");
    expect(
      document.querySelector('[role="option"]')?.textContent?.includes("Default for ren"),
    ).toBe(true);
    action.click();
    flush();
    expect(untrack(value)).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    const tabs = document.querySelectorAll<HTMLElement>('[role="tab"]');
    must(tabs[1], "models tab").click();
    flush();
    expect(action.isConnected).toBe(false);
  });

  it.each([null, "removed"])(
    "offers no project action without a live match (%s)",
    (matchedProfileId) => {
      mount({
        currentHarness: null,
        profiles: [{ id: "p1", name: "Deep", harnessId: "claude", model: "opus" }],
        matchedProfileId,
        projectDefault: { label: "ren", value: { kind: "profile", profileId: "p1" }, set: vi.fn() },
      });
      expect(
        [...document.querySelectorAll("button")].some((b) => b.textContent?.startsWith("Use ")),
      ).toBe(false);
      expect(document.querySelector('[role="option"]')?.textContent).toContain("Default for ren");
    },
  );

  it("supports wrapping Arrow/Home/End/typeahead keyboard navigation", () => {
    mount();
    const opts = [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
    const press = (key: string) =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    must(opts[0], "first option").focus();
    press("ArrowDown");
    expect(document.activeElement).toBe(opts[1]);
    press("End");
    expect(document.activeElement).toBe(opts[2]);
    press("ArrowDown");
    expect(document.activeElement).toBe(opts[0]);
    press("ArrowUp");
    expect(document.activeElement).toBe(opts[2]);
    press("Home");
    expect(document.activeElement).toBe(opts[0]);
    press("s");
    expect(document.activeElement).toBe(opts[1]);
  });

  it("browses multi-account tabs without switching until a model row is picked", () => {
    const onSelectModel = vi.fn();
    mount({
      harnesses: [CLAUDE, CLAUDE_WORK],
      alternateAccounts: [
        {
          id: "claude-work",
          parentHarnessId: "claude",
          label: "Work",
          configDir: null,
          enabled: true,
        },
      ],
      onSelectModel,
    });
    const tabs = [...document.querySelectorAll<HTMLElement>('[role="radiogroup"] [role="radio"]')];
    expect(tabs.map((t) => t.textContent?.trim())).toEqual(["Default", "Work"]);
    expect(tabs.some((t) => t.textContent?.includes("%"))).toBe(false);
    must(tabs[1], "Work tab").click();
    flush();
    expect(onSelectModel).not.toHaveBeenCalled();
    const opts = [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
    const firstOpt = must(opts[0], "first work option");
    expect(firstOpt.getAttribute("aria-selected")).not.toBe("true");
    firstOpt.click();
    expect(onSelectModel).toHaveBeenCalledWith("claude-work", "sonnet");
  });

  it("updates the model tooltip after resize delivery and cancels pending work on disposal", () => {
    const frames = stubFrames();
    const observers = new Map<HTMLElement, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        readonly notify: () => void;
        constructor(callback: (entries: ResizeObserverEntry[]) => void) {
          this.notify = () => callback([]);
        }
        observe(el: HTMLElement) {
          observers.set(el, this.notify);
        }
        disconnect() {}
      },
    );
    mount({ open: false });
    const trigger = document.querySelector<HTMLElement>('[data-picker-trigger="model"]')!;
    const [label, notify] = must(
      [...observers].find(([el]) => trigger.contains(el)),
      "model label",
    );
    label.style.display = "none";
    notify();
    notify();
    flush();
    expect(trigger.dataset.tooltip).toBe("Claude");
    expect(frames.pending()).toBe(1);
    frames.flush();
    expect(trigger.dataset.tooltip).toBe("Opus");
    notify();
    dispose?.();
    dispose = null;
    expect(frames.pending()).toBe(0);
  });

  it("keeps visible account details out of the trigger tooltip and prioritizes pending status", () => {
    const [state, setState] = createSignal({ harness: "claude", pending: false, applying: false });
    mount({
      open: false,
      get harness() {
        return state().harness;
      },
      get pending() {
        return state().pending;
      },
      get applying() {
        return state().applying;
      },
    });
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    const lines = () => [
      trigger.getAttribute("data-tooltip"),
      trigger.getAttribute("data-tooltip-detail"),
    ];
    expect(lines()).toEqual(["Claude", null]);
    setState({ harness: "claude", pending: true, applying: false });
    flush();
    expect(lines()).toEqual(["New settings on next message", null]);
    setState({ harness: "codex", pending: true, applying: false });
    flush();
    expect(lines()).toEqual(["Switching to Codex on next message", null]);
    setState({ harness: "codex", pending: true, applying: true });
    flush();
    expect(lines()).toEqual([null, null]);

    setState({ harness: "codex", pending: false, applying: false });
    flush();
    expect(lines()).toEqual([null, null]);

    dispose?.();
    mount({
      open: false,
      harness: "claude-work",
      harnesses: [CLAUDE, CLAUDE_WORK],
      alternateAccounts: [
        {
          id: "claude-work",
          parentHarnessId: "claude",
          label: "Work",
          configDir: null,
          enabled: true,
        },
      ],
      activeModel: null,
      value: null,
    });
    const noModelTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="dialog"]',
    )!;
    const noModelLines = () => [
      noModelTrigger.getAttribute("data-tooltip"),
      noModelTrigger.getAttribute("data-tooltip-detail"),
    ];
    expect(noModelLines()).toEqual([null, null]);
  });

  it("keeps long notes in the profile preview and out of tooltip content", () => {
    const notes = "User notes.\n".repeat(100);
    mount({ profiles: [{ id: "p1", name: "Deep", harnessId: "claude", model: "opus", notes }] });
    const row = document.querySelector('[role="option"]')!;
    expect(row.textContent).toContain(notes);
    for (const el of row.querySelectorAll<HTMLElement>("[data-tooltip]")) {
      expect(el.dataset.tooltip).not.toContain("User notes");
      expect(el.dataset.tooltipDetail ?? "").not.toContain("User notes");
    }
  });

  it("delays aria-busy spinner, and omits Default when base harness is disabled", () => {
    vi.useFakeTimers();
    try {
      const [applying, setApplying] = createSignal(true);
      mount({
        open: false,
        activeModel: must(CLAUDE.models[1], "claude sonnet model"),
        value: "sonnet",
        get applying() {
          return applying();
        },
      });
      const trigger = document.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
      expect(trigger.getAttribute("aria-busy")).toBeNull();
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS);
      flush();
      expect(trigger.getAttribute("aria-busy")).toBe("true");
      setApplying(false);
      flush();
      expect(trigger.getAttribute("aria-busy")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    dispose?.();
    mount({
      open: false,
      harnesses: [CLAUDE_WORK],
      activeModel: must(CLAUDE.models[1], "claude sonnet model"),
      value: "sonnet",
      alternateAccounts: [
        {
          id: "claude-work",
          parentHarnessId: "claude",
          label: "Work",
          configDir: null,
          enabled: true,
        },
      ],
    });
    expect(document.querySelector("[data-account-tag]")).toBeNull();
  });

  it("pins profile chrome and profile order while open across live profile updates", () => {
    const onSelectProfile = vi.fn();
    const [profiles, setProfiles] = createSignal([
      { id: "p1", name: "Fast", harnessId: "claude", model: "sonnet", effort: null, mode: null },
      { id: "p2", name: "Deep", harnessId: "claude", model: "opus", effort: null, mode: null },
    ]);
    mount({
      onSelectProfile,
      get profiles() {
        return profiles();
      },
    });

    const profileOptions = () => [
      ...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]'),
    ];
    const profileNames = () =>
      profileOptions().map((el) => el.querySelector("[class*='profileName']")?.textContent?.trim());

    expect(profileNames()).toEqual(["Fast", "Deep"]);
    expect(
      document.querySelector('[role="tablist"][aria-label="Model picker view"]'),
    ).not.toBeNull();

    setProfiles([
      { id: "p3", name: "New", harnessId: "claude", model: "haiku", effort: null, mode: null },
      {
        id: "p2",
        name: "Deep Renamed",
        harnessId: "claude",
        model: "opus",
        effort: null,
        mode: null,
      },
      {
        id: "p1",
        name: "Fast Renamed",
        harnessId: "claude",
        model: "sonnet",
        effort: null,
        mode: null,
      },
    ]);
    flush();
    expect(profileNames()).toEqual(["Fast Renamed", "Deep Renamed"]);

    setProfiles([]);
    flush();
    expect(
      document.querySelector('[role="tablist"][aria-label="Model picker view"]'),
    ).not.toBeNull();
    expect(profileNames()).toEqual(["Fast Renamed", "Deep Renamed"]);
    expect(profileOptions().every((el) => el.disabled)).toBe(true);
    must(profileOptions()[0], "removed profile").click();
    expect(onSelectProfile).not.toHaveBeenCalled();
  });

  it("does not recompute profile row details when only projectDefault profileId changes", () => {
    const profileList = Array.from({ length: 20 }, (_, i) => ({
      id: `p-${i}`,
      name: `Profile ${i}`,
      harnessId: "claude",
      model: "sonnet",
      effort: null,
      mode: null,
    }));
    const [defaultId, setDefaultId] = createSignal<string | null>("p-0");
    const setDefault = vi.fn();
    const detailSpy = vi.spyOn(profilesLib, "formatProfileDetail");

    mount({
      profiles: profileList,
      matchedProfileId: "p-0",
      get projectDefault() {
        const id = defaultId();
        return {
          label: "ren",
          value: id ? { kind: "profile" as const, profileId: id } : null,
          set: setDefault,
        };
      },
    });
    flush();

    const rows = () => [
      ...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]'),
    ];
    expect(rows()).toHaveLength(20);
    expect(must(rows()[0]).textContent).toContain("Default for ren");
    expect(must(rows()[12]).textContent).not.toContain("Default for ren");

    detailSpy.mockClear();
    setDefaultId("p-12");
    flush();

    expect(detailSpy).not.toHaveBeenCalled();
    expect(must(rows()[0]).textContent).not.toContain("Default for ren");
    expect(must(rows()[12]).textContent).toContain("Default for ren");
  });
});
