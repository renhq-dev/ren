import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isDisabled } from "../../lib/interaction/inputGuards";
import type {
  HarnessKeyMode as AntigravityKeyMode,
  HarnessKeyView,
} from "@ren/protocol/ren/credentials";
import type { ModeSwitchFailure } from "../../lib/usage/apiKeyStore";
import { ApiKeySection, type ApiKeyControls } from "./ApiKeySection";

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

function mount(
  mode: AntigravityKeyMode,
  plan = { restart: 0, busy: 0 },
  failure: ModeSwitchFailure | null = null,
) {
  const kv = (m: AntigravityKeyMode): HarnessKeyView => ({
    hasKey: true,
    hint: "…Q7xZ",
    mode: m,
    keySince: m === "key" ? "2026-12-18T11:00:00.000Z" : null,
  });
  const [view, setView] = createSignal<HarnessKeyView | null>(kv(mode));
  const [busy, setBusy] = createSignal(false);
  const switchMode = vi.fn(async (target: AntigravityKeyMode): Promise<void> => {
    setView(kv(target));
  });
  const retrySwitch = vi.fn(async () => {});
  const store: ApiKeyControls = {
    view,
    loadError: () => null,
    switching: () => false,
    busy,
    switchFailure: () => failure,
    retrySwitch,
    load: async () => view(),
    saveKey: async () => {},
    removeKey: async () => {},
    planModeSwitch: async () => plan,
    switchMode,
  };
  const host = document.createElement("div");
  document.body.append(host);
  disposers.push(
    render(() => <ApiKeySection harness="antigravity" store={store} connected />, host),
  );
  return {
    host,
    switchMode,
    retrySwitch,
    setBusy,
    setMode: (m: AntigravityKeyMode) => setView(kv(m)),
    setHasKey: (hasKey: boolean) => setView({ ...kv("subscription"), hasKey }),
    toggle: () => host.querySelector<HTMLButtonElement>("[role=switch]")!,
    button: (label: string) =>
      [...host.querySelectorAll("button")].find((el) => el.textContent?.trim() === label) ?? null,
  };
}

describe("KeySection contracts", () => {
  it("switches immediately when idle, confirms with Cancel focused when threads are open, and cancels on Escape", async () => {
    const idle = mount("subscription");
    idle.toggle().click();
    await flush();
    expect(idle.switchMode).toHaveBeenCalledWith("key");

    const open = mount("subscription", { restart: 3, busy: 1 });
    open.toggle().focus();
    open.toggle().click();
    await flush();
    expect(open.switchMode).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(open.button("Cancel"));
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await flush();
    expect(open.switchMode).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(open.toggle());

    open.toggle().click();
    await flush();
    open.button("Use API key")!.click();
    await flush();
    expect(open.switchMode).toHaveBeenCalledWith("key");
  });

  it("cancels an armed removal on Escape 1 before canceling an open switch prompt on Escape 2", async () => {
    const t = mount("subscription", { restart: 1, busy: 0 });
    t.toggle().click();
    await flush();
    t.button("Remove")!.click();
    flushSync();
    expect([Boolean(t.button("Confirm remove")), Boolean(t.button("Cancel"))]).toEqual([
      true,
      true,
    ]);
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await flush();
    expect([t.button("Confirm remove"), Boolean(t.button("Cancel"))]).toEqual([null, true]);
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await flush();
    expect(t.button("Cancel")).toBeNull();
    expect(document.activeElement).toBe(t.toggle());
  });

  it("cancels confirmation when key changes or switches elsewhere, guards Replace, and keeps Retry after removal", async () => {
    const t = mount(
      "subscription",
      { restart: 1, busy: 0 },
      { target: "key", message: "1 thread failed" },
    );
    t.toggle().click();
    await flush();
    t.setMode("key");
    flushSync();
    expect(t.button("Cancel")).toBeNull();
    expect(isDisabled(t.button("Replace")!)).toBe(true);
    t.button("Retry")!.click();
    flushSync();
    expect(t.retrySwitch).toHaveBeenCalledOnce();
    t.setHasKey(false);
    flushSync();
    expect(t.host.querySelector("[role=alert]")?.textContent).toContain("1 thread failed");
  });

  it("opens explainer inside enclosing dialog and handles Claude confirmation + form links", async () => {
    const [view, setView] = createSignal<HarnessKeyView | null>({
      hasKey: true,
      hint: "…9876",
      mode: "subscription",
      keySince: null,
    });
    const switchMode = vi.fn(async (m: AntigravityKeyMode): Promise<void> => {
      setView({ hasKey: true, hint: "…9876", mode: m, keySince: null });
    });
    const store: ApiKeyControls = {
      view,
      loadError: () => null,
      switching: () => false,
      busy: () => false,
      switchFailure: () => null,
      retrySwitch: vi.fn(async () => {}),
      load: async () => view(),
      saveKey: vi.fn(async () => {}),
      removeKey: vi.fn(async () => {}),
      planModeSwitch: vi.fn(async () => ({ restart: 2, busy: 1 })),
      switchMode,
    };
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const scroller = document.createElement("div");
    const host = document.createElement("div");
    scroller.append(host);
    dialog.append(scroller);
    document.body.append(dialog);
    disposers.push(render(() => <ApiKeySection harness="claude" store={store} connected />, host));

    host.querySelector<HTMLButtonElement>('button[aria-label="How the API key works"]')!.click();
    flushSync();
    const explainer = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="How the API key works"]',
    );
    expect(scroller.contains(explainer)).toBe(false);
    expect(dialog.contains(explainer)).toBe(true);

    host.querySelector<HTMLButtonElement>("[role=switch]")!.click();
    await flush();
    expect(switchMode).not.toHaveBeenCalled();
    [...host.querySelectorAll("button")]
      .find((b) => b.textContent?.trim() === "Use API key")!
      .click();
    await flush();
    expect(switchMode).toHaveBeenCalledWith("key");
  });

  it("restores focus on Replace exit, keeps focusToggle scoped to modeRow, and focuses ApiKeyForm input after rejected save", async () => {
    const outside = document.createElement("button");
    outside.textContent = "Outside";
    document.body.append(outside);

    const [view, setView] = createSignal<HarnessKeyView | null>({
      hasKey: true,
      hint: "…Q7xZ",
      mode: "subscription",
      keySince: null,
    });
    const saveKey = vi.fn(async (key: string) => {
      if (key === "bad-key") throw new Error("Rejected");
      setView({ hasKey: true, hint: "…9999", mode: "subscription", keySince: null });
    });
    const switchMode = vi.fn(async (target: AntigravityKeyMode) => {
      setView({
        hasKey: true,
        hint: "…Q7xZ",
        mode: target,
        keySince: target === "key" ? "2026-12-18T11:00:00.000Z" : null,
      });
    });
    const store: ApiKeyControls = {
      view,
      loadError: () => null,
      switching: () => false,
      busy: () => false,
      switchFailure: () => ({ target: "key", message: "Switch failed" }),
      retrySwitch: async () => {},
      load: async () => view(),
      saveKey,
      removeKey: async () => {},
      planModeSwitch: async () => ({ restart: 0, busy: 0 }),
      switchMode,
    };
    const host = document.createElement("div");
    document.body.append(host);
    disposers.push(
      render(() => <ApiKeySection harness="antigravity" store={store} connected />, host),
    );
    const btn = (label: string) =>
      [...host.querySelectorAll("button")].find((el) => el.textContent?.trim() === label) ?? null;

    btn("Retry")!.focus();
    host.querySelector<HTMLButtonElement>("[role=switch]")!.click();
    await flush();
    expect(document.activeElement).toBe(host.querySelector("[role=switch]"));

    setView({ hasKey: true, hint: "…Q7xZ", mode: "subscription", keySince: null });
    flushSync();
    outside.focus();
    host.querySelector<HTMLButtonElement>("[role=switch]")!.click();
    await flush();
    expect(document.activeElement).toBe(outside);

    setView({ hasKey: true, hint: "…Q7xZ", mode: "subscription", keySince: null });
    flushSync();
    btn("Replace")!.click();
    flushSync();
    const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    expect(document.activeElement).toBe(input);

    input.value = "bad-key";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    const saveBtn = btn("Save")!;
    saveBtn.focus();
    expect(document.activeElement).toBe(saveBtn);
    saveBtn.click();
    await flush();
    expect(input.disabled).toBe(false);
    expect(document.activeElement).toBe(input);

    btn("Cancel")!.click();
    await flush();
    expect(document.activeElement).toBe(btn("Replace"));

    btn("Replace")!.click();
    flushSync();
    const nextInput = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    nextInput.value = "good-key";
    nextInput.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    host.querySelector<HTMLFormElement>("form")!.requestSubmit();
    flushSync();
    await flush();
    expect(document.activeElement).toBe(btn("Replace"));
  });

  it("closes ExplainerHeading popover on Escape 1 before canceling inline mode switch on Escape 2", async () => {
    const t = mount("subscription", { restart: 2, busy: 0 });
    t.toggle().click();
    await flush();
    expect(t.button("Cancel")).not.toBeNull();

    const explainerTrigger = t.host.querySelector<HTMLButtonElement>(
      'button[aria-label="How the API key works"]',
    )!;
    explainerTrigger.click();
    flushSync();
    const dialog = document.querySelector('[role="dialog"][aria-label="How the API key works"]');
    expect(dialog).not.toBeNull();
    expect(document.getElementById(explainerTrigger.getAttribute("aria-controls")!)).toBe(dialog);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await flush();
    expect(
      document.querySelector(
        '[role="dialog"][aria-label="How the API key works"]:not([data-popover-exiting])',
      ),
    ).toBeNull();
    expect(explainerTrigger.hasAttribute("aria-controls")).toBe(false);
    expect(t.button("Cancel")).not.toBeNull();

    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        repeat: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await flush();
    expect(t.button("Cancel")).not.toBeNull();

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await flush();
    expect(t.button("Cancel")).toBeNull();
  });

  it("tracks async focus ownership across first save, rejected save, and remove without stealing focus from links", async () => {
    const [view, setView] = createSignal<HarnessKeyView | null>({
      hasKey: false,
      hint: null,
      mode: "subscription",
      keySince: null,
    });
    let resolveSave!: () => void;
    let rejectSave!: (err: Error) => void;
    let resolveRemove!: () => void;
    let rejectRemove!: (err: Error) => void;
    const store: ApiKeyControls = {
      view,
      loadError: () => null,
      switching: () => false,
      busy: () => false,
      switchFailure: () => null,
      retrySwitch: async () => {},
      load: async () => view(),
      saveKey: vi.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            resolveSave = () => {
              setView({ hasKey: true, hint: "…1234", mode: "subscription", keySince: null });
              resolve();
            };
            rejectSave = reject;
          }),
      ),
      removeKey: vi.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            resolveRemove = () => {
              setView({ hasKey: false, hint: null, mode: "subscription", keySince: null });
              resolve();
            };
            rejectRemove = reject;
          }),
      ),
      planModeSwitch: async () => ({ restart: 0, busy: 0 }),
      switchMode: async () => {},
    };
    const host = document.createElement("div");
    document.body.append(host);
    disposers.push(
      render(() => <ApiKeySection harness="antigravity" store={store} connected />, host),
    );
    const btn = (label: string) =>
      [...host.querySelectorAll("button")].find((el) => el.textContent?.trim() === label) ?? null;

    const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    const helpLink = host.querySelector<HTMLAnchorElement>("a[href]")!;
    input.focus();
    input.value = "bad-key";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    host.querySelector<HTMLFormElement>("form")!.requestSubmit();
    flushSync();
    helpLink.focus();
    rejectSave(new Error("Invalid key"));
    await flush();
    expect(document.activeElement).toBe(helpLink);

    input.focus();
    input.value = "good-key";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    host.querySelector<HTMLFormElement>("form")!.requestSubmit();
    flushSync();
    resolveSave();
    await flush();
    expect(document.activeElement).toBe(host.querySelector("[role=switch]"));

    const removeBtn = btn("Remove")!;
    removeBtn.focus();
    removeBtn.click();
    flushSync();
    removeBtn.click();
    flushSync();
    rejectRemove(new Error("Network error"));
    await flush();
    expect(document.activeElement).toBe(removeBtn);

    removeBtn.focus();
    removeBtn.click();
    flushSync();
    removeBtn.click();
    flushSync();
    resolveRemove();
    await flush();
    expect(document.activeElement).toBe(host.querySelector('input[type="password"]'));
  });

  it("latches held Enter across ApiKeyForm first save to Use API key switch and blocks repeated Enter on confirmation actions", async () => {
    const [view, setView] = createSignal<HarnessKeyView | null>({
      hasKey: false,
      hint: null,
      mode: "subscription",
      keySince: null,
    });
    const switchMode = vi.fn(async (target: AntigravityKeyMode) => {
      setView({
        hasKey: true,
        hint: "…1234",
        mode: target,
        keySince: target === "key" ? "2026-12-18T11:00:00.000Z" : null,
      });
    });
    let plan = { restart: 0, busy: 0 };
    const store: ApiKeyControls = {
      view,
      loadError: () => null,
      switching: () => false,
      busy: () => false,
      switchFailure: () => null,
      retrySwitch: async () => {},
      load: async () => view(),
      saveKey: vi.fn(async () => {
        setView({ hasKey: true, hint: "…1234", mode: "subscription", keySince: null });
      }),
      removeKey: async () => {},
      planModeSwitch: async () => plan,
      switchMode,
    };
    const host = document.createElement("div");
    document.body.append(host);
    disposers.push(
      render(() => <ApiKeySection harness="antigravity" store={store} connected />, host),
    );

    const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    const helpBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="How the API key works"]',
    )!;
    input.focus();
    input.value = "AIza-first-key";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await Promise.resolve();
    host.querySelector<HTMLFormElement>("form")!.requestSubmit();
    flushSync();
    await flush();

    const toggle = host.querySelector<HTMLButtonElement>("[role=switch]")!;
    expect(document.activeElement).toBe(toggle);
    const repeatOnUnguarded = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    helpBtn.dispatchEvent(repeatOnUnguarded);
    expect(repeatOnUnguarded.defaultPrevented).toBe(true);
    const repeatOnSwitch = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    toggle.dispatchEvent(repeatOnSwitch);
    expect(repeatOnSwitch.defaultPrevented).toBe(true);
    expect(switchMode).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    flushSync();
    const replaceBtn = [...host.querySelectorAll("button")].find(
      (el) => el.textContent?.trim() === "Replace",
    )!;
    replaceBtn.click();
    flushSync();
    const replaceInput = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    replaceInput.value = "AIza-second-key";
    replaceInput.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    const saveBtn = [...host.querySelectorAll("button")].find(
      (el) => el.textContent?.trim() === "Save",
    )!;
    saveBtn.focus();
    saveBtn.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await Promise.resolve();
    saveBtn.click();
    await flush();

    const repeatAfterButtonSubmit = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    helpBtn.dispatchEvent(repeatAfterButtonSubmit);
    expect(repeatAfterButtonSubmit.defaultPrevented).toBe(true);

    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    flushSync();
    plan = { restart: 2, busy: 0 };
    const nextToggle = host.querySelector<HTMLButtonElement>("[role=switch]")!;
    nextToggle.focus();
    const deliberate = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    nextToggle.dispatchEvent(deliberate);
    expect(deliberate.defaultPrevented).toBe(false);
    nextToggle.click();
    await flush();

    const cancelBtn = [...host.querySelectorAll("button")].find(
      (el) => el.textContent?.trim() === "Cancel",
    )!;
    const confirmBtn = [...host.querySelectorAll("button")].find(
      (el) => el.textContent?.trim() === "Use API key",
    )!;
    expect(document.activeElement).toBe(cancelBtn);
    const repeatCancel = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    cancelBtn.dispatchEvent(repeatCancel);
    expect(repeatCancel.defaultPrevented).toBe(true);
    const repeatConfirm = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    confirmBtn.dispatchEvent(repeatConfirm);
    expect(repeatConfirm.defaultPrevented).toBe(true);
  });

  it("does not steal focus onto Cancel when a late restart plan resolves after focus moved away from the switch row", async () => {
    const outside = document.createElement("button");
    outside.textContent = "Outside";
    document.body.append(outside);

    const viewValue: HarnessKeyView | null = {
      hasKey: true,
      hint: "…Q7xZ",
      mode: "subscription",
      keySince: null,
    };
    const view = () => viewValue;
    let resolvePlan!: (plan: { restart: number; busy: number }) => void;
    const store: ApiKeyControls = {
      view,
      loadError: () => null,
      switching: () => false,
      busy: () => false,
      switchFailure: () => null,
      retrySwitch: async () => {},
      load: async () => view(),
      saveKey: async () => {},
      removeKey: async () => {},
      planModeSwitch: () =>
        new Promise((resolve) => {
          resolvePlan = resolve;
        }),
      switchMode: async () => {},
    };
    const host = document.createElement("div");
    document.body.append(host);
    disposers.push(
      render(() => <ApiKeySection harness="antigravity" store={store} connected />, host),
    );

    const toggle = host.querySelector<HTMLButtonElement>("[role=switch]")!;
    toggle.focus();
    toggle.click();
    flushSync();
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(toggle);

    outside.focus();
    resolvePlan({ restart: 2, busy: 0 });
    await flush();

    const cancelBtn = [...host.querySelectorAll("button")].find(
      (el) => el.textContent?.trim() === "Cancel",
    );
    expect(cancelBtn).toBeTruthy();
    expect(document.activeElement).toBe(outside);

    cancelBtn!.click();
    await flush();
    const reenteredToggle = host.querySelector<HTMLButtonElement>("[role=switch]")!;
    reenteredToggle.focus();
    reenteredToggle.click();
    flushSync();
    outside.focus();
    reenteredToggle.focus();
    resolvePlan({ restart: 2, busy: 0 });
    await flush();

    const reenteredCancel = [...host.querySelectorAll("button")].find(
      (el) => el.textContent?.trim() === "Cancel",
    );
    expect(reenteredCancel).toBeTruthy();
    expect(document.activeElement).toBe(reenteredCancel);
  });

  it("disables Remove while on API key so deleting a key cannot silently switch back and stop turns", () => {
    const t = mount("key");
    const removeBtn = t.button("Remove")!;
    expect(isDisabled(removeBtn)).toBe(true);
    expect(removeBtn.dataset.tooltip).toBe("Switch back before removing the key");
  });
});
