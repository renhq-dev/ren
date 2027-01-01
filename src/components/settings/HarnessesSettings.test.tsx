import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { flush as flushSync, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { isDisabled } from "../../lib/interaction/inputGuards";
import type { AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import type { Harness, HarnessDetail } from "../../lib/harnesses/harnessesAdmin";
import { emptyInstructions, type InstructionsFile } from "@ren/protocol/ren/instructions";
import type { InstructionsStore } from "../../lib/settings/instructionsStore";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import type { ApiKeyControls } from "./ApiKeySection";
import { fakeStore, mountSettings, type MountedSettings } from "./settingsTrail.fixtures";

const harnesses: Harness[] = [
  {
    harnessId: "antigravity",
    label: "Antigravity",
    status: "ready",
    enabled: true,
    error: null,
    modelCount: 3,
  },
  {
    harnessId: "claude",
    label: "Claude",
    status: "ready",
    enabled: true,
    error: null,
    modelCount: 2,
  },
];
const [harnessList, setHarnessList] = createRoot(() => createSignal<Harness[] | null>(harnesses));
const [storeAccounts, setStoreAccounts] = createRoot(() => createSignal<AlternateAccount[]>([]));
const [details, setDetails] = createRoot(() =>
  createSignal<ReadonlyMap<string, HarnessDetail>>(new Map()),
);
const [phases, setPhases] = createRoot(() => createSignal<ReadonlyMap<string, string>>(new Map()));
const refresh = vi.fn(async () => {});
const update = vi.fn(async () => {});
const addAccount = vi.fn(
  async (
    ..._args: unknown[]
  ): Promise<{ ok: boolean; error?: string; field?: "name" | "configDir" }> => ({
    ok: true,
  }),
);
const saveEnvironment = vi.fn(async () => ({ ok: true }));
const harnessStore = fakeStore({
  environment: () => ({ baseUrl: "", env: { REGION: "west" } }),
  saveEnvironment,
  harnesses: harnessList,
  accounts: storeAccounts,
  accountsSynced: () => true,
  details,
  phases,
  switching: () => new Map(),
  removingAccounts: () => new Set(),
  accountStates: () => new Map(),
  defaultConfigDirs: () => new Map(),
  refresh,
  update,
  addAccount,
  open: () => {},
});
const replacements = new WeakMap<RenDaemonClient, typeof harnessStore>();
vi.mock("../../lib/harnesses/harnessesStore", async (load) => ({
  ...(await load<object>()),
  getHarnessesStore: (client: RenDaemonClient) => replacements.get(client) ?? harnessStore,
}));
const { default: HarnessesSettings } = await import("./HarnessesSettings");

let view: MountedSettings | null = null;
afterEach(() => {
  view?.close();
  view = null;
  setHarnessList(harnesses);
  setStoreAccounts([]);
  setDetails(new Map());
  setPhases(new Map());
  refresh.mockClear();
  update.mockClear();
  addAccount.mockReset().mockResolvedValue({ ok: true });
  vi.unstubAllGlobals();
});
const mount = (usageReports: readonly UsageReportEntry[] = [], apiKey?: ApiKeyControls) =>
  (view = mountSettings((onRegisterCloseGuard) => (
    <HarnessesSettings
      client={{} as RenDaemonClient}
      connected
      usageReports={usageReports}
      apiKeys={apiKey && { antigravity: apiKey, claude: apiKey }}
      onRegisterCloseGuard={onRegisterCloseGuard}
      onRequestDialogClose={() => {}}
    />
  )));
const updatable: HarnessDetail = {
  installation: { canUpdate: true, inspection: { status: "installed", version: "0.46" } },
  updateCheck: { status: "available", versions: ["0.48"] },
};

describe("HarnessesSettings", () => {
  it("refreshes on root list only, handles empty list with Add harness, and keeps live updates without remounting", async () => {
    setHarnessList(null);
    flushSync();
    const loading = mount();
    expect(loading.container.querySelector('[aria-label="Refresh harnesses"]')).toBeNull();
    setHarnessList([]);
    flushSync();
    expect(loading.container.querySelector("[data-add-harness]")).not.toBeNull();
    expect(loading.container.querySelector('[data-harness-group="installed"]')).toBeNull();
    setHarnessList([
      { ...must(harnesses[0], "harness 0"), enabled: false },
      { ...must(harnesses[1], "harness 1"), enabled: true, status: "unavailable" },
    ]);
    setDetails(
      new Map([
        [
          "claude",
          {
            installation: { inspection: { status: "installed", version: "2.1" } },
            updateCheck: null,
          },
        ],
      ]),
    );
    flushSync();
    expect(loading.container.textContent).toContain("1 off");
    expect(loading.container.textContent).toContain("1 harness is installed on the primary host");
    setDetails(new Map());
    setHarnessList(harnesses.map((h) => ({ ...h, enabled: false })));
    flushSync();
    expect(loading.container.textContent).toContain("Turn on a harness to start threads");
    expect(loading.container.textContent).toContain(
      "2 harnesses are installed on the primary host",
    );
    const refreshBtn = [...loading.container.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Refresh",
    )!;
    refreshBtn.click();
    flushSync();
    expect(refresh).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(isDisabled(loading.container.querySelector('[aria-label="Refresh harnesses"]')!)).toBe(
        false,
      ),
    );
    refresh.mockClear();
    setHarnessList(harnesses);
    flushSync();
    loading.click('[aria-label="Refresh harnesses"]');
    flushSync();
    expect(refresh).toHaveBeenCalledOnce();

    loading.click('[data-harness="antigravity"]');
    flushSync();
    expect(loading.container.querySelector('[aria-label="Refresh harnesses"]')).toBeNull();
    const body = loading.container.querySelector("[data-probe-header] + * > *");
    setHarnessList(
      harnesses.map((h) => (h.harnessId === "antigravity" ? { ...h, label: "Antigravity 2" } : h)),
    );
    flushSync();
    expect([
      loading.title(),
      loading.container.querySelector("[data-probe-header] + * > *") === body,
    ]).toEqual(["Antigravity 2", true]);
    setHarnessList(harnesses.filter((h) => h.harnessId !== "antigravity"));
    flushSync();
    expect([loading.title(), loading.depth()]).toEqual(["Settings", 0]);
  });

  it("updates harness from Version row and keeps button disabled until update completes", () => {
    setDetails(new Map([["claude", updatable]]));
    flushSync();
    const s = mount();
    s.click('[data-harness="claude"]');
    expect(s.container.querySelector("[data-version-row]")!.textContent).toContain("0.46 → 0.48");
    const btn = s.container.querySelector<HTMLButtonElement>("[data-version-row] button")!;
    s.click('[aria-label="Update Claude"]');
    expect(update).toHaveBeenCalledWith("claude");
    setPhases(new Map([["claude", "updating"]]));
    flushSync();
    expect(s.container.querySelector("[data-version-row] button")).toBe(btn);
    expect(isDisabled(btn)).toBe(true);
    setDetails(new Map());
    setPhases(new Map());
    flushSync();
    expect(s.container.querySelector("[data-version-row] button")).toBeNull();
  });

  it("retains the account draft while the replacement peer store loads and submits there", async () => {
    const [client, setClient] = createSignal({} as RenDaemonClient);
    const [connected, setConnected] = createSignal(true);
    const s = (view = mountSettings((guard) => (
      <HarnessesSettings
        client={client()}
        connected={connected()}
        onRegisterCloseGuard={guard}
        onRequestDialogClose={() => {}}
      />
    )));
    s.click('[data-harness="claude"]');
    s.click("[data-add-account]");
    const name = s.container.querySelector<HTMLInputElement>("[data-account-name-input]")!;
    name.value = "Alt";
    name.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    const submit = () =>
      s.container
        .querySelector("form")!
        .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    setConnected(false);
    flushSync();
    submit();
    expect(addAccount).not.toHaveBeenCalled();
    const replacement = {} as RenDaemonClient;
    const [fresh, setFresh] = createSignal<Harness[] | null>(null);
    const save = vi.fn(async () => ({ ok: true }));
    replacements.set(
      replacement,
      fakeStore({ ...harnessStore, harnesses: fresh, addAccount: save }),
    );
    setClient(replacement);
    setConnected(true);
    flushSync();
    expect(name.isConnected).toBe(true);
    setFresh([...harnesses]);
    flushSync();
    expect(name.value).toBe("Alt");
    submit();
    await vi.waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        "claude",
        expect.objectContaining({ name: "Alt" }),
        expect.anything(),
      ),
    );
    expect(addAccount).not.toHaveBeenCalled();
  });

  it("moves focus to an added environment key and returns it to Add variable on removal", () => {
    const s = mount();
    s.click('[data-harness="claude"]');
    s.click('[data-edit-environment="claude"]');
    const add = must(
      [...s.container.querySelectorAll("button")].find(
        (button) => button.textContent.trim() === "Add variable",
      ),
      "add variable",
    );
    add.focus();
    add.click();
    flushSync();
    const added = must(
      s.container.querySelectorAll<HTMLInputElement>("[data-env-key]")[1],
      "added key",
    );
    expect(document.activeElement).toBe(added);
    const remove = must(
      added.parentElement?.querySelector("button") ?? undefined,
      "remove variable",
    );
    const fallback = remove.getAttribute("aria-label");
    expect(fallback).toBeTruthy();
    expect(fallback).not.toBe(remove.dataset.tooltip);
    added.value = "REN_REGION";
    added.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    expect(remove.getAttribute("aria-label")).toContain(added.value);
    expect(remove.dataset.tooltip).not.toContain(added.value);
    remove.focus();
    remove.click();
    flushSync();
    expect(document.activeElement).toBe(add);
  });

  it("guards environment edits, rejects invalid entries, and saves the replacement map", async () => {
    const s = mount();
    s.click('[data-harness="claude"]');
    s.click('[data-edit-environment="claude"]');
    const fill = (selector: string, value: string) => {
      const field = s.container.querySelector<HTMLInputElement>(selector)!;
      field.value = value;
      field.dispatchEvent(new InputEvent("input", { bubbles: true }));
      flushSync();
    };
    expect(s.requestClose()).toBe(false);
    fill('[inputmode="url"]', "file:///tmp");
    expect(s.requestClose()).toBe(true);
    s.escape();
    s.click('form [type="submit"]');
    expect(saveEnvironment).not.toHaveBeenCalled();
    fill('[inputmode="url"]', "");
    expect(s.requestClose()).toBe(false);
    for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "1invalid"]) {
      fill("[data-env-key]", key);
      s.click('form [type="submit"]');
      expect(saveEnvironment).not.toHaveBeenCalled();
    }
    expect(s.requestClose()).toBe(true);
    s.escape();
    fill("[data-env-key]", "AREA");
    s.click('form [type="submit"]');
    await vi.waitFor(() =>
      expect(saveEnvironment).toHaveBeenCalledWith(
        "claude",
        { baseUrl: "", env: { REGION: "west" } },
        { baseUrl: "", env: { AREA: "west" } },
      ),
    );
  });

  it("guards directory mode and sharing independently, and submits managed settings without a path", async () => {
    const s = mount();
    s.click('[data-harness="claude"]');
    s.click("[data-add-account]");
    expect(s.container.querySelector("[data-account-dir-input]")).toBeNull();
    s.click('[role="radio"][aria-checked="false"]');
    expect(s.requestClose()).toBe(true);
    s.escape();
    s.click('[role="radio"][aria-checked="false"]');
    expect(s.requestClose()).toBe(false);
    s.click('form [role="switch"]');
    expect(s.requestClose()).toBe(true);
    s.escape();
    const name = s.container.querySelector<HTMLInputElement>("[data-account-name-input]")!;
    name.value = "Work";
    name.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    s.click('form [type="submit"]');
    await vi.waitFor(() =>
      expect(addAccount).toHaveBeenCalledWith(
        "claude",
        expect.objectContaining({
          name: "Work",
          configDir: null,
          shareStaticConfig: true,
        }),
        expect.anything(),
      ),
    );
  });

  it("guards dirty Add account form across Escape, Back, Discard, and submit without showing usage %", async () => {
    setStoreAccounts([
      {
        id: "claude-work",
        parentHarnessId: "claude",
        label: "Work",
        configDir: "/Users/me/.claude-work",
        enabled: true,
      },
    ]);
    flushSync();
    const s = mount();
    s.click('[data-harness="claude"]');
    for (const row of s.container.querySelectorAll("[data-account-row]"))
      expect(row.textContent).not.toMatch(/\d+\s*%/);

    s.click("[data-add-account]");
    expect(s.depth()).toBe(2);
    expect(s.requestClose()).toBe(false);
    expect(s.escape()).toBe(true);
    expect(s.container.querySelector("[data-add-account-form]")).toBeNull();

    s.click("[data-add-account]");
    const name = s.container.querySelector<HTMLInputElement>("[data-account-name-input]")!;
    name.value = "Alt";
    name.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    expect(s.escape()).toBe(true);
    expect(s.container.textContent).toContain("Discard unsaved changes?");
    s.back();
    const discard = [...s.container.querySelectorAll("button")].find(
      (b) => b.textContent === "Discard",
    )!;
    discard.click();
    await vi.waitFor(() => expect(s.depth()).toBe(0));

    addAccount.mockResolvedValueOnce({
      ok: false,
      error: "Enter a name for this account.",
      field: "name",
    });
    s.click('[data-harness="claude"]');
    s.click("[data-add-account]");
    const n2 = s.container.querySelector<HTMLInputElement>("[data-account-name-input]")!;
    expect(s.container.querySelector("[data-account-dir-input]")).toBeNull();
    s.click('[role="radio"][aria-checked="false"]');
    const d2 = s.container.querySelector<HTMLInputElement>("[data-account-dir-input]")!;
    s.container
      .querySelector<HTMLFormElement>("[data-add-account-form]")!
      .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(n2.getAttribute("aria-invalid")).toBe("true"));
    expect(document.activeElement).toBe(n2);
    const nameErrId = n2.getAttribute("aria-describedby")!;
    expect(s.container.querySelector(`#${CSS.escape(nameErrId)}`)?.textContent).toBe(
      "Enter a name for this account.",
    );

    addAccount.mockResolvedValueOnce({
      ok: false,
      error: "Choose a subdirectory for this account.",
      field: "configDir",
    });
    n2.value = "Team";
    n2.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    expect(n2.getAttribute("aria-invalid")).toBeNull();
    d2.value = "/";
    d2.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    s.container
      .querySelector<HTMLFormElement>("[data-add-account-form]")!
      .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(d2.getAttribute("aria-invalid")).toBe("true"));
    expect(document.activeElement).toBe(d2);
    const dirErrId = d2.getAttribute("aria-describedby")!;
    expect(s.container.querySelector(`#${CSS.escape(dirErrId)}`)?.textContent).toBe(
      "Choose a subdirectory for this account.",
    );

    let finish!: (r: { ok: boolean }) => void;
    addAccount.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    d2.value = "~/.claude-team";
    d2.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    expect(d2.getAttribute("aria-invalid")).toBeNull();
    expect(s.requestClose()).toBe(true);
    s.container
      .querySelector<HTMLFormElement>("[data-add-account-form]")!
      .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    flushSync();
    const { isActive } = must(addAccount.mock.calls[2], "third addAccount call")[2] as {
      isActive: () => boolean;
    };
    finish({ ok: true });
    await vi.waitFor(() => expect(s.container.querySelector("[data-add-account-form]")).toBeNull());
    expect([s.title(), isActive()]).toEqual(["Claude", true]);
    s.back();
    expect(isActive()).toBe(false);
  });

  it("summarizes instructions pointer on local host and omits it on remote host", () => {
    const catalog: HarnessCatalogEntry[] = [
      {
        harnessId: "claude",
        label: "Claude Code",
        models: [{ id: "claude-opus-5-5", label: "Opus 5.5", reasoningOptions: [] }],
        permissions: [],
      },
    ];
    const open = vi.fn();
    const file: InstructionsFile = {
      ...emptyInstructions(),
      harnesses: { claude: { text: "Small commits.", updatedAt: "2026-12-19T10:00:00.000Z" } },
    };
    const store = fakeStore({
      file: () => file,
      status: () => "ready",
      open,
    }) as unknown as InstructionsStore;
    view = mountSettings((onRegisterCloseGuard) => (
      <PluginFeaturesContext value={{ ...defaultPluginFeatures, instructions: store }}>
        <HarnessesSettings
          client={{} as RenDaemonClient}
          connected
          instructionsCatalog={catalog}
          onRegisterCloseGuard={onRegisterCloseGuard}
          onRequestDialogClose={() => {}}
        />
      </PluginFeaturesContext>
    ));
    view.click('[data-harness="claude"]');
    expect(view.container.querySelector("[data-instructions-pointer]")?.textContent).toContain(
      "1 set",
    );
    view.click("[data-instructions-pointer]");
    expect(open).toHaveBeenCalledWith({ scope: "harness", key: "claude", edit: false });
    view.close();

    view = mountSettings((onRegisterCloseGuard) => (
      <PluginFeaturesContext value={{ ...defaultPluginFeatures, instructions: store }}>
        <HarnessesSettings
          client={{} as RenDaemonClient}
          connected
          instructionsCatalog={undefined}
          onRegisterCloseGuard={onRegisterCloseGuard}
          onRequestDialogClose={() => {}}
        />
      </PluginFeaturesContext>
    ));
    view.click('[data-harness="claude"]');
    expect(view.container.querySelector("[data-instructions-pointer]")).toBeNull();
  });

  it("renders Antigravity single-account card above Gemini API key section and toggles explainer popover on click and Escape", async () => {
    const fakeKey: ApiKeyControls = {
      view: () => ({ hasKey: false, hint: null, mode: "subscription", keySince: null }),
      loadError: () => null,
      switching: () => false,
      busy: () => false,
      switchFailure: () => null,
      retrySwitch: vi.fn(async () => {}),
      load: vi.fn(async () => null),
      saveKey: vi.fn(async () => {}),
      removeKey: vi.fn(async () => {}),
      planModeSwitch: vi.fn(async () => ({ restart: 0, busy: 0 })),
      switchMode: vi.fn(async () => {}),
    };
    const s = mount([], fakeKey);
    s.click('[data-harness="antigravity"]');

    const card = s.container.querySelector("[data-accounts-card]")!;
    const rows = card.querySelectorAll("[data-account-row]");
    expect(rows).toHaveLength(1);
    const firstRow = must(rows[0], "first account row");
    expect(firstRow.getAttribute("data-account-row")).toBe("default");
    expect(firstRow.textContent).toContain("Default");
    expect(firstRow.textContent).toContain("~/.gemini/antigravity-cli");
    expect(firstRow.textContent).toContain("Single account");
    expect(s.container.querySelector("[data-add-account]")).toBeNull();

    const infoBtn = s.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Why only one account"]',
    )!;
    expect(infoBtn.getAttribute("aria-expanded")).toBe("false");
    expect(infoBtn.getAttribute("aria-haspopup")).toBe("dialog");
    infoBtn.focus();
    infoBtn.click();
    flushSync();

    const dialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Why only one account"]',
    )!;
    expect(infoBtn.getAttribute("aria-expanded")).toBe("true");
    expect(dialog.textContent).toContain("or use the Gemini API key below.");

    dialog.focus();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(infoBtn.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(infoBtn);
    expect(s.depth()).toBe(1);
  });

  it("omits the API key reference in the Antigravity explainer popover on remote hosts", () => {
    const s = mount();
    s.click('[data-harness="antigravity"]');

    expect(s.container.querySelector("[data-accounts-card]")).not.toBeNull();
    expect(s.container.querySelector("[data-api-key]")).toBeNull();
    s.click('button[aria-label="Why only one account"]');
    const dialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Why only one account"]',
    )!;
    expect(dialog.textContent).toContain("turn on AI credit overages in agy /settings.");
    expect(dialog.textContent).not.toContain("Gemini API key below");
  });

  it("preserves focus on the sign-in button when an alternate account status transitions live", () => {
    setStoreAccounts([
      {
        id: "claude-work",
        parentHarnessId: "claude",
        label: "Work",
        configDir: "/Users/dev/.claude-work",
        enabled: true,
      },
    ]);
    flushSync();
    const onSignInAccount = vi.fn();
    const [reports, setReports] = createSignal<readonly UsageReportEntry[]>([
      {
        id: "claude:claude-work",
        sourceId: "claude",
        providerId: "claude-work",
        sourceLabel: "Claude",
        account: { label: "sam@work.test" },
        fetchedAt: "2026-12-24T00:00:00Z",
        report: {
          status: "available",
          windows: [],
        },
      },
    ]);
    view = mountSettings((onRegisterCloseGuard) => (
      <HarnessesSettings
        client={{} as RenDaemonClient}
        connected
        usageReports={reports()}
        onSignInAccount={onSignInAccount}
        onRegisterCloseGuard={onRegisterCloseGuard}
        onRequestDialogClose={() => {}}
      />
    ));
    view.click('[data-harness="claude"]');

    const signInBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-account-signin="claude-work"]',
    )!;
    expect(signInBtn.getAttribute("aria-label")).toBe("Sign in again for Work");
    expect(signInBtn.getAttribute("data-tooltip")).toBe("Sign in again");
    signInBtn.focus();
    expect(document.activeElement).toBe(signInBtn);

    setReports([
      {
        id: "claude:claude-work",
        sourceId: "claude",
        providerId: "claude-work",
        sourceLabel: "Claude",
        account: { label: "sam@work.test" },
        fetchedAt: "2026-12-24T00:01:00Z",
        report: {
          status: "unavailable",
          problem: { kind: "expired", expiresAt: "2026-12-24T00:00:30Z" },
        },
      },
    ]);
    flushSync();

    expect(document.activeElement).toBe(signInBtn);
    expect(signInBtn.textContent).toBe("Retry");
    expect(signInBtn.getAttribute("aria-label")).toBeNull();
    expect(signInBtn.getAttribute("data-tooltip")).toBeNull();
    signInBtn.click();
    flushSync();
    expect(onSignInAccount).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: "claude-work", label: "Work" }),
    );
  });

  it("renders all-off warning below the harness card and pins listed rows across toggles and async detail changes", () => {
    const s = mount();
    const rowIds = () =>
      [
        ...s.container.querySelectorAll<HTMLElement>(
          '[data-harness-group="installed"] [data-harness]',
        ),
      ].map((el) => el.dataset.harness);
    expect(rowIds()).toEqual(["antigravity", "claude"]);

    setDetails(
      new Map([
        [
          "claude",
          {
            installation: { inspection: { status: "not_installed" } },
            updateCheck: null,
          },
        ],
      ]),
    );
    setHarnessList([
      { ...must(harnesses[0], "harness 0"), enabled: false },
      { ...must(harnesses[1], "harness 1"), enabled: false, status: "unavailable" },
    ]);
    flushSync();

    expect(rowIds()).toEqual(["antigravity", "claude"]);
    const groupCard = s.container.querySelector('[data-harness-group="installed"]')!;
    const warningHeading = [...s.container.querySelectorAll("h3")].find(
      (h) => h.textContent === "Turn on a harness to start threads",
    )!;
    expect(
      Boolean(groupCard.compareDocumentPosition(warningHeading) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(s.container.textContent).toContain("1 off");
    expect(s.container.textContent).toContain("1 harness is installed on the primary host");

    setDetails(
      new Map([
        [
          "antigravity",
          {
            installation: { inspection: { status: "not_installed" } },
            updateCheck: null,
          },
        ],
        [
          "claude",
          {
            installation: { inspection: { status: "not_installed" } },
            updateCheck: null,
          },
        ],
      ]),
    );
    flushSync();
    expect(rowIds()).toEqual(["antigravity", "claude"]);
    expect(s.container.textContent).not.toContain("Turn on a harness to start threads");
  });
});
