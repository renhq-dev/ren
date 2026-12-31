import { afterEach, expect, it, vi } from "vitest";
import { stubMatchMedia } from "../../test/domStubs";
import { render } from "@solidjs/web";
import type { TerminalsStore } from "../../lib/terminals/terminalsStore";
import { TerminalDialog } from "./TerminalDialog";

const panelGate = vi.hoisted(() => {
  let release = () => {};
  return { ready: new Promise<void>((resolve) => (release = resolve)), release: () => release() };
});

vi.mock("./TerminalView", async (importOriginal) => {
  await panelGate.ready;
  return importOriginal();
});

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function openDialog() {
  const store = {
    isOpen: () => true,
    connected: () => true,
    creating: () => false,
    activeId: () => null,
    active: () => null,
    actionError: () => null,
    listState: () => "ready",
    groups: () => ({ local: [], other: [] }),
    onlineHosts: () => [],
    locations: () => ({ current: null, worktrees: [], home: null }),
    quickCreateScope: () => null,
  } as unknown as TerminalsStore;
  const onClose = vi.fn();
  dispose = render(
    () => <TerminalDialog store={store} isMobile={false} signInSession={null} onClose={onClose} />,
    document.body,
  );
  return { dialog: document.querySelector<HTMLElement>('[role="dialog"]')!, onClose };
}

it("closes while loading and focuses New terminal once the panel arrives", async () => {
  stubMatchMedia();
  const first = openDialog();
  expect(first.dialog.querySelector('[aria-busy="true"]')).not.toBeNull();
  first.dialog.querySelector<HTMLButtonElement>('button[aria-label="Close terminals"]')!.click();
  expect(first.onClose).toHaveBeenCalledTimes(1);
  dispose?.();

  const { dialog } = openDialog();
  panelGate.release();
  await import("./TerminalView");
  await vi.waitFor(() => expect(dialog.textContent).toContain("No terminals"));
  await vi.waitFor(() =>
    expect(document.activeElement?.hasAttribute("data-terminal-create")).toBe(true),
  );
});
