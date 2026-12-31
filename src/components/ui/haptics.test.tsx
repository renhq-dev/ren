import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChoiceRow } from "./ChoiceRow";
import { DialogFooter } from "./DialogFooter";
import { PickerList, PickerOption } from "./PickerList";
import { Switch } from "./Switch";
import { Tabs } from "./Tabs";

const TABS = [
  { id: "a", label: "A" },
  { id: "b", label: "B" },
] as const;

describe("haptics in shared controls", () => {
  const invoke = vi.fn(async (_command: string, _args: { style: string }) => null);
  const played = () => invoke.mock.calls.splice(0).map(([, { style }]) => style);
  let root: HTMLElement;
  let dispose = () => {};

  beforeEach(() => {
    vi.stubGlobal("__REN_SHELL__", {
      platform: "ios",
      home: "tauri://localhost",
      commands: ["haptic_tap"],
    });
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
    root = document.body.appendChild(document.createElement("div"));
  });

  afterEach(() => {
    dispose();
    root.remove();
    invoke.mockClear();
    vi.unstubAllGlobals();
  });

  const tap = (selector: string, index = 0) => {
    const el = root.querySelectorAll<HTMLElement>(selector)[index];
    if (!el) throw new Error(`Expected element ${selector}[${index}]`);
    el.click();
    flush();
  };

  it("ticks once when a value changes, and not when it stays the same", () => {
    dispose = render(() => {
      const [on, setOn] = createSignal(false);
      const [rail, setRail] = createSignal<"a" | "b">("a");
      const [picked, setPicked] = createSignal<"a" | "b">("a");
      const [chosen, setChosen] = createSignal(false);
      return (
        <>
          <label>
            <span id="switch-label">Label</span>
            <Switch checked={on()} onChange={setOn} />
          </label>
          <Tabs variant="rail" items={TABS} value={rail()} onChange={setRail} />
          <PickerList label="Pick">
            <PickerOption selected={picked() === "a"} onPick={() => setPicked("a")}>
              A
            </PickerOption>
            <PickerOption selected={picked() === "b"} onPick={() => setPicked("b")}>
              B
            </PickerOption>
          </PickerList>
          <ChoiceRow
            type="radio"
            checked={chosen()}
            label="Choice"
            onChange={() => setChosen(true)}
          />
        </>
      );
    }, root);

    tap("#switch-label");
    expect(played()).toEqual(["selection"]);
    tap('button[role="radio"]', 1);
    expect(played()).toEqual(["selection"]);
    tap('button[role="radio"]', 1);
    expect(played()).toEqual([]);
    tap('[role="option"]', 1);
    expect(played()).toEqual(["selection"]);
    tap('[role="option"]', 1);
    expect(played()).toEqual([]);
    tap('input[type="radio"]');
    expect(played()).toEqual(["selection"]);
    tap('input[type="radio"]');
    expect(played()).toEqual([]);
  });

  it("stays silent for browsing tabs and for a value the app changes itself", () => {
    const [rail, setRail] = createSignal<"a" | "b">("a");
    dispose = render(() => {
      const [view, setView] = createSignal<"a" | "b">("a");
      return (
        <>
          <Tabs variant="underline" items={TABS} value={view()} onChange={setView} />
          <Tabs variant="rail" items={TABS} value={rail()} onChange={setRail} />
        </>
      );
    }, root);

    tap('[role="tab"]', 1);
    setRail("b");
    expect(played()).toEqual([]);
  });

  it("plays the confirm tap for a discard strip, and nothing for keeping", () => {
    const onKeep = vi.fn();
    const onConfirm = vi.fn();
    dispose = render(
      () => (
        <DialogFooter
          confirm={{
            prompt: "Discard?",
            keepLabel: "Keep",
            confirmLabel: "Discard",
            onKeep,
            onConfirm,
          }}
        />
      ),
      root,
    );
    tap("button", 0);
    expect(played()).toEqual([]);
    tap("button", 1);
    expect(played()).toEqual(["medium"]);
    expect([onKeep, onConfirm].map((fn) => fn.mock.calls.length)).toEqual([1, 1]);
  });

  it("keeps Switch tooltips reachable via BaseButton aria-disabled parity without toggling", () => {
    const onChange = vi.fn();
    dispose = render(
      () => (
        <Switch
          checked={false}
          disabled
          data-tooltip="Unavailable offline"
          aria-label="Visuals"
          onChange={onChange}
        />
      ),
      root,
    );

    const toggle = root.querySelector<HTMLButtonElement>('button[role="switch"]')!;
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(toggle.getAttribute("data-tooltip")).toBe("Unavailable offline");
    toggle.click();
    expect(onChange).not.toHaveBeenCalled();
    expect(played()).toEqual([]);
  });

  it("mounts ChoiceRow card children lazily only once checked", () => {
    let mounts = 0;
    const Child = () => {
      mounts++;
      return <span data-card-child="">Fields</span>;
    };
    const [checked, setChecked] = createSignal(false);
    dispose = render(
      () => (
        <ChoiceRow
          type="radio"
          card
          checked={checked()}
          label="Engine"
          onChange={() => setChecked(true)}
        >
          <Child />
        </ChoiceRow>
      ),
      root,
    );

    expect(mounts).toBe(0);
    expect(root.querySelector("[data-card-child]")).toBeNull();
    setChecked(true);
    flush();
    expect(mounts).toBe(1);
    expect(root.querySelectorAll("[data-card-child]")).toHaveLength(1);
  });
});
