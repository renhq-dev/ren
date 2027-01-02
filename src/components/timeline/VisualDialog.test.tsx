import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { actionFailure, clearActionFailures } from "../../lib/actionFailure";
import * as clipboard from "../../lib/platform/clipboard";
import { createAppOverlayStore } from "../../lib/shell/appOverlays";
import { setSurface } from "../../lib/surface";
import { must } from "../../test/assert";
import { stubMatchMedia } from "../../test/domStubs";
import type { VisualDialogTarget, VisualDraftRequest } from "../../lib/visuals/visualInteract";
import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { asHostId, contentHostId } from "../../lib/daemon/hostRef";
import { setVisualDialogHandler, setVisualDraftHandler } from "../../lib/visuals/visualInteract";
import { visualDocs } from "../../lib/visuals/visualStore";
import { VisualDialog } from "./VisualDialog";
import { VisualFrame } from "./VisualFrame";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("closes a pending visual and restores the opener on keyboard and pointer reopens", async () => {
  const opener = document.createElement("button");
  opener.style.position = "fixed";
  document.body.append(opener);
  opener.focus();
  const overlays = createAppOverlayStore();
  const open = (byKeyboard: boolean) =>
    overlays.openVisualDialog({
      title: "Latency",
      path: "/v/latency.html",
      hostId: null,
      byKeyboard,
      returnFocus: () => opener,
    });
  opener.onclick = () => open(false);
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const escape = () =>
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  const content = document.createDocumentFragment();
  content.append("Latency");
  const peek = vi.spyOn(visualDocs, "peek").mockReturnValue({
    kind: "hit",
    doc: { mode: "static", template: null, visual: { css: "", content } },
  });
  try {
    dispose = render(
      () => (
        <VisualDialog
          target={overlays.visualDialog()}
          isMobile={false}
          onClose={overlays.closeVisualDialog}
        />
      ),
      host,
    );
    open(true);
    flushSync();
    expect(dialog()?.querySelector("button")).toBeTruthy();
    escape();
    await vi.waitFor(() => {
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(opener);
    });
    for (const keyboard of [false, true]) {
      if (keyboard) open(true);
      else opener.click();
      flushSync();
      await vi.waitFor(() => {
        expect(dialog()?.querySelector("[data-shadow-focus]")?.shadowRoot?.textContent).toContain(
          "Latency",
        );
        expect(dialog()?.contains(document.activeElement)).toBe(true);
      });
      if (keyboard) escape();
      else dialog()!.querySelector<HTMLButtonElement>("button")!.click();
      flushSync();
      await vi.waitFor(() => {
        expect(dialog()).toBeNull();
        expect(document.activeElement).toBe(opener);
      });
    }
  } finally {
    peek.mockRestore();
  }
});

it("resolves the visual's content to the host it was read from", () => {
  const readFile = () => new Promise<never>(() => {});
  const [target, setTarget] = createSignal<VisualDialogTarget>({
    title: "Remote",
    path: "/v/a.html",
    hostId: "srv_gpu",
    readFile,
  });
  vi.stubGlobal("fetch", () => new Promise<never>(() => {}));
  dispose = render(
    () => <VisualDialog target={target()} isMobile={false} onClose={() => {}} />,
    host,
  );
  const contentHost = () =>
    contentHostId(document.querySelector('[role="dialog"] [aria-busy="true"]'));

  expect(contentHost()).toBe("srv_gpu");
  setTarget({ title: "Local", path: "/v/b.html", hostId: null });
  flushSync();
  expect(contentHost()).toBeNull();
});

it("keeps an interactive iframe inert and untabbable until verified handshake, and revokes on reload", async () => {
  const html =
    '<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'"></head><body><script>console.log("hi")</script><button>Go</button><script id="ren-visual-bridge">(function(){var T="__TOK__";})();</script></body></html>';
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw, "https://ren.test");
      const token = url.searchParams.get("token") ?? "";
      return new Response(html.replace("__TOK__", token), {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }),
  );
  dispose = render(
    () => (
      <VisualDialog
        target={{ title: "Interactive", path: "/v/interactive.html", hostId: null }}
        isMobile={false}
        onClose={() => {}}
      />
    ),
    host,
  );
  const iframe = await vi.waitFor(() => {
    const el = document.querySelector<HTMLIFrameElement>('[role="dialog"] iframe');
    expect(el).not.toBeNull();
    return el!;
  });
  const src = iframe.getAttribute("src") ?? "";
  const token =
    /var T="([^"]+)"/.exec(iframe.getAttribute("srcdoc") ?? "")?.[1] ??
    new URL(src, "https://ren.test").searchParams.get("token") ??
    "";
  expect(token).not.toBe("");
  expect(iframe.tabIndex).toBe(-1);
  expect(iframe.hasAttribute("inert")).toBe(true);

  iframe.dispatchEvent(new Event("load"));
  flushSync();
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(iframe.tabIndex).toBe(-1);
  expect(iframe.hasAttribute("inert")).toBe(true);

  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "null",
      source: iframe.contentWindow,
      data: { type: "ren-visual:ready", token },
    }),
  );
  flushSync();
  await vi.waitFor(() => {
    expect(iframe.tabIndex).toBe(0);
    expect(iframe.hasAttribute("inert")).toBe(false);
  });

  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "null",
      source: iframe.contentWindow,
      data: { type: "ren-visual:focus", token, focused: true },
    }),
  );
  flushSync();
  expect(iframe.getAttribute("data-focus-visible")).toBeNull();

  iframe.focus();
  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "null",
      source: iframe.contentWindow,
      data: { type: "ren-visual:focus", token, focused: true },
    }),
  );
  flushSync();
  expect(iframe.getAttribute("data-focus-visible")).toBe("true");

  document.querySelector<HTMLButtonElement>('[role="dialog"] [data-dialog-close]')!.focus();
  flushSync();
  expect(iframe.getAttribute("data-focus-visible")).toBeNull();

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  iframe.focus();
  iframe.dispatchEvent(new FocusEvent("focus"));
  flushSync();
  expect(iframe.getAttribute("data-focus-visible")).toBe("true");

  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "null",
      source: iframe.contentWindow,
      data: { type: "ren-visual:focus", token, focused: false },
    }),
  );
  flushSync();
  expect(iframe.getAttribute("data-focus-visible")).toBeNull();

  iframe.focus();
  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "null",
      source: iframe.contentWindow,
      data: { type: "ren-visual:focus", token, focused: true },
    }),
  );
  flushSync();
  expect(iframe.getAttribute("data-focus-visible")).toBe("true");

  iframe.dispatchEvent(new Event("load"));
  flushSync();
  await vi.waitFor(() => {
    expect(iframe.tabIndex).toBe(-1);
    expect(iframe.hasAttribute("inert")).toBe(true);
    expect(iframe.getAttribute("data-focus-visible")).toBeNull();
  });
});

it("keeps StaticVisual as a non-button figure with a distinct Open visual button", () => {
  const onOpen = vi.fn();
  const clearHandler = setVisualDialogHandler(onOpen);
  const content = document.createDocumentFragment();
  const body = document.createElement("div");
  body.textContent = "Chart";
  content.append(body);
  const peekSpy = vi.spyOn(visualDocs, "peek").mockReturnValue({
    kind: "hit",
    doc: { mode: "static", template: null, visual: { css: "", content } },
  });
  try {
    dispose = render(() => <VisualFrame title="Latency chart" path="/v/chart.html" />, host);
    const figure = host.querySelector<HTMLElement>('[role="figure"]')!;
    expect(figure).not.toBeNull();
    expect(figure.textContent).toContain("Latency chart");
    expect(figure.getAttribute("tabindex")).toBeNull();
    expect(figure.getAttribute("role")).toBe("figure");
    const openBtn = figure.querySelector<HTMLButtonElement>(
      'button[aria-label="Open visual Latency chart"]',
    )!;
    expect(openBtn).not.toBeNull();
    expect(openBtn.getAttribute("data-tooltip")).toBe("Open visual");
    openBtn.click();
    flushSync();
    expect(onOpen).toHaveBeenCalledTimes(1);
    const target = must(onOpen.mock.calls[0], "onOpen call")[0] as VisualDialogTarget;
    expect(target.path).toBe("/v/chart.html");
    expect(target.returnFocus?.()).toBe(openBtn);
  } finally {
    clearHandler();
    peekSpy.mockRestore();
  }
});

it("reveals the frame on ready before load and announces copy success or failure", async () => {
  clearActionFailures();
  const copySpy = vi.spyOn(clipboard, "copyText");
  const html =
    '<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'"></head><body><script>console.log("hi")</script><script id="ren-visual-bridge">(function(){var T="__TOK__";})();</script></body></html>';
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw, "https://ren.test");
      const token = url.searchParams.get("token") ?? "";
      return new Response(html.replace("__TOK__", token), {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }),
  );
  try {
    dispose = render(
      () => (
        <VisualDialog
          target={{ title: "Copy visual", path: "/v/copy.html", hostId: null }}
          isMobile={false}
          onClose={() => {}}
        />
      ),
      host,
    );
    const iframe = await vi.waitFor(() => {
      const el = document.querySelector<HTMLIFrameElement>('[role="dialog"] iframe');
      expect(el).not.toBeNull();
      return el!;
    });
    const src = iframe.getAttribute("src") ?? "";
    const token =
      /var T="([^"]+)"/.exec(iframe.getAttribute("srcdoc") ?? "")?.[1] ??
      new URL(src, "https://ren.test").searchParams.get("token") ??
      "";
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "null",
        source: iframe.contentWindow,
        data: { type: "ren-visual:ready", token },
      }),
    );
    flushSync();

    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(iframe.hasAttribute("inert")).toBe(false);
    expect(iframe.tabIndex).toBe(0);

    copySpy.mockResolvedValueOnce(true);
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "null",
        source: iframe.contentWindow,
        data: { type: "ren-visual:copy-text", token, text: "hello" },
      }),
    );
    flushSync();
    await vi.waitFor(() => {
      expect(document.querySelector("[data-live-announce]")?.textContent?.trim()).toBe("Copied");
    });

    copySpy.mockResolvedValueOnce(false);
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "null",
        source: iframe.contentWindow,
        data: { type: "ren-visual:copy-text", token, text: "hello" },
      }),
    );
    flushSync();
    await vi.waitFor(() => {
      expect(actionFailure()).toBe("Couldn't copy");
    });
  } finally {
    clearActionFailures();
    copySpy.mockRestore();
  }
});

it("syncs Black surface into interactive iframe srcdoc before scripts and posts live surface updates after handshake", async () => {
  const { injectVisualBridge, VISUAL_CSP } = await import("../../lib/visuals/visualBridge");
  const raw =
    '<!DOCTYPE html><html><head><style id="ren-visual-theme">:root{--bg:#1a1f26}</style></head><body><script>1</script></body></html>';
  document.documentElement.style.setProperty("--bg-raised", "#0f1217");
  document.documentElement.style.setProperty("--bg-group-card", "#151920");
  setSurface("amoled", null);
  flushSync();
  visualDocs.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const token = new URL(rawUrl, "https://ren.test").searchParams.get("token") ?? "";
      return new Response(injectVisualBridge(raw, token), {
        status: 200,
        headers: {
          "content-type": "text/html",
          "Content-Security-Policy": VISUAL_CSP,
        },
      });
    }),
  );
  try {
    dispose = render(
      () => (
        <VisualDialog
          target={{ title: "Themed interactive", path: "/v/themed-live.html", hostId: null }}
          isMobile={false}
          onClose={() => {}}
        />
      ),
      host,
    );
    const iframe = await vi.waitFor(() => {
      const el = document.querySelector<HTMLIFrameElement>('[role="dialog"] iframe');
      expect(el).not.toBeNull();
      return el!;
    });
    const srcdoc = iframe.getAttribute("srcdoc") ?? "";
    const token = /var T="([^"]+)"/.exec(srcdoc)?.[1] ?? "";
    const surfaceStyleIdx = srcdoc.indexOf(
      '<style id="ren-visual-surface">:root{--bg:#0f1217;--surface:#151920;}</style>',
    );
    expect(surfaceStyleIdx).toBeGreaterThan(srcdoc.indexOf('id="ren-visual-theme"'));
    expect(srcdoc.indexOf("<script>1</script>")).toBeGreaterThan(surfaceStyleIdx);

    const postSpy = vi.fn();
    Object.defineProperty(iframe, "contentWindow", {
      configurable: true,
      value: { postMessage: postSpy },
    });

    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "null",
        source: iframe.contentWindow,
        data: { type: "ren-visual:ready", token },
      }),
    );
    flushSync();
    await vi.waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        {
          type: "ren-visual:surface",
          token,
          surface: "amoled",
          vars: { "--bg": "#0f1217", "--surface": "#151920" },
        },
        "*",
      );
    });

    setSurface("slate", null);
    flushSync();
    await vi.waitFor(() => {
      expect(postSpy).toHaveBeenLastCalledWith(
        { type: "ren-visual:surface", token, surface: "slate", vars: null },
        "*",
      );
    });
  } finally {
    document.documentElement.style.removeProperty("--bg-raised");
    document.documentElement.style.removeProperty("--bg-group-card");
    setSurface("slate", null);
    flushSync();
    visualDocs.clear();
  }
});

it("dispatches inline [data-ren-draft] clicks from VisualFrame with thread provenance without opening VisualDialog", () => {
  const onOpen = vi.fn();
  const onDraft = vi.fn();
  const clearDialog = setVisualDialogHandler(onOpen);
  const clearDraft = setVisualDraftHandler(onDraft);
  const content = document.createDocumentFragment();
  const btn = document.createElement("button");
  btn.type = "button";
  btn.setAttribute("data-ren-draft", "Use Balanced (32px row).");
  flushSync();
  btn.textContent = "Use Balanced";
  content.append(btn);
  const peekSpy = vi.spyOn(visualDocs, "peek").mockReturnValue({
    kind: "hit",
    doc: { mode: "static", template: null, visual: { css: "", content } },
  });
  const shadowClicks = new WeakMap<ShadowRoot, (event: Event) => void>();
  const origAdd = ShadowRoot.prototype.addEventListener;
  const addSpy = vi.spyOn(ShadowRoot.prototype, "addEventListener").mockImplementation(function (
    this: ShadowRoot,
    type,
    listener,
    options,
  ) {
    if (type === "click" && typeof listener === "function") {
      shadowClicks.set(this, listener);
    }
    return origAdd.call(this, type, listener, options);
  });
  try {
    dispose = render(
      () => <VisualFrame title="Density" path="/v/options.html" draftThreadId="t-active" />,
      host,
    );
    const shadowHost = host.querySelector<HTMLElement>("[data-shadow-focus]")!;
    const root = shadowHost.shadowRoot!;
    const shadowBtn = root.querySelector<HTMLButtonElement>("button[data-ren-draft]")!;
    shadowBtn.dispatchEvent(
      new MouseEvent("click", { bubbles: true, composed: true, cancelable: true }),
    );
    expect(onDraft).not.toHaveBeenCalled();

    const preventDefault = vi.fn();
    shadowClicks.get(root)!({
      isTrusted: true,
      button: 0,
      defaultPrevented: false,
      composedPath: () => [shadowBtn, root, shadowHost],
      preventDefault,
    } as unknown as Event);

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onDraft).toHaveBeenCalledTimes(1);
    expect(onDraft).toHaveBeenCalledWith({
      text: "Use Balanced (32px row).",
      threadId: "t-active",
      fromDialog: false,
    });
    expect(onOpen).not.toHaveBeenCalled();

    const openBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Open visual Density"]',
    )!;
    openBtn.click();
    flushSync();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect((must(onOpen.mock.calls[0])[0] as VisualDialogTarget).threadId).toBe("t-active");
  } finally {
    addSpy.mockRestore();
    clearDialog();
    clearDraft();
    peekSpy.mockRestore();
  }
});

it("routes [data-ren-draft] from interactive and expanded static VisualDialog through production addVisualDraft and respects restoreFocus={false}", async () => {
  const opener = document.createElement("button");
  opener.textContent = "Open visual";
  const targetInput = document.createElement("textarea");
  host.append(opener, targetInput);
  opener.focus();

  const html =
    '<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'"></head><body><script>1</script><script id="ren-visual-bridge">(function(){var T="__TOK__";})();</script></body></html>';
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const token = new URL(raw, "https://ren.test").searchParams.get("token") ?? "";
      return new Response(html.replace("__TOK__", token), {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }),
  );

  const overlays = createAppOverlayStore();
  overlays.openVisualDialog({
    title: "Explorer",
    path: "/v/explorer.html",
    hostId: null,
    threadId: "t-active",
    returnFocus: () => opener,
  });

  const received: VisualDraftRequest[] = [];
  const clearDraft = setVisualDraftHandler((request) => {
    received.push(request);
    if (request.fromDialog) overlays.closeVisualDialog({ restoreFocus: false });
    targetInput.focus();
  });

  const staticContent = document.createDocumentFragment();
  const staticBtn = document.createElement("button");
  staticBtn.type = "button";
  staticBtn.setAttribute("data-ren-draft", "Use Compact.");
  flushSync();
  staticBtn.textContent = "Use Compact";
  staticContent.append(staticBtn);
  const staticShadowClicks = new WeakMap<ShadowRoot, (event: Event) => void>();
  const origStaticAdd = ShadowRoot.prototype.addEventListener;
  const staticAddSpy = vi
    .spyOn(ShadowRoot.prototype, "addEventListener")
    .mockImplementation(function (this: ShadowRoot, type, listener, options) {
      if (type === "click" && typeof listener === "function") {
        staticShadowClicks.set(this, listener);
      }
      return origStaticAdd.call(this, type, listener, options);
    });

  try {
    dispose = render(
      () => (
        <VisualDialog
          target={overlays.visualDialog()}
          isMobile={false}
          restoreFocus={overlays.visualDialogRestoreFocus()}
          onClose={() => overlays.closeVisualDialog()}
        />
      ),
      host,
    );

    const iframe = await vi.waitFor(() => {
      const el = document.querySelector<HTMLIFrameElement>('[role="dialog"] iframe');
      expect(el).not.toBeNull();
      return el!;
    });
    const src = iframe.getAttribute("src") ?? "";
    const token =
      /var T="([^"]+)"/.exec(iframe.getAttribute("srcdoc") ?? "")?.[1] ??
      new URL(src, "https://ren.test").searchParams.get("token") ??
      "";

    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "null",
        source: iframe.contentWindow,
        data: { type: "ren-visual:ready", token },
      }),
    );
    flushSync();

    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "null",
        source: iframe.contentWindow,
        data: { type: "ren-visual:add-draft", token: "wrong-token", text: "ignored" },
      }),
    );
    flushSync();
    expect(received).toEqual([]);

    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "null",
        source: iframe.contentWindow,
        data: { type: "ren-visual:add-draft", token, text: "Use 14px inner gap." },
      }),
    );
    flushSync();

    await vi.waitFor(() => {
      expect(received).toEqual([
        { text: "Use 14px inner gap.", threadId: "t-active", fromDialog: true },
      ]);
    });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(overlays.visualDialog()).toBeNull();
    expect(document.activeElement).toBe(targetInput);

    const peekSpy = vi.spyOn(visualDocs, "peek").mockReturnValue({
      kind: "hit",
      doc: { mode: "static", template: null, visual: { css: "", content: staticContent } },
    });
    try {
      overlays.openVisualDialog({
        title: "Static dialog",
        path: "/v/static-dialog.html",
        hostId: null,
        threadId: "t-active",
        returnFocus: () => opener,
      });
      const { root, shadowBtn } = await vi.waitFor(() => {
        const shadowHost = document.querySelector<HTMLElement>(
          '[role="dialog"] [data-shadow-focus]',
        );
        const shadowRoot = shadowHost?.shadowRoot;
        const el = shadowRoot?.querySelector<HTMLButtonElement>("button[data-ren-draft]");
        expect(el).toBeTruthy();
        return { root: shadowRoot!, shadowBtn: el! };
      });
      staticShadowClicks.get(root)!({
        isTrusted: true,
        button: 0,
        defaultPrevented: false,
        composedPath: () => [shadowBtn, root],
        preventDefault: vi.fn(),
      } as unknown as Event);
      expect(received.at(-1)).toEqual({
        text: "Use Compact.",
        threadId: "t-active",
        fromDialog: true,
      });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      expect(overlays.visualDialog()).toBeNull();
      expect(document.activeElement).toBe(targetInput);
    } finally {
      peekSpy.mockRestore();
    }
  } finally {
    staticAddSpy.mockRestore();
    clearDraft();
  }
});

it("renders failed visual fetches as an unavailable card with Retry instead of Interactive prototype and recovers inline", async () => {
  const onOpen = vi.fn();
  const clearDialog = setVisualDialogHandler(onOpen);
  const content = document.createDocumentFragment();
  const body = document.createElement("div");
  body.textContent = "Workflow comparison table";
  content.append(body);
  const staticDoc = {
    mode: "static" as const,
    template: null,
    visual: { css: "", content },
  };
  let attempts = 0;
  const peekSpy = vi.spyOn(visualDocs, "peek").mockReturnValue({ kind: "miss", doc: undefined });
  const fetchSpy = vi.spyOn(visualDocs, "fetchDoc").mockImplementation(async () => {
    attempts += 1;
    return attempts === 1 ? null : staticDoc;
  });

  try {
    dispose = render(
      () => <VisualFrame title="ren vs Claude Code workflows" path="/v/comparison.html" />,
      host,
    );
    await vi.waitFor(() => {
      const status = host.querySelector<HTMLElement>('[role="status"]');
      expect(status).not.toBeNull();
      expect(status!.textContent).toContain("ren vs Claude Code workflows");
      expect(status!.textContent).toContain("Couldn't load visual");
    });
    expect(host.textContent).not.toContain("Interactive prototype");
    expect(onOpen).not.toHaveBeenCalled();

    const retryBtn = host.querySelector<HTMLButtonElement>("button")!;
    expect(retryBtn.textContent).toContain("Retry");
    retryBtn.focus();
    expect(document.activeElement).toBe(retryBtn);
    retryBtn.click();
    flushSync();

    await vi.waitFor(() => {
      const figure = host.querySelector<HTMLElement>('[role="figure"]');
      expect(figure).not.toBeNull();
      expect(figure!.textContent).toContain("ren vs Claude Code workflows");
      const openBtn = figure!.querySelector<HTMLButtonElement>(
        'button[aria-label="Open visual ren vs Claude Code workflows"]',
      );
      expect(openBtn).not.toBeNull();
      expect(document.activeElement).toBe(openBtn);
    });
    expect(attempts).toBe(2);
    expect(onOpen).not.toHaveBeenCalled();

    dispose();
    dispose = null;
    host.replaceChildren();
    let interactiveAttempts = 0;
    fetchSpy.mockImplementation(async () => {
      interactiveAttempts += 1;
      return interactiveAttempts === 1
        ? null
        : {
            mode: "interactive",
            template: null,
            visual: null,
          };
    });
    dispose = render(() => <VisualFrame title="Spring playground" path="/v/spring.html" />, host);
    const interactiveRetryBtn = await vi.waitFor(() => {
      const btn = host.querySelector<HTMLButtonElement>("button");
      expect(btn?.textContent).toContain("Retry");
      return btn!;
    });
    interactiveRetryBtn.focus();
    interactiveRetryBtn.click();
    flushSync();
    const card = await vi.waitFor(() => {
      const el = host.querySelector<HTMLButtonElement>("button");
      expect(el).not.toBeNull();
      expect(el!.textContent).toContain("Spring playground");
      expect(el!.textContent).toContain("Interactive prototype");
      expect(document.activeElement).toBe(el);
      return el!;
    });
    card.click();
    flushSync();
    expect(onOpen).toHaveBeenCalledTimes(1);

    dispose();
    dispose = null;
    host.replaceChildren();
    const outside = document.createElement("button");
    outside.textContent = "Outside";
    host.append(outside);
    let resolvePending: ((value: typeof staticDoc | null) => void) | null = null;
    let movedAttempts = 0;
    fetchSpy.mockImplementation(() => {
      movedAttempts += 1;
      if (movedAttempts === 1) return Promise.resolve(null);
      return new Promise((resolve) => {
        resolvePending = resolve;
      });
    });
    dispose = render(() => <VisualFrame title="Moved focus" path="/v/moved.html" />, host);
    const movedRetryBtn = await vi.waitFor(() => {
      const btn = host.querySelector<HTMLButtonElement>('[role="status"] button');
      expect(btn?.textContent).toContain("Retry");
      return btn!;
    });
    movedRetryBtn.focus();
    movedRetryBtn.click();
    flushSync();
    outside.focus();
    expect(document.activeElement).toBe(outside);
    resolvePending!(staticDoc);
    await vi.waitFor(() => {
      expect(host.querySelector('[role="figure"]')).not.toBeNull();
    });
    await new Promise((resolve) => queueMicrotask(() => resolve(undefined)));
    expect(document.activeElement).toBe(outside);
  } finally {
    clearDialog();
    peekSpy.mockRestore();
    fetchSpy.mockRestore();
  }
});

it.each([
  ["fragment", '<a href="#section">Section</a><p id="section">Recovered</p>'],
  ["plain", "<p>Recovered</p>"],
  ["interactive", "<canvas></canvas>"],
])("reclassifies a failed remote %s visual on dialog retry", async (name, body) => {
  const path = `/v/retry-${name}.html`;
  const hostId = asHostId("srv_mini");
  const bytes = new TextEncoder().encode(`<!doctype html><body>${body}</body>`);
  const readFile = vi
    .fn<NonNullable<VisualDialogTarget["readFile"]>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({
      kind: "text",
      bytes,
      mime: "text/html",
      size: bytes.length,
      path,
      modifiedAt: "",
    });
  expect(await visualDocs.fetchDoc(path, undefined, { hostId, readFile })).toBeNull();
  const target = { path, hostId, readFile, title: "Chart", interactive: name !== "interactive" };
  dispose = render(
    () => <VisualDialog target={target} isMobile={false} onClose={() => {}} />,
    host,
  );
  const retry = await vi.waitFor(() =>
    must(
      Array.from(document.querySelectorAll("button")).find(
        (button) => button.textContent === "Retry",
      ),
    ),
  );
  expect(readFile).toHaveBeenCalledTimes(1);
  retry.click();
  await vi.waitFor(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const iframe = dialog?.querySelector("iframe");
    const shadow = dialog?.querySelector("[data-shadow-focus]")?.shadowRoot;
    const interactive = name === "interactive";
    expect(Boolean(iframe)).toBe(interactive);
    expect(Boolean(dialog?.querySelector("svg.lucide-play"))).toBe(interactive);
    expect(iframe?.srcdoc ?? shadow?.textContent).toContain(interactive ? "<canvas" : "Recovered");
  });
  expect(readFile).toHaveBeenCalledTimes(2);
  expect(visualDocs.peek(path, hostId).doc?.template === null).toBe(name === "fragment");
});

it("updates a mounted inline shadow when the visual path changes between cache hits", () => {
  const peek = vi.spyOn(visualDocs, "peek").mockImplementation((path) => {
    const content = document.createDocumentFragment();
    content.append(path);
    return { kind: "hit", doc: { mode: "static", template: null, visual: { css: "", content } } };
  });
  const [path, setPath] = createSignal("/first.html");
  try {
    dispose = render(() => <VisualFrame title="Chart" path={path()} />, host);
    const shadow = host.querySelector("[data-shadow-focus]")?.shadowRoot;
    expect(shadow?.textContent).toContain("/first.html");
    setPath("/second.html");
    flushSync();
    expect(shadow?.textContent).toContain("/second.html");
    expect(shadow?.textContent).not.toContain("/first.html");
  } finally {
    peek.mockRestore();
  }
});

it("keeps remote static visuals inline once readFile arrives instead of getting stuck on Interactive prototype", async () => {
  const content = document.createDocumentFragment();
  const body = document.createElement("div");
  body.textContent = "Remote comparison table";
  content.append(body);
  const staticDoc = {
    mode: "static" as const,
    template: null,
    visual: { css: "", content },
  };
  const peekSpy = vi.spyOn(visualDocs, "peek").mockReturnValue({ kind: "miss", doc: undefined });
  const fetchSpy = vi
    .spyOn(visualDocs, "fetchDoc")
    .mockImplementation(async (_path, _signal, remote) => (remote?.readFile ? staticDoc : null));

  const [readFile, setReadFile] = createSignal<NonNullable<
    Parameters<typeof VisualFrame>[0]["readFile"]
  > | null>(null);
  const [connected, setConnected] = createSignal(false);

  try {
    dispose = render(
      () => (
        <VisualFrame
          title="ren vs Claude Code workflows"
          path="/v/remote-comparison.html"
          hostId="srv_mini"
          readFile={readFile()}
          connected={connected()}
        />
      ),
      host,
    );
    flushSync();
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Couldn't load visual");
    expect(host.textContent).not.toContain("Interactive prototype");
    expect(host.querySelector("button")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    setReadFile((() => Promise.resolve({ kind: "text", bytes: new Uint8Array() })) as never);
    setConnected(true);
    flushSync();

    await vi.waitFor(() => {
      expect(host.querySelector('[role="figure"]')).not.toBeNull();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain("Interactive prototype");
  } finally {
    peekSpy.mockRestore();
    fetchSpy.mockRestore();
  }
});

it("shows remote HostTag in ReadingHeader meta and uses Play icon for interactive visuals", async () => {
  const staticContent = document.createDocumentFragment();
  staticContent.append("Static chart");
  const peekSpy = vi.spyOn(visualDocs, "peek").mockImplementation((path) => {
    if (path === "/v/static.html") {
      return {
        kind: "hit",
        doc: { mode: "static", template: null, visual: { css: "", content: staticContent } },
      };
    }
    if (path === "/v/interactive.html") {
      return {
        kind: "hit",
        doc: { mode: "interactive", template: null, visual: null },
      };
    }
    return { kind: "miss", doc: undefined };
  });
  const readFile = vi.fn(() => new Promise<never>(() => {}));
  const [target, setTarget] = createSignal<VisualDialogTarget>({
    title: "Spring playground",
    path: "/v/interactive.html",
    hostId: asHostId("srv_mini"),
    readFile,
  });

  try {
    dispose = render(
      () => (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            hostLabel: (id) => (id === "srv_mini" ? "mini" : null),
          }}
        >
          <VisualDialog target={target()} isMobile={false} onClose={() => {}} />
        </HostRuntimeContext>
      ),
      host,
    );
    flushSync();

    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog().querySelector("[data-host-tag]")?.textContent).toBe("mini");
    expect(dialog().querySelector("svg.lucide-play")).not.toBeNull();
    expect(dialog().querySelector("svg.lucide-layout-panel-top")).toBeNull();

    setTarget({
      title: "Latency chart",
      path: "/v/static.html",
      hostId: null,
    });
    flushSync();

    expect(dialog().querySelector("[data-host-tag]")).toBeNull();
    expect(dialog().querySelector("svg.lucide-layout-panel-top")).not.toBeNull();
    expect(dialog().querySelector("svg.lucide-play")).toBeNull();
  } finally {
    peekSpy.mockRestore();
  }
});
