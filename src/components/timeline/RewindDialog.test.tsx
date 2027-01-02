import { flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_PENDING_DELAY_MS } from "../../lib/pending";
import { RewindDialog, type RewindTarget } from "./RewindDialog";
import { stubMatchMedia } from "../../test/domStubs";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

const target: RewindTarget = {
  threadId: "t1",
  messageId: "m1",
  item: { key: "m1", type: "user_message", messageId: "m1", text: "Run the migrations" },
  preview: "Run the migrations",
  modes: ["conversation", "both"],
};

beforeEach(() => {
  stubMatchMedia();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent?.trim()) === name,
  );

describe("RewindDialog", () => {
  it("shows a blocked reason in the footer and keeps the Rewind name while it runs", async () => {
    vi.useFakeTimers();
    let finish = () => {};
    const onRewind = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const onClose = vi.fn();
    dispose = render(
      () => (
        <RewindDialog
          target={target}
          sheet={false}
          blocked={null}
          onRewind={onRewind}
          onClose={onClose}
        />
      ),
      host,
    );
    vi.advanceTimersToNextFrame();
    flushSync();
    expect(button("Rewind thread")).toBeTruthy();

    button("Rewind thread")!.click();
    flushSync();
    expect(onRewind).toHaveBeenCalledWith(target, "conversation");
    const rewind = button("Rewind thread")!;
    expect(rewind.getAttribute("aria-busy")).toBe("true");
    expect(rewind.querySelector("[data-status=pending]")).toBeNull();
    await vi.advanceTimersByTimeAsync(ACTION_PENDING_DELAY_MS);
    expect(rewind.querySelector("[data-status=pending]")).not.toBeNull();
    expect(rewind.textContent?.trim()).toBe("Rewind thread");

    button("Close rewind")!.click();
    flushSync();
    expect(onClose).not.toHaveBeenCalled();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("names the reason Rewind is unavailable beside a disabled Rewind", async () => {
    dispose = render(
      () => (
        <RewindDialog
          target={target}
          sheet={false}
          blocked="Stop the thread to rewind"
          onRewind={() => Promise.resolve()}
          onClose={() => {}}
        />
      ),
      host,
    );
    await vi.waitFor(() => expect(button("Rewind thread")).toBeTruthy());
    expect(button("Rewind thread")!.disabled).toBe(true);
    expect(document.querySelector("[role=dialog] [role=status]")?.textContent).toBe(
      "Stop the thread to rewind",
    );
  });

  it("renders long message previews in a keyboard-focusable region before action buttons", async () => {
    const longText = Array.from({ length: 10 }, (_, i) => `Line ${i + 1} of the prompt`).join("\n");
    dispose = render(
      () => (
        <RewindDialog
          target={{ ...target, preview: longText }}
          sheet={false}
          blocked={null}
          onRewind={() => Promise.resolve()}
          onClose={() => {}}
        />
      ),
      host,
    );
    await vi.waitFor(() => expect(button("Rewind thread")).toBeTruthy());
    const region = document.querySelector<HTMLElement>(
      '[role="dialog"] [role="region"][aria-label="Message to rewind"]',
    )!;
    expect(region).not.toBeNull();
    expect(region.tabIndex).toBe(0);
    expect(region.textContent).toBe(longText);
    expect(region.hasAttribute("data-tooltip")).toBe(false);
    expect(
      Boolean(
        region.compareDocumentPosition(button("Rewind thread")!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    await vi.waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
  });

  it("suppresses open motion when triggered from the keyboard", async () => {
    dispose = render(
      () => (
        <RewindDialog
          target={{ ...target, byKeyboard: true }}
          sheet={false}
          blocked={null}
          onRewind={() => Promise.resolve()}
          onClose={() => {}}
        />
      ),
      host,
    );
    await vi.waitFor(() => expect(button("Rewind thread")).toBeTruthy());
    expect(document.querySelector('[role="dialog"]')?.getAttribute("data-motion")).toBe("none");

    dispose();
    dispose = null;

    dispose = render(
      () => (
        <RewindDialog
          target={target}
          sheet={false}
          blocked={null}
          onRewind={() => Promise.resolve()}
          onClose={() => {}}
        />
      ),
      host,
    );
    await vi.waitFor(() => expect(button("Rewind thread")).toBeTruthy());
    expect(document.querySelector('[role="dialog"]')?.getAttribute("data-motion")).toBeNull();
  });
});
