import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cachePreview,
  forgetPreview,
  LOCAL_FILE_ORIGIN,
  previewCacheKey,
  type FilePreviewTarget,
} from "../../lib/media/filePreview";
import { stubMatchMedia } from "../../test/domStubs";
import FilePreviewView from "./FilePreviewView";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.unstubAllGlobals();
});

const textReader = (text: string) =>
  vi.fn(async () => ({
    kind: "text" as const,
    bytes: new TextEncoder().encode(text),
    mime: "text/plain",
    size: text.length,
  }));

describe("FilePreviewView CodeView DOM stability", () => {
  it("reuses line DOM elements when jumping between #L targets within the same window", async () => {
    const path = "/Users/me/jump-stable.txt";
    const text = "alpha\nbeta\ngamma\ndelta\nepsilon\n";
    const readFile = textReader(text);
    const [target, setTarget] = createSignal<FilePreviewTarget>({
      path,
      line: 2,
      endLine: 2,
      origin: LOCAL_FILE_ORIGIN,
    });
    try {
      dispose = render(
        () => (
          <FilePreviewView
            target={target()}
            readFile={readFile as unknown as Parameters<typeof FilePreviewView>[0]["readFile"]}
            listDirectory={null}
            connected
            onOpen={() => {}}
            onOpenLightbox={() => {}}
            onListing={() => {}}
          />
        ),
        host,
      );
      await vi.waitFor(() => expect(host.querySelector('[data-line="5"]')).not.toBeNull());
      const linesBefore = [1, 2, 3, 4, 5].map((n) => host.querySelector(`[data-line="${n}"]`)!);
      expect(linesBefore[1].getAttribute("data-highlighted")).toBe("true");
      expect(linesBefore[3].getAttribute("data-highlighted")).toBeNull();

      setTarget({ path, line: 4, endLine: 5, origin: LOCAL_FILE_ORIGIN });
      const linesAfter = [1, 2, 3, 4, 5].map((n) => host.querySelector(`[data-line="${n}"]`)!);
      expect(linesAfter).toEqual(linesBefore);
      expect(linesAfter[1].getAttribute("data-highlighted")).toBeNull();
      expect(linesAfter[3].getAttribute("data-highlighted")).toBe("true");
      expect(linesAfter[4].getAttribute("data-highlighted")).toBe("true");
    } finally {
      forgetPreview(previewCacheKey(path, null));
    }
  });

  it("reuses line DOM elements when async syntax grammar loading resolves", async () => {
    const path = "/Users/me/highlight-stable.rs";
    const text = 'fn main() {\n  let answer = 42;\n  println!("hi {}", answer);\n}\n';
    cachePreview(previewCacheKey(path, null), { text, size: text.length });
    const readFile = vi.fn(() => new Promise<never>(() => {}));
    try {
      dispose = render(
        () => (
          <FilePreviewView
            target={{ path, line: 2, endLine: 2, origin: LOCAL_FILE_ORIGIN }}
            readFile={readFile}
            listDirectory={null}
            connected
            onOpen={() => {}}
            onOpenLightbox={() => {}}
            onListing={() => {}}
          />
        ),
        host,
      );
      const line1Before = host.querySelector('[data-line="1"]')!;
      const line2Before = host.querySelector('[data-line="2"]')!;
      expect(line1Before).not.toBeNull();
      expect(line2Before.getAttribute("data-highlighted")).toBe("true");

      await vi.waitFor(() =>
        expect(line1Before.lastElementChild!.querySelectorAll("span").length).toBeGreaterThan(0),
      );
      expect(host.querySelector('[data-line="1"]')).toBe(line1Before);
      expect(host.querySelector('[data-line="2"]')).toBe(line2Before);
      expect(line1Before.lastElementChild!.textContent).toBe("fn main() {");
      expect(line2Before.getAttribute("data-highlighted")).toBe("true");
    } finally {
      forgetPreview(previewCacheKey(path, null));
    }
  });
});
