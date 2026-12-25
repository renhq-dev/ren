import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { actionFailure, clearActionFailures } from "../../lib/actionFailure";
import * as clipboard from "../../lib/platform/clipboard";
import { setSurface } from "../../lib/surface";
import { must } from "../../test/assert";
import { stubMatchMedia } from "../../test/domStubs";
import type { VisualDialogTarget } from "../../lib/visuals/visualInteract";
import { contentHostId } from "../../lib/daemon/hostRef";
import { setVisualDialogHandler } from "../../lib/visuals/visualInteract";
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
  expect(iframe.inert).toBe(true);

  iframe.dispatchEvent(new Event("load"));
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(iframe.tabIndex).toBe(-1);
  expect(iframe.inert).toBe(true);

  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "null",
      source: iframe.contentWindow,
      data: { type: "ren-visual:ready", token },
    }),
  );
  await vi.waitFor(() => {
    expect(iframe.tabIndex).toBe(0);
    expect(iframe.inert).toBe(false);
  });

  iframe.dispatchEvent(new Event("load"));
  await vi.waitFor(() => {
    expect(iframe.tabIndex).toBe(-1);
    expect(iframe.inert).toBe(true);
  });
});

it("keeps StaticVisual as a non-button figure with a distinct Open visual button", () => {
  const onOpen = vi.fn();
  const clearHandler = setVisualDialogHandler(onOpen);
  const content = document.createElement("div");
  content.textContent = "Chart";
  const peekSpy = vi.spyOn(visualDocs, "peek").mockReturnValue({
    path: "/v/chart.html",
    raw: "<div>Chart</div>",
    interactive: false,
    visual: {
      css: "",
      content,
    },
  } as never);
  try {
    dispose = render(() => <VisualFrame title="Latency chart" path="/v/chart.html" />, host);
    const figure = host.querySelector<HTMLElement>('[role="figure"]')!;
    expect(figure).not.toBeNull();
    expect(figure.getAttribute("tabindex")).toBeNull();
    expect(figure.getAttribute("role")).toBe("figure");
    const openBtn = figure.querySelector<HTMLButtonElement>(
      'button[aria-label="Open visual Latency chart"]',
    )!;
    expect(openBtn).not.toBeNull();
    expect(openBtn.getAttribute("data-tooltip")).toBe("Open visual");
    openBtn.click();
    expect(onOpen).toHaveBeenCalledTimes(1);
    const target = must(onOpen.mock.calls[0], "onOpen call")[0] as VisualDialogTarget;
    expect(target.path).toBe("/v/chart.html");
    expect(target.returnFocus?.()).toBe(openBtn);
  } finally {
    clearHandler();
    peekSpy.mockRestore();
  }
});

it("announces visual iframe copy success politely and reports failure when clipboard fails", async () => {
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

    copySpy.mockResolvedValueOnce(true);
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "null",
        source: iframe.contentWindow,
        data: { type: "ren-visual:copy-text", token, text: "hello" },
      }),
    );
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
    visualDocs.clear();
  }
});
