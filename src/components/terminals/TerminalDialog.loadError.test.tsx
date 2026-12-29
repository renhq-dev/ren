import { render } from "solid-js/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TerminalsStore } from "../../lib/terminals/terminalsStore";
import { TerminalDialog } from "./TerminalDialog";
import { stubMatchMedia } from "../../test/domStubs";

vi.mock("./TerminalView", () => {
  throw new Error("chunk failed");
});

vi.mock("./terminalPaneLoader", () => ({
  preloadTerminalCanvas: () => {},
  TerminalCanvas: () => null,
}));

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it.each([
  { surface: "split dialog", isMobile: false },
  { surface: "sheet", isMobile: true },
])(
  "keeps the title and × on the $surface when the terminals panel fails to load, and still closes",
  async ({ isMobile }) => {
    const store = {
      isOpen: () => true,
      activeId: () => null,
      quickCreateScope: () => null,
      groups: () => ({ local: [], other: [] }),
    } as unknown as TerminalsStore;
    const onClose = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => (
        <TerminalDialog store={store} isMobile={isMobile} signInSession={null} onClose={onClose} />
      ),
      host,
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    await vi.waitFor(() => expect(dialog.textContent).toContain("Couldn't load terminals"));
    expect(dialog.querySelector("h2")?.textContent).toBe("Terminals");
    dialog.querySelector<HTMLButtonElement>('button[aria-label="Close terminals"]')!.click();
    expect(onClose).toHaveBeenCalledTimes(1);
  },
);
