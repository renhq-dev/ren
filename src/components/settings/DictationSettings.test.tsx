import { flush as flushSync, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import {
  createHostConfigStore,
  setPrimaryHostConfigStore,
  type HostConfigStore,
} from "../../lib/daemon/hostConfigStore";
import type { SpeechModel } from "../../lib/settings/systemAdmin";
import type { SystemStore } from "../../lib/settings/systemStore";
import {
  applyDictationConfigUpdate,
  GEMINI_BILLING_URL,
  parseDictationConfigUpdate,
  redactDictationConfig,
  type StoredDictationConfig,
} from "../../lib/dictation/dictationConfig";
import {
  createDictationConfigStore,
  type DictationConfigStore,
} from "../../lib/dictation/dictationConfigStore";
import { fakeStore, mountSettings, type MountedSettings } from "./settingsTrail.fixtures";

const KEY = "AIzaTESTKEY0SUMA";
const OUT_OF_CREDIT = "Gemini's API key is out of credit. Add credit in Google AI Studio.";
const SAVED: StoredDictationConfig = { engine: "gemini", gemini: { apiKey: KEY } };
const server = {
  outOfCredit: false,
  testReply: {} as Record<string, unknown>,
  loads: 0,
  stored: SAVED,
  failPut: false,
  failGet: false,
  writes: [] as string[],
};
const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
const fetchMock = async (url: string, init?: RequestInit) => {
  if (url.endsWith("/test")) {
    if (server.testReply.code === "quota") server.outOfCredit = true;
    if (server.testReply.ok === true) server.outOfCredit = false;
    return json(server.testReply);
  }
  if (init?.method === "PUT") {
    server.writes.push("dictation");
    if (server.failPut)
      return new Response(JSON.stringify({ error: "Couldn't write voice.json." }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    server.stored = applyDictationConfigUpdate(
      server.stored,
      parseDictationConfigUpdate(JSON.parse(typeof init.body === "string" ? init.body : "{}"))!,
    );
  } else {
    server.loads += 1;
    if (server.failGet)
      return new Response(JSON.stringify({ error: "Voice settings are unavailable." }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
  }
  return json(redactDictationConfig(server.stored, {}, server.outOfCredit));
};

let dictationConfig: DictationConfigStore;
const host = { refuse: null as string | null, flag: null as boolean | null };
const hostConfig: HostConfigStore = createHostConfigStore({
  config: {
    get: async () => ({
      config: host.flag === null ? {} : { features: { dictation: { enabled: host.flag } } },
    }),
    patch: async (patch: { features?: { dictation?: { enabled?: boolean } } }) => {
      const enabled = patch.features?.dictation?.enabled;
      if (enabled !== undefined) {
        server.writes.push(`host:${enabled}`);
        if (host.refuse) throw new Error(host.refuse);
        host.flag = enabled;
      }
      return {
        config: host.flag === null ? {} : { features: { dictation: { enabled: host.flag } } },
      };
    },
  },
} as unknown as RenDaemonClient);
const setHostFlag = (flag: boolean | null) => {
  host.flag = flag;
  if (flag === null) {
    hostConfig.clear();
  } else {
    void hostConfig.forceRefresh();
  }
};
const setDictationEnabled = vi.fn(async (enabled: boolean) => {
  await hostConfig.patch({ features: { dictation: { enabled } } });
});
const [models, setModels] = createRoot(() => createSignal<readonly SpeechModel[] | null>(null));
const speechModel = (id: string, patch: Partial<SpeechModel> = {}): SpeechModel => ({
  id,
  label: id,
  description: "",
  languages: ["en"],
  downloadSizeBytes: 1000,
  isDefault: false,
  inUse: false,
  status: "not_installed",
  ...patch,
});
const deleteModel = vi.fn(async (model: SpeechModel) => {
  if (model.inUse) {
    await hostConfig.patch({ features: { dictation: { enabled: false } } });
  }
  setModels(
    (prev) =>
      prev?.map((entry) =>
        entry.id === model.id ? { ...entry, status: "not_installed", inUse: false } : entry,
      ) ?? null,
  );
});
const [loadedSignal, setLoadedSignal] = createRoot(() => createSignal(true));
const [configError, setConfigError] = createRoot(() => createSignal<string | null>(null));
const systemStore = fakeStore({
  models,
  pendingModels: () => new Set<string>(),
  pendingDictation: () => null,
  loaded: loadedSignal,
  loadError: (sources?: readonly string[]) =>
    !sources || sources.includes("config") ? configError() : null,
  dictation: () => {
    const enabled = hostConfig.config()?.features?.dictation.enabled;
    return enabled === undefined ? null : { enabled };
  },
  setDictationEnabled,
  deleteModel,
}) as unknown as SystemStore;
vi.mock("../../lib/dictation/dictationConfigStore", async (load) => ({
  ...(await load<object>()),
  getDictationConfigStore: () => dictationConfig,
}));
vi.mock("../../lib/settings/systemStore", async (load) => ({
  ...(await load<object>()),
  getSystemStore: () => systemStore,
}));

const { default: DictationSettings } = await import("./DictationSettings");
const { dictationOff } = await import("../../lib/dictation/hostDictation");
const tick = () => new Promise((resolve) => setTimeout(resolve));
const settle = async () => {
  for (let i = 0; i < 5; i++) await tick();
};
let view: MountedSettings | null = null;
afterEach(() => {
  view?.close();
  view = null;
  dictationConfig.dispose();
  setPrimaryHostConfigStore(null);
  hostConfig.clear();
  host.flag = null;
  setModels(null);
  setLoadedSignal(true);
  setConfigError(null);
  host.refuse = null;
  server.failPut = false;
  server.failGet = false;
  server.writes = [];
  setDictationEnabled.mockClear();
  deleteModel.mockClear();
});

const open = async (outOfCredit: boolean, stored: StoredDictationConfig = SAVED) => {
  setPrimaryHostConfigStore(hostConfig);
  server.outOfCredit = outOfCredit;
  server.stored = stored;
  server.loads = 0;
  dictationConfig = createDictationConfigStore({ fetch: fetchMock, onWake: () => () => {} });
  await tick();
  return (view = mountSettings((onRegisterCloseGuard) => (
    <DictationSettings
      client={{} as RenDaemonClient}
      connected
      onBack={() => {}}
      onRegisterCloseGuard={onRegisterCloseGuard}
      onRequestDialogClose={() => {}}
    />
  )));
};
const btn = (el: HTMLElement, text: string) =>
  [...el.querySelectorAll("button")].find((b) => b.textContent === text);
const choices = (el: HTMLElement) => [
  ...el.querySelectorAll<HTMLInputElement>('input[name="dictation-engine"]'),
];
const toggle = (el: HTMLElement, text: string) =>
  [...el.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find((b) =>
    b.textContent?.startsWith(text),
  )!;
const modelField = (el: HTMLElement) =>
  el.querySelector<HTMLInputElement>("#dictation-gemini-model");
const billingLinks = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLAnchorElement>("a")].filter((a) => a.href === GEMINI_BILLING_URL);

describe("DictationSettings", () => {
  it("tracks Gemini quota error and passing Test across reloads with AI Studio billing links", async () => {
    const { container } = await open(false);
    server.testReply = { ok: false, error: OUT_OF_CREDIT, code: "quota" };
    btn(container, "Test")!.click();
    await settle();
    expect([
      container.textContent?.includes(OUT_OF_CREDIT),
      billingLinks(container).length,
    ]).toEqual([true, 2]);
    server.testReply = { ok: true, model: "gemini-transcribe-live-1", latencyMs: 42 };
    btn(container, "Test")!.click();
    await settle();
    expect([
      container.textContent?.includes("Connected to gemini-transcribe-live-1"),
      billingLinks(container).length,
    ]).toEqual([true, 0]);
  });

  it("uses one radio group for Gemini/Host/Off, guards unavailable state, and commits or discards dirty drafts", async () => {
    setHostFlag(true);
    flushSync();
    server.failGet = true;
    const failed = await open(false, SAVED);
    expect(choices(failed.container).map((i) => i.disabled)).toEqual([true, true, true]);
    server.failGet = false;
    btn(failed.container, "Retry")!.click();
    await settle();
    expect(choices(failed.container).map((i) => i.disabled)).toEqual([false, false, false]);
    expect(failed.container.querySelector('[role="switch"]')).toBeNull();

    must(choices(failed.container)[1], "choice 1").click();
    await tick();
    expect(failed.container.textContent).toContain("Unsaved");
    btn(failed.container, "Discard")!.click();
    await tick();
    expect([choices(failed.container)[0]?.checked, btn(failed.container, "Save")]).toEqual([
      true,
      undefined,
    ]);
  });

  it("stays calm while setting up Gemini, warns once it is saved without a key, and keeps Off disabled until host flag is known", async () => {
    const unknown = await open(false, { engine: "host" });
    expect(choices(unknown.container)[2]?.disabled).toBe(true);
    must(choices(unknown.container)[0], "choice 0").click();
    await tick();
    expect(unknown.container.textContent).toContain("Falls back to Host");
    expect(unknown.container.textContent).not.toContain("No key yet");
    view?.close();
    dictationConfig.dispose();

    const saved = await open(false, { engine: "gemini" });
    expect(saved.container.textContent).toContain("No key yet, so dictation uses Host");
    view?.close();
    dictationConfig.dispose();

    setHostFlag(false);
    flushSync();
    const off = await open(false, { engine: "gemini" });
    expect(off.container.textContent).toContain(
      "No key yet, and host dictation is off, so dictation won't work",
    );
    expect(dictationOff()).toBe(false);
  });

  it("writes host flag before voice.json, stops on daemon error, and stays dirty if voice.json fails", async () => {
    setHostFlag(true);
    flushSync();
    host.refuse = "read-only";
    const { container } = await open(false, SAVED);
    must(choices(container)[2], "choice 2").click();
    await tick();
    btn(container, "Save")!.click();
    await settle();
    expect([
      server.writes,
      server.stored.engine,
      container.textContent?.includes("read-only"),
    ]).toEqual([["host:false"], "gemini", true]);

    host.refuse = null;
    server.failPut = true;
    server.writes = [];
    btn(container, "Save")!.click();
    await settle();
    expect([
      server.writes,
      container.textContent?.includes("Couldn't write voice.json."),
      container.textContent?.includes("Unsaved"),
    ]).toEqual([["host:false", "dictation"], true, true]);
    btn(container, "Discard")!.click();
    await tick();
    expect(choices(container)[0]?.checked).toBe(true);
  });

  it("saves switching off Gemini even with an invalid hidden key, and surfaces inline field validation", async () => {
    setHostFlag(true);
    flushSync();
    const { container } = await open(false, SAVED);
    const key = container.querySelector<HTMLInputElement>("#dictation-gemini-key")!;
    expect(modelField(container)).toBeNull();
    toggle(container, "Advanced").click();
    await tick();
    const model = modelField(container)!;
    key.value = "has spaces";
    key.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    model.value = "bad model";
    model.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    expect([key.getAttribute("aria-describedby"), model.getAttribute("aria-describedby")]).toEqual([
      "dictation-gemini-key-error dictation-gemini-key-hint",
      "dictation-gemini-model-error",
    ]);
    must(choices(container)[2], "choice 2").click();
    await tick();
    btn(container, "Save")!.click();
    await settle();
    expect([server.writes, server.stored.engine, btn(container, "Save"), dictationOff()]).toEqual([
      ["host:false", "dictation"],
      "host",
      undefined,
      true,
    ]);
  });

  it("opens Advanced for a saved custom model, and keeps an invalid model in view until it is fixed", async () => {
    const custom = await open(false, {
      engine: "gemini",
      gemini: { apiKey: KEY, model: "gemini-live-custom" },
    });
    expect(modelField(custom.container)?.value).toBe("gemini-live-custom");
    view?.close();
    dictationConfig.dispose();

    setHostFlag(true);
    flushSync();
    const { container } = await open(false, SAVED);
    toggle(container, "Advanced").click();
    await tick();
    const type = async (value: string) => {
      const field = modelField(container)!;
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await tick();
    };
    await type("bad model");
    toggle(container, "Advanced").click();
    await tick();
    expect(modelField(container)).not.toBeNull();
    must(choices(container)[1], "choice 1").click();
    await tick();
    must(choices(container)[0], "choice 0").click();
    await tick();
    expect(modelField(container)?.value).toBe("bad model");
    await type("good-model");
    expect(modelField(container)?.value).toBe("good-model");
  });

  it("appends a single other local model directly after the chosen one", async () => {
    setHostFlag(true);
    setModels([speechModel("Absent"), speechModel("Chosen", { inUse: true })]);
    flushSync();
    const { container } = await open(false, { engine: "host" });
    const downloads = () =>
      [...container.querySelectorAll('button[aria-label^="Download "]')].map((b) =>
        b.getAttribute("aria-label"),
      );
    expect(toggle(container, "Other local models")).toBeUndefined();
    expect(downloads()).toEqual(["Download Chosen", "Download Absent"]);

    setModels([speechModel("Absent"), speechModel("Another")]);
    await tick();
    expect(downloads()).toEqual(["Download Absent", "Download Another"]);
    expect(toggle(container, "Other local models")).toBeUndefined();
  });

  it("pins shown and other local model buckets across Download and Delete of the last installed model", async () => {
    setHostFlag(true);
    setModels([
      speechModel("Parakeet", { status: "installed", inUse: true }),
      speechModel("Whisper", { status: "not_installed" }),
      speechModel("Tiny", { status: "not_installed" }),
    ]);
    flushSync();
    const { container } = await open(false, { engine: "host" });

    const section = () =>
      container.querySelector<HTMLElement>('section[aria-label="Speech to text"]')!;
    const cardTitles = () =>
      [...section().querySelectorAll<HTMLElement>("[class*='modelsCard']")].map((card) =>
        [...card.querySelectorAll<HTMLElement>("[class*='body'] > :first-child")].map(
          (el) => el.textContent,
        ),
      );

    expect(cardTitles()).toEqual([["Parakeet"]]);
    expect(toggle(container, "Other local models (2)")).toBeDefined();

    toggle(container, "Other local models (2)").click();
    await tick();
    expect(cardTitles()).toEqual([["Parakeet"], ["Whisper", "Tiny"]]);

    setModels([
      speechModel("Parakeet", { status: "installed", inUse: true }),
      speechModel("Whisper", { status: "downloading", receivedBytes: 500, totalBytes: 1000 }),
      speechModel("Tiny", { status: "not_installed" }),
    ]);
    await tick();
    expect(cardTitles()).toEqual([["Parakeet"], ["Whisper", "Tiny"]]);
    expect(section().textContent).toContain("50% downloaded");

    setModels([
      speechModel("Parakeet", { status: "installed", inUse: true }),
      speechModel("Whisper", { status: "installed" }),
      speechModel("Tiny", { status: "not_installed" }),
    ]);
    await tick();
    expect(cardTitles()).toEqual([["Parakeet"], ["Whisper", "Tiny"]]);

    toggle(container, "Other local models (2)").click();
    await tick();

    const deleteBtn = container.querySelector<HTMLButtonElement>('button[data-arm="Parakeet"]')!;
    deleteBtn.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    flushSync();
    deleteBtn.click();
    await tick();
    expect(deleteBtn.getAttribute("data-armed")).toBe("true");
    expect(section().textContent).toContain("Turns off host dictation and deletes this model");
    expect(deleteBtn.getAttribute("aria-label")).toBe(
      "Confirm delete Parakeet. Turns off host dictation.",
    );
    deleteBtn.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    flushSync();
    deleteBtn.click();
    await settle();

    expect(deleteModel).toHaveBeenCalledOnce();
    expect(choices(container)[2]?.checked).toBe(true);
    expect(container.textContent).not.toContain("Unsaved");
    expect(cardTitles()).toEqual([["Parakeet"]]);
    expect(container.querySelector('button[aria-label="Download Parakeet"]')).not.toBeNull();
    expect(toggle(container, "Other local models (2)")).toBeDefined();

    must(choices(container)[0], "choice 0").click();
    await tick();
    expect(container.querySelector('section[aria-label="Speech to text"]')).toBeNull();
  });

  it("branches Gemini out-of-credit status on whether host dictation fallback is enabled", async () => {
    setHostFlag(false);
    flushSync();
    server.outOfCredit = true;
    const { container } = await open(true);
    expect(container.textContent).toContain(
      "This key is out of credit, and host dictation is off, so dictation won't work",
    );
    expect(container.textContent).not.toContain("dictation uses Host");

    setHostFlag(true);
    await tick();
    expect(container.textContent).toContain("This key is out of credit, so dictation uses Host");
  });

  it("stays loading while initial config is pending, then shows Gemini and fetched models with Off disabled when config fails", async () => {
    setLoadedSignal(false);
    setConfigError(null);
    setModels([speechModel("Parakeet", { status: "installed" })]);
    flushSync();

    const { container } = await open(false, { engine: "host" });
    expect(choices(container)).toHaveLength(0);

    setConfigError("Config request failed");
    flushSync();
    await tick();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Config request failed",
    );
    expect(choices(container).map((i) => i.disabled)).toEqual([false, false, true]);
    expect(container.textContent).toContain("Parakeet");
  });
});
