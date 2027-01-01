import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import type { ContextMenuProvider } from "../../lib/interaction/contextMenu";
import { toTimelineItem } from "../../lib/timeline/timeline";
import { TimelineRow } from "./TimelineRow";

const copyMock = vi.hoisted(() => vi.fn(async () => true));

vi.mock("../../lib/platform/clipboard", () => ({
  copyText: copyMock,
}));

const menus = vi.hoisted(() => new Map<Element, ContextMenuProvider>());

vi.mock("../shell/ContextMenu", () => ({
  provideContextMenu: (el: Element, provider: ContextMenuProvider) => menus.set(el, provider),
}));

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  copyMock.mockClear();
  menus.clear();
});

describe("copying an assistant reply", () => {
  it("renders and copies a leading --- verbatim from the footer and the context menu", () => {
    const text = "---\n\n**Heading**\n\nBody";
    const item = toTimelineItem({ type: "assistant_message", text, messageId: "m1" }, "e:1");
    dispose = render(() => <TimelineRow item={item} isTurnEnd />, document.body);

    expect(document.body.querySelectorAll("hr")).toHaveLength(1);
    document.body.querySelector<HTMLButtonElement>('button[aria-label="Copy message"]')!.click();
    expect(copyMock).toHaveBeenLastCalledWith(text);
    copyMock.mockClear();

    const provider = must([...menus.values()][0], "context menu provider");
    provider()
      .find((entry) => entry.action === "copy-message")!
      .run();
    expect(copyMock).toHaveBeenCalledExactlyOnceWith(text);
  });

  it("keeps intermediate non-footer assistant messages keyboard-focusable so Shift+F10 reaches copy-message", () => {
    const text = "Intermediate progress update before tool calls";
    const item = toTimelineItem({ type: "assistant_message", text, messageId: "m2" }, "e:2");
    dispose = render(() => <TimelineRow item={item} isTurnEnd={false} />, document.body);

    expect(document.body.querySelector('button[aria-label="Copy message"]')).toBeNull();
    const row = document.body.querySelector<HTMLElement>('[data-timeline-key="e:2"]')!;
    expect(row.tabIndex).toBe(0);
    row.focus();
    expect(document.activeElement).toBe(row);

    const provider = menus.get(row)!;
    expect(provider().map((entry) => entry.action)).toEqual(["copy-message"]);
    must(provider()[0], "copy-message action").run();
    expect(copyMock).toHaveBeenCalledExactlyOnceWith(text);
  });
});
