import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { flush as flushSync, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PANE_LOADING_DELAY_MS } from "../../lib/pending";
import {
  applyInstructionsChange,
  emptyInstructions,
  type InstructionsChange,
  type InstructionsFile,
} from "@ren/protocol/ren/instructions";
import type { InstructionsApi } from "../../lib/settings/instructionsApi";
import {
  createInstructionsStore,
  type InstructionsTargetRequest,
} from "../../lib/settings/instructionsStore";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { getHostConfigStore } from "../../lib/daemon/hostConfigStore";
import InstructionsSettings from "./InstructionsSettings";
import { mountSettings, type MountedSettings } from "./settingsTrail.fixtures";

const catalog: HarnessCatalogEntry[] = [
  {
    harnessId: "claude",
    label: "Claude Code",
    models: [
      { id: "claude-opus-5-5", label: "Opus 5.5", reasoningOptions: [] },
      { id: "claude-fable-5-2", label: "Fable 5.2", reasoningOptions: [] },
    ],
    permissions: [],
  },
  {
    harnessId: "antigravity",
    label: "Antigravity",
    models: [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5", reasoningOptions: [] },
      { id: "orchestrator", label: "Orchestrator", reasoningOptions: [] },
    ],
    permissions: [],
  },
];
const stamp = "2026-12-19T10:00:00.000Z";
const seeded = (): InstructionsFile => ({
  harnesses: {
    claude: { text: "Prefer small commits.\nSecond line.", updatedAt: stamp },
    gemini: { text: "Old harness", updatedAt: stamp },
  },
  families: { opus: { text: "Think in steps.", updatedAt: stamp } },
  models: {},
});

let view: MountedSettings | null = null;
afterEach(() => {
  view?.close();
  view = null;
});

function mount(
  opts: {
    file?: InstructionsFile | Error;
    appendSystemPrompt?: string;
    entryPage?: InstructionsTargetRequest | null;
    store?: ReturnType<typeof createInstructionsStore>;
    harnessCatalog?: HarnessCatalogEntry[];
  } = {},
) {
  let stored = opts.file instanceof Error ? emptyInstructions() : (opts.file ?? seeded());
  const save = vi.fn(
    async (change: InstructionsChange) => (stored = applyInstructionsChange(stored, change, stamp)),
  );
  const api: InstructionsApi = {
    load: async () => {
      if (opts.file instanceof Error) throw opts.file;
      return stored;
    },
    save,
    applied: async () => null,
  };
  let current = opts.appendSystemPrompt ?? "";
  const patch = vi.fn(async (next: { appendSystemPrompt: string }) => ({
    config: { appendSystemPrompt: (current = next.appendSystemPrompt) },
  }));
  const client = {
    config: { get: async () => ({ config: { appendSystemPrompt: current } }), patch },
  } as unknown as RenDaemonClient;
  const store = opts.store ?? createInstructionsStore({ api });
  const [entryPage, setEntryPage] = createSignal(opts.entryPage ?? null);
  const shown = vi.fn(() => setEntryPage(null));
  const openHarnesses = vi.fn();
  view = mountSettings((g) => (
    <PluginFeaturesContext value={{ ...defaultPluginFeatures, instructions: store }}>
      <InstructionsSettings
        client={client}
        connected
        harnessCatalog={opts.harnessCatalog ?? catalog}
        entryPage={entryPage()}
        onEntryPageShown={shown}
        onOpenHarnesses={openHarnesses}
        onOpenSkills={() => {}}
        onRegisterCloseGuard={g}
        onRequestDialogClose={() => {}}
      />
    </PluginFeaturesContext>
  ));
  return { view, save, patch, shown, openHarnesses };
}
const row = (el: HTMLElement, id: string) =>
  el.querySelector<HTMLButtonElement>(`[data-instructions-row="${id}"]`);
const btn = (el: HTMLElement, name: string) =>
  [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === name);
const type = (el: HTMLElement, value: string) => {
  const f = el.querySelector<HTMLTextAreaElement>("textarea")!;
  f.value = value;
  f.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("InstructionsSettings", () => {
  it("collapses two inactive harnesses and restores focus after editing", async () => {
    const { view } = mount({ harnessCatalog: [] });
    await vi.waitFor(() =>
      expect(btn(view.container, "Inactive (2)")?.getAttribute("aria-expanded")).toBe("false"),
    );
    expect(row(view.container, "harness:gemini")).toBeNull();
    btn(view.container, "Inactive (2)")!.click();
    flushSync();
    row(view.container, "harness:gemini")!.click();
    flushSync();
    btn(view.container, "Cancel")!.click();
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(row(view.container, "harness:gemini")),
    );
  });

  it("lists every-thread, active/inactive harnesses, and models; saves harness edits and guards discard", async () => {
    const { view, save, patch } = mount({ appendSystemPrompt: "Answer in English." });
    await vi.waitFor(() => expect(row(view.container, "harness:claude")).not.toBeNull());
    expect(row(view.container, "thread:all")?.textContent).toContain("Answer in English.");
    expect(
      [...view.container.querySelectorAll("h3")].some((h) => h.textContent === "Inactive"),
    ).toBe(true);
    expect(btn(view.container, "Inactive (1)")).toBeUndefined();
    expect(row(view.container, "harness:gemini")?.textContent).toBe("Gemini CLIOld harness");

    view.click('[data-instructions-row="harness:claude"]');
    type(view.container, "Changed");
    flushSync();
    btn(view.container, "Cancel")?.click();
    flushSync();
    expect(view.container.textContent).toContain("Discard unsaved changes?");
    btn(view.container, "Discard")?.click();
    flushSync();
    expect(save).not.toHaveBeenCalled();

    expect(row(view.container, "harness:antigravity")).toBeNull();
    view.click('[data-instructions-row="add:entry"]');
    expect(row(view.container, "harness:claude")).toBeNull();
    view.click('[data-instructions-row="harness:antigravity"]');
    expect(btn(view.container, "Remove")).toBeUndefined();
    btn(view.container, "Cancel")?.click();
    await vi.waitFor(() => expect(document.activeElement).toBe(row(view.container, "add:entry")));
    view.click('[data-instructions-row="add:entry"]');
    view.click('[data-instructions-row="harness:antigravity"]');
    type(view.container, "Use orchestrator.");
    flushSync();
    btn(view.container, "Save")?.click();
    await vi.waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        scope: "harness",
        key: "antigravity",
        text: "Use orchestrator.",
      }),
    );
    await vi.waitFor(() =>
      expect(row(view.container, "harness:antigravity")?.textContent).toContain(
        "Use orchestrator.",
      ),
    );

    view.click('[data-instructions-row="harness:antigravity"]');
    btn(view.container, "Remove")?.click();
    flushSync();
    btn(view.container, "Confirm remove")?.click();
    await vi.waitFor(() =>
      expect(save).toHaveBeenCalledWith({ scope: "harness", key: "antigravity", remove: true }),
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(row(view.container, "add:entry")));
    expect(row(view.container, "harness:antigravity")).toBeNull();

    view.click('[data-instructions-row="thread:all"]');
    type(view.container, "Reply in English.");
    flushSync();
    btn(view.container, "Save")?.click();
    await vi.waitFor(() =>
      expect(patch).toHaveBeenCalledWith({ appendSystemPrompt: "Reply in English." }),
    );
  });

  it("points to Harnesses when no harness is on", async () => {
    const { view, openHarnesses } = mount({ harnessCatalog: [] });
    await vi.waitFor(() =>
      expect(view.container.querySelector("[data-open-harnesses]")).not.toBeNull(),
    );
    expect(row(view.container, "harness:claude")).toBeNull();
    view.click("[data-open-harnesses]");
    expect(openHarnesses).toHaveBeenCalledTimes(1);
  });

  it("adds model rows, removes with confirm, opens entryPage, and keeps the instructions for every thread when the rest fail to load", async () => {
    const { view, save } = mount();
    await vi.waitFor(() => expect(row(view.container, "family:opus")).not.toBeNull());
    view.click('[data-instructions-row="family:opus"]');
    btn(view.container, "Remove")?.click();
    flushSync();
    expect(save).not.toHaveBeenCalled();
    btn(view.container, "Confirm remove")?.click();
    await vi.waitFor(() =>
      expect(save).toHaveBeenCalledWith({ scope: "family", key: "opus", remove: true }),
    );
    await vi.waitFor(() => expect(row(view.container, "add:entry")).not.toBeNull());

    view.click('[data-instructions-row="add:entry"]');
    view.click('[data-instructions-row="model:orchestrator"]');
    type(view.container, "Plan first.");
    flushSync();
    btn(view.container, "Save")?.click();
    await vi.waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        scope: "model",
        key: "orchestrator",
        text: "Plan first.",
      }),
    );
    view.close();

    const focused = mount({ entryPage: { scope: "harness", key: "gemini", edit: false } });
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(row(focused.view.container, "harness:gemini")),
    );
    focused.view.close();

    const offline = mount({
      file: new Error("Instructions failed"),
      appendSystemPrompt: "Be brief.",
    });
    await vi.waitFor(() =>
      expect(offline.view.container.textContent).toContain("Instructions failed"),
    );
    expect(row(offline.view.container, "thread:all")?.textContent).toContain("Be brief.");
  });

  it("renders cached Every thread synchronously on revisit, skips loader wrapper on fast cold load, and keeps dirty baseline across disconnect", async () => {
    const api: InstructionsApi = {
      load: async () => seeded(),
      save: async (c) => applyInstructionsChange(seeded(), c, stamp),
      applied: async () => null,
    };
    let resolvePrompt!: (value: { config: { appendSystemPrompt: string } }) => void;
    let calls = 0;
    const client = {
      config: {
        get: () => {
          calls++;
          if (calls === 1) {
            return new Promise<{ config: { appendSystemPrompt: string } }>((resolve) => {
              resolvePrompt = resolve;
            });
          }
          return Promise.resolve({ config: { appendSystemPrompt: "Be concise." } });
        },
        patch: async (next: { appendSystemPrompt: string }) => ({
          config: { appendSystemPrompt: next.appendSystemPrompt },
        }),
      },
    } as unknown as RenDaemonClient;
    const [activeClient, setActiveClient] = createSignal<RenDaemonClient | null>(client);
    const store = createInstructionsStore({
      api,
      hostConfig: () => {
        const current = activeClient();
        return current ? getHostConfigStore(current) : null;
      },
    });

    vi.useFakeTimers();
    try {
      const cold = (view = mountSettings((g) => (
        <PluginFeaturesContext value={{ ...defaultPluginFeatures, instructions: store }}>
          <InstructionsSettings
            client={client}
            connected
            harnessCatalog={catalog}
            onOpenHarnesses={() => {}}
            onOpenSkills={() => {}}
            onRegisterCloseGuard={g}
            onRequestDialogClose={() => {}}
          />
        </PluginFeaturesContext>
      )));
      expect(cold.container.querySelector('[aria-busy="true"]')).toBeNull();
      expect(row(cold.container, "thread:all")).toBeNull();
      expect(row(cold.container, "harness:claude")).toBeNull();
      vi.advanceTimersByTime(100);
      flushSync();
      expect(cold.container.querySelector('[aria-busy="true"]')).toBeNull();
      expect(row(cold.container, "harness:claude")).toBeNull();
      resolvePrompt({ config: { appendSystemPrompt: "Be concise." } });
      await vi.waitFor(() =>
        expect(row(cold.container, "thread:all")?.textContent).toContain("Be concise."),
      );
      expect(row(cold.container, "harness:claude")).not.toBeNull();
      expect(cold.container.querySelector('[aria-busy="true"]')).toBeNull();
      cold.close();
      view = null;

      let resolveRefresh!: (value: { config: { appendSystemPrompt: string } }) => void;
      const revisitClient = {
        config: {
          get: () =>
            new Promise<{ config: { appendSystemPrompt: string } }>((resolve) => {
              resolveRefresh = resolve;
            }),
          patch: async (next: { appendSystemPrompt: string }) => ({
            config: { appendSystemPrompt: next.appendSystemPrompt },
          }),
        },
      } as unknown as RenDaemonClient;
      const [connected, setConnected] = createSignal(true);
      const revisit = (view = mountSettings((g) => (
        <PluginFeaturesContext value={{ ...defaultPluginFeatures, instructions: store }}>
          <InstructionsSettings
            client={connected() ? client : null}
            connected={connected()}
            harnessCatalog={catalog}
            onOpenHarnesses={() => {}}
            onOpenSkills={() => {}}
            onRegisterCloseGuard={g}
            onRequestDialogClose={() => {}}
          />
        </PluginFeaturesContext>
      )));
      expect(row(revisit.container, "thread:all")?.textContent).toContain("Be concise.");
      expect(row(revisit.container, "harness:claude")).not.toBeNull();
      expect(revisit.container.querySelector('[aria-busy="true"]')).toBeNull();

      revisit.click('[data-instructions-row="thread:all"]');
      flushSync();
      type(revisit.container, "");
      flushSync();
      setConnected(false);
      setActiveClient(null);
      await vi.waitFor(() => expect(store.threadPrompt()).toBeNull());
      btn(revisit.container, "Cancel")?.click();
      flushSync();
      expect(revisit.container.textContent).toContain("Discard unsaved changes?");
      btn(revisit.container, "Discard")?.click();
      flushSync();
      revisit.close();
      view = null;

      setActiveClient(revisitClient);
      flushSync();
      const switched = (view = mountSettings((g) => (
        <PluginFeaturesContext value={{ ...defaultPluginFeatures, instructions: store }}>
          <InstructionsSettings
            client={revisitClient}
            connected
            harnessCatalog={catalog}
            onOpenHarnesses={() => {}}
            onOpenSkills={() => {}}
            onRegisterCloseGuard={g}
            onRequestDialogClose={() => {}}
          />
        </PluginFeaturesContext>
      )));
      expect(row(switched.container, "thread:all")).toBeNull();
      expect(row(switched.container, "harness:claude")).toBeNull();
      vi.advanceTimersByTime(PANE_LOADING_DELAY_MS - 1);
      flushSync();
      expect(switched.container.querySelector('[aria-label="Loading instructions"]')).toBeNull();
      vi.advanceTimersByTime(1);
      flushSync();
      expect(
        switched.container.querySelector('[aria-label="Loading instructions"]'),
      ).not.toBeNull();
      resolveRefresh({ config: { appendSystemPrompt: "Other host." } });
      await vi.waitFor(() =>
        expect(row(switched.container, "thread:all")?.textContent).toContain("Other host."),
      );
      expect(switched.container.querySelector('[aria-busy="true"]')).toBeNull();
      setActiveClient(null);
      flushSync();
      expect(store.threadPrompt()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes baseline on reconnect after editing and undoing back to baseline", async () => {
    const api: InstructionsApi = {
      load: async () => seeded(),
      save: async (c) => applyInstructionsChange(seeded(), c, stamp),
      applied: async () => null,
    };
    let serverPrompt = "Initial prompt.";
    const client = {
      config: {
        get: async () => ({ config: { appendSystemPrompt: serverPrompt } }),
        patch: async (next: { appendSystemPrompt: string }) => ({
          config: { appendSystemPrompt: (serverPrompt = next.appendSystemPrompt) },
        }),
      },
    } as unknown as RenDaemonClient;
    const [connected, setConnected] = createSignal(true);
    const store = createInstructionsStore({
      api,
      hostConfig: () => (connected() ? getHostConfigStore(client) : null),
    });
    const current = (view = mountSettings((g) => (
      <PluginFeaturesContext value={{ ...defaultPluginFeatures, instructions: store }}>
        <InstructionsSettings
          client={connected() ? client : null}
          connected={connected()}
          harnessCatalog={catalog}
          onOpenHarnesses={() => {}}
          onOpenSkills={() => {}}
          onRegisterCloseGuard={g}
          onRequestDialogClose={() => {}}
        />
      </PluginFeaturesContext>
    )));
    await vi.waitFor(() =>
      expect(row(current.container, "thread:all")?.textContent).toContain("Initial prompt."),
    );
    current.click('[data-instructions-row="thread:all"]');
    flushSync();
    type(current.container, "Edited prompt.");
    flushSync();
    type(current.container, "Initial prompt.");
    flushSync();
    expect(btn(current.container, "Save")?.disabled).toBe(true);

    setConnected(false);
    await vi.waitFor(() => expect(store.threadPrompt()).toBeNull());
    serverPrompt = "Updated from server.";
    setConnected(true);
    await vi.waitFor(() =>
      expect(current.container.querySelector("textarea")?.value).toBe("Updated from server."),
    );
    expect(btn(current.container, "Save")?.disabled).toBe(true);
  });
});
