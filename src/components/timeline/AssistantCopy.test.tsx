import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextMenuProvider } from "../../lib/interaction/contextMenu";
import { toTimelineItem } from "../../lib/timeline/timeline";
import { TimelineRow } from "./TimelineRow";

const copyMock = vi.hoisted(() => vi.fn(async () => true));

vi.mock("../../lib/platform/clipboard", () => ({
  copyText: copyMock,
}));

const menus = vi.hoisted(() => new Map<Element, ContextMenuProvider>());

vi.mock("../ui/ContextMenu", () => ({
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

    const [provider] = [...menus.values()];
    provider()
      .find((entry) => entry.action === "copy-message")!
      .run();
    expect(copyMock).toHaveBeenCalledExactlyOnceWith(text);
  });
});
