import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import { createOptimisticStore } from "../../lib/composer/optimistic";
import { readTranslateY } from "../../lib/platform/keyboardFlight";
import { bindVisualViewport } from "../../lib/platform/viewport";
import { Composer, type ComposerProps } from "./Composer";
import { NewThreadCanvas } from "./NewThreadCanvas";
import { must } from "../../test/assert";
import { stubMatchMedia } from "../../test/domStubs";

const DOCK = 108;
const DROP = 8;
const HEADING = 100;
const GAP = 16;
const SHORTCUT_BAR = 69;
const KEYBOARD = 328;

interface Glide {
  from: number;
  to: number;
  finish: () => void;
}

const glides = new Map<Element, Glide>();
const cleanups: (() => void)[] = [];
let progress = 0;

const idle = (): unknown =>
  new Proxy(() => new Promise(() => {}), {
    get: (_t, key) => (key === "then" ? undefined : idle()),
  });
const draft = {
  sessionId: 1,
  text: "Sea",
  images: [],
  attachments: [],
  uploads: [],
  error: null,
  issue: null,
  canSubmit: true,
  provider: "claude",
  modelId: "haiku",
  thinkingOptionId: null,
  permissionId: null,
  providerOptions: null,
  carriesOptions: false,
  cwd: "/repo",
  matchedProfileId: null,
  systemPrompt: null,
  systemPromptSource: null,
  focusKey: 0,
  onTextChange: () => {},
  onError: () => {},
  onUpdateFiles: () => {},
  isUploadPending: () => false,
  onModelChange: () => {},
  onApplyProfile: () => {},
  onReasoningChange: () => {},
  onPermissionsChange: () => {},
  onOptionsChange: () => {},
  onClearSystemPrompt: () => {},
  onChooseLocation: () => {},
  onSubmit: async () => {},
} as unknown as ComposerProps["newThread"];

const offsetOf = (el: Element) => {
  const glide = glides.get(el);
  return glide ? glide.from + (glide.to - glide.from) * progress : 0;
};

beforeEach(() => {
  progress = 0;
  glides.clear();
  stubMatchMedia();
  const computed = window.getComputedStyle.bind(window);
  vi.stubGlobal("getComputedStyle", (el: Element) =>
    glides.has(el) ? { translate: `0px ${offsetOf(el)}px`, paddingTop: "0px" } : computed(el),
  );
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value(this: Element, frames: { translate?: string }[]) {
      const fromTranslate = frames[0]?.translate;
      const toTranslate = frames[1]?.translate;
      if (!fromTranslate || !toTranslate) return { onfinish: null, cancel() {}, currentTime: 0 };
      progress = 0;
      let resolve = () => {};
      const finished = new Promise<void>((done) => (resolve = done));
      const animation = { finished, cancel: () => void glides.delete(this) };
      glides.set(this, {
        from: readTranslateY(fromTranslate),
        to: readTranslateY(toTranslate),
        finish: resolve,
      });
      return animation;
    },
  });
});

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  document.body.replaceChildren();
  delete document.documentElement.dataset.nativeKeyboard;
  Reflect.deleteProperty(Element.prototype, "animate");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mountStage(options: { height: number; centered: boolean }) {
  vi.stubGlobal("innerHeight", options.height);
  document.documentElement.dataset.nativeKeyboard = "true";
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  const [dock, setDock] = createSignal(DOCK);
  const [lift, setLift] = createSignal(0);
  const [centered, setCentered] = createSignal(options.centered);
  let arm: (() => void) | null = null;
  const client = idle() as RoutedRenDaemonClient;

  const parts = () => {
    const canvas = root.firstElementChild!;
    const outer = root.lastElementChild!;
    return {
      canvas,
      inner: canvas.firstElementChild!,
      slot: canvas.querySelector("[data-composer-slot]"),
      outer,
      column: outer.firstElementChild as HTMLElement,
    };
  };
  const layout = () => {
    const { canvas, slot } = parts();
    const dock = Number.parseFloat(
      (canvas as HTMLElement).style.getPropertyValue("--canvas-bottom-inset"),
    );
    const inset = Number(/- (\d+)px/.exec(root.style.getPropertyValue("--vv-height"))?.[1] ?? 0);
    const stage = options.height - inset;
    const drop = root.dataset.keyboardOpen === "true" ? DROP : 0;
    const reserved = (slot ? GAP : 0) + dock - drop;
    const free = stage - HEADING - reserved;
    const innerBottom = (free > 0 ? free * 0.47 : free) + HEADING;
    return { stage, drop, innerBottom, slotBottom: innerBottom + reserved };
  };
  const rect = (top: number, bottom: number) =>
    ({ top, bottom, height: bottom - top, left: 0, right: 0, width: 0, x: 0, y: top }) as DOMRect;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(DOCK);
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (!root.firstElementChild || !root.lastElementChild) return rect(0, 0);
    const { canvas, inner, slot, outer, column } = parts();
    const box = layout();
    if (this === canvas) return rect(0, box.stage);
    if (this === inner)
      return rect(box.innerBottom - HEADING + offsetOf(inner), box.innerBottom + offsetOf(inner));
    if (this === slot) return rect(box.innerBottom + GAP, box.slotBottom);
    const dockTop = box.stage + box.drop - DOCK + offsetOf(outer);
    if (this === outer) return rect(dockTop, dockTop + DOCK);
    const shift = Number(/, (-?[\d.]+)px,/.exec(column.style.transform)?.[1] ?? 0);
    if (this === column) return rect(dockTop + shift, dockTop + shift + DOCK);
    return rect(0, 0);
  });

  cleanups.push(
    render(
      () => (
        <>
          <NewThreadCanvas
            bottomInset={dock()}
            centered={centered()}
            onLift={setLift}
            selector={<div />}
          />
          <Composer
            client={client}
            dictationClient={client}
            clientEpoch={1}
            thread={null}
            threads={[]}
            locations={[]}
            unreadThreadIds={new Set()}
            workingThreadIds={new Set()}
            connState="connected"
            optimistic={createOptimisticStore()}
            creating={false}
            newThread={draft}
            harnessCatalog={[]}
            profiles={[]}
            harnessPrefs={{}}
            onHarnessSwitched={() => {}}
            onHeightChange={setDock}
            centerLift={centered() ? lift() : 0}
            handleRef={(handle) => (arm = handle?.armLaunchGlide ?? null)}
            readSentPrompts={() => null}
            onEngage={() => {}}
          />
        </>
      ),
      root,
    ),
  );
  cleanups.push(bindVisualViewport());

  const composerTop = () => parts().column.getBoundingClientRect().top;
  const headingBottom = () => parts().inner.getBoundingClientRect().bottom;
  return {
    lift,
    setCentered,
    send: () => {
      arm!();
      setCentered(false);
    },
    composerTop,
    headingBottom,
    outer: () => parts().outer as HTMLElement,
    slotTop: () => parts().slot!.getBoundingClientRect().top,
    keyboard: (inset: number, duration = 383) => {
      window.dispatchEvent(new CustomEvent("ren-native-keyboard", { detail: { inset, duration } }));
      flush();
    },
    sample: () =>
      [0, 0.25, 0.5, 0.75, 1].map((at) => {
        progress = at;
        return { composer: composerTop(), gap: composerTop() - headingBottom() };
      }),
    land: async () => {
      progress = 1;
      for (const glide of glides.values()) glide.finish();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

const expectSteady = (samples: { composer: number; gap: number }[], direction: 1 | -1) => {
  samples.forEach(({ gap }) => expect(Math.abs(gap - GAP)).toBeLessThanOrEqual(1));
  samples
    .slice(1)
    .forEach(({ composer }, i) =>
      expect((composer - must(samples[i], `sample[${i}]`).composer) * direction).toBeGreaterThan(0),
    );
};

describe("new-thread composer under the native keyboard", () => {
  it.each([
    ["shortcut bar", SHORTCUT_BAR],
    ["full keyboard", KEYBOARD],
  ])("stays centered with its heading while the %s opens and closes", async (_name, inset) => {
    const stage = mountStage({ height: 768, centered: true });
    const resting = stage.composerTop();
    const restingLift = stage.lift();
    expect(restingLift).toBeGreaterThan(0);

    stage.keyboard(inset);
    expect(stage.lift()).toBe(restingLift);
    const opening = stage.sample();
    expect(opening[0]?.composer).toBeCloseTo(resting, 5);
    expectSteady(opening, -1);
    await stage.land();
    expect(stage.composerTop()).toBeCloseTo(opening.at(-1)!.composer, 5);
    expect(Math.abs(stage.composerTop() - stage.slotTop())).toBeLessThanOrEqual(0.5);
    expect(stage.lift()).toBeGreaterThan(0);
    expect(stage.outer().dataset.lifted).toBe("true");

    const open = stage.composerTop();
    stage.keyboard(0);
    const closing = stage.sample();
    expect(closing[0]?.composer).toBeCloseTo(open, 5);
    expectSteady(closing, 1);
    await stage.land();
    expect(stage.composerTop()).toBeCloseTo(resting, 5);
    expect(stage.lift()).toBe(restingLift);
  });

  it("turns back from where it is, both mid-open and mid-close", async () => {
    const stage = mountStage({ height: 768, centered: true });
    const resting = stage.composerTop();
    stage.keyboard(KEYBOARD);
    progress = 0.4;
    const midOpen = stage.composerTop();
    stage.keyboard(0);
    const back = stage.sample();
    expect(back[0]?.composer).toBeCloseTo(midOpen, 5);
    expectSteady(back, 1);
    expect(back.at(-1)!.composer).toBeCloseTo(resting, 5);
    await stage.land();
    expect(stage.composerTop()).toBeCloseTo(resting, 5);

    stage.keyboard(KEYBOARD, 0);
    const open = stage.composerTop();
    stage.keyboard(0);
    progress = 0.4;
    const midClose = stage.composerTop();
    stage.keyboard(KEYBOARD);
    const reopened = stage.sample();
    expect(reopened[0]?.composer).toBeCloseTo(midClose, 5);
    expectSteady(reopened, -1);
    await stage.land();
    expect(stage.composerTop()).toBeCloseTo(open, 5);
  });

  it.each([
    ["docks", true],
    ["centers", false],
  ])(
    "lands at once when the layout %s midway, so the composer never waits behind the keyboard",
    async (_name, centered) => {
      const stage = mountStage({ height: 844, centered });
      stage.keyboard(KEYBOARD);
      progress = 0.9;
      stage.setCentered(!centered);
      flush();
      await Promise.resolve();
      flush();
      expect(glides.size).toBe(0);
      const landed = stage.composerTop();
      expect(landed).toBeCloseTo(centered ? 844 - KEYBOARD + DROP - DOCK : stage.slotTop(), 0);
      await stage.land();
      expect(stage.composerTop()).toBe(landed);
    },
  );

  it("re-aims the opening glide at the dock when a send lets the composer down midway", async () => {
    const stage = mountStage({ height: 844, centered: true });
    stage.keyboard(KEYBOARD);
    progress = 0.3;
    const travelled = readTranslateY(getComputedStyle(stage.outer()).translate);
    stage.send();
    flush();
    await Promise.resolve();
    const samples = stage.sample();
    expect(samples[0]?.composer).toBeCloseTo(844 - DOCK + travelled, 5);
    expect(samples.at(-1)!.composer).toBeCloseTo(844 - KEYBOARD + DROP - DOCK, 5);
    await stage.land();
    expect(stage.composerTop()).toBeCloseTo(844 - KEYBOARD + DROP - DOCK, 5);
  });

  it("settles onto the dock without a step once the stage is too short to center", async () => {
    const stage = mountStage({ height: 520, centered: true });
    let previous: number | null = null;
    for (let inset = 200; inset <= 340; inset++) {
      stage.keyboard(inset, 0);
      expect(Math.abs(stage.composerTop() - stage.slotTop())).toBeLessThanOrEqual(0.5);
      const jump = previous === null ? 0 : Math.abs(stage.composerTop() - previous);
      expect(jump).toBeLessThanOrEqual(1.5);
      previous = stage.composerTop();
    }
    expect(stage.lift()).toBe(0);
    expect(stage.outer().dataset.lifted).toBeUndefined();

    stage.keyboard(0, 0);
    expect(stage.lift()).toBeGreaterThan(0);
    stage.keyboard(340);
    expectSteady(stage.sample(), -1);
    await stage.land();
    expect(stage.lift()).toBe(0);
    expect(stage.composerTop()).toBeCloseTo(520 - 340 + DROP - DOCK, 5);
  });

  it("rides the keyboard at the dock when it isn't centered", async () => {
    const stage = mountStage({ height: 844, centered: false });
    const docked = stage.composerTop();
    expect(docked).toBe(844 - DOCK);
    stage.keyboard(KEYBOARD);
    expect(stage.sample().at(-1)!.composer).toBeCloseTo(docked - KEYBOARD + DROP, 5);
    await stage.land();
    expect([stage.lift(), stage.composerTop()]).toEqual([0, docked - KEYBOARD + DROP]);
    stage.keyboard(0);
    expect(stage.sample().at(-1)!.composer).toBeCloseTo(docked, 5);
  });
});
