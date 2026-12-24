import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DictationBar, type DictationView } from "./DictationBar";

let dispose: (() => void) | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  host?.remove();
  host = null;
});

function mountBar(initialByKeyboard: boolean) {
  host = document.createElement("div");
  document.body.append(host);
  const [view, setView] = createSignal<DictationView | null>(null);
  const [byKeyboard, setByKeyboard] = createSignal(initialByKeyboard);
  let toolbarEl: HTMLDivElement | undefined;
  let micEl: HTMLButtonElement | undefined;
  const shouldFocusFinish = () => {
    const active = document.activeElement;
    return (
      byKeyboard() && (!active || active === document.body || Boolean(toolbarEl?.contains(active)))
    );
  };

  dispose = render(
    () => (
      <div>
        <div
          ref={(el) => {
            toolbarEl = el;
          }}
          inert={view() !== null}
        >
          <button
            ref={(el) => {
              micEl = el;
            }}
            type="button"
          >
            Voice input
          </button>
        </div>
        <DictationBar
          view={view()}
          sessionKey="t1"
          shouldFocusFinish={shouldFocusFinish}
          onDiscard={vi.fn()}
          onFinish={vi.fn()}
        />
      </div>
    ),
    host,
  );

  return {
    setView,
    setByKeyboard,
    micEl: () => micEl!,
    toolbarEl: () => toolbarEl!,
    finishEl: () => host!.querySelector<HTMLButtonElement>('button[aria-label="Finish dictation"]'),
    discardEl: () =>
      host!.querySelector<HTMLButtonElement>('button[aria-label="Discard dictation"]'),
  };
}

describe("DictationBar", () => {
  it("focuses Finish as soon as keyboard dictation enters starting, even if the inert toolbar blurs focus to body, and keeps user focus on Discard during recording", () => {
    const bar = mountBar(true);
    bar.micEl().focus();
    expect(document.activeElement).toBe(bar.micEl());

    bar.micEl().blur();
    expect(document.activeElement).toBe(document.body);
    bar.setView({ phase: "starting", live: false, seconds: 0, waveform: [0, 0, 0] });

    expect(bar.toolbarEl().inert).toBe(true);
    expect(document.activeElement).toBe(bar.finishEl());

    bar.discardEl()!.focus();
    expect(document.activeElement).toBe(bar.discardEl());

    bar.setView({ phase: "recording", live: false, seconds: 1, waveform: [0.2, 0.4, 0.3] });
    expect(document.activeElement).toBe(bar.discardEl());
  });

  it("does not focus Finish when dictation is started by pointer", () => {
    const bar = mountBar(false);
    bar.micEl().focus();
    bar.setView({ phase: "starting", live: false, seconds: 0, waveform: [0, 0, 0] });
    expect(document.activeElement).not.toBe(bar.finishEl());
  });
});
