import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMatchMedia } from "../../test/domStubs";
import type { VisualDialogTarget } from "../../lib/visuals/visualInteract";
import { contentHostId } from "../../lib/daemon/hostRef";
import { VisualDialog } from "./VisualDialog";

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
