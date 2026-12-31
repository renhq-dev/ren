import { flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTION_PENDING_DELAY_MS } from "../../lib/pending";
import type { TransferBarView } from "../../lib/composer/pendingHarnessSwitch";
import { ComposerTransferBar } from "./ComposerTransferBar";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

const view = (patch: Partial<TransferBarView> = {}): TransferBarView => ({
  tone: "accent",
  label: "Switching to Codex on next message",
  executing: false,
  choose: false,
  ...patch,
});

function mount(current: TransferBarView) {
  const onCancel = vi.fn();
  const onChoose = vi.fn();
  dispose = render(
    () => <ComposerTransferBar view={current} onCancel={onCancel} onChoose={onChoose} />,
    document.body,
  );
  const button = (name: string) =>
    [...document.querySelectorAll("button")].find(
      (el) => el.getAttribute("aria-label") === name || el.textContent?.trim() === name,
    ) ?? null;
  return { onCancel, onChoose, button };
}

describe("ComposerTransferBar", () => {
  it("drops cancel while the switch is executing and spins only once it runs long", () => {
    vi.useFakeTimers();
    const bar = mount(view({ label: "Switching to Codex…", executing: true }));
    expect(bar.button("Cancel switch")).toBeNull();
    expect(document.querySelector("svg circle")).toBeNull();
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
    flush();
    expect(document.querySelector("svg circle")).toBeNull();
    vi.advanceTimersByTime(1);
    flush();
    expect(document.querySelector("svg circle")).not.toBeNull();
    vi.useRealTimers();
  });
});
