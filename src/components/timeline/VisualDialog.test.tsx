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

it("keeps an interactive iframe inert and untabbable until ready, then enables tabbing", async () => {
  const html =
    '<!DOCTYPE html><html><head></head><body><script>console.log("hi")</script><button>Go</button></body></html>';
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () => new Response(html, { status: 200, headers: { "content-type": "text/html" } }),
    ),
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
  expect(iframe.tabIndex).toBe(-1);
  expect(iframe.inert).toBe(true);

  iframe.dispatchEvent(new Event("load"));
  await vi.waitFor(() => {
    expect(iframe.tabIndex).toBe(0);
    expect(iframe.inert).toBe(false);
  });
});
