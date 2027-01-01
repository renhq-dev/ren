import { createSignal, Show } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import { NoticeDismiss } from "./Callout";
import { FloatingNotice } from "./States";
import {
  dismissFloatingNotice,
  findComposerInput,
  findNextNoticeAction,
  focusablesInScope,
  focusFirstAvailable,
} from "../../lib/interaction/focusHandoff";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

describe("focusablesInScope", () => {
  it("delegates to tabbableIn so video[controls], audio[controls], and iframe are included while focus-edge sentinels and aria-disabled controls are excluded", () => {
    const scope = document.createElement("div");
    const sentinel = document.createElement("span");
    sentinel.setAttribute("data-focus-edge", "start");
    sentinel.tabIndex = 0;

    const btn = document.createElement("button");
    btn.textContent = "OK";

    const disabledBtn = document.createElement("button");
    disabledBtn.setAttribute("aria-disabled", "true");

    const video = document.createElement("video");
    video.controls = true;

    const audio = document.createElement("audio");
    audio.controls = true;

    const bareVideo = document.createElement("video");

    const iframe = document.createElement("iframe");
    iframe.tabIndex = 0;

    scope.append(sentinel, btn, disabledBtn, video, audio, bareVideo, iframe);
    document.body.append(scope);

    expect(focusablesInScope(scope)).toEqual([btn, video, audio, iframe]);
  });

  it("hands focus from a dismissed FloatingNotice to the next queued notice, then composer, while latching held Enter", async () => {
    const [queue, setQueue] = createSignal<string[]>(["First failure", "Second failure"]);
    const dismissFirst = () => setQueue((prev) => prev.slice(1));

    dispose = render(
      () => (
        <main>
          <Show when={queue()[0]}>
            {(message) => (
              <FloatingNotice
                danger
                animated={false}
                onDismiss={dismissFirst}
                action={
                  <NoticeDismiss
                    aria-label="Dismiss error"
                    onClick={(e) =>
                      dismissFloatingNotice(e, dismissFirst, (scope) => {
                        focusFirstAvailable([
                          findNextNoticeAction(scope),
                          findComposerInput(scope),
                          scope?.querySelector<HTMLElement>("[data-timeline-scroll]") ?? null,
                        ]);
                      })
                    }
                  />
                }
              >
                {message()}
              </FloatingNotice>
            )}
          </Show>
          <textarea data-composer-input="" />
        </main>
      ),
      document.body,
    );

    const dismissBtn = () =>
      document.body.querySelector<HTMLButtonElement>('button[aria-label="Dismiss error"]')!;
    const composer = document.body.querySelector<HTMLTextAreaElement>("textarea")!;

    const first = dismissBtn();
    first.focus();
    dismissBtn().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    await Promise.resolve();

    expect(document.body.textContent).toContain("Second failure");
    expect(dismissBtn()).toBe(first);
    expect(document.activeElement).toBe(first);

    const repeatEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    dismissBtn().dispatchEvent(repeatEnter);
    expect(repeatEnter.defaultPrevented).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));

    dismissBtn().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    await Promise.resolve();
    expect(document.body.querySelector("[data-floating-notice]")).toBeNull();
    expect(document.activeElement).toBe(composer);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  });
});
