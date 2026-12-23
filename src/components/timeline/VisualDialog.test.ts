import { describe, expect, it, vi } from "vitest";
import {
  createVisualRevealGate,
  VISUAL_SRCDOC_REVEAL_FALLBACK_MS,
} from "../../lib/visuals/visualInteract";

const fsMod = "node:fs";
const pathMod = "node:path";
const { readdirSync, readFileSync } = (await import(/* @vite-ignore */ fsMod)) as {
  readdirSync: (dir: string, opts: { recursive: true; encoding: "utf8" }) => string[];
  readFileSync: (file: string, encoding: "utf8") => string;
};
const path = (await import(/* @vite-ignore */ pathMod)) as {
  resolve: (...parts: string[]) => string;
  join: (...parts: string[]) => string;
};
const SRC = decodeURIComponent(new URL("../..", import.meta.url).pathname);
const readAppTsx = (): Record<string, string> => {
  const files = [
    "App.tsx",
    ...readdirSync(path.join(SRC, "components"), { recursive: true, encoding: "utf8" })
      .map((entry) => entry.replace(/\\/g, "/"))
      .filter((entry) => entry.endsWith(".tsx") && !entry.endsWith(".test.tsx"))
      .map((entry) => `components/${entry}`),
  ];
  return Object.fromEntries(
    files.map((file) => [`src/${file}`, readFileSync(path.join(SRC, file), "utf8")]),
  );
};
const VISUAL_SANITIZER_FILES = [
  "src/components/timeline/VisualFrame.tsx",
  "src/components/timeline/VisualShadow.tsx",
  "src/lib/visuals/visualShadow.ts",
] as const;

function createFakeRevealTimers() {
  let nextTimerId = 1;
  let nextFrameId = 1;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const frames = new Map<number, () => void>();
  return {
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        const id = nextTimerId++;
        timers.set(id, { fn, ms });
        return id;
      },
      clearTimeout: (id: number) => {
        timers.delete(id);
      },
      requestAnimationFrame: (fn: () => void) => {
        const id = nextFrameId++;
        frames.set(id, fn);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        frames.delete(id);
      },
    },
    pendingTimers: () => Array.from(timers.values()).map((t) => t.ms),
    pendingFrames: () => frames.size,
    flushTimers: () => {
      const pending = Array.from(timers.entries());
      timers.clear();
      for (const [, entry] of pending) entry.fn();
    },
    flushFrames: () => {
      const pending = Array.from(frames.entries());
      frames.clear();
      for (const [, fn] of pending) fn();
    },
  };
}

describe("VisualDialog modal contract", () => {
  it("guarantees reveal via immediate onLoad, a 350ms srcdoc mount fallback, and slow-URL src loading retention", () => {
    const fake = createFakeRevealTimers();
    const onReady = vi.fn();
    const srcdocGate = createVisualRevealGate(onReady, fake.timers);
    srcdocGate.onFrameMount(true);
    expect(fake.pendingTimers()).toEqual([VISUAL_SRCDOC_REVEAL_FALLBACK_MS]);
    expect(srcdocGate.isReady()).toBe(false);
    fake.flushTimers();
    expect(fake.pendingFrames()).toBe(1);
    fake.flushFrames();
    expect(srcdocGate.isReady()).toBe(true);
    expect(onReady).toHaveBeenCalledTimes(1);

    const urlFake = createFakeRevealTimers();
    const onUrlReady = vi.fn();
    const urlGate = createVisualRevealGate(onUrlReady, urlFake.timers);
    urlGate.onFrameMount(false);
    expect(urlFake.pendingTimers()).toEqual([]);
    expect(urlGate.isReady()).toBe(false);
    urlGate.reveal();
    expect(urlFake.pendingFrames()).toBe(1);
    urlFake.flushFrames();
    expect(urlGate.isReady()).toBe(true);
    expect(onUrlReady).toHaveBeenCalledTimes(1);

    const replaceFake = createFakeRevealTimers();
    const onReplacedReady = vi.fn();
    const replacedGate = createVisualRevealGate(onReplacedReady, replaceFake.timers);
    replacedGate.onFrameMount(true);
    expect(replaceFake.pendingTimers()).toEqual([VISUAL_SRCDOC_REVEAL_FALLBACK_MS]);
    replacedGate.dispose();
    expect(replaceFake.pendingTimers()).toEqual([]);
    replaceFake.flushTimers();
    replaceFake.flushFrames();
    expect(replacedGate.isReady()).toBe(false);
    expect(onReplacedReady).not.toHaveBeenCalled();
  });

  it("isolates the only app iframe inside VisualDialog with allow-scripts and keeps visual shadow rendering free of raw HTML sinks", () => {
    const appTsx = readAppTsx();
    const iframeFiles = Object.entries(appTsx)
      .filter(([, source]) => source.includes("<iframe"))
      .map(([file]) => file)
      .slice()
      .sort();
    expect(iframeFiles).toEqual(["src/components/timeline/VisualDialog.tsx"]);
    const dialogSource = appTsx["src/components/timeline/VisualDialog.tsx"];
    expect(dialogSource).toContain('sandbox="allow-scripts"');
    expect(dialogSource).not.toContain("allow-same-origin");

    for (const file of VISUAL_SANITIZER_FILES) {
      const source = readFileSync(path.resolve(SRC, "..", file), "utf8");
      expect(source, file).not.toMatch(
        /\.innerHTML\s*=|insertAdjacentHTML|outerHTML\s*=|createContextualFragment|document\.write/,
      );
    }
  });
});
