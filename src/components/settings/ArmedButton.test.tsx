import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { ArmedButton } from "./ArmedButton";

let host: HTMLDivElement;
let dispose: () => void;
let removed: string[];
const [acting, setActing] = createSignal(false);

beforeEach(() => {
  removed = [];
  setActing(false);
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => {
    const confirm = createArmConfirm({ onConfirm: (key) => void removed.push(key) });
    const row = (id: string) => (
      <ArmedButton
        confirm={confirm}
        armKey={id}
        label={`Remove ${id}`}
        confirmLabel={`Confirm ${id}`}
        acting={id === "a" && acting()}
      />
    );
    return [row("a"), row("b")];
  }, host);
});

afterEach(() => {
  dispose();
  host.remove();
});

const buttons = () => [...host.querySelectorAll("button")];
const labels = () => buttons().map((el) => el.textContent);

describe("ArmedButton", () => {
  it("acts on the second press, and only for the row that was armed", () => {
    buttons()[0].click();
    expect([labels(), removed]).toEqual([["Confirm a", "Remove b"], []]);
    buttons()[1].click();
    expect([labels(), removed]).toEqual([["Remove a", "Confirm b"], []]);
    buttons()[1].click();
    expect([labels(), removed]).toEqual([["Remove a", "Remove b"], ["b"]]);
  });

  it("disarms on Escape, on blur, and on a press elsewhere", () => {
    const disarms = [
      () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      () => buttons()[0].blur(),
      () => document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })),
    ];
    for (const disarm of disarms) {
      buttons()[0].focus();
      buttons()[0].click();
      expect(labels()[0]).toBe("Confirm a");
      disarm();
      expect(labels()[0]).toBe("Remove a");
    }
    expect(removed).toEqual([]);
  });

  it("keeps the confirming label while the action runs", () => {
    setActing(true);
    expect(labels()).toEqual(["Confirm a", "Remove b"]);
  });
});
