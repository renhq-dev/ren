import { fakeRoutedClient } from "../../test/fakeDaemon";
import { flush, createRoot, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { must } from "../../test/assert";
import { isDisabled } from "../../lib/interaction/inputGuards";
import { DaemonConnectionError } from "../../lib/daemon/client";
import type { Thread } from "../../lib/daemon/domain";
import type { RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import { createOptimisticStore } from "../../lib/composer/optimistic";
import { createComposerDock } from "../../lib/composer/composerDock";
import { bindMobileDrawerDrag } from "../../lib/motion/gestures";
import { createKeyboardFlight } from "../../lib/platform/keyboardFlight";
import { createHostConfigStore, setPrimaryHostConfigStore } from "../../lib/daemon/hostConfigStore";
import { stubFrames } from "../../test/domStubs";
import { setLocale, t } from "../../lib/i18n/runtime";
import { TestComposer as Composer } from "../../test/TestComposer";
import {
  composerAnchorRect,
  observeComposerAnchor,
  type ComposerHandle,
  type ComposerProps,
} from "./Composer";
import { Popover } from "../ui/Popover";
import { placeMentions } from "./SuggestionPopover";

let dispose: (() => void) | null = null;
let host: HTMLDivElement | null = null;
const idle = (): unknown =>
  new Proxy(() => new Promise(() => {}), {
    get: (_t, key) => (typeof key === "symbol" || key === "then" ? undefined : idle()),
  });
const newThreadDraft = (onSubmit: () => Promise<void>) =>
  ({
    issue: null,
    canSubmit: true,
    harnessId: "claude",
    modelId: "haiku",
    reasoningId: null,
    permissionId: null,
    harnessOptions: null,
    carriesOptions: false,
    cwd: "/repo",
    matchedProfileId: null,
    instructions: null,
    instructionsSource: null,
    focusKey: 0,
    onModelChange: () => {},
    onApplyProfile: () => {},
    onReasoningChange: () => {},
    onPermissionsChange: () => {},
    onOptionsChange: () => {},
    onClearProfileInstructions: () => {},
    onChooseLocation: () => {},
    onSubmit,
  }) as unknown as ComposerProps["newThread"];
const entry = (harnessId: string, label: string) => ({
  harnessId,
  label,
  defaultPermissionId: "auto",
  models: [{ id: `${harnessId}-m`, label: `${label} M`, reasoningOptions: [] }],
  permissions: [{ id: "auto", label: "Auto", permissionTier: "moderate" }],
});

beforeAll(() => {
  if (!window.matchMedia)
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      }),
    });
});
afterEach(() => {
  dispose?.();
  dispose = null;
  host?.remove();
  host = null;
});

function mountComposer(
  opts: {
    thread?: Thread | null;
    threads?: Thread[];
    client?: RoutedRenDaemonClient;
    optimistic?: ReturnType<typeof createOptimisticStore>;
    draft?: ComposerProps["newThread"];
    initialText?: string;
    catalog?: ComposerProps["harnessCatalog"];
    creating?: boolean;
    held?: () => boolean;
    onEngage?: () => void;
    dropZone?: HTMLElement;
    latestReply?: ComposerProps["latestReply"];
    promptPredictions?: ComposerProps["promptPredictions"];
    onHeightChange?: (h: number) => void;
    handleRef?: ComposerProps["handleRef"];
  } = {},
) {
  host = document.createElement("div");
  document.body.append(host);
  const client = opts.client ?? (idle() as RoutedRenDaemonClient);
  dispose = render(
    () => (
      <Composer
        initialText={opts.initialText}
        client={client}
        dictationClient={client}
        clientEpoch={1}
        thread={opts.thread ?? null}
        threads={opts.threads ?? (opts.thread ? [opts.thread] : [])}
        locations={[]}
        unreadThreadIds={new Set()}
        workingThreadIds={new Set()}
        connState="connected"
        optimistic={opts.optimistic ?? createOptimisticStore()}
        creating={opts.creating ?? false}
        newThread={opts.draft ?? null}
        harnessCatalog={opts.catalog ?? []}
        profiles={[]}
        harnessPrefs={{}}
        onHarnessSwitched={() => {}}
        onHeightChange={opts.onHeightChange ?? (() => {})}
        handleRef={opts.handleRef}
        held={opts.held?.()}
        readSentPrompts={() => null}
        onEngage={opts.onEngage ?? (() => {})}
        dropZone={opts.dropZone}
        latestReply={opts.latestReply}
        promptPredictions={opts.promptPredictions}
      />
    ),
    host,
  );
  return host;
}

describe("Composer", () => {
  it("tracks queue availability across active, idle and draft threads", () => {
    const [running, setRunning] = createSignal(true);
    const [draft, setDraft] = createSignal<ComposerProps["newThread"]>(null);
    const container = mountComposer({
      get thread() {
        return {
          id: "t-queue",
          provider: "claude",
          model: "haiku",
          cwd: "/repo",
          status: running() ? "running" : "idle",
        } as Thread;
      },
      get draft() {
        return draft();
      },
    });
    const placeholder = () => container.querySelector("textarea")!.placeholder;
    expect(placeholder()).toBe(t("composer.input.queuePlaceholder"));
    const action = (key: "stopThread" | "queueMessage") =>
      container.querySelector(`button[aria-label="${t(`composer.toolbar.${key}`)}"]`);
    const input = container.querySelector("textarea")!;
    expect(action("stopThread")).toBeTruthy();
    input.value = "Follow up";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    expect(action("stopThread")).toBeNull();
    const queue = action("queueMessage")!;
    expect(queue.getAttribute("data-tooltip")).toBe(queue.getAttribute("aria-label"));
    expect(queue.getAttribute("data-tooltip-detail")).toBe(t("composer.send.afterTurn"));
    setRunning(false);
    flush();
    expect(action("queueMessage")).toBeNull();
    expect(placeholder()).toBe(t("composer.input.placeholder"));
    setRunning(true);
    setDraft(newThreadDraft(async () => {}));
    flush();
    expect(placeholder()).toBe(t("composer.input.placeholder"));
  });

  it("steers on plain Enter during a running persistent turn while keeping the explicit Queue button", async () => {
    const sendMessage = vi.fn(async () => ({ messageId: "m-1" }));
    const client = fakeRoutedClient({ sendMessage });
    const container = mountComposer({
      client,
      catalog: [entry("codex", "Codex")],
      thread: {
        id: "t-persistent",
        provider: "codex",
        model: "codex-m",
        cwd: "/repo",
        status: "running",
        thinkingOptionId: "persistent",
        effectiveThinkingOptionId: "persistent",
      } as Thread,
    });
    const input = container.querySelector("textarea")!;
    const queueButton = () =>
      container.querySelector<HTMLButtonElement>(
        `button[aria-label="${t("composer.toolbar.queueMessage")}"]`,
      );
    expect(input.placeholder).toBe(t("composer.input.placeholder"));

    input.value = "Steer mid-turn";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    expect(queueButton()).toBeTruthy();

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage).toHaveBeenCalledWith(
      "t-persistent",
      "Steer mid-turn",
      expect.objectContaining({ activeTurnBehavior: "steer" }),
    );

    input.value = "Explicitly queued";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    await vi.waitFor(() => expect(queueButton()?.disabled).toBe(false));
    queueButton()!.click();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
    expect(sendMessage).toHaveBeenLastCalledWith(
      "t-persistent",
      "Explicitly queued",
      expect.objectContaining({ activeTurnBehavior: "queue" }),
    );
  });

  it("keeps focus and editable input during new-thread handoff, blocks premature drops, and prevents button blur", async () => {
    const pending = {
      id: "t-new",
      provider: "claude",
      model: "haiku",
      status: "initializing",
      title: "Sea",
      cwd: "/repo",
      pendingPermissions: [],
      labels: {},
    } as unknown as Thread;
    const [draft, setDraft] = createSignal<ComposerProps["newThread"]>(null);
    const [thread, setThread] = createSignal<Thread | null>(null);
    const [creating, setCreating] = createSignal(false);
    const submit = vi.fn(
      () => (
        flush(() => {
          setDraft(null);
          setThread(pending);
          setCreating(true);
        }),
        new Promise<void>(() => {})
      ),
    );
    setDraft(newThreadDraft(submit));

    const zone = document.createElement("div");
    host = document.createElement("div");
    host.append(zone);
    document.body.append(host);
    const client = idle() as RoutedRenDaemonClient;
    dispose = render(
      () => (
        <Composer
          client={client}
          dictationClient={client}
          clientEpoch={1}
          thread={thread()}
          threads={thread() ? [thread()!] : []}
          locations={[]}
          unreadThreadIds={new Set()}
          workingThreadIds={new Set()}
          connState="connected"
          optimistic={createOptimisticStore()}
          creating={creating()}
          newThread={draft()}
          harnessCatalog={[]}
          profiles={[]}
          harnessPrefs={{}}
          onHarnessSwitched={() => {}}
          onHeightChange={() => {}}
          readSentPrompts={() => null}
          onEngage={() => {}}
          dropZone={zone}
        />
      ),
      host,
    );

    const textarea = host.querySelector("textarea")!;
    textarea.focus();
    const start = host.querySelector<HTMLButtonElement>('button[aria-label="Start thread"]')!;
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    start.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    start.click();
    await Promise.resolve();
    const stop = host.querySelector<HTMLButtonElement>('button[aria-label="Stop thread"]')!;
    const attach = host.querySelector<HTMLButtonElement>('button[aria-label="Attach files"]')!;
    expect([
      submit.mock.calls.length,
      textarea.disabled,
      document.activeElement === textarea,
      isDisabled(stop),
      isDisabled(attach),
    ]).toEqual([1, false, true, true, false]);
    const drag = Object.assign(new Event("dragover", { bubbles: true, cancelable: true }), {
      dataTransfer: { types: ["Files"], items: [], files: [], dropEffect: "none" },
    });
    zone.dispatchEvent(drag);
    expect(drag.defaultPrevented).toBe(false);
  });

  it("retries a failed project list directly from the draft notice", () => {
    const retry = vi.fn();
    const onSubmit = vi.fn(async () => {});
    const el = mountComposer({
      draft: {
        ...newThreadDraft(onSubmit)!,
        canSubmit: false,
        issue: { field: "projects", message: "Unavailable", action: "Retry", retry },
      },
    });
    el.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    expect(retry).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("opens the project picker instead of sending a prompt that has no location yet", () => {
    const onSubmit = vi.fn(async () => {});
    const onChooseLocation = vi.fn();
    const draft = {
      ...newThreadDraft(onSubmit)!,
      canSubmit: false,
      needsLocation: true,
      onChooseLocation,
    };
    const pressEnter = (el: HTMLElement) =>
      el
        .querySelector("textarea")!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        );
    const empty = mountComposer({ draft, initialText: "" });
    const send = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(isDisabled(send(empty))).toBe(true);
    pressEnter(empty);
    expect(onChooseLocation).not.toHaveBeenCalled();
    dispose!();
    host!.remove();
    const filled = mountComposer({ draft, initialText: "Ship it" });
    send(filled).click();
    expect(onChooseLocation.mock.calls).toEqual([[false]]);
    pressEnter(filled);
    expect(onChooseLocation.mock.calls).toEqual([[false], [true]]);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps the model picker closed after the catalog disappears and returns", () => {
    const [available, setAvailable] = createSignal(true);
    const el = mountComposer({
      draft: newThreadDraft(async () => {}),
      get catalog() {
        return available() ? [entry("claude", "Claude")] : [];
      },
    });
    const trigger = () => el.querySelector<HTMLButtonElement>('[data-picker-trigger="model"]')!;
    trigger().click();
    flush();
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    setAvailable(false);
    flush();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    setAvailable(true);
    flush();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it.each(["reasoning", "permissions"])(
    "keeps %s closed after its choices disappear and return",
    (name) => {
      const [available, setAvailable] = createSignal(true);
      const el = mountComposer({
        draft: newThreadDraft(async () => {}),
        get catalog() {
          const choices = available() ? [{ id: "auto", label: "Auto" }] : [];
          return [
            {
              ...entry("claude", "Claude"),
              models: [{ id: "haiku", label: "Haiku", reasoningOptions: choices }],
              permissions: choices,
            },
          ];
        },
      });
      const trigger = () => el.querySelector<HTMLButtonElement>(`[data-picker-trigger="${name}"]`);
      trigger()!.click();
      flush();
      expect(trigger()?.getAttribute("aria-expanded")).toBe("true");
      setAvailable(false);
      flush();
      expect(trigger()).toBeNull();
      setAvailable(true);
      flush();
      expect(trigger()?.getAttribute("aria-expanded")).toBe("false");
    },
  );

  it("handles pending harness switch cancel/send/mid-switch lock, missing permissions Choose focus, and queued switch behind prompts", async () => {
    const mkThread = (patch: Partial<Thread> = {}) =>
      ({
        id: "t1",
        provider: "claude",
        model: "claude-m",
        currentModeId: "auto",
        availableModes: [],
        status: "idle",
        cwd: "/repo",
        pendingPermissions: [],
        labels: {},
        ...patch,
      }) as unknown as Thread;
    const strip = () => host!.querySelector('[role="status"][data-tooltip]')?.textContent ?? null;
    const pick = (tab: string, model: string) => {
      host!.querySelector<HTMLButtonElement>('form button[data-picker-trigger="model"]')!.click();
      flush();
      const menu = [...document.querySelectorAll('[data-picker-popover="model"]')].at(-1)!;
      [...menu.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find((el) => el.textContent === tab)!
        .click();
      flush();
      [...menu.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((el) => el.textContent?.startsWith(model))!
        .click();
      flush();
    };

    const el = mountComposer({
      thread: mkThread(),
      catalog: [entry("claude", "Claude"), entry("codex", "Codex")],
    });
    pick("Codex", "Codex M");
    expect(strip()).toBe("Switching to Codex on next message");
    const cancel = el.querySelector<HTMLButtonElement>('[aria-label="Cancel switch"]')!;
    cancel.focus();
    cancel.click();
    flush();
    expect([strip(), document.activeElement === el.querySelector("textarea")]).toEqual([
      null,
      true,
    ]);

    pick("Codex", "Codex M");
    const textarea = el.querySelector("textarea")!;
    textarea.value = "Carry on";
    textarea.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    el.querySelector("form")!.requestSubmit();
    await vi.waitFor(() => expect(strip()).toBe("Switching to Codex…"));
    pick("Claude", "Claude M");
    expect(strip()).toBe("Switching to Codex…");
    dispose!();
    el.remove();

    const permEl = mountComposer({
      thread: mkThread({ currentModeId: null }),
      catalog: [entry("claude", "Claude"), entry("codex", "Codex")],
    });
    pick("Codex", "Codex M");
    [...permEl.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Choose")!.click();
    flush();
    const menu = document.querySelector('[data-picker-popover="permissions"]')!;
    await vi.waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
    dispose!();
    permEl.remove();

    mountComposer({
      thread: mkThread({
        pendingPermissions: [
          {
            id: "p1",
            provider: "claude",
            name: "AskUserQuestion",
            kind: "question",
            input: {},
            actions: [{ id: "allow", label: "Allow", behavior: "allow", variant: "primary" }],
          },
        ],
      } as unknown as Partial<Thread>),
      catalog: [entry("claude", "Claude"), entry("codex", "Codex")],
    });
    pick("Codex", "Codex M");
    expect(strip()).toBe("Queues switch to Codex on next message");
  });

  it("holds back edits, sends, and pickers while another thread loads, keeps focus, and closes open menus", async () => {
    const [held, setHeld] = createSignal(false);
    const onEngage = vi.fn();
    const thread = {
      id: "t-1",
      provider: "claude",
      model: "claude-m",
      currentModeId: "auto",
      status: "idle",
      title: "Sea",
      cwd: "/repo",
      pendingPermissions: [],
      labels: {},
    } as unknown as Thread;
    const el = mountComposer({
      thread,
      catalog: [entry("claude", "Claude")] as unknown as ComposerProps["harnessCatalog"],
      held,
      onEngage,
    });
    const textarea = el.querySelector("textarea")!;
    const form = el.querySelector("form")!;
    const trigger = () => el.querySelector<HTMLButtonElement>('button[aria-label^="Permissions"]')!;
    textarea.focus();
    textarea.value = "Hello";
    textarea.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    trigger().click();
    flush();
    expect(trigger().getAttribute("aria-expanded")).toBe("true");

    setHeld(true);
    flush();
    expect([
      trigger().getAttribute("aria-expanded"),
      document.activeElement === textarea,
      textarea.readOnly,
      textarea.disabled,
    ]).toEqual(["false", true, true, false]);
    trigger().click();
    form.requestSubmit();
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    textarea.dispatchEvent(paste);
    expect([
      trigger().getAttribute("aria-expanded"),
      paste.defaultPrevented,
      textarea.value,
    ]).toEqual(["false", true, "Hello"]);
    expect(onEngage).not.toHaveBeenCalled();

    setHeld(false);
    flush();
    expect([textarea.readOnly, document.activeElement === textarea]).toEqual([false, true]);
    form.requestSubmit();
    await vi.waitFor(() => expect(onEngage).toHaveBeenCalled());
  });

  it("ignores an answer sent during a hold and still takes it afterwards", async () => {
    const [held, setHeld] = createSignal(true);
    const respondToPermission = vi.fn(() => Promise.resolve());
    const base = idle() as object;
    const client = fakeRoutedClient(
      new Proxy(base, {
        get: (target, key) =>
          key === "respondToPermission" ? respondToPermission : Reflect.get(target, key),
      }),
    );
    const input = {
      questions: [{ header: "Name", question: "What name?", options: [], allowOther: true }],
    };
    const thread = {
      id: "t-held",
      provider: "claude",
      model: "claude-m",
      currentModeId: "auto",
      status: "running",
      title: "Sea",
      cwd: "/repo",
      labels: {},
      pendingPermissions: [
        { id: "p-held", provider: "claude", name: "AskUserQuestion", kind: "question", input },
      ],
    } as unknown as Thread;
    const el = mountComposer({ thread, client, held });
    const answer = await vi.waitFor(() => {
      const field = el.querySelector<HTMLInputElement>('input[aria-label^="Other answer"]');
      expect(field).not.toBeNull();
      return field!;
    });
    answer.value = "Sea";
    answer.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    const enter = () =>
      answer.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    enter();
    await Promise.resolve();
    expect(respondToPermission).not.toHaveBeenCalled();
    setHeld(false);
    flush();
    enter();
    await vi.waitFor(() => expect(respondToPermission).toHaveBeenCalledOnce());
  });

  it("hands over one handle that measures and restores, and takes it back on unmount", async () => {
    const thread = {
      id: "t1",
      provider: "claude",
      model: "claude-m",
      currentModeId: "auto",
      availableModes: [],
      status: "idle",
      cwd: "/repo",
      pendingPermissions: [],
      labels: {},
    } as unknown as Thread;
    const handles: Parameters<NonNullable<ComposerProps["handleRef"]>>[0][] = [];
    const onHeightChange = vi.fn();
    mountComposer({ thread, onHeightChange, handleRef: (handle) => handles.push(handle) });
    const [handle] = handles;
    onHeightChange.mockClear();
    handle!.flushHeight();
    expect(onHeightChange).toHaveBeenCalledOnce();
    handle!.restoreMessage("t1", { text: "Try again" });
    await vi.waitFor(() => expect(host!.querySelector("textarea")!.value).toBe("Try again"));
    dispose!();
    dispose = null;
    expect(handles).toEqual([handle, null]);
  });

  it("uses native refocus after appending and restoring while keeping the requested selection", () => {
    const frames = stubFrames();
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const invoke = vi.fn(async () => {});
    vi.stubGlobal("__REN_SHELL__", {
      platform: "ios",
      home: "tauri://localhost",
      commands: ["focus_composer"],
    });
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
    let handle!: ComposerHandle;
    const el = mountComposer({
      thread: {
        id: "restore-ios",
        provider: "claude",
        status: "idle",
        pendingPermissions: [],
        labels: {},
      } as unknown as Thread,
      handleRef: (value) => {
        if (value) handle = value;
      },
    });
    const input = el.querySelector("textarea")!;
    expect(handle.appendDraft("restore-ios", "Existing")).toBe(true);
    flush();
    frames.flush();
    expect(invoke).toHaveBeenCalledWith("focus_composer", {});
    expect([input.selectionStart, input.selectionEnd]).toEqual([8, 8]);
    input.blur();
    invoke.mockClear();
    handle.restoreMessage("restore-ios", { text: "Recover this" });
    flush();
    frames.flush();
    expect(invoke).toHaveBeenCalledWith("focus_composer", {});
    expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe("Recover this");
  });

  it("does not refocus a different thread on the frame after restoring a queue edit", () => {
    const frames = stubFrames();
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const [id, setId] = createSignal("edit-a");
    let handle!: ComposerHandle;
    const el = mountComposer({
      get thread() {
        return {
          id: id(),
          provider: "claude",
          status: "idle",
          pendingPermissions: [],
          labels: {},
        } as unknown as Thread;
      },
      handleRef: (value) => {
        if (value) handle = value;
      },
    });
    handle.restoreMessage("edit-a", { text: "edit me" });
    setId("edit-b");
    flush();
    frames.flush();
    const input = el.querySelector("textarea")!;
    expect(input.value).toBe("");
    expect(document.activeElement).not.toBe(input);
    setId("edit-a");
    flush();
    expect(input.value).toBe("edit me");
  });

  it("keeps ContextMeter out of the composer toolbar", () => {
    const thread = {
      id: "t1",
      provider: "claude",
      model: "claude-m",
      currentModeId: "auto",
      availableModes: [],
      status: "idle",
      cwd: "/repo",
      pendingPermissions: [],
      labels: {},
      lastUsage: { contextWindowMaxTokens: 200_000, contextWindowUsedTokens: 90_000 },
    } as unknown as Thread;
    mountComposer({ thread, catalog: [entry("claude", "Claude")] });
    expect(host!.querySelector('button[aria-label^="Context:"]')).toBeNull();
  });

  it("names the threads a reply wakes", () => {
    const thread = (patch: Record<string, unknown>) =>
      ({
        provider: "claude",
        model: "claude-m",
        currentModeId: "auto",
        availableModes: [],
        status: "idle",
        cwd: "/repo",
        pendingPermissions: [],
        labels: {},
        ...patch,
      }) as unknown as Thread;
    const child = thread({ id: "child", title: "QA sweep" });
    const parent = thread({
      id: "parent",
      title: "Release captain",
      subscribedTo: [{ agentId: "child", title: "QA sweep" }],
    });
    mountComposer({ thread: child, threads: [child, parent] });
    const wake = host!.querySelector<HTMLElement>(
      '[role="status"][aria-label="Wakes Release captain"]',
    );
    expect(wake).not.toBeNull();
    wake!.focus();
    expect(document.activeElement).toBe(wake);
    expect(wake!.dataset.tooltipDetail).toBeTruthy();
    expect(wake!.tagName).not.toBe("BUTTON");
    expect(wake!.getAttribute("aria-disabled")).toBeNull();
  });

  it("offers a prediction on idle and unloaded threads, and not on running, failed, or archived ones", async () => {
    const primary = createHostConfigStore(
      fakeRoutedClient({
        config: {
          get: async () => ({ config: { ren: { promptPredictions: { enabled: true } } } }),
          patch: async () => ({ config: { ren: { promptPredictions: { enabled: true } } } }),
        },
      }),
    );
    setPrimaryHostConfigStore(primary);
    await primary.forceRefresh();
    onTestFinished(() => setPrimaryHostConfigStore(null));
    const entry = {
      turnKey: "ep-1:4",
      predictions: ["Ship it"],
      updatedAt: "2026-12-23T00:00:00.000Z",
    };
    const suggestedReply = (patch: Record<string, unknown>) => {
      const thread = {
        id: "t-prediction",
        provider: "claude",
        model: "claude-m",
        currentModeId: "auto",
        availableModes: [],
        cwd: "/repo",
        pendingPermissions: [],
        labels: {},
        archivedAt: null,
        ...patch,
      } as unknown as Thread;
      const el = mountComposer({
        thread,
        latestReply: { threadId: "t-prediction", turnKey: "ep-1:4" },
        promptPredictions: { forThread: () => entry },
      });
      const text = el.querySelector("[data-suggested-reply]")?.textContent ?? null;
      dispose!();
      dispose = null;
      el.remove();
      return text;
    };
    expect(suggestedReply({ status: "idle" })).toContain("Ship it");
    expect(suggestedReply({ status: "closed" })).toContain("Ship it");
    expect(suggestedReply({ status: "running" })).toBeNull();
    expect(suggestedReply({ status: "error" })).toBeNull();
    expect(suggestedReply({ status: "closed", archivedAt: "2026-12-23T01:00:00.000Z" })).toBeNull();
  });

  it("lets Escape from the focused textarea cancel a pending cold dictation start even when a prediction is visible", async () => {
    const primary = createHostConfigStore(
      fakeRoutedClient({
        config: {
          get: async () => ({ config: { ren: { promptPredictions: { enabled: true } } } }),
          patch: async () => ({ config: { ren: { promptPredictions: { enabled: true } } } }),
        },
      }),
    );
    setPrimaryHostConfigStore(primary);
    await primary.forceRefresh();
    onTestFinished(() => setPrimaryHostConfigStore(null));

    const getUserMedia = vi.fn(async () => {
      throw new Error("should not open microphone");
    });
    const prevSecure = Object.getOwnPropertyDescriptor(window, "isSecureContext");
    const prevMediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
    const prevAudioContext = Object.getOwnPropertyDescriptor(window, "AudioContext");
    Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      value: class {
        resume = vi.fn(async () => {});
        close = vi.fn(async () => {});
      },
    });
    onTestFinished(() => {
      if (prevSecure) Object.defineProperty(window, "isSecureContext", prevSecure);
      if (prevMediaDevices) Object.defineProperty(navigator, "mediaDevices", prevMediaDevices);
      if (prevAudioContext) Object.defineProperty(window, "AudioContext", prevAudioContext);
    });

    const thread = {
      id: "t-pred-dictation",
      provider: "claude",
      model: "claude-m",
      currentModeId: "auto",
      availableModes: [],
      cwd: "/repo",
      pendingPermissions: [],
      labels: {},
      archivedAt: null,
      status: "idle",
    } as unknown as Thread;
    let handle: ComposerHandle | null = null;
    const el = mountComposer({
      thread,
      client: fakeRoutedClient({
        subscribeDictationEvents: () => () => {},
        cancelDictationStream: vi.fn(async () => {}),
      }),
      catalog: [entry("claude", "Claude")],
      latestReply: { threadId: "t-pred-dictation", turnKey: "ep-1:4" },
      promptPredictions: {
        forThread: () => ({
          turnKey: "ep-1:4",
          predictions: ["Ship it"],
          updatedAt: "2026-12-23T00:00:00.000Z",
        }),
      },
      handleRef: (next) => {
        handle = next;
      },
    });
    const textarea = el.querySelector<HTMLTextAreaElement>("textarea")!;
    textarea.focus();
    expect(el.querySelector("[data-suggested-reply]")?.textContent).toContain("Ship it");

    const composer = must<ComposerHandle>(handle ?? undefined);
    expect(composer.canAppendDraft(thread.id)).toBe(true);
    composer.toggleDictation();
    flush();
    expect(textarea.readOnly).toBe(true);
    expect(composer.appendDraft(thread.id, "late")).toBe(false);
    expect(el.querySelector('button[type="submit"]')?.closest("[inert]")).toBeTruthy();
    expect(el.querySelector("[data-suggested-reply]")).toBeNull();

    const escapeEvent = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    textarea.dispatchEvent(escapeEvent);
    flush();

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(textarea.readOnly).toBe(false);
    expect(composer.canAppendDraft(thread.id)).toBe(true);
    expect(el.querySelector("[data-suggested-reply]")?.textContent).toContain("Ship it");
  });

  it("lifts the composer to its centered slot, glides it to the dock only on a launch, and snaps on other exits", () => {
    const pending = {
      id: "t-new",
      provider: "claude",
      model: "haiku",
      status: "initializing",
      title: "Sea",
      cwd: "/repo",
      pendingPermissions: [],
      labels: {},
    } as unknown as Thread;
    const animations: {
      keyframes: Keyframe[];
      onfinish: (() => void) | null;
      cancel: () => void;
      currentTime: number;
    }[] = [];
    const animate = vi.fn((keyframes: Keyframe[]) => {
      const animation = {
        keyframes,
        onfinish: null as (() => void) | null,
        cancel() {},
        currentTime: 0,
      };
      animations.push(animation);
      return animation;
    });
    Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animate });
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, "animate");
    });
    const [draft, setDraft] = createSignal<ComposerProps["newThread"]>(
      newThreadDraft(() => new Promise<void>(() => {})),
    );
    const [thread, setThread] = createSignal<Thread | null>(null);
    const [creating, setCreating] = createSignal(false);
    const [lift, setLift] = createSignal(240);
    let arm: (() => void) | null = null;
    host = document.createElement("div");
    document.body.append(host);
    const client = idle() as RoutedRenDaemonClient;
    dispose = render(
      () => (
        <Composer
          client={client}
          dictationClient={client}
          clientEpoch={1}
          thread={thread()}
          threads={thread() ? [thread()!] : []}
          locations={[]}
          unreadThreadIds={new Set()}
          workingThreadIds={new Set()}
          connState="connected"
          optimistic={createOptimisticStore()}
          creating={creating()}
          newThread={draft()}
          harnessCatalog={[]}
          profiles={[]}
          harnessPrefs={{}}
          onHarnessSwitched={() => {}}
          onHeightChange={() => {}}
          centerLift={lift()}
          handleRef={(handle) => (arm = handle?.armLaunchGlide ?? null)}
          readSentPrompts={() => null}
          onEngage={() => {}}
        />
      ),
      host,
    );
    const outer = host.firstElementChild as HTMLElement;
    const column = outer.firstElementChild as HTMLElement;
    expect(column.style.transform).toMatch(/^translate3d\(0(px)?, -240px, 0(px)?\)$/);
    expect(outer.dataset.lifted).toBe("true");

    flush(() => {
      setDraft(null);
      setThread(pending);
      setCreating(true);
      setLift(0);
    });
    expect(column.style.transform).toBe("");
    expect(animate).not.toHaveBeenCalled();

    flush(() => {
      setThread(null);
      setCreating(false);
      setDraft(newThreadDraft(() => new Promise<void>(() => {})));
      setLift(240);
    });
    expect(column.style.transform).toMatch(/-240px/);
    arm!();
    flush(() => {
      setDraft(null);
      setThread(pending);
      setCreating(true);
      setLift(0);
    });
    expect(column.style.transform).toBe("");
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animations[0]?.keyframes[0]).toEqual({ transform: "translate3d(0, -240px, 0)" });
    expect(animations[0]?.keyframes.at(-1)).toEqual({ transform: "translate3d(0, 0px, 0)" });
    expect(outer.dataset.lifted).toBe("true");
    must(animations[0], "lift animation").onfinish?.();
    flush();
    expect(outer.dataset.lifted).toBeUndefined();

    flush(() => {
      setThread(null);
      setCreating(false);
      setDraft(newThreadDraft(() => new Promise<void>(() => {})));
      setLift(180);
    });
    expect(column.style.transform).toMatch(/-180px/);
    setLift(0);
    flush();
    expect(animate).toHaveBeenCalledTimes(1);
    expect([column.style.transform, outer.dataset.lifted]).toEqual(["", undefined]);
  });

  it("top-anchors centered composers and glides from pre-submit top to post-clear dock top without downward drop", () => {
    const animations: Array<{ keyframes: Keyframe[]; onfinish: (() => void) | null }> = [];
    const animate = vi.fn((keyframes: Keyframe[]) => {
      const anim = { keyframes, onfinish: null as (() => void) | null, cancel: vi.fn() };
      animations.push(anim);
      return anim;
    });
    vi.stubGlobal("CSS", { supports: () => false });
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      value: animate,
    });
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
    });

    const pending = {
      id: "ag-top-glide",
      provider: "claude",
      model: "haiku",
      status: "initializing",
      title: "Sea",
      cwd: "/repo",
      pendingPermissions: [],
      labels: {},
    } as unknown as Thread;
    const [draft, setDraft] = createSignal<ComposerProps["newThread"]>(
      newThreadDraft(() => new Promise<void>(() => {})),
    );
    const [thread, setThread] = createSignal<Thread | null>(null);
    const [creating, setCreating] = createSignal(false);
    const [anchor, setAnchor] = createSignal<{ top: number; lift: number } | null>({
      top: 420,
      lift: 290,
    });
    let arm: (() => void) | null = null;
    host = document.createElement("div");
    document.body.append(host);
    const client = idle() as RoutedRenDaemonClient;
    dispose = render(
      () => (
        <Composer
          client={client}
          dictationClient={client}
          clientEpoch={1}
          thread={thread()}
          threads={thread() ? [thread()!] : []}
          locations={[]}
          unreadThreadIds={new Set()}
          workingThreadIds={new Set()}
          connState="connected"
          optimistic={createOptimisticStore()}
          creating={creating()}
          newThread={draft()}
          harnessCatalog={[]}
          profiles={[]}
          harnessPrefs={{}}
          onHarnessSwitched={() => {}}
          onHeightChange={() => {}}
          centerAnchor={anchor()}
          handleRef={(handle) => (arm = handle?.armLaunchGlide ?? null)}
          readSentPrompts={() => null}
          onEngage={() => {}}
        />
      ),
      host,
    );
    const outer = host.firstElementChild as HTMLElement;
    const column = outer.firstElementChild as HTMLElement;
    expect(outer.dataset.anchored).toBe("top");
    expect(column.style.transform).toMatch(/^translate3d\(0(px)?, 420px, 0(px)?\)$/);

    setAnchor({ top: 420, lift: 242 });
    expect(column.style.transform).toMatch(/^translate3d\(0(px)?, 420px, 0(px)?\)$/);

    let rectTop = 420;
    let rectHeight = 174;
    vi.spyOn(column, "getBoundingClientRect").mockImplementation(
      () =>
        ({
          top: rectTop,
          bottom: rectTop + rectHeight,
          height: rectHeight,
          left: 0,
          right: 640,
          width: 640,
          x: 0,
          y: rectTop,
        }) as DOMRect,
    );

    arm!();
    rectTop = 782;
    rectHeight = 102;
    flush(() => {
      setDraft(null);
      setThread(pending);
      setCreating(true);
      setAnchor(null);
    });
    expect(outer.dataset.anchored).toBeUndefined();
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animations[0]?.keyframes[0]).toEqual({ transform: "translate3d(0, -362px, 0)" });
    expect(animations[0]?.keyframes.at(-1)).toEqual({ transform: "translate3d(0, 0px, 0)" });
  });

  it("keeps focus continuity across composer buttons, dead space, and picker switches, and returns mouse picker focus to the textarea", async () => {
    const thread = {
      id: "t-focus",
      provider: "claude",
      model: "claude-m",
      currentModeId: "auto",
      availableModes: [],
      status: "idle",
      cwd: "/repo",
      pendingPermissions: [],
      labels: {},
    } as unknown as Thread;
    const el = mountComposer({
      thread,
      catalog: [entry("claude", "Claude"), entry("codex", "Codex")],
    });
    const form = el.querySelector("form")!;
    const textarea = el.querySelector<HTMLTextAreaElement>("textarea")!;
    const attach = el.querySelector<HTMLButtonElement>('button[aria-label="Attach files"]')!;
    const model = el.querySelector<HTMLButtonElement>('[data-picker-trigger="model"]')!;
    const perms = el.querySelector<HTMLButtonElement>('[data-picker-trigger="permissions"]')!;
    const pressDown = (target: Element) => {
      const ev = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
      target.dispatchEvent(ev);
      return ev.defaultPrevented;
    };

    textarea.focus();
    expect([pressDown(attach), pressDown(model), pressDown(form), pressDown(textarea)]).toEqual([
      true,
      true,
      true,
      false,
    ]);

    model.click();
    await vi.waitFor(() =>
      expect(
        document.querySelector('[data-picker-popover="model"]')?.contains(document.activeElement),
      ).toBe(true),
    );

    const opt = document.querySelector<HTMLElement>(
      '[data-picker-popover="model"] [role="option"]',
    )!;
    expect(pressDown(opt)).toBe(true);
    const codexTab = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-picker-popover="model"] [role="tab"], [data-picker-popover="model"] [role="radio"]',
      ),
    ].find((t) => t.textContent?.includes("Codex"))!;
    expect(pressDown(codexTab)).toBe(true);
    expect(document.activeElement).toBe(codexTab);
    codexTab.click();
    expect(
      document.querySelector('[data-picker-popover="model"]')?.contains(document.activeElement),
    ).toBe(true);

    document.querySelector<HTMLElement>('[data-picker-popover="model"] [role="option"]')!.click();
    await Promise.resolve();
    expect(document.activeElement).toBe(textarea);

    model.click();
    await vi.waitFor(() =>
      expect(
        document.querySelector('[data-picker-popover="model"]')?.contains(document.activeElement),
      ).toBe(true),
    );
    perms.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
    );
    expect(document.activeElement).toBe(textarea);
    expect(pressDown(perms)).toBe(true);
    perms.click();
    await vi.waitFor(() =>
      expect(
        document
          .querySelector('[data-picker-popover="permissions"]')
          ?.contains(document.activeElement),
      ).toBe(true),
    );
    const permOpt = document.querySelector<HTMLElement>(
      '[data-picker-popover="permissions"] [role="option"]',
    )!;
    const permHeading = document.querySelector<HTMLElement>(
      '[data-picker-popover="permissions"] > div > div',
    )!;
    expect(pressDown(permHeading)).toBe(true);
    permOpt.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.activeElement).toBe(perms);

    attach.focus();
    expect(pressDown(model)).toBe(false);
    model.focus();
    model.click();
    await vi.waitFor(() =>
      expect(
        document.querySelector('[data-picker-popover="model"]')?.contains(document.activeElement),
      ).toBe(true),
    );
    document.querySelector<HTMLElement>('[data-picker-popover="model"] [role="option"]')!.click();
    await Promise.resolve();
    expect(document.activeElement).toBe(model);
  });

  it("keeps the prompt prediction visible while a picker is open without accepting it on Tab", async () => {
    const primary = createHostConfigStore(
      fakeRoutedClient({
        config: {
          get: async () => ({ config: { ren: { promptPredictions: { enabled: true } } } }),
          patch: async () => ({ config: { ren: { promptPredictions: { enabled: true } } } }),
        },
      }),
    );
    setPrimaryHostConfigStore(primary);
    await primary.forceRefresh();
    onTestFinished(() => setPrimaryHostConfigStore(null));
    const predEntry = {
      turnKey: "ep-1:4",
      predictions: ["Ship it"],
      updatedAt: "2026-12-23T00:00:00.000Z",
    };
    const thread = {
      id: "t-pred-menu",
      provider: "claude",
      model: "claude-m",
      currentModeId: "auto",
      availableModes: [],
      status: "idle",
      cwd: "/repo",
      pendingPermissions: [],
      labels: {},
      archivedAt: null,
    } as unknown as Thread;
    const el = mountComposer({
      thread,
      catalog: [entry("claude", "Claude")],
      latestReply: { threadId: "t-pred-menu", turnKey: "ep-1:4" },
      promptPredictions: { forThread: () => predEntry },
    });
    const textarea = el.querySelector<HTMLTextAreaElement>("textarea")!;
    const perms = el.querySelector<HTMLButtonElement>('[data-picker-trigger="permissions"]')!;
    textarea.focus();
    expect(el.querySelector("[data-suggested-reply]")?.textContent).toContain("Ship it");
    expect(textarea.placeholder).toBe("");

    perms.click();
    flush();
    expect(el.querySelector("[data-suggested-reply]")?.textContent).toContain("Ship it");
    expect(textarea.placeholder).toBe("");

    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    textarea.dispatchEvent(tab);
    expect([tab.defaultPrevented, textarea.value]).toEqual([false, ""]);
  });

  it("defers mount dock measurement to ResizeObserver, caches paddingTop across ticks, coalesces resize frames, defers flight measurement, and falls back without ResizeObserver", () => {
    const frames = stubFrames();
    const vv = new EventTarget();
    const prevVv = Object.getOwnPropertyDescriptor(window, "visualViewport");
    Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
    let height = 132;
    let paddingTop = "24px";
    let paddingReads = 0;
    const realGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const base = realGetComputedStyle(el, pseudo);
      if (el === host?.firstElementChild) {
        return new Proxy(base, {
          get(target, prop) {
            if (prop === "paddingTop") {
              paddingReads++;
              return paddingTop;
            }
            const value = Reflect.get(target, prop) as unknown;
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      }
      return base;
    });
    const offsetSpy = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockImplementation(() => height);
    const observers: Array<{ el: Element; cb: ResizeObserverCallback }> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private cb: ResizeObserverCallback;
        constructor(cb: ResizeObserverCallback) {
          this.cb = cb;
        }
        observe(el: Element) {
          observers.push({ el, cb: this.cb });
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const flight = createKeyboardFlight({ write: () => {} });
    onTestFinished(() => {
      flight.dispose();
      if (prevVv) Object.defineProperty(window, "visualViewport", prevVv);
      else Reflect.deleteProperty(window, "visualViewport");
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    const thread = {
      id: "t-resize",
      provider: "claude",
      model: "claude-m",
      currentModeId: "auto",
      availableModes: [],
      status: "idle",
      cwd: "/repo",
      pendingPermissions: [],
      labels: {},
    } as unknown as Thread;
    const onHeightChange = vi.fn();
    mountComposer({ thread, onHeightChange });
    expect(onHeightChange).not.toHaveBeenCalled();
    expect(offsetSpy).not.toHaveBeenCalled();
    expect(paddingReads).toBe(0);

    const outer = host!.firstElementChild as HTMLElement;
    const outerRo = observers.find((entry) => entry.el === outer)!;
    outerRo.cb(
      [{ borderBoxSize: [{ blockSize: 132 }] } as unknown as ResizeObserverEntry],
      {} as ResizeObserver,
    );
    expect(onHeightChange).toHaveBeenCalledTimes(1);
    expect(onHeightChange).toHaveBeenLastCalledWith(108);
    expect(paddingReads).toBe(1);

    outerRo.cb(
      [{ borderBoxSize: [{ blockSize: 156 }] } as unknown as ResizeObserverEntry],
      {} as ResizeObserver,
    );
    expect(onHeightChange).toHaveBeenCalledTimes(2);
    expect(onHeightChange).toHaveBeenLastCalledWith(132);
    expect(paddingReads).toBe(1);

    while (frames.pending() > 0) frames.flush();
    onHeightChange.mockClear();

    height = 152;
    paddingTop = "20px";
    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("resize"));
    vv.dispatchEvent(new Event("resize"));
    vv.dispatchEvent(new Event("resize"));
    expect(onHeightChange).not.toHaveBeenCalled();
    expect(frames.pending()).toBe(1);

    frames.flush();
    expect(onHeightChange).toHaveBeenCalledTimes(1);
    expect(onHeightChange).toHaveBeenLastCalledWith(132);
    expect(paddingReads).toBe(2);
    expect(frames.pending()).toBe(1);
    frames.flush();
    expect(frames.pending()).toBe(0);

    height = 168;
    onHeightChange.mockClear();
    window.dispatchEvent(new Event("resize"));
    expect(onHeightChange).not.toHaveBeenCalled();
    expect(frames.pending()).toBe(1);

    flight.to(328, 383, "ease");
    expect(onHeightChange).not.toHaveBeenCalled();
    onHeightChange.mockClear();
    frames.flush();
    expect(onHeightChange).not.toHaveBeenCalled();
    expect(frames.pending()).toBe(0);

    height = 140;
    flight.set(0);
    expect(onHeightChange).toHaveBeenCalledTimes(1);
    expect(onHeightChange).toHaveBeenLastCalledWith(120);
    while (frames.pending() > 0) frames.flush();
    onHeightChange.mockClear();

    window.dispatchEvent(new Event("resize"));
    expect(frames.pending()).toBe(1);
    dispose!();
    dispose = null;
    expect(frames.pending()).toBe(0);
    frames.flush();
    expect(onHeightChange).not.toHaveBeenCalled();

    vi.stubGlobal("ResizeObserver", undefined);
    const fallbackEl = document.createElement("div");
    Object.defineProperty(fallbackEl, "offsetHeight", { configurable: true, get: () => 132 });
    const fallbackOnHeight = vi.fn();
    const fallbackOnSettle = vi.fn();
    let disposeDock: (() => void) | null = null;
    const dock = createRoot((stop) => {
      disposeDock = stop;
      const dock = createComposerDock({
        centerAnchor: () => null,
        centerLift: () => 0,
        sessionKey: () => "t-fallback",
        onHeightChange: fallbackOnHeight,
        onSettle: fallbackOnSettle,
      });
      return dock;
    });
    dock.setOuterEl(fallbackEl);
    flush();
    expect(fallbackOnHeight).toHaveBeenCalledTimes(1);
    expect(fallbackOnHeight).toHaveBeenLastCalledWith(132);
    expect(fallbackOnSettle).toHaveBeenCalledTimes(1);
    disposeDock!();
  });

  it("defers fade refresh out of flushHeight and settles once per thread switch on the next frame", async () => {
    const frames = stubFrames();
    onTestFinished(() => {
      localStorage.removeItem("ren.drafts.v1");
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    const mkThread = (id: string, title: string) =>
      ({
        id,
        title,
        provider: "claude",
        model: "claude-m",
        currentModeId: "auto",
        availableModes: [],
        status: "idle",
        cwd: "/repo",
        pendingPermissions: [],
        labels: {},
      }) as unknown as Thread;
    const t1 = mkThread("t-flush-1", "First");
    const t2 = mkThread("t-flush-2", "Other");
    const [thread, setThread] = createSignal<Thread | null>(t1);
    const onHeightChange = vi.fn();
    let handle: Parameters<NonNullable<ComposerProps["handleRef"]>>[0] = null;

    host = document.createElement("div");
    document.body.append(host);
    const client = idle() as RoutedRenDaemonClient;
    dispose = render(
      () => (
        <Composer
          client={client}
          dictationClient={client}
          clientEpoch={1}
          thread={thread()}
          threads={[t1, t2]}
          locations={[]}
          unreadThreadIds={new Set()}
          workingThreadIds={new Set()}
          connState="connected"
          optimistic={createOptimisticStore()}
          creating={false}
          newThread={null}
          harnessCatalog={[]}
          profiles={[]}
          harnessPrefs={{}}
          onHarnessSwitched={() => {}}
          onHeightChange={onHeightChange}
          handleRef={(next) => (handle = next)}
          readSentPrompts={() => null}
          onEngage={() => {}}
        />
      ),
      host,
    );

    handle!.restoreMessage("t-flush-1", { text: "check [@Other](thread://t-flush-2)" });
    while (frames.pending() > 0) frames.flush();

    const outer = host.firstElementChild as HTMLElement;
    const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
    const mentionLayer = textarea.previousElementSibling as HTMLElement;
    expect(mentionLayer.textContent).toContain("@Other");

    let inputReads = 0;
    let mentionReads = 0;
    const wireScroll = (el: HTMLElement, onRead: () => void) => {
      Object.defineProperties(el, {
        scrollTop: { configurable: true, writable: true, value: 40 },
        clientHeight: { configurable: true, get: () => 100 },
        scrollHeight: {
          configurable: true,
          get: () => {
            onRead();
            return 260;
          },
        },
      });
    };
    wireScroll(textarea, () => inputReads++);
    wireScroll(mentionLayer, () => mentionReads++);
    Object.defineProperty(outer, "offsetHeight", { configurable: true, get: () => 144 });

    onHeightChange.mockClear();
    handle!.flushHeight();
    expect(onHeightChange).toHaveBeenCalledTimes(1);
    expect(onHeightChange).toHaveBeenLastCalledWith(144);
    expect([inputReads, mentionReads]).toEqual([0, 0]);
    expect(textarea.getAttribute("data-scroll-fade")).toBeNull();
    expect(mentionLayer.getAttribute("data-scroll-fade")).toBeNull();
    expect(frames.pending()).toBe(1);

    frames.flush();
    expect([inputReads, mentionReads]).toEqual([1, 1]);
    expect(textarea.getAttribute("data-scroll-fade")).toBe("y");
    expect(mentionLayer.getAttribute("data-scroll-fade")).toBe("y");
    expect(frames.pending()).toBe(0);

    inputReads = 0;
    onHeightChange.mockClear();
    setThread(t2);
    flush();
    handle!.flushHeight();
    await Promise.resolve();
    expect(onHeightChange).toHaveBeenCalledTimes(2);
    expect(inputReads).toBe(0);
    expect(frames.pending()).toBe(1);

    frames.flush();
    expect(inputReads).toBe(1);
    expect(frames.pending()).toBe(0);
  });

  it("clears an untouched restored draft on transport confirmation but preserves genuine provider rejections", async () => {
    const optimistic = createOptimisticStore();
    let capturedMessageId = "";
    let nextFailure: Error = new DaemonConnectionError(
      "Transport closed (code 1006)",
      "DAEMON_CONNECTION_LOST",
    );
    const sendMessage = vi.fn((_id: string, _text: string, opts?: { messageId?: string }) => {
      capturedMessageId = opts?.messageId ?? "";
      return Promise.reject(nextFailure);
    });
    const client = fakeRoutedClient(
      new Proxy(
        { sendMessage },
        {
          get(target, key) {
            if (typeof key === "symbol" || key === "then") return undefined;
            if (key in target) return target[key as keyof typeof target];
            return idle();
          },
        },
      ),
    );
    const thread = {
      id: "t-reconcile",
      provider: "claude",
      model: "haiku",
      status: "idle",
      title: "Fitness",
      cwd: "/repo",
    } as unknown as Thread;

    const container = mountComposer({
      thread,
      client,
      optimistic,
      catalog: [entry("claude", "Claude")],
    });
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    textarea.value = "2 kurumafu large";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() =>
      expect(container.textContent).toContain("Connection to ren server was lost."),
    );
    expect(textarea.value).toBe("2 kurumafu large");
    expect(capturedMessageId).toBeTruthy();

    optimistic.recordConfirmedIds("t-reconcile", [capturedMessageId]);
    await vi.waitFor(() =>
      expect(container.textContent).not.toContain("Connection to ren server was lost."),
    );
    expect(textarea.value).toBe("");

    nextFailure = new Error("provider start failed");
    textarea.value = "retry me";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(container.textContent).toContain("harness start failed"));
    expect(textarea.value).toBe("retry me");

    optimistic.recordConfirmedIds("t-reconcile", [capturedMessageId]);
    await Promise.resolve();
    expect(container.textContent).toContain("harness start failed");
    expect(textarea.value).toBe("retry me");
    optimistic.dispose();
  });

  it("hands focus to composer and announces politely when reconcileConfirmed clears a focused ErrorBanner, and latches held Enter on Restore", async () => {
    const optimistic = createOptimisticStore();
    let capturedMessageId = "";
    let rejectSecond: ((err: Error) => void) | null = null;
    let calls = 0;
    const sendMessage = vi.fn((_id: string, _text: string, opts?: { messageId?: string }) => {
      calls += 1;
      capturedMessageId = opts?.messageId ?? "";
      if (calls === 1) {
        return Promise.reject(
          new DaemonConnectionError("Transport closed (code 1006)", "DAEMON_CONNECTION_LOST"),
        );
      }
      return new Promise<void>((_resolve, reject) => {
        rejectSecond = reject;
      });
    });
    const client = fakeRoutedClient(
      new Proxy(
        { sendMessage },
        {
          get(target, key) {
            if (typeof key === "symbol" || key === "then") return undefined;
            if (key in target) return target[key as keyof typeof target];
            return idle();
          },
        },
      ),
    );
    const thread = {
      id: "t-reconcile-focus",
      provider: "claude",
      model: "haiku",
      status: "idle",
      title: "Focus check",
      cwd: "/repo",
    } as unknown as Thread;

    const container = mountComposer({
      thread,
      client,
      optimistic,
      catalog: [entry("claude", "Claude")],
    });
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    textarea.value = "hello draft";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() =>
      expect(container.textContent).toContain("Connection to ren server was lost."),
    );
    const dismissBtn = container.querySelector<HTMLButtonElement>("[data-notice-dismiss]")!;
    dismissBtn.focus();
    expect(document.activeElement).toBe(dismissBtn);

    optimistic.recordConfirmedIds("t-reconcile-focus", [capturedMessageId]);
    await vi.waitFor(() =>
      expect(container.textContent).not.toContain("Connection to ren server was lost."),
    );
    await Promise.resolve();
    expect(document.activeElement).toBe(textarea);
    expect(document.querySelector("[data-live-announce]")?.textContent?.trim()).toBe(
      "Message sent",
    );

    textarea.value = "second draft";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(rejectSecond).not.toBeNull());
    textarea.value = "new text while sending";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    rejectSecond!(
      new DaemonConnectionError("Transport closed (code 1006)", "DAEMON_CONNECTION_LOST"),
    );

    await vi.waitFor(() =>
      expect(
        [...container.querySelectorAll<HTMLButtonElement>("button")].find(
          (b) => b.textContent?.trim() === "Restore to draft",
        ),
      ).toBeTruthy(),
    );
    const restoreBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Restore to draft",
    )!;
    restoreBtn.focus();
    restoreBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    const repeatEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    textarea.dispatchEvent(repeatEnter);
    expect(repeatEnter.defaultPrevented).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    optimistic.dispose();
  });

  it("preserves draft text while updating composer chrome on live locale switch", async () => {
    const thread = {
      id: "t-locale-switch",
      provider: "claude",
      model: "haiku",
      status: "idle",
      title: "Locale thread",
      cwd: "/repo",
    } as unknown as Thread;

    const container = mountComposer({
      thread,
      catalog: [entry("claude", "Claude")],
    });
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    const submitBtn = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;

    textarea.value = "unsent draft content";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    const englishPlaceholder = textarea.placeholder;
    const englishSubmitLabel = submitBtn().getAttribute("aria-label");

    try {
      const switched = await setLocale("en-XA");
      expect(switched.ok).toBe(true);
      await Promise.resolve();
      expect(textarea.value).toBe("unsent draft content");
      expect(textarea.placeholder).not.toBe(englishPlaceholder);
      expect(submitBtn().getAttribute("aria-label")).not.toBe(englishSubmitLabel);
    } finally {
      await setLocale("en");
    }

    expect(textarea.value).toBe("unsent draft content");
    expect(textarea.placeholder).toBe(englishPlaceholder);
    expect(submitBtn().getAttribute("aria-label")).toBe(englishSubmitLabel);
  });

  it("dismisses a dictation error without discarding a recoverable failed send", async () => {
    let rejectSend: ((err: Error) => void) | null = null;
    const client = fakeRoutedClient(
      new Proxy(
        {
          sendMessage: vi.fn(
            () =>
              new Promise<never>((_resolve, reject) => {
                rejectSend = reject;
              }),
          ),
          subscribeDictationEvents: () => () => {},
          cancelDictationStream: vi.fn(async () => {}),
        },
        {
          get(target, key) {
            if (typeof key === "symbol" || key === "then") return undefined;
            if (key in target) return target[key as keyof typeof target];
            return idle();
          },
        },
      ),
    );
    const thread = {
      id: "t-dictation-failed-send",
      provider: "claude",
      model: "haiku",
      status: "idle",
      title: "Dictation dismiss check",
      cwd: "/repo",
    } as unknown as Thread;

    const prevSecure = Object.getOwnPropertyDescriptor(window, "isSecureContext");
    const prevMediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
    const prevAudioContext = Object.getOwnPropertyDescriptor(window, "AudioContext");
    Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => {
          throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
        }),
      },
    });
    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      value: class {
        resume = vi.fn(async () => {});
        close = vi.fn(async () => {});
      },
    });

    try {
      const container = mountComposer({
        thread,
        client,
        catalog: [entry("claude", "Claude")],
      });
      const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
      textarea.value = "unsent recoverable message";
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      flush();
      container
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

      await vi.waitFor(() => expect(rejectSend).not.toBeNull());
      textarea.value = "newer draft";
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      flush();
      rejectSend!(new Error("Send failed"));

      await vi.waitFor(() =>
        expect(
          [...container.querySelectorAll<HTMLButtonElement>("button")].some(
            (b) => b.textContent?.trim() === "Restore to draft",
          ),
        ).toBe(true),
      );

      const micBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Dictate"]')!;
      micBtn.click();

      await vi.waitFor(() =>
        expect(container.textContent).toContain("Microphone access is blocked."),
      );
      expect(
        [...container.querySelectorAll<HTMLButtonElement>("button")].some(
          (b) => b.textContent?.trim() === "Restore to draft",
        ),
      ).toBe(false);

      container.querySelector<HTMLButtonElement>("[data-notice-dismiss]")!.click();
      flush();

      await vi.waitFor(() =>
        expect(container.textContent).toContain("Couldn't send the previous message."),
      );
      const restoreBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent?.trim() === "Restore to draft",
      )!;
      expect(restoreBtn).toBeTruthy();
      restoreBtn.click();
      flush();
      expect(textarea.value).toContain("unsent recoverable message");
    } finally {
      if (prevSecure) Object.defineProperty(window, "isSecureContext", prevSecure);
      else Reflect.deleteProperty(window, "isSecureContext");
      if (prevMediaDevices) Object.defineProperty(navigator, "mediaDevices", prevMediaDevices);
      else Reflect.deleteProperty(navigator, "mediaDevices");
      if (prevAudioContext) Object.defineProperty(window, "AudioContext", prevAudioContext);
      else Reflect.deleteProperty(window, "AudioContext");
    }
  });

  it("appends plain visual drafts via ComposerHandle, preserves indentation and @mentions on send, focuses caret at end, and rejects offline, held, archived, or full drafts", async () => {
    let handle: ComposerHandle | null = null;
    const sendMessage = vi.fn(async () => ({ messageId: "m-1" }));
    const client = fakeRoutedClient(
      new Proxy(
        { sendMessage },
        {
          get(target, key) {
            if (typeof key === "symbol" || key === "then") return undefined;
            if (key in target) return target[key as keyof typeof target];
            return idle();
          },
        },
      ),
    );
    const active = {
      id: "t-draft",
      provider: "claude",
      model: "haiku",
      status: "idle",
      title: "Visual draft",
      cwd: "/repo",
    } as unknown as Thread;
    const alphaId = "00010000-0000-4000-8000-0000000000aa";
    const alphaThread = {
      id: alphaId,
      provider: "claude",
      model: "haiku",
      status: "idle",
      title: "Alpha",
      cwd: "/repo",
    } as unknown as Thread;
    const [thread, setThread] = createSignal<Thread | null>(active);
    const [held, setHeld] = createSignal(false);
    const [connState, setConnState] = createSignal<"connected" | "reconnecting" | "error">(
      "connected",
    );

    localStorage.setItem(
      "ren.drafts.v1",
      JSON.stringify({ "t-draft": `   ask [@Alpha](thread://${alphaId})  ` }),
    );

    try {
      host = document.createElement("div");
      document.body.append(host);
      dispose = render(
        () => (
          <Composer
            client={client}
            dictationClient={client}
            clientEpoch={1}
            thread={thread()}
            threads={thread() ? [thread()!, alphaThread] : [alphaThread]}
            locations={[]}
            unreadThreadIds={new Set()}
            workingThreadIds={new Set()}
            connState={connState()}
            optimistic={createOptimisticStore()}
            creating={false}
            held={held()}
            newThread={null}
            harnessCatalog={[entry("claude", "Claude")]}
            profiles={[]}
            harnessPrefs={{}}
            onHarnessSwitched={() => {}}
            onHeightChange={() => {}}
            handleRef={(next) => (handle = next)}
            readSentPrompts={() => null}
            onEngage={() => {}}
          />
        ),
        host,
      );

      const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
      expect(textarea.value).toBe("   ask @Alpha  ");
      expect(handle!.canAppendDraft("t-draft", "Keep spring glide.")).toBe(true);
      expect(handle!.canAppendDraft("t-other", "nope")).toBe(false);
      expect(handle!.appendDraft("t-other", "nope")).toBe(false);

      expect(handle!.appendDraft("t-draft", "Keep spring glide.")).toBe(true);
      flush();
      expect(textarea.value).toBe("   ask @Alpha  \n\nKeep spring glide.");
      expect(document.activeElement).toBe(textarea);
      expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([
        textarea.value.length,
        textarea.value.length,
      ]);

      setConnState("reconnecting");
      flush();
      expect(handle!.canAppendDraft("t-draft", "blocked offline")).toBe(false);
      expect(handle!.appendDraft("t-draft", "blocked offline")).toBe(false);
      setConnState("error");
      flush();
      expect(handle!.canAppendDraft("t-draft", "blocked error")).toBe(false);
      setConnState("connected");

      setHeld(true);
      flush();
      expect(handle!.canAppendDraft("t-draft", "blocked while held")).toBe(false);
      expect(handle!.appendDraft("t-draft", "blocked while held")).toBe(false);
      setHeld(false);

      setThread({ ...active, archivedAt: "2026-01-01T00:00:00Z" } as unknown as Thread);
      flush();
      expect(handle!.canAppendDraft("t-draft", "blocked when archived")).toBe(false);
      expect(handle!.appendDraft("t-draft", "blocked when archived")).toBe(false);
      setThread(active);
      flush();

      host
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      expect(sendMessage).toHaveBeenCalledWith(
        "t-draft",
        `ask [@Alpha](thread://${alphaId})  \n\nKeep spring glide.`,
        expect.any(Object),
      );

      const huge = "x".repeat(32_770);
      textarea.value = huge;
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      flush();
      expect(handle!.canAppendDraft("t-draft", "overflow")).toBe(false);
      expect(handle!.appendDraft("t-draft", "overflow")).toBe(false);
      expect(textarea.value).toBe(huge);
    } finally {
      localStorage.removeItem("ren.drafts.v1");
    }
  });

  it("anchors suggestion popovers above visible queue/prompt cards with tight-viewport fallback", () => {
    const column = document.createElement("div");
    const emptyQueue = document.createElement("div");
    emptyQueue.setAttribute("data-queue-empty", "true");
    emptyQueue.getBoundingClientRect = () => new DOMRect(100, 620, 600, 40);

    const queueZone = document.createElement("div");
    queueZone.getBoundingClientRect = () => new DOMRect(100, 680, 600, 62);
    const queueSurface = document.createElement("div");
    queueSurface.setAttribute("data-queue-surface", "");
    queueSurface.getBoundingClientRect = () => new DOMRect(100, 660, 600, 82);
    queueZone.append(queueSurface);

    const card = document.createElement("form");
    card.getBoundingClientRect = () => new DOMRect(100, 750, 600, 100);

    column.append(emptyQueue, queueZone, card);
    expect(composerAnchorRect(card)).toEqual({
      left: 100,
      top: 660,
      width: 600,
      height: 190,
    });

    queueZone.getBoundingClientRect = () => new DOMRect(100, 668, 600, 74);
    queueSurface.getBoundingClientRect = () => new DOMRect(100, 680, 600, 62);
    expect(composerAnchorRect(card)).toEqual({
      left: 100,
      top: 668,
      width: 600,
      height: 182,
    });

    queueZone.remove();
    expect(composerAnchorRect(card)).toEqual({
      left: 100,
      top: 750,
      width: 600,
      height: 100,
    });

    const resting = placeMentions({
      anchor: { left: -1, top: -1, width: 600, height: 100 },
      panel: { left: -1, width: 600, height: 140 },
      bounds: { width: 598, height: 98 },
      viewport: { left: -101, top: -751, width: 1440, height: 900 },
      safeTop: 0,
    });
    expect(resting.bottom).toBeUndefined();
    expect(resting.maxHeight).toBe(280);

    const stacked = placeMentions({
      anchor: { left: -1, top: -91, width: 600, height: 190 },
      panel: { left: -1, width: 600, height: 140 },
      bounds: { width: 598, height: 98 },
      viewport: { left: -101, top: -751, width: 1440, height: 900 },
      safeTop: 0,
    });
    expect(stacked.bottom).toBe(197);
    expect(stacked.maxHeight).toBe(280);

    const tight = placeMentions({
      anchor: { left: -1, top: -91, width: 600, height: 190 },
      panel: { left: -1, width: 600, height: 140 },
      bounds: { width: 598, height: 98 },
      viewport: { left: -101, top: -170, width: 390, height: 320 },
      safeTop: 0,
    });
    expect(tight.bottom).toBeUndefined();
    expect(tight.maxHeight).toBe(149);
  });

  it("repositions an open suggestion popover live on queue insertion, collapsed peek, and dispatch", async () => {
    const frames = stubFrames();
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    host = document.createElement("div");
    document.body.append(host);

    const column = document.createElement("div");
    const card = document.createElement("form");
    card.getBoundingClientRect = () => new DOMRect(100, 750, 600, 100);
    Object.defineProperty(card, "clientLeft", { configurable: true, value: 1 });
    Object.defineProperty(card, "clientTop", { configurable: true, value: 1 });
    Object.defineProperty(card, "clientWidth", { configurable: true, value: 598 });
    Object.defineProperty(card, "clientHeight", { configurable: true, value: 98 });

    const inputWrap = document.createElement("div");
    const textarea = document.createElement("textarea");
    inputWrap.append(textarea);
    card.append(inputWrap);
    column.append(card);
    host.append(column);

    dispose = render(
      () => (
        <Popover
          when={true}
          anchor={() => ({
            element: textarea,
            rect: () => composerAnchorRect(card),
            observe: (schedule) => observeComposerAnchor(card, schedule),
          })}
          place={placeMentions}
          motion="none"
          onClose={() => {}}
        >
          {() => <div>Suggestion</div>}
        </Popover>
      ),
      card,
    );
    flush();

    const panel = must(card.querySelector<HTMLElement>("[data-popover]") ?? undefined, "popover");
    Object.defineProperty(panel, "offsetParent", { configurable: true, value: card });
    Object.defineProperty(panel, "offsetWidth", { configurable: true, value: 600 });
    Object.defineProperty(panel, "offsetHeight", { configurable: true, value: 140 });
    expect(panel.style.bottom).toBe("");

    const queueZone = document.createElement("div");
    queueZone.getBoundingClientRect = () => new DOMRect(100, 680, 600, 62);
    const queueSurface = document.createElement("div");
    queueSurface.setAttribute("data-queue-surface", "");
    queueSurface.getBoundingClientRect = () => new DOMRect(100, 680, 600, 62);
    queueZone.append(queueSurface);
    column.insertBefore(queueZone, card);
    await Promise.resolve();
    frames.flush();
    expect(panel.style.bottom).toBe("177px");

    queueZone.getBoundingClientRect = () => new DOMRect(100, 668, 600, 74);
    queueZone.setAttribute("data-peek-count", "2");
    await Promise.resolve();
    frames.flush();
    expect(panel.style.bottom).toBe("189px");

    queueZone.setAttribute("data-queue-empty", "true");
    await Promise.resolve();
    frames.flush();
    expect(panel.style.bottom).toBe("");
  });

  it("ignores mobile drawer drags starting on composer controls so thumb rolls submit Send while canvas swipes still open the drawer", async () => {
    const onSubmit = vi.fn(async () => {});
    const composerMount = mountComposer({
      draft: newThreadDraft(onSubmit),
      initialText: "hello",
      catalog: [entry("claude", "Claude")] as unknown as ComposerProps["harnessCatalog"],
    });
    const shell = document.createElement("div");
    const aside = document.createElement("aside");
    const main = document.createElement("main");
    const canvas = document.createElement("div");
    main.append(canvas, composerMount);
    shell.append(aside, main);
    document.body.append(shell);
    host = shell;

    let drawerOpen = false;
    const onOpen = vi.fn(() => {
      drawerOpen = true;
    });
    const onOpenCommit = vi.fn();

    const binding = bindMobileDrawerDrag({
      shellEl: shell,
      mainEl: main,
      asideEl: aside,
      getScrimEl: () => undefined,
      isDrawer: () => true,
      isEnabled: () => true,
      isOpen: () => drawerOpen,
      onOpen,
      onClose: () => {
        drawerOpen = false;
      },
      onOpenCommit,
    });
    onTestFinished(() => binding.dispose());

    const sendBtn = must(
      composerMount.querySelector<HTMLButtonElement>('button[type="submit"]') ?? undefined,
      "send button",
    );
    const sendIcon = must(sendBtn.querySelector("svg") ?? undefined, "send icon");
    const firePointer = (
      target: Element,
      type: string,
      x: number,
      y: number,
      pointerId: number,
    ) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(ev, {
        pointerId,
        isPrimary: true,
        pointerType: "touch",
        button: 0,
        clientX: x,
        clientY: y,
      });
      target.dispatchEvent(ev);
    };

    firePointer(sendIcon, "pointerdown", 340, 480, 1);
    firePointer(sendIcon, "pointermove", 356, 480, 1);
    firePointer(sendIcon, "pointerup", 356, 480, 1);
    expect([
      aside.dataset.swiping,
      onOpen.mock.calls.length,
      onOpenCommit.mock.calls.length,
    ]).toEqual([undefined, 0, 0]);

    sendBtn.click();
    await Promise.resolve();
    expect(onSubmit).toHaveBeenCalledTimes(1);

    firePointer(canvas, "pointerdown", 40, 220, 2);
    firePointer(canvas, "pointermove", 220, 220, 2);
    firePointer(canvas, "pointerup", 220, 220, 2);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("keeps picker backdrop dismissal from focusing the blurred textarea or deactivating on pointerdown before release", async () => {
    const composerMount = mountComposer({
      draft: newThreadDraft(async () => {}),
      catalog: [entry("claude", "Claude")] as unknown as ComposerProps["harnessCatalog"],
    });
    const textarea = must(
      composerMount.querySelector<HTMLTextAreaElement>("textarea[data-composer-input]") ??
        undefined,
      "textarea",
    );
    const modelBtn = must(
      composerMount.querySelector<HTMLButtonElement>('[data-picker-trigger="model"]') ?? undefined,
      "model trigger",
    );
    const dismissViaBackdrop = () => {
      const backdrop = must(
        document.querySelector<HTMLElement>('[data-popover-backdrop][data-active="true"]') ??
          undefined,
        "active popover backdrop",
      );
      backdrop.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
      flush();
      expect(backdrop.getAttribute("data-active")).toBe("true");
      expect(
        document.querySelector('[data-picker-popover="model"]:not([aria-hidden="true"])'),
      ).not.toBeNull();
      backdrop.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }),
      );
      backdrop.click();
      flush();
    };

    textarea.blur();
    modelBtn.click();
    await vi.waitFor(() =>
      expect(
        document.querySelector('[data-picker-popover="model"]')?.contains(document.activeElement),
      ).toBe(true),
    );
    dismissViaBackdrop();
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(document.activeElement).toBe(modelBtn);
    expect(document.activeElement).not.toBe(textarea);

    textarea.focus();
    modelBtn.click();
    await vi.waitFor(() =>
      expect(
        document.querySelector('[data-picker-popover="model"]')?.contains(document.activeElement),
      ).toBe(true),
    );
    dismissViaBackdrop();
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(document.activeElement).toBe(textarea);
  });
});
