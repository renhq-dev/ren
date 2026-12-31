import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findRowRanges } from "../../lib/timeline/searchHighlight";
import { toTimelineItem } from "../../lib/timeline/timeline";
import { buildSearchPattern } from "../../lib/timeline/timelineSearch";
import { TimelineRow } from "./TimelineRow";

const copyMock = vi.hoisted(() => vi.fn(async () => true));

vi.mock("../../lib/platform/clipboard", () => ({ copyText: copyMock }));

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  copyMock.mockClear();
});

const reply = (text: string) =>
  toTimelineItem({ type: "assistant_message", text, messageId: "m1" }, "e:1");
const query = (selector: string) => document.body.querySelector(selector)!;

describe("code inside a numbered step", () => {
  it("stays in its step with a copy button that copies the code without the step's indentation", () => {
    const text = "1. Run:\n   ```sh\n   if true; then\n     ls\n   fi\n   ```\n2. Next";
    dispose = render(() => <TimelineRow item={reply(text)} hydrating />, document.body);

    expect(document.body.querySelectorAll("ol")).toHaveLength(1);
    expect(Array.from(query("ol").children, (li) => li.querySelector("pre") !== null)).toEqual([
      true,
      false,
    ]);
    document.body.querySelector<HTMLButtonElement>('li button[aria-label="Copy sh code"]')!.click();
    flushSync();
    expect(copyMock).toHaveBeenCalledExactlyOnceWith("if true; then\n  ls\nfi");
  });

  it("keeps the same code block while the reply streams and settles", () => {
    const text = "1. Run:\n   ```sh\n   ls\n   pwd\n   ```\n   Then wait.\n\n2. Next";
    const opening = "1. Run:\n   ```sh\n   l";
    const [shown, setShown] = createSignal(opening);
    const [streaming, setStreaming] = createSignal(true);
    dispose = render(
      () => <TimelineRow item={reply(shown())} streaming={streaming()} />,
      document.body,
    );
    const pre = query("li pre");
    expect(pre.textContent).toBe("l");

    for (let end = opening.length; end <= text.length; end++) setShown(text.slice(0, end));
    setStreaming(false);
    flushSync();
    expect(query("li pre")).toBe(pre);
    expect(pre.textContent).toBe("ls\npwd");
    expect(query("ol").children).toHaveLength(2);
  });

  it("doesn't animate code restored into a reply that is still streaming", () => {
    dispose = render(
      () => <TimelineRow item={reply("1. Run:\n   ```sh\n   ls")} streaming hydrating />,
      document.body,
    );
    expect(query("li pre").textContent).toBe("ls");
    expect(document.body.querySelector("li [data-arrive]")).toBeNull();
  });

  it("counts a search match in the code once and never in its language label", () => {
    dispose = render(
      () => <TimelineRow item={reply("- Run:\n  ```\n  echo text\n  ```")} hydrating />,
      document.body,
    );
    expect(findRowRanges(document.body, buildSearchPattern("text")!)).toHaveLength(1);
  });
});
