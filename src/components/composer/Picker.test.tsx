import { createSignal, flush, For, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_PENDING_DELAY_MS } from "../../lib/pending";
import { PickerList, PickerOption } from "../ui/PickerList";
import { Picker } from "./Picker";
import { SuggestionPopover } from "./SuggestionPopover";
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

  it("portals Picker with an absorbing backdrop while SuggestionPopover opts out for passthrough clicks", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const [pickerOpen, setPickerOpen] = createSignal(true);
    const [suggestOpen, setSuggestOpen] = createSignal(false);
    const outsideClicks = vi.fn();
    let textarea!: HTMLTextAreaElement;
    let outsideBtn!: HTMLButtonElement;
    dispose = render(
      () => (
        <>
          <button type="button" ref={(el) => (outsideBtn = el)} onClick={outsideClicks}>
            Stage action
          </button>
          <textarea ref={(el) => (textarea = el)} />
          <Picker
            name="reasoning"
            open={pickerOpen()}
            onOpenChange={setPickerOpen}
            label="Reasoning: b"
            applyingLabel="Updating"
            applyingTooltip="Updating"
            glyph={<i />}
            trigger="b"
            popoverClass=""
          >
            <PickerList label="Select reasoning">
              <PickerOption selected onPick={() => setPickerOpen(false)}>
                b
              </PickerOption>
            </PickerList>
          </Picker>
          <SuggestionPopover
            open={suggestOpen()}
            anchor={() => ({
              element: textarea,
              rect: () => ({ left: 0, top: 200, width: 300, height: 40 }),
            })}
            onClose={() => setSuggestOpen(false)}
            items={[{ id: "1", label: "README.md" }]}
            query=""
            selectedIndex={0}
            selectionSource="keyboard"
            onHoverIndex={() => {}}
            onSelect={() => {}}
            label="Files"
            heading="Files"
            by={(item) => item.id}
          >
            {(item) => <span>{item().label}</span>}
          </SuggestionPopover>
        </>
      ),
      host,
    );
    flush();

    const pickerPanel = document.querySelector<HTMLElement>('[data-picker-popover="reasoning"]')!;
    expect(host.contains(pickerPanel)).toBe(false);
    expect(document.body.contains(pickerPanel)).toBe(true);
    const backdrops = document.querySelectorAll<HTMLElement>("[data-popover-backdrop]");
    expect(backdrops).toHaveLength(1);
    expect(backdrops[0]!.parentElement).toBe(document.body);

    backdrops[0]!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    backdrops[0]!.click();
    flush();
    expect(untrack(pickerOpen)).toBe(false);

    setSuggestOpen(true);
    flush();
    expect(document.querySelector('[data-suggestion-popover="true"]')).not.toBeNull();
    expect(document.querySelector('[data-popover-backdrop][data-active="true"]')).toBeNull();
    outsideBtn.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    outsideBtn.click();
    flush();
    expect(untrack(suggestOpen)).toBe(false);
    expect(outsideClicks).toHaveBeenCalledTimes(1);
  });

  it("decouples SuggestionPopover open state from selectedIndex and updates only affected rows in O(1)", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const items = Array.from({ length: 20 }, (_, i) => ({ id: `item-${i}`, label: `Item ${i}` }));
    const [selectedIndex, setSelectedIndex] = createSignal(0);
    let selectedReads = 0;
    const readSelectedIndex = () => {
      selectedReads++;
      return selectedIndex();
    };
    const bySpy = vi.fn((item: { id: string }) => item.id);
    let textarea: HTMLTextAreaElement | undefined;
    dispose = render(
      () => (
        <>
          <textarea ref={(el) => (textarea = el)} />
          <SuggestionPopover
            open
            anchor={() =>
              textarea
                ? {
                    element: textarea,
                    rect: () => ({ left: 0, top: 200, width: 300, height: 40 }),
                  }
                : undefined
            }
            onClose={() => {}}
            items={items}
            query=""
            selectedIndex={readSelectedIndex()}
            selectionSource="keyboard"
            onHoverIndex={setSelectedIndex}
            onSelect={() => {}}
            label="Files"
            heading="Files"
            by={bySpy}
          >
            {(item) => <span>{item().label}</span>}
          </SuggestionPopover>
        </>
      ),
      host,
    );
    flush();

    const options = document.querySelectorAll<HTMLElement>('[role="option"]');
    expect(options).toHaveLength(20);
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");

    bySpy.mockClear();
    selectedReads = 0;
    setSelectedIndex(7);
    flush();

    expect(bySpy).not.toHaveBeenCalled();
    expect(selectedReads).toBeLessThanOrEqual(3);
    expect(options[0]!.getAttribute("aria-selected")).toBe("false");
    expect(options[7]!.getAttribute("aria-selected")).toBe("true");
  });
});
