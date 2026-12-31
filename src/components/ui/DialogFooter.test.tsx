import { flush, createSignal, Show } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import { DialogFooter } from "./DialogFooter";

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.innerHTML = "";
});

describe("DialogFooter", () => {
  it("returns focus to its dialog when it unmounts while holding focus", async () => {
    const [shown, setShown] = createSignal(true);
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => (
        <div role="dialog" tabindex={-1} data-probe-dialog>
          <Show when={shown()}>
            <DialogFooter status="Unsaved">
              <button type="button">Discard</button>
            </DialogFooter>
          </Show>
        </div>
      ),
      host,
    );
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Unsaved");
    host.querySelector("button")!.focus();
    setShown(false);
    flush();
    await Promise.resolve();
    expect(document.activeElement).toBe(host.querySelector("[data-probe-dialog]"));
  });

  it("wraps the discard confirmation strip in role=group labelled by its prompt", () => {
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => (
        <DialogFooter
          confirm={{
            prompt: "Discard unsaved changes?",
            keepLabel: "Keep editing",
            confirmLabel: "Discard",
            onKeep: () => {},
            onConfirm: () => {},
          }}
        />
      ),
      host,
    );
    const group = host.querySelector<HTMLElement>('[role="group"]')!;
    expect(group).not.toBeNull();
    const labelId = group.getAttribute("aria-labelledby");
    expect(labelId).toBeTruthy();
    expect(document.getElementById(labelId!)?.textContent).toBe("Discard unsaved changes?");
  });
});
