import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Locator } from "playwright-core";
import { toolStreamFrames, toolStreamGate } from "../sandbox/tool-stream.ts";
import {
  assertScenario,
  isMobileViewport,
  SCENARIO_TIMEOUT,
  selectSidebarThread,
  waitForHidden,
  waitForVisible,
} from "./helpers.ts";
import type { QaScenario } from "./types.ts";

const LONG_ROW = /Turn 56:|confirm tail |Finished tool stream switch-/;

interface Frame {
  phase: string;
  thread: "long" | "short";
  head: string;
  top: number;
  max: number;
  resize: boolean;
}

export function assertSwitchFrames(frames: Frame[]) {
  const duringTurn = (frame: Frame) => frame.phase === "streaming" || frame.phase === "completion";
  const head = frames.find(duringTurn)?.head;
  for (const [index, frame] of frames.entries()) {
    const detail = `frame ${index} ${JSON.stringify(frame)}`;
    const prev = index > 0 ? frames.at(index - 1) : undefined;
    const next = frames.at(index + 1);
    if (frame.phase !== "streaming" || prev?.thread !== frame.thread)
      assertScenario(Math.abs(frame.top - frame.max) <= 2, `off bottom at ${detail}`);
    if (
      prev?.thread === frame.thread &&
      next?.thread === frame.thread &&
      Math.abs(prev.top - next.top) <= 2
    ) {
      assertScenario(Math.abs(frame.top - prev.top) <= 2, `jump and snap back at ${detail}`);
    }
    if (duringTurn(frame)) assertScenario(frame.head === head, `changed head at ${detail}`);
    if (frame.phase === "held")
      assertScenario(frame.thread === "short", `stale promotion at ${detail}`);
  }
}

function observeTimeline(scroll: Locator, finished: string) {
  const markers = { finalText: finished, marker: LONG_ROW.source };
  return scroll.evaluateHandle((el, { finalText, marker }) => {
    const longRow = new RegExp(marker);
    const win = el.ownerDocument.defaultView!;
    const column = el.firstElementChild!;
    const frames: Frame[] = [];
    let phase = "cached";
    let raf = 0;
    let frame = 0;
    let sampled = -1;
    const sample = (resize: boolean) => {
      if (phase === "setup") return;
      if (!el.isConnected || !column.isConnected) throw new Error("timeline detached");
      const head = column.querySelector("[data-timeline-key]")?.getAttribute("data-timeline-key");
      if (!head || win.getComputedStyle(column).opacity === "0") return;
      const text = column.textContent;
      const thread = longRow.test(text)
        ? "long"
        : text.includes("horizontal overflow")
          ? "short"
          : null;
      if (!thread) throw new Error("unexpected timeline rows");
      if (phase === "fresh" && thread === "long" && !text.includes(finalText)) {
        throw new Error("switched to a cached partial turn");
      }
      if (sampled === frame) frames.pop();
      sampled = frame;
      frames.push({
        phase,
        thread,
        head,
        top: el.scrollTop,
        max: el.scrollHeight - el.clientHeight,
        resize,
      });
    };
    const tick = () => {
      frame++;
      sample(false);
      raf = win.requestAnimationFrame(tick);
    };
    const observer = new win.ResizeObserver(() => sample(true));
    observer.observe(column);
    observer.observe(el);
    tick();
    const next = () => new Promise<void>((resolve) => win.requestAnimationFrame(() => resolve()));
    return {
      async checkpoint(label: string) {
        await next();
        await next();
        phase = label;
      },
      async grow() {
        const img = el.ownerDocument.createElement("img");
        img.alt = "";
        img.style.display = "block";
        const loaded = new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error("image failed to load"));
        });
        column.append(img);
        img.src =
          "data:image/svg+xml," +
          encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="128"/>');
        await loaded;
        const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
        if (gap > 2) throw new Error(`image load left a ${gap}px gap before paint`);
        await next();
        await next();
        await next();
        img.height = 256;
        await next();
        await next();
        img.remove();
      },
      async settleMedia(clip: string | null) {
        const media = clip
          ? el.ownerDocument.createElement("video")
          : el.ownerDocument.createElement("img");
        media.style.cssText = "display:block;width:96px;height:0";
        column.append(media);
        const before = el.scrollHeight;
        const settled = new Promise<void>((resolve, reject) => {
          media.addEventListener(
            clip ? "loadedmetadata" : "error",
            () => {
              media.style.height = "160px";
              resolve();
            },
            { once: true },
          );
          if (clip) media.onerror = () => reject(new Error("video metadata unavailable"));
        });
        media.src = clip ?? "data:image/png;base64,AA==";
        await settled;
        await next();
        await next();
        await next();
        if (el.scrollHeight < before + 150) throw new Error("media failed to resize");
        media.remove();
        await next();
        await next();
      },
      stop() {
        win.cancelAnimationFrame(raf);
        observer.disconnect();
        return frames;
      },
    };
  }, markers);
}

export const threadSwitchStabilityScenario: QaScenario = {
  name: "thread-switch-stability",
  description:
    "Sample every frame of cached and held switches, long turn completion and late image loads, errors and video metadata for scroll flashes",
  preset: "stress",
  async run({ page, viewport, name, sandbox, outDir }) {
    const heavy = sandbox?.threads.heavy;
    assertScenario(sandbox && heavy, "expected the isolated stress timeline");
    const mobile = isMobileViewport(viewport);
    const scroll = page.locator("main [data-timeline-scroll]").first();
    const select = (long: boolean) =>
      selectSidebarThread(page, mobile, long ? "Heavy 224-item" : "SuperLongUnbrokenThreadTitle");
    const longRow = scroll.getByText(LONG_ROW).first();
    const shortRow = scroll.getByText(/Check horizontal overflow/).first();
    const pending: (() => void)[] = [];
    let onCompleted: (() => void) | undefined;
    let holding = false;
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.routeWebSocket(/\/ws(?:\?.*)?$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        if (holding && message.includes("fetch_agent_timeline_request") && message.includes(heavy))
          pending.push(() => server.send(message));
        else server.send(message);
      });
      server.onMessage((message) => {
        ws.send(message);
        if (holding && message.includes("turn_completed") && message.includes(heavy))
          onCompleted?.();
      });
    });
    await page.reload({ waitUntil: "load" });
    await waitForHidden(page.locator("#ren-boot-splash"));
    await select(true);
    await waitForVisible(longRow);
    await select(false);
    await waitForVisible(shortRow);
    const id = `switch-${name}`;
    const finished = `Finished tool stream ${id}.`;
    const probe = await observeTimeline(scroll, finished);
    const checkpoint = (phase: string) =>
      probe.evaluate((watch, label) => watch.checkpoint(label), phase);
    const send = async (prompt: string) => {
      await page.locator("main textarea").first().fill(prompt);
      await page.getByRole("button", { name: /^Send/ }).first().click();
    };
    const release = () => {
      holding = false;
      for (const run of pending.splice(0)) run();
    };
    let frames: Frame[];
    try {
      await select(true);
      await waitForVisible(longRow);
      await checkpoint("streaming");
      await send(`confirm tail ${name}`);
      await waitForVisible(
        scroll.getByText(new RegExp(`Acknowledged in sandbox.*confirm tail ${name}`)),
      );
      await waitForHidden(page.getByRole("button", { name: "Stop thread" }));
      await checkpoint("completion");
      await delay(500);
      await checkpoint("media");
      await probe.evaluate((watch) => watch.grow());
      const clip = await readFile("src/components/design/design-clip.mp4", "base64");
      for (const source of [null, `data:video/mp4;base64,${clip}`]) {
        await delay(350);
        await checkpoint(source ? "video-metadata" : "image-error");
        await probe.evaluate((watch, src) => watch.settleMedia(src), source);
      }
      await checkpoint("setup");
      const advance = (step: string) => writeFile(toolStreamGate(sandbox.stateDir, id, step), "");
      await Promise.all(
        Object.keys(toolStreamFrames(id))
          .filter((step) => step !== "shellDone" && step !== "finish")
          .map(advance),
      );
      await send(`tool stream stability ${id}`);
      await waitForVisible(page.getByRole("button", { name: "Stop thread" }));
      const runningTools = scroll
        .locator("[data-steps-group]")
        .last()
        .locator("button[data-disclosure]:not([data-step-key]) [data-shimmer]");
      await waitForVisible(runningTools);
      await advance("shellDone");
      await waitForHidden(runningTools);
      await page.waitForFunction(
        (el) => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 2,
        await scroll.elementHandle({ timeout: SCENARIO_TIMEOUT }),
        { timeout: SCENARIO_TIMEOUT },
      );
      await checkpoint("running");
      await select(false);
      await waitForVisible(shortRow);
      await checkpoint("held");
      holding = true;
      await select(true);
      await waitForVisible(scroll.locator(":scope > [inert]"));
      assertScenario(pending.length, "expected a held tail request");
      const completed = new Promise<void>((resolve) => {
        onCompleted = resolve;
      });
      await advance("finish");
      await Promise.race([
        completed,
        delay(700, null, { ref: false }).then(() => {
          throw new Error("turn did not finish during switch hold");
        }),
      ]);
      await checkpoint("fresh");
      release();
      await waitForVisible(scroll.getByText(finished));
      await checkpoint("done");
    } finally {
      release();
      frames = await probe.evaluate((watch) => watch.stop());
      await probe.dispose();
      await writeFile(
        path.join(outDir, `thread-switch-stability-${name}.json`),
        JSON.stringify(frames, null, 2),
      );
    }
    assertSwitchFrames(frames);
    for (const phase of [
      "cached",
      "streaming",
      "completion",
      "media",
      "video-metadata",
      "image-error",
      "running",
      "held",
      "fresh",
    ]) {
      assertScenario(
        frames.some(
          (frame) =>
            frame.phase === phase &&
            (phase === "held"
              ? frame.thread === "short"
              : frame.thread === "long" && frame.max > 0),
        ),
        `missing ${phase} frames`,
      );
    }
    const media = frames.filter((frame) => frame.phase === "media" && frame.resize);
    const first = media.at(0);
    assertScenario(
      first && media.some((frame) => frame.max > first.max + 100),
      "missing late image growth",
    );
  },
};
