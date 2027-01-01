import { flush as flushSync, createRoot, createSignal, untrack } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AcpCatalogEntry } from "@ren/protocol/acp-catalog";
import type { Harness, HarnessDetail } from "../../lib/harnesses/harnessesAdmin";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { fakeStore, mountSettings, type MountedSettings } from "./settingsTrail.fixtures";

const off = { enabled: false, status: "unavailable" as const, error: null, modelCount: 0 };
const builtIns: Harness[] = [
  {
    harnessId: "claude",
    label: "Claude",
    status: "ready",
    enabled: true,
    error: null,
    modelCount: 2,
  },
  {
    harnessId: "copilot",
    label: "Copilot",
    status: "unavailable",
    enabled: true,
    error: null,
    modelCount: 0,
  },
  {
    harnessId: "cursor",
    label: "Cursor",
    status: "unavailable",
    enabled: true,
    error: null,
    modelCount: 0,
  },
  {
    harnessId: "omp",
    label: "Oh My Pi",
    ...off,
    description: "Coding agent with native approvals",
  },
  { harnessId: "opencode", label: "OpenCode", ...off },
];
const notInstalled = (installUrl?: string): HarnessDetail => ({
  installation: { installUrl, inspection: { status: "not_installed" } },
  updateCheck: null,
});
const baseDetails = () =>
  new Map<string, HarnessDetail>([
    [
      "claude",
      { installation: { inspection: { status: "installed", version: "2.1" } }, updateCheck: null },
    ],
    ["copilot", notInstalled()],
    ["omp", notInstalled("https://omp.example/install")],
    [
      "opencode",
      { installation: { inspection: { status: "installed", version: "1.4" } }, updateCheck: null },
    ],
  ]);
const qwen: Harness = {
  harnessId: "qwen-code",
  label: "Qwen Code",
  status: "ready",
  enabled: true,
  error: null,
  modelCount: 0,
};

const [harnessList, setHarnessList] = createRoot(() => createSignal<Harness[]>(builtIns));
const [hostDetails, setHostDetails] = createRoot(() =>
  createSignal<Map<string, HarnessDetail>>(baseDetails()),
);
const [acpIds, setAcpIds] = createRoot(() =>
  createSignal<ReadonlySet<string>>(new Set(["cursor"])),
);
const [removing, setRemoving] = createRoot(() => createSignal<string | null>(null));
const [addedStatus, setAddedStatus] = createRoot(() => createSignal<Harness["status"]>("ready"));
const addHarness = vi.fn(async (entry: AcpCatalogEntry) => {
  setHarnessList([
    ...builtIns,
    { ...qwen, harnessId: entry.id, label: entry.title, status: untrack(addedStatus) },
  ]);
  setAcpIds((prev) => new Set([...prev, entry.id]));
  return { ok: true as const };
});
const removeHarness = vi.fn(async (harnessId: string, _label: string) => {
  setRemoving(harnessId);
  setHarnessList((prev) => prev.filter((h) => h.harnessId !== harnessId));
  setAcpIds((prev) => new Set([...prev].filter((id) => id !== harnessId)));
  setRemoving(null);
  return true;
});
const harnessStore = fakeStore({
  harnesses: harnessList,
  accounts: () => [],
  accountsSynced: () => true,
  details: hostDetails,
  phases: () => new Map(),
  switching: () => new Map(),
  removingAccounts: () => new Set(),
  accountStates: () => new Map(),
  defaultConfigDirs: () => new Map(),
  addedHarnessIds: () => new Set([...harnessList().map((h) => h.harnessId), ...acpIds()]),
  isAcpHarness: (p: string) => acpIds().has(p),
  addingHarness: () => null,
  removingHarness: removing,
  addHarness,
  removeHarness,
  open: () => {},
});
vi.mock("../../lib/harnesses/harnessesStore", async (load) => ({
  ...(await load<object>()),
  getHarnessesStore: () => harnessStore,
}));
const { default: HarnessesSettings } = await import("./HarnessesSettings");

let view: MountedSettings | null = null;
afterEach(() => {
  view?.close();
  view = null;
  setHarnessList(builtIns);
  setHostDetails(baseDetails());
  setAcpIds(new Set(["cursor"]));
  setAddedStatus("ready");
  addHarness.mockClear();
  removeHarness.mockClear();
});

const mount = () =>
  (view = mountSettings((onRegisterCloseGuard) => (
    <HarnessesSettings
      client={{} as RenDaemonClient}
      connected
      onRegisterCloseGuard={onRegisterCloseGuard}
      onRequestDialogClose={() => {}}
    />
  )));
const rows = (s: MountedSettings) =>
  [...s.container.querySelectorAll<HTMLElement>("[data-add-row]")].map((r) => r.dataset.addRow);
const listed = (s: MountedSettings) =>
  [
    ...s.container.querySelectorAll<HTMLElement>('[data-harness-group="installed"] [data-harness]'),
  ].map((r) => r.dataset.harness);
const addRow = (s: MountedSettings, id: string) =>
  s.container.querySelector<HTMLElement>(`[data-add-row="${id}"]`)!;
const openAddList = async (s: MountedSettings) => {
  s.click("[data-add-harness]");
  await vi.waitFor(() => expect(rows(s).length).toBeGreaterThan(0));
};
const searchInput = (s: MountedSettings) =>
  s.container.querySelector<HTMLInputElement>('input[aria-label="Search harnesses"]')!;
const typeQuery = (s: MountedSettings, text: string) => {
  const i = searchInput(s);
  i.value = text;
  i.dispatchEvent(new InputEvent("input", { bubbles: true }));
};

describe("Add & Remove harness", () => {
  it("says no harnesses are installed when the host only knows built-ins it can't run", () => {
    setHarnessList(builtIns.filter((h) => h.harnessId === "copilot" || h.harnessId === "omp"));
    flushSync();
    const s = mount();
    expect(listed(s)).toEqual([]);
    expect(s.container.textContent).toContain("No harnesses");
    expect(s.container.querySelector("[data-add-harness]")).not.toBeNull();
    setHarnessList(builtIns);
    flushSync();
    expect(s.container.textContent).not.toContain("No harnesses");
  });

  it("lists only installed harnesses, merges searchable catalog rows, and supports keyboard nav & empty-list safety", async () => {
    const s = mount();
    expect(listed(s)).toEqual(["claude", "opencode"]);
    expect(s.container.textContent).not.toContain("Inactive");
    await openAddList(s);
    expect(rows(s)).not.toContain("claude");
    expect(addRow(s, "omp").querySelector("a")?.getAttribute("href")).toBe(
      "https://omp.example/install",
    );
    expect(addRow(s, "cline").querySelector("button")?.textContent).toBe("Add");

    typeQuery(s, "oh my");
    flushSync();
    expect(rows(s)).toEqual(["omp"]);
    typeQuery(s, "zzz");
    flushSync();
    expect(s.container.textContent).toContain("No matches for “zzz”");
    const ev = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true });
    searchInput(s).dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);

    typeQuery(s, "co");
    flushSync();
    const clearBtn = s.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Clear search"]',
    )!;
    clearBtn.focus();
    expect(s.escape()).toBe(true);
    expect(searchInput(s).value).toBe("");
    expect(document.activeElement).toBe(searchInput(s));

    typeQuery(s, "co");
    flushSync();
    searchInput(s).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    flushSync();
    expect(document.activeElement?.hasAttribute("data-add-focus")).toBe(true);
    s.click('[data-add-row="copilot"] [data-harness="copilot"]');
    expect([s.title(), s.escape(), searchInput(s).value]).toEqual(["Copilot", true, "co"]);
  });

  it("adds ready harnesses to main list, keeps unavailable ones on Add list, and respects late navigation", async () => {
    Element.prototype.scrollIntoView = () => {};
    const s = mount();
    await openAddList(s);
    typeQuery(s, "qwen");
    flushSync();
    s.click('[data-acp-add="qwen-code"]');
    await vi.waitFor(() => expect(s.title()).toBe("Settings"));
    expect(listed(s)).toContain("qwen-code");

    view?.close();
    setHarnessList(builtIns);
    setAcpIds(new Set(["cursor"]));
    setAddedStatus("unavailable");
    flushSync();
    const u = mount();
    await openAddList(u);
    typeQuery(u, "qwen");
    flushSync();
    u.click('[data-acp-add="qwen-code"]');
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute("data-harness")).toBe("qwen-code"),
    );
    expect(u.title()).toBe("Add harness");

    let finish!: () => void;
    addHarness.mockImplementationOnce(
      () => new Promise((r) => (finish = () => r({ ok: true as const }))),
    );
    u.click('[data-acp-add="cline"]');
    flushSync();
    u.back();
    u.click('[data-harness="claude"]');
    flushSync();
    finish();
    await new Promise((r) => setTimeout(r, 0));
    expect(u.title()).toBe("Claude");
  });

  it("two-step confirms Remove for added ACP harnesses only and hides Install on installed disabled built-ins", async () => {
    setHarnessList([...builtIns, qwen]);
    setAcpIds(new Set(["cursor", "qwen-code"]));
    flushSync();
    const s = mount();
    s.click('[data-harness="claude"]');
    expect(s.container.querySelector("[data-remove-harness]")).toBeNull();
    s.back();
    s.click('[data-harness="opencode"]');
    expect(s.container.querySelector("[data-install-link]")).toBeNull();
    s.back();

    s.click('[data-harness="qwen-code"]');
    s.click("[data-remove-harness]");
    expect(removeHarness).not.toHaveBeenCalled();
    expect(s.container.querySelector("[data-remove-harness]")?.textContent).toBe("Confirm remove");
    s.click("[data-remove-harness]");
    await vi.waitFor(() => expect(removeHarness).toHaveBeenCalledWith("qwen-code", "Qwen Code"));
    await vi.waitFor(() => expect(s.title()).toBe("Settings"));
    expect(s.container.querySelector('[data-harness="qwen-code"]')).toBeNull();
  });
});
