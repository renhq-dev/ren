import { render } from "solid-js/web";
import { afterEach, describe, expect, it } from "vitest";
import { TimelineRow } from "./TimelineRow";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

function renderVideo(fileName: string) {
  dispose = render(
    () => (
      <TimelineRow
        item={{
          key: "m1",
          type: "user_message",
          text: "",
          messageId: "m1",
          files: [{ id: "clip", path: "https://example.com/clip.mp4", fileName, kind: "video" }],
        }}
      />
    ),
    document.body,
  );
  return document.querySelector("figure")!;
}

describe("an attached video", () => {
  it("captions a named file", () => {
    const figure = renderVideo("demo.mp4");
    expect(figure.querySelector("figcaption")?.textContent).toBe("demo.mp4");
    expect(figure.querySelector("video")?.getAttribute("aria-label")).toBe("demo.mp4");
  });

  it("drops the caption without a file name but keeps its accessible name", () => {
    const figure = renderVideo("");
    expect(figure.querySelector("figcaption")).toBeNull();
    expect(figure.querySelector("video")?.getAttribute("aria-label")).toBe("Video");
    expect(figure.querySelector("button")?.getAttribute("aria-label")).toBe("Save Video");
  });
});
