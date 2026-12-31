import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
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

const recording: DictationView = {
  phase: "recording",
  live: false,
  listening: false,
  seconds: 1,
  waveform: [0.2, 0.4, 0.3],
};

describe("DictationBar", () => {
  it("focuses Finish as soon as keyboard dictation enters starting, even if the inert toolbar blurs focus to body, and keeps user focus on Discard during recording", () => {
    const bar = mountBar(true);
    bar.micEl().focus();
    expect(document.activeElement).toBe(bar.micEl());

    bar.micEl().blur();
    expect(document.activeElement).toBe(document.body);
    bar.setView({ ...recording, phase: "starting", seconds: 0 });
    flush();

    expect(bar.toolbarEl().hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(bar.finishEl());

    bar.discardEl()!.focus();
    expect(document.activeElement).toBe(bar.discardEl());

    bar.setView(recording);
    flush();
    expect(document.activeElement).toBe(bar.discardEl());
  });

  it("announces host transcription in the bar only when the draft has content", () => {
    const bar = mountBar(false);
    bar.setView(recording);
    flush();
    const region = host!.querySelector('[role="status"]')!;
    expect(region.textContent).toBe("");

    const transcribing: DictationView = { ...recording, phase: "transcribing" };
    bar.setView(transcribing);
    flush();
    expect(region.textContent).toBeTruthy();
    expect(bar.finishEl()!.getAttribute("aria-disabled")).toBe("true");

    bar.setView({ ...transcribing, listening: true });
    flush();
    expect(host!.querySelector('[role="status"]')).toBeNull();
    bar.setView({ ...transcribing, live: true });
    flush();
    expect(host!.querySelector('[role="status"]')).toBeNull();
  });

  it("does not focus Finish when dictation is started by pointer", () => {
    const bar = mountBar(false);
    bar.micEl().focus();
    bar.setView({ ...recording, phase: "starting", seconds: 0 });
    flush();
    expect(document.activeElement).not.toBe(bar.finishEl());
  });

  it("blocks repeated Enter on Finish and Discard while allowing deliberate Enter", () => {
    const bar = mountBar(true);
    bar.micEl().focus();
    bar.setView(recording);
    flush();

    const finish = bar.finishEl()!;
    const discard = bar.discardEl()!;
    expect(document.activeElement).toBe(finish);

    const repeatFinish = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    finish.dispatchEvent(repeatFinish);
    expect(repeatFinish.defaultPrevented).toBe(true);

    const freshFinish = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    finish.dispatchEvent(freshFinish);
    expect(freshFinish.defaultPrevented).toBe(false);

    const repeatDiscard = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    discard.dispatchEvent(repeatDiscard);
    expect(repeatDiscard.defaultPrevented).toBe(true);
  });
});
