import { createSignal, flush, For } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_PENDING_DELAY_MS } from "../../lib/pending";
import { PickerList, PickerOption } from "../ui/PickerList";
import { Picker } from "./Picker";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  stubMatchMedia();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

const trigger = () => document.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
const options = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
const press = (key: string) =>
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );

function mount() {
  const [open, setOpen] = createSignal(false);
  const [value, setValue] = createSignal("b");
  const [applying, setApplying] = createSignal(false);
  dispose = render(
    () => (
      <Picker
        name="reasoning"
        open={open()}
        onOpenChange={setOpen}
        label={`Reasoning: ${value()}`}
        tooltip="Reasoning"
        data-tooltip-detail={`Detail ${value()}`}
        data-tooltip-tone="warn"
        data-tooltip-overflow="true"
        data-tooltip-overflow-text={value()}
        data-tooltip-overflow-detail={value()}
        applying={applying()}
        applyingLabel={`Updating to ${value()}`}
        applyingTooltip="Updating"
        glyph={<i data-glyph />}
        trigger={value()}
        popoverClass=""
      >
        <PickerList label="Select reasoning">
          <For each={["a", "b", "c"]}>
            {(id) => (
              <PickerOption
                selected={value() === id}
                onPick={() => {
                  setOpen(false);
                  setValue(id);
                }}
              >
                {id}
              </PickerOption>
            )}
          </For>
        </PickerList>
      </Picker>
    ),
    document.body,
  );
  return { open, value, setApplying };
}

describe("Picker", () => {
  it("opens on the selected option and returns focus to the trigger on Escape", () => {
    const { open } = mount();
    trigger().focus();
    trigger().click();
    flush();
    vi.advanceTimersToNextFrame();
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(options()[1]);
    press("Escape");
    flush();
    expect(open()).toBe(false);
    expect(document.activeElement).toBe(trigger());
  });

  it("picks the focused option, closes, and returns focus to the trigger", () => {
    const { open, value } = mount();
    trigger().focus();
    trigger().click();
    flush();
    vi.advanceTimersToNextFrame();
    press("End");
    (document.activeElement as HTMLElement).click();
    flush();
    expect([open(), value()]).toEqual([false, "c"]);
    vi.advanceTimersToNextFrame();
    expect(document.activeElement).toBe(trigger());
    expect(trigger().getAttribute("aria-label")).toBe("Reasoning: c");
  });

  it("swaps the glyph and names for the applying state only once it is slow", () => {
    const { setApplying } = mount();
    expect(trigger().getAttribute("data-tooltip-detail")).toBe("Detail b");
    expect(trigger().getAttribute("data-tooltip-tone")).toBe("warn");
    setApplying(true);
    flush();
    expect(trigger().dataset).toMatchObject({
      tooltipDetail: "Detail b",
      tooltipTone: "warn",
      tooltipOverflow: "true",
      tooltipOverflowText: "b",
      tooltipOverflowDetail: "b",
    });
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
    flush();
    expect(trigger().getAttribute("aria-busy")).toBeNull();
    vi.advanceTimersByTime(1);
    flush();
    expect(trigger().getAttribute("aria-busy")).toBe("true");
    expect(trigger().getAttribute("aria-label")).toBe("Updating to b");
    expect(trigger().getAttribute("data-tooltip")).toBe("Updating");
    expect(Object.keys(trigger().dataset).filter((key) => key.startsWith("tooltip"))).toEqual([
      "tooltip",
    ]);
    expect(trigger().querySelector("[data-glyph]")).toBeNull();
    setApplying(false);
    flush();
    expect(trigger().getAttribute("aria-label")).toBe("Reasoning: b");
    expect(trigger().getAttribute("data-tooltip-detail")).toBe("Detail b");
    expect(trigger().getAttribute("data-tooltip-tone")).toBe("warn");
    expect(trigger().querySelector("[data-glyph]")).not.toBeNull();
  });
});
