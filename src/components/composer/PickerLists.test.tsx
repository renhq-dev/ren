import { createSignal, type JSX } from "solid-js";
import { render } from "solid-js/web";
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
          thinkingOptions: [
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
            thinkingOptions: [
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
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const options = [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
    expect(document.activeElement).toBe(options[1]);
  });
});
