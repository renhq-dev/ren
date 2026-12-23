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
