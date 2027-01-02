import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Locator } from "playwright-core";
import { toolStreamFrames, toolStreamGate } from "../sandbox/tool-stream.ts";
import {
  assertScenario,
  deferred,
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

export interface OpacitySample {
  phase: string;
  ms: number;
  opacity: number;
  opacityAnimations: ("CSSTransition" | "Animation")[];
}

const OPACITY_EPSILON = 0.01;

export function assertOpacityTransitions(samples: OpacitySample[]) {
  const byPhase = new Map<string, OpacitySample[]>();
  for (const [index, sample] of samples.entries()) {
    const detail = `sample ${index} ${JSON.stringify(sample)}`;
    assertScenario(
      sample.opacityAnimations.length <= 1,
      `competing opacity animations at ${detail}`,
    );
    assertScenario(
      !sample.opacityAnimations.includes("Animation"),
      `WAAPI animation targeting opacity at ${detail}`,
    );
    const list = byPhase.get(sample.phase);
    if (list) list.push(sample);
    else byPhase.set(sample.phase, [sample]);
  }
  for (const [phase, list] of byPhase) {
    let brightening = false;
    let peak = 0;
    let minOpacity = 1;
    let minIndex = -1;
    for (const [index, sample] of list.entries()) {
      const prev = index > 0 ? list.at(index - 1) : undefined;
      if (sample.opacity < minOpacity) {
        minOpacity = sample.opacity;
        minIndex = index;
      }
      if (prev && sample.opacity > prev.opacity + OPACITY_EPSILON) {
        brightening = true;
        peak = Math.max(peak, sample.opacity);
      } else if (brightening) {
        peak = Math.max(peak, sample.opacity);
        assertScenario(
          sample.opacity >= peak - OPACITY_EPSILON,
          `opacity reversed darker during ${phase} at sample ${index} ${JSON.stringify(sample)} (peak ${peak})`,
        );
      }
    }
    const finalOpacity = list.at(-1)?.opacity ?? 0;
    assertScenario(
      minIndex >= 0 && minOpacity < 0.95,
      `missing dim sample during ${phase} (min ${minOpacity})`,
    );
    assertScenario(
      brightening && finalOpacity > 0.99,
      `column did not recover to full opacity after dimming during ${phase} (min ${minOpacity}, final ${finalOpacity})`,
    );
    if (phase === "dim-redirect") {
      assertScenario(
        minOpacity > 0.54,
        `dim redirect missed active dim window (${minOpacity}) during ${phase}`,
      );
    }
    if (phase === "leave-redirect" || phase === "mid-leave-land") {
      assertScenario(
        minOpacity < 0.55,
        `transition did not enter leaving fade (${minOpacity}) during ${phase}`,
      );
      assertScenario(
        minOpacity > 0.1,
        `leaving transition cleared or snapped to black (${minOpacity}) during ${phase}`,
      );
    }
  }
}

interface TimelineGate {
  __renQaTimelineResponses?: (() => void)[];
}

function installTimelineGate(heldId: string) {
  const scope: typeof globalThis & TimelineGate = globalThis;
  globalThis.WebSocket = class extends WebSocket {
    constructor(...args: ConstructorParameters<typeof WebSocket>) {
      super(...args);
      this.addEventListener("message", (event: MessageEvent) => {
        const buffered = scope.__renQaTimelineResponses;
        if (
          !buffered ||
          typeof event.data !== "string" ||
          !event.data.includes("fetch_agent_timeline_response")
        )
          return;
        const envelope: unknown = JSON.parse(event.data);
        if (!envelope || typeof envelope !== "object" || !("message" in envelope)) return;
        const { message } = envelope;
        if (
          !message ||
          typeof message !== "object" ||
          !("type" in message) ||
          message.type !== "fetch_agent_timeline_response" ||
          !("payload" in message)
        )
          return;
        const { payload } = message;
        if (
          !payload ||
          typeof payload !== "object" ||
          !("agentId" in payload) ||
          payload.agentId !== heldId
        )
          return;
        event.stopImmediatePropagation();
        buffered.push(() => this.dispatchEvent(event));
      });
    }
  };
}

function observeOpacity(scroll: Locator, heldThreadId: string) {
  return scroll.evaluateHandle((el, heldId) => {
    const win = el.ownerDocument.defaultView;
    const column = el.firstElementChild;
    if (!win || !column) throw new Error("Missing timeline column or defaultView");
    const navigateTo = (id: string) => {
      const next = new URL(win.location.href);
      next.searchParams.set("thread", id);
      win.history.replaceState(null, "", `${next.pathname}${next.search}${next.hash}`);
      win.dispatchEvent(new win.PopStateEvent("popstate"));
    };
    const samples: OpacitySample[] = [];
    const t0 = win.performance.now();
    let phase = "idle";
    let raf = 0;
    const waiters = new Set<{ check: (opacity: number) => boolean; resolve: () => void }>();
    const sample = () => {
      const opacity = Number.parseFloat(win.getComputedStyle(column).opacity);
      for (const waiter of waiters) {
        if (waiter.check(opacity)) {
          waiters.delete(waiter);
          waiter.resolve();
        }
      }
      if (phase === "idle") return;
      const opacityAnimations: ("CSSTransition" | "Animation")[] = [];
      for (const anim of column.getAnimations()) {
        const ctor = anim.constructor.name;
        const transitionProperty =
          "transitionProperty" in anim
            ? (anim as { transitionProperty?: unknown }).transitionProperty
            : undefined;
        const isCssTransition = ctor === "CSSTransition" && transitionProperty === "opacity";
        const hasGetKeyframes = (
          effect: unknown,
        ): effect is { getKeyframes: () => ReadonlyArray<{ opacity?: unknown }> } =>
          typeof effect === "object" &&
          effect !== null &&
          "getKeyframes" in effect &&
          typeof effect.getKeyframes === "function";
        const effect: unknown = anim.effect;
        const hasOpacityKeyframe =
          ctor !== "CSSTransition" &&
          hasGetKeyframes(effect) &&
          effect.getKeyframes().some((kf) => kf.opacity !== undefined);
        if (isCssTransition) opacityAnimations.push("CSSTransition");
        else if (hasOpacityKeyframe) opacityAnimations.push("Animation");
      }
      samples.push({
        phase,
        ms: Math.round(win.performance.now() - t0),
        opacity: Number(opacity.toFixed(4)),
        opacityAnimations,
      });
    };
    const tick = () => {
      sample();
      raf = win.requestAnimationFrame(tick);
    };
    tick();
    const waitFor = (check: (opacity: number) => boolean, timeoutMs = 4000) =>
      new Promise<void>((resolve, reject) => {
        const current = Number.parseFloat(win.getComputedStyle(column).opacity);
        if (check(current)) {
          resolve();
          return;
        }
        const entry = {
          check,
          resolve: () => {
            win.clearTimeout(timer);
            resolve();
          },
        };
        const timer = win.setTimeout(() => {
          waiters.delete(entry);
          reject(
            new Error(
              `timed out waiting for opacity threshold during ${phase} (current ${win.getComputedStyle(column).opacity})`,
            ),
          );
        }, timeoutMs);
        waiters.add(entry);
      });
    const switchToHeld = async (threshold: number) => {
      navigateTo(heldId);
      await waitFor((opacity) => opacity < threshold);
    };
    return {
      setPhase(next: string) {
        phase = next;
      },
      async redirectBelow(threshold: number, redirectTo: string) {
        await switchToHeld(threshold);
        navigateTo(redirectTo);
      },
      async landBelow(threshold: number) {
        const scope: typeof globalThis & TimelineGate = globalThis;
        const buffered: (() => void)[] = [];
        scope.__renQaTimelineResponses = buffered;
        try {
          await switchToHeld(threshold);
        } finally {
          delete scope.__renQaTimelineResponses;
        }
        if (!buffered.length) throw new Error("missing timeline response at leaving threshold");
        for (const deliver of buffered) deliver();
      },
      waitSettled() {
        return waitFor((opacity) => opacity > 0.99);
      },
      stop() {
        win.cancelAnimationFrame(raf);
        return samples;
      },
    };
  }, heldThreadId);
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
    const win = el.ownerDocument.defaultView;
    const column = el.firstElementChild;
    if (!win || !column) throw new Error("Missing timeline column or defaultView");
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

async function checkReadingAnchor(scroll: Locator) {
  await scroll.evaluate(async (el) => {
    const win = el.ownerDocument.defaultView;
    const column = el.firstElementChild;
    if (!win || !column) throw new Error("Missing timeline column or defaultView");
    const replies = column.querySelectorAll("[data-timeline-segments]");
    const reply = replies.item(Math.floor(replies.length / 2));
    const code = reply.lastElementChild;
    if (!code) throw new Error("Missing code block in anchor reply");
    const top = () => code.getBoundingClientRect().top - el.getBoundingClientRect().top;
    const paint = () =>
      new Promise<void>((resolve) =>
        win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())),
      );
    el.style.setProperty("overflow-anchor", "none");
    const inset = Number.parseFloat(win.getComputedStyle(el).scrollPaddingTop);
    el.scrollTop += top() - inset;
    await paint();
    const start = top();
    if (Math.abs(start - inset) > 1) throw new Error(`failed to enter history at ${start}px`);
    const samples: number[] = [];
    const observer = new win.ResizeObserver(() => samples.push(top()));
    const img = el.ownerDocument.createElement("img");
    img.style.display = "block";
    try {
      observer.observe(column);
      replies[0].append(img);
      img.src =
        "data:image/svg+xml," +
        encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="180"/>');
      await img.decode();
      await paint();
      img.remove();
      await paint();
      reply.prepend(img);
      await paint();
      img.height = 70;
      await paint();
      img.remove();
      await paint();
      replies[replies.length - 1].append(img);
      await paint();
      if (samples.length < 6 || samples.some((y) => Math.abs(y - start) > 1))
        throw new Error(
          `late layout moved reading position from ${start}px: ${samples.join(", ")}`,
        );
      observer.disconnect();
      replies[0].append(img);
      img.height = 240;
      await paint();
      el.scrollTop = el.scrollHeight - el.clientHeight - 95;
      await paint();
      const last = replies[replies.length - 1];
      const before = last.getBoundingClientRect().top;
      img.remove();
      await paint();
      const drift = last.getBoundingClientRect().top - before;
      if (Math.abs(drift) > 1) throw new Error(`scroll clamp shifted reading by ${drift}px`);

      const markdown = reply.querySelector("[data-markdown-blocks]");
      if (!markdown) throw new Error("missing [data-markdown-blocks] in assistant reply");
      const firstBlock = markdown.firstElementChild;
      if (!firstBlock) throw new Error("missing first markdown block");
      const extraBlocks = Array.from({ length: 14 }, (_, i) => {
        const block = el.ownerDocument.createElement("div");
        block.textContent = `Intra-segment paragraph ${i} keeping reading anchor stable across inline media decode.`;
        block.style.cssText = "padding:16px 0";
        markdown.append(block);
        return block;
      });
      const readingBlock = extraBlocks[10];
      const blockTop = () =>
        readingBlock.getBoundingClientRect().top - el.getBoundingClientRect().top;
      const inlineImg = el.ownerDocument.createElement("img");
      inlineImg.style.cssText = "display:block;width:96px;height:120px";
      inlineImg.src =
        "data:image/svg+xml," +
        encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="120"/>');
      try {
        firstBlock.prepend(inlineImg);
        await inlineImg.decode();
        await paint();
        el.scrollTop += blockTop() - inset;
        await paint();
        const blockStart = blockTop();
        if (Math.abs(blockStart - inset) > 1)
          throw new Error(`failed to position intra-segment block at ${blockStart}px`);
        const intraSamples: number[] = [];
        const intraObserver = new win.ResizeObserver(() => intraSamples.push(blockTop()));
        try {
          intraObserver.observe(column);
          inlineImg.style.height = "300px";
          await paint();
          inlineImg.style.height = "150px";
          await paint();
          if (intraSamples.length < 2 || intraSamples.some((y) => Math.abs(y - blockStart) > 1))
            throw new Error(
              `intra-segment inline media moved reading block from ${blockStart}px: ${intraSamples.join(", ")}`,
            );
        } finally {
          intraObserver.disconnect();
        }
      } finally {
        inlineImg.remove();
        for (const block of extraBlocks) block.remove();
      }
    } finally {
      observer.disconnect();
      img.remove();
      el.style.removeProperty("overflow-anchor");
      el.scrollTop = el.scrollHeight;
    }
  });
}

export const threadSwitchStabilityScenario: QaScenario = {
  name: "thread-switch-stability",
  description:
    "Sample every frame of cached and held switches, long turn completion and late image loads, errors and video metadata for scroll flashes",
  preset: "stress",
  async run({ page, viewport, name, sandbox, outDir }) {
    const heavy = sandbox?.threads.heavy;
    const overflow = sandbox?.threads.overflow;
    const intl = sandbox?.threads.intl;
    assertScenario(sandbox && heavy && overflow && intl, "expected the isolated stress timeline");
    const mobile = isMobileViewport(viewport);
    const scroll = page.locator("main [data-timeline-scroll]").first();
    const select = (long: boolean) =>
      selectSidebarThread(page, mobile, long ? "Heavy 224-item" : "SuperLongUnbrokenThreadTitle");
    const longRow = scroll.getByText(LONG_ROW).first();
    const shortRow = scroll.getByText(/Check horizontal overflow/).first();
    const intlRow = scroll.getByText(/bidi 文字列/).first();
    const pending: (() => void)[] = [];
    const heldTail = deferred();
    const completed = deferred();
    let holdThreadId: string | null = null;
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.routeWebSocket(/\/ws(?:\?.*)?$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        if (
          holdThreadId &&
          message.includes("fetch_agent_timeline_request") &&
          message.includes(holdThreadId)
        ) {
          pending.push(() => server.send(message));
          if (holdThreadId === heavy) heldTail.resolve();
        } else server.send(message);
      });
      server.onMessage((message) => {
        ws.send(message);
        if (holdThreadId === heavy && message.includes("turn_completed") && message.includes(heavy))
          completed.resolve();
      });
    });
    await page.addInitScript(installTimelineGate, intl);
    await page.reload({ waitUntil: "load" });
    await waitForHidden(page.locator("#ren-boot-splash"));
    await select(true);
    await waitForVisible(longRow);
    await checkReadingAnchor(scroll);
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
      holdThreadId = null;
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
      holdThreadId = heavy;
      await select(true);
      await waitForVisible(scroll.locator(':scope > :first-child[aria-hidden="true"]'));
      const deadline = delay(700, null, { ref: false });
      await Promise.race([heldTail.promise, deadline]);
      assertScenario(pending.length, "expected a held tail request");
      await advance("finish");
      await Promise.race([
        completed.promise,
        deadline.then(() => {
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

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await select(false);
    await waitForVisible(shortRow);
    const opacityProbe = await observeOpacity(scroll, intl);
    const setOpacityPhase = (phase: string) =>
      opacityProbe.evaluate((watch, label) => watch.setPhase(label), phase);
    const redirectBelow = (threshold: number, redirectTo: string) =>
      opacityProbe.evaluate((watch, args) => watch.redirectBelow(args.threshold, args.redirectTo), {
        threshold,
        redirectTo,
      });
    const waitOpacitySettled = () => opacityProbe.evaluate((watch) => watch.waitSettled());
    await waitOpacitySettled();
    let opacitySamples: OpacitySample[];
    try {
      holdThreadId = intl;
      await setOpacityPhase("dim-redirect");
      await redirectBelow(0.88, heavy);
      await waitForVisible(longRow);
      await waitOpacitySettled();
      await delay(350);
      await setOpacityPhase("idle");
      pending.length = 0;

      await setOpacityPhase("leave-redirect");
      await redirectBelow(0.54, overflow);
      await waitForVisible(shortRow);
      await waitOpacitySettled();
      await delay(250);
      await setOpacityPhase("idle");
      pending.length = 0;

      holdThreadId = null;
      await setOpacityPhase("mid-leave-land");
      await opacityProbe.evaluate((watch) => watch.landBelow(0.54));
      await waitForVisible(intlRow);
      await waitOpacitySettled();
      await delay(250);
      await setOpacityPhase("idle");
    } finally {
      release();
      opacitySamples = await opacityProbe.evaluate((watch) => watch.stop());
      await opacityProbe.dispose();
      await writeFile(
        path.join(outDir, `thread-switch-opacity-${name}.json`),
        JSON.stringify(opacitySamples, null, 2),
      );
    }
    assertOpacityTransitions(opacitySamples);
    for (const phase of ["dim-redirect", "leave-redirect", "mid-leave-land"]) {
      assertScenario(
        opacitySamples.some((sample) => sample.phase === phase),
        `missing opacity samples for ${phase}`,
      );
    }
  },
};
