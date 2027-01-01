import { expect, it, vi } from "vitest";
import { createOverlayRegistry } from "./overlay";
import { bindExitingFocus } from "./overlayExit";

it("keeps a shadow press inside the popover and forwards the outside SVG in its own document", () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const doc = frame.contentDocument!;
  const panel = doc.createElement("div");
  const inner = doc.createElement("button");
  panel.attachShadow({ mode: "open" }).append(inner);
  const outside = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  doc.body.append(panel, outside);
  const onClose = vi.fn();
  const remove = createOverlayRegistry(() => doc).add({
    modal: false,
    contains: (target) => panel.contains(target),
    onClose,
  });
  try {
    const press = () => new Event("pointerdown", { bubbles: true, composed: true });
    inner.dispatchEvent(press());
    expect(onClose).not.toHaveBeenCalled();
    outside.dispatchEvent(press());
    expect(onClose).toHaveBeenCalledWith("dismiss", outside);
  } finally {
    remove();
    frame.remove();
  }
});

it("returns focus when a shadow control in an exiting layer receives it", () => {
  const opener = document.createElement("button");
  const exiting = document.createElement("div");
  const inner = document.createElement("button");
  exiting.attachShadow({ mode: "open" }).append(inner);
  document.body.append(opener, exiting);
  const remove = bindExitingFocus(exiting, () => {});
  try {
    opener.focus();
    inner.focus();
    expect(document.activeElement).toBe(opener);
  } finally {
    remove();
    opener.remove();
    exiting.remove();
  }
});
