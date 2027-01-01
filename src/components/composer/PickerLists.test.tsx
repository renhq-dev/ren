import type { JSX } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { PermissionsPicker } from "./PermissionsPicker";
import { ReasoningPicker } from "./ReasoningPicker";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

const CASES: [string, () => JSX.Element, string][] = [
  [
    "Reasoning",
    () => (
      <ReasoningPicker
        activeModel={{
          id: "opus",
          label: "Opus",
          reasoningOptions: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        }}
        value="low"
        onChange={() => {}}
        disabled={false}
        open
        onOpenChange={() => {}}
      />
    ),
    "m",
  ],
  [
    "Permissions",
    () => (
      <PermissionsPicker
        permissions={[
          { id: "ask", label: "Ask" },
          { id: "edit", label: "Edit" },
          { id: "full", label: "Full access" },
        ]}
        value="ask"
        unresolved={false}
        currentPermissionId="ask"
        note={null}
        onChange={() => {}}
        disabled={false}
        open
        onOpenChange={() => {}}
      />
    ),
    "e",
  ],
];

describe("picker lists", () => {
  it("only repeats empty reasoning when collapsed and adds the selection on overflow", () => {
    const [value, setValue] = createSignal<string | null>(null);
    dispose = render(
      () => (
        <ReasoningPicker
          activeModel={{
            id: "opus",
            label: "Opus",
            reasoningOptions: [{ id: "low", label: "Low" }],
          }}
          value={value()}
          onChange={setValue}
          disabled={false}
          open={false}
          onOpenChange={() => {}}
        />
      ),
      document.body,
    );
    const trigger = document.querySelector<HTMLElement>('[data-picker-trigger="reasoning"]')!;
    expect(trigger.dataset.tooltipOverflow).toBe("true");
    expect(trigger.dataset.tooltipOverflowDetail).toBeUndefined();
    setValue("low");
    flush();
    expect(trigger.dataset.tooltipOverflow).toBeUndefined();
    expect(trigger.dataset.tooltipOverflowDetail).toBe(trigger.textContent);
  });

  it.each(CASES)(
    "%s moves focus with wrapping arrows, Home, End, and typeahead",
    (_name, view, letter) => {
      dispose = render(view, document.body);
      const options = [
        ...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]'),
      ];
      expect(options).toHaveLength(3);
      const press = (key: string) =>
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
      must(options[0], "first option").focus();
      press("ArrowUp");
      expect(document.activeElement).toBe(options[2]);
      press("ArrowDown");
      expect(document.activeElement).toBe(options[0]);
      press("End");
      expect(document.activeElement).toBe(options[2]);
      press("Home");
      expect(document.activeElement).toBe(options[0]);
      press(letter);
      expect(document.activeElement).toBe(options[1]);
    },
  );

  it.each([
    [
      "Reasoning",
      (props: { open: boolean }) => (
        <ReasoningPicker
          activeModel={{
            id: "opus",
            label: "Opus",
            reasoningOptions: [
              { id: "low", label: "Low" },
              { id: "medium", label: "Medium" },
              { id: "high", label: "High" },
            ],
          }}
          value="medium"
          onChange={() => {}}
          disabled={false}
          open={props.open}
          onOpenChange={() => {}}
        />
      ),
    ],
    [
      "Permissions",
      (props: { open: boolean }) => (
        <PermissionsPicker
          permissions={[
            { id: "ask", label: "Ask" },
            { id: "edit", label: "Edit" },
            { id: "full", label: "Full access" },
          ]}
          value="edit"
          unresolved={false}
          currentPermissionId="edit"
          note={null}
          onChange={() => {}}
          disabled={false}
          open={props.open}
          onOpenChange={() => {}}
        />
      ),
    ],
  ])("%s moves focus from its trigger to the selected option on open", async (_name, View) => {
    const [open, setOpen] = createSignal(false);
    dispose = render(() => <View open={open()} />, document.body);
    const trigger = document.querySelector<HTMLElement>('button[aria-haspopup="listbox"]')!;
    trigger.focus();
    setOpen(true);
    flush();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const options = [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
    expect(document.activeElement).toBe(options[1]);
  });

  it("preserves option DOM nodes and keyboard focus when PermissionsPicker receives fresh option objects", () => {
    const onChange = vi.fn();
    const [permissions, setPermissions] = createSignal([
      { id: "ask", label: "Ask", description: "Confirm edits" },
      { id: "edit", label: "Edit", description: "Auto-approve edits" },
      { id: "full", label: "Full access", description: "Run without asking" },
    ]);
    dispose = render(
      () => (
        <PermissionsPicker
          permissions={permissions()}
          value="ask"
          unresolved={false}
          currentPermissionId="ask"
          note={null}
          onChange={onChange}
          disabled={false}
          open
          onOpenChange={() => {}}
        />
      ),
      document.body,
    );

    const before = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]'),
    ];
    const editBtn = must(before[1], "edit option");
    editBtn.focus();
    expect(document.activeElement).toBe(editBtn);

    setPermissions([
      { id: "ask", label: "Ask", description: "Confirm edits" },
      { id: "edit", label: "Edit", description: "Auto-approve edits (updated)" },
      { id: "full", label: "Full access", description: "Run without asking" },
    ]);
    flush();

    const after = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]'),
    ];
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(editBtn);
    expect(after[2]).toBe(before[2]);
    expect(document.activeElement).toBe(editBtn);
    expect(editBtn.textContent).toContain("Auto-approve edits (updated)");

    editBtn.click();
    expect(onChange).toHaveBeenCalledWith("edit");
  });

  it("preserves option DOM nodes and keyboard focus when ReasoningPicker receives fresh model entries", () => {
    const onChange = vi.fn();
    const [model, setModel] = createSignal({
      id: "opus",
      label: "Opus",
      reasoningOptions: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
      ],
    });
    dispose = render(
      () => (
        <ReasoningPicker
          activeModel={model()}
          value="low"
          onChange={onChange}
          disabled={false}
          open
          onOpenChange={() => {}}
        />
      ),
      document.body,
    );

    const before = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]'),
    ];
    const highBtn = must(before[2], "high option");
    highBtn.focus();
    expect(document.activeElement).toBe(highBtn);

    setModel({
      id: "opus",
      label: "Opus",
      reasoningOptions: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
      ],
    });
    flush();

    const after = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]'),
    ];
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(after[2]).toBe(highBtn);
    expect(document.activeElement).toBe(highBtn);

    highBtn.click();
    expect(onChange).toHaveBeenCalledWith("high");
  });
});
