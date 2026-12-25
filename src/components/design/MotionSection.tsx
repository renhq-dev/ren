import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount } from "solid-js";
import Plus from "lucide-solid/icons/plus";
import Shuffle from "lucide-solid/icons/shuffle";
import Sparkles from "lucide-solid/icons/sparkles";
import { speedRate, type WorkbenchSpeedId } from "./workbenchUrl";
import { isDisabled } from "../../lib/interaction/disabled";
import { ignoreHeldKey } from "../../lib/interaction/heldEnter";
import { blockRepeatedEnter, isImeKeyEvent } from "../../lib/interaction/keyGuards";
import { createTabIndicator, measureIndicator, resolveTabKey } from "../../lib/interaction/tabs";
import { captureRects, playFlip, type FlipHandle } from "../../lib/motion/flip";
import { rubberband } from "../../lib/motion/gestures";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import {
  createSpringSlot,
  dampingRatio,
  projectMomentum,
  REST_PX,
  REST_UNIT,
  settleMs,
  SPRING_CONTROL,
  SPRING_FLICK,
  SPRING_OVERLAY_IN,
  SPRING_UI,
  springChannels,
  VelocityTracker,
  type SpringPreset,
} from "../../lib/motion/spring";
import { haptic, type Haptic } from "../../lib/platform/platform";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { CopyIcon } from "../ui/CopyIcon";
import { ReorderControls } from "../ui/ReorderControls";
import { BusyLabel } from "../ui/States";
import { Tabs } from "../ui/Tabs";
import tabsStyles from "../ui/Tabs.module.css";
import { Caption, Section, Specimen, specimenSettings } from "./Specimen";
import s from "./Specimen.module.css";
import styles from "./MotionSection.module.css";

const PUCK = 24;
const PAD_PUCK = 32;
const KEY_THROW = 1600;

const SPEED_ITEMS: ReadonlyArray<{ id: WorkbenchSpeedId; label: string }> = [
  { id: "0.25", label: "0.25×" },
  { id: "0.5", label: "0.5×" },
  { id: "1", label: "1×" },
];

const ARROWS: Partial<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const LANES = [
  {
    id: "control",
    name: "SPRING_CONTROL",
    use: "Hover glide, rails, warm tooltips",
    preset: SPRING_CONTROL,
  },
  { id: "ui", name: "SPRING_UI", use: "Chrome, panes, FLIP", preset: SPRING_UI },
  { id: "flick", name: "SPRING_FLICK", use: "Drawers, sheets, throws", preset: SPRING_FLICK },
] as const;

const TUNER_PRESETS = [
  { id: "control", label: "SPRING_CONTROL", preset: SPRING_CONTROL },
  { id: "ui", label: "SPRING_UI", preset: SPRING_UI },
  { id: "flick", label: "SPRING_FLICK", preset: SPRING_FLICK },
  { id: "overlay", label: "SPRING_OVERLAY_IN", preset: SPRING_OVERLAY_IN },
] as const;

const ROWS = [
  { id: "login", title: "Fix login redirect" },
  { id: "usage", title: "Ship the usage strip" },
  { id: "notes", title: "Draft release notes" },
  { id: "rail", title: "Audit the icon rail" },
] as const;

const CLIP_TABS = [
  { id: "full", label: "Full" },
  { id: "820", label: "820" },
  { id: "390", label: "390" },
  { id: "stress", label: "Stress preview" },
] as const;

type Row = (typeof ROWS)[number];
type ClipTabId = (typeof CLIP_TABS)[number]["id"];

const ratio = (preset: SpringPreset) => `ζ ${dampingRatio(preset).toFixed(2)}`;

function formatSpringSnippet(preset: SpringPreset): string {
  const damping = Math.round(preset.damping * 100) / 100;
  const mass = Math.round(preset.mass * 100) / 100;
  return `{ stiffness: ${Math.round(preset.stiffness)}, damping: ${damping}, mass: ${mass} } satisfies SpringPreset`;
}

function Readout(props: { onReady: (api: ReadoutApi) => void }) {
  let state!: HTMLSpanElement;
  let detail!: HTMLSpanElement;
  onMount(() =>
    props.onReady({
      begin(durationMs) {
        state.dataset.state = "moving";
        state.textContent = "Moving";
        detail.textContent = `${durationMs} ms`;
        detail.dataset.duration = String(durationMs);
      },
      rest() {
        state.dataset.state = "rest";
        state.textContent = "At rest";
      },
    }),
  );
  return (
    <div class={styles.readout}>
      <span ref={(el) => (state = el)} class={styles.state} data-state="rest" data-spring-state>
        At rest
      </span>
      <span ref={(el) => (detail = el)} class={s.caption} data-spring-frames data-duration="0">
        120 Hz
      </span>
    </div>
  );
}

interface ReadoutApi {
  begin(durationMs: number): void;
  rest(): void;
}

function SpringLanes() {
  const { speed } = specimenSettings;
  const motions = LANES.map(createSpringSlot);
  const resting = LANES.map(() => 0);
  const pucks: HTMLSpanElement[] = [];
  let readout: ReadoutApi | undefined;
  const [side, setSide] = createSignal(0);

  const pose = (value: number) =>
    `translate3d(calc((100cqw - ${PUCK}px) * ${value.toFixed(5)}), 0, 0)`;

  onCleanup(() => {
    for (const motion of motions) motion.stop();
  });

  const reverse = () => {
    const next = side() === 0 ? 1 : 0;
    setSide(next);
    const rate = speedRate(speed());
    const live = motions.map(
      (motion, i) => motion.stop() ?? { value: [resting[i]], velocity: [0] },
    );
    let maxDuration = 0;
    let anyRunning = false;
    for (let i = 0; i < LANES.length; i++) {
      const lane = LANES[i];
      resting[i] = next;
      pucks[i].style.transform = pose(next);
      const handle = motions[i].play({
        channels: [
          { from: live[i].value[0], to: next, velocity: live[i].velocity[0], rest: REST_UNIT },
        ],
        layers: [{ el: pucks[i], pose: ([p]) => ({ transform: pose(p) }) }],
        preset: lane.preset,
        playbackRate: rate,
        onRest: () => {
          if (motions.every((motion) => !motion.current())) readout?.rest();
        },
      });
      if (handle.isRunning()) {
        anyRunning = true;
        maxDuration = Math.max(maxDuration, handle.duration);
      }
    }
    if (anyRunning) readout?.begin(maxDuration);
    else readout?.rest();
  };

  return (
    <div class={styles.lanes}>
      <For each={LANES}>
        {(lane, i) => (
          <div class={styles.lane}>
            <div class={styles.laneHead}>
              <code class={styles.laneName}>{lane.name}</code>
              <Caption>{ratio(lane.preset)}</Caption>
              <span class={styles.laneUse}>{lane.use}</span>
            </div>
            <span class={styles.track} aria-hidden="true">
              <span ref={(el) => (pucks[i()] = el)} class={styles.puck} data-lane={lane.id} />
            </span>
          </div>
        )}
      </For>
      <div class={styles.controls}>
        <Button variant="secondary" size="sm" onClick={reverse} data-spring-reverse>
          {side() === 0 ? "Send right" : "Send left"}
        </Button>
        <Readout onReady={(api) => (readout = api)} />
      </div>
    </div>
  );
}

function SpringTuner() {
  const { speed } = specimenSettings;
  const [stiffness, setStiffness] = createSignal(SPRING_CONTROL.stiffness);
  const [damping, setDamping] = createSignal(Math.round(SPRING_CONTROL.damping * 10) / 10);
  const [mass, setMass] = createSignal(SPRING_CONTROL.mass);
  const [side, setSide] = createSignal(0);
  const motion = createSpringSlot();
  let puck!: HTMLSpanElement;
  let readout: ReadoutApi | undefined;
  let resting = 0;

  onCleanup(() => motion.stop());

  const preset = createMemo<SpringPreset>(() => ({
    stiffness: stiffness(),
    damping: damping(),
    mass: mass(),
  }));

  const snippet = createMemo(() => formatSpringSnippet(preset()));
  const estimatedMs = createMemo(() => settleMs(preset(), -1, 0, REST_UNIT));

  const pose = (value: number) => {
    const mapped = Math.min(1, Math.max(0, 0.25 + value * 0.5));
    return `translate3d(calc((100cqw - ${PUCK}px) * ${mapped.toFixed(5)}), 0, 0)`;
  };

  onMount(() => {
    puck.style.transform = pose(0);
  });

  const launch = () => {
    const next = side() === 0 ? 1 : 0;
    setSide(next);
    const live = motion.stop() ?? { value: [resting], velocity: [0] };
    resting = next;
    puck.style.transform = pose(next);
    const handle = motion.play({
      channels: [{ from: live.value[0], to: next, velocity: live.velocity[0], rest: REST_UNIT }],
      layers: [{ el: puck, pose: ([p]) => ({ transform: pose(p) }) }],
      preset: preset(),
      playbackRate: speedRate(speed()),
      onRest: () => readout?.rest(),
    });
    if (handle.isRunning()) readout?.begin(handle.duration);
    else readout?.rest();
  };

  const applyPreset = (next: SpringPreset) => {
    setStiffness(Math.round(next.stiffness));
    setDamping(Math.round(next.damping * 10) / 10);
    setMass(next.mass);
  };

  const snapCritical = () => {
    setDamping(Math.round(2 * Math.sqrt(stiffness() * mass()) * 10) / 10);
  };

  return (
    <div class={styles.tuner} data-spring-tuner>
      <div class={styles.tunerPresets}>
        <For each={TUNER_PRESETS}>
          {(item) => (
            <Button variant="secondary" size="sm" onClick={() => applyPreset(item.preset)}>
              {item.label}
            </Button>
          )}
        </For>
        <Button variant="ghost" size="sm" onClick={snapCritical}>
          Snap ζ = 1.00
        </Button>
      </div>

      <div class={styles.sliders}>
        <label class={styles.sliderField}>
          <span class={styles.sliderHead}>
            <span>Stiffness</span>
            <code class={styles.sliderValue}>{stiffness()}</code>
          </span>
          <input
            type="range"
            min="100"
            max="2000"
            step="10"
            value={stiffness()}
            aria-label="Spring stiffness"
            class={styles.range}
            onInput={(e) => setStiffness(Number(e.currentTarget.value))}
          />
        </label>
        <label class={styles.sliderField}>
          <span class={styles.sliderHead}>
            <span>Damping</span>
            <code class={styles.sliderValue}>{damping().toFixed(1)}</code>
          </span>
          <input
            type="range"
            min="8"
            max="160"
            step="0.1"
            value={damping()}
            aria-label="Spring damping"
            class={styles.range}
            onInput={(e) => setDamping(Number(e.currentTarget.value))}
          />
        </label>
        <label class={styles.sliderField}>
          <span class={styles.sliderHead}>
            <span>Mass</span>
            <code class={styles.sliderValue}>{mass().toFixed(2)}</code>
          </span>
          <input
            type="range"
            min="0.5"
            max="3"
            step="0.05"
            value={mass()}
            aria-label="Spring mass"
            class={styles.range}
            onInput={(e) => setMass(Number(e.currentTarget.value))}
          />
        </label>
      </div>

      <span class={`${styles.track} ${styles.tunerTrack}`} aria-hidden="true">
        <span class={styles.tunerTick} data-tick="start" />
        <span class={styles.tunerTick} data-tick="end" />
        <span ref={(el) => (puck = el)} class={styles.puck} data-lane="tuner" />
      </span>

      <div class={styles.controls}>
        <Button variant="secondary" size="sm" onClick={launch} data-tuner-trigger>
          {side() === 0 ? "Trigger right" : "Trigger left"}
        </Button>
        <Caption>{`${ratio(preset())}, ${estimatedMs()} ms settle`}</Caption>
        <Readout onReady={(api) => (readout = api)} />
      </div>

      <div class={styles.snippetRow}>
        <code class={styles.snippetCode} data-tuner-output>
          {snippet()}
        </code>
        <CopyButton label="Copy SpringPreset" copiedLabel="SpringPreset copied" text={snippet()} />
      </div>
    </div>
  );
}

function HoverGlideAB() {
  const { speed } = specimenSettings;
  const [selectedUi, setSelectedUi] = createSignal("login");
  const [selectedControl, setSelectedControl] = createSignal("login");

  const renderColumn = (
    title: string,
    caption: string,
    preset: SpringPreset,
    selected: () => string,
    onSelect: (id: string) => void,
  ) => (
    <div class={styles.abColumn}>
      <div class={styles.abHead}>
        <code class={styles.laneName}>{title}</code>
        <Caption>{caption}</Caption>
      </div>
      <div
        class={styles.glideList}
        ref={(el) => {
          attachHoverGlide(el, {
            rows: `.${styles.glideRow}`,
            preset,
            playbackRate: () => speedRate(speed()),
          });
        }}
      >
        <For each={ROWS}>
          {(row) => (
            <button
              type="button"
              class={`${styles.glideRow} ${selected() === row.id ? styles.glideRowSelected : ""}`}
              aria-current={selected() === row.id ? "true" : undefined}
              onClick={() => onSelect(row.id)}
            >
              <span>{row.title}</span>
              <span class={styles.glideRowMeta}>{selected() === row.id ? "Active" : "Hover"}</span>
            </button>
          )}
        </For>
      </div>
    </div>
  );

  return (
    <div class={styles.abGridWrap}>
      <div class={styles.abGrid}>
        {renderColumn(
          "SPRING_UI",
          "stiffness 360, softer trail",
          SPRING_UI,
          selectedUi,
          setSelectedUi,
        )}
        {renderColumn(
          "SPRING_CONTROL",
          "stiffness 1100, production glide",
          SPRING_CONTROL,
          selectedControl,
          setSelectedControl,
        )}
      </div>
    </div>
  );
}

function AsymmetricHoverAndPress() {
  return (
    <div class={styles.abStack}>
      <div class={styles.abRow}>
        <div class={styles.abBlock}>
          <Caption>Asymmetric hover (0ms in / 150ms out)</Caption>
          <div class={styles.buttonRow}>
            <Button variant="secondary" size="sm" class={styles.slowMoAsymmetric}>
              Production button
            </Button>
            <Button variant="ghost" size="sm" class={styles.slowMoAsymmetric}>
              Ghost action
            </Button>
          </div>
        </div>
        <div class={styles.abBlock}>
          <Caption>Symmetric hover (150ms in / 150ms out)</Caption>
          <div class={styles.buttonRow}>
            <Button variant="secondary" size="sm" class={styles.slowMoSymmetric}>
              Symmetric baseline
            </Button>
          </div>
        </div>
      </div>

      <div class={styles.abRow}>
        <div class={styles.abBlock}>
          <Caption>Press scale (--press-control)</Caption>
          <div class={styles.buttonRow}>
            <Button variant="primary" size="sm" class={styles.slowMoPress}>
              Solid primary
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon
              aria-label="Icon ghost press sample"
              data-tooltip="Icon ghost press sample"
              class={styles.slowMoPress}
            >
              <Plus size={14} strokeWidth={1.85} aria-hidden="true" />
            </Button>
          </div>
        </div>
        <div class={styles.abBlock}>
          <Caption>Fill-only press (transform: none)</Caption>
          <div class={styles.buttonRow}>
            <Button variant="ghost" size="sm" class={styles.slowMoPress}>
              Text ghost
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function StateSwapBlurAB() {
  const [swapped, setSwapped] = createSignal(false);
  const [pending, setPending] = createSignal(false);

  const renderSurface = (title: string, glass: boolean) => (
    <div class={`${styles.swapCard} ${glass ? styles.swapCardGlass : ""}`}>
      <div class={styles.abHead}>
        <span class={styles.swapTitle}>{title}</span>
        <Caption>{glass ? "--swap-blur: none" : "--swap-blur: blur(2px)"}</Caption>
      </div>
      <div class={styles.buttonRow}>
        <Button
          variant="secondary"
          size="sm"
          icon
          aria-label={swapped() ? "Copied sample" : "Copy sample"}
          data-tooltip={swapped() ? "Copied sample" : "Copy sample"}
          onClick={() => setSwapped((v) => !v)}
        >
          <CopyIcon copied={swapped()} size={14} />
        </Button>
        <Button
          variant="secondary"
          size="sm"
          pending={pending()}
          onClick={() => setPending((v) => !v)}
        >
          <Sparkles size={14} strokeWidth={1.85} aria-hidden="true" />
          Verify
        </Button>
        <BusyLabel busy={pending()} label="Checking">
          Ready
        </BusyLabel>
      </div>
    </div>
  );

  return (
    <div class={styles.abStack}>
      <div class={styles.abGrid}>
        {renderSurface("Off-glass opaque surface", false)}
        {renderSurface("On-glass smoked surface (.onGlass)", true)}
      </div>
      <div class={styles.controls}>
        <Button variant="secondary" size="sm" onClick={() => setSwapped((v) => !v)}>
          {swapped() ? "Reset copy icon" : "Swap copy icon"}
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setPending((v) => !v)}>
          {pending() ? "Settle pending" : "Toggle pending"}
        </Button>
      </div>
    </div>
  );
}

function TabsClipPathProbe() {
  const { speed } = specimenSettings;
  const [value, setValue] = createSignal<ClipTabId>("full");
  const [lastStats, setLastStats] = createSignal("Click any tab or Cycle to inspect");
  let prodListEl: HTMLDivElement | undefined;
  let prodIndicatorEl: HTMLSpanElement | undefined;
  const prodTabEls = new Map<ClipTabId, HTMLButtonElement>();
  let railEl: HTMLDivElement | undefined;
  let overlayEl: HTMLDivElement | undefined;
  const tabEls = new Map<ClipTabId, HTMLButtonElement>();
  const motion = createSpringSlot();
  let placed: { left: number; right: number } | null = null;

  const prodController = createTabIndicator({
    variant: () => "rail",
    target: () => prodIndicatorEl,
    playbackRate: () => speedRate(speed()),
    write: (pose, ready) => {
      if (!prodIndicatorEl) return;
      if (!ready) {
        delete prodIndicatorEl.dataset.ready;
        return;
      }
      if (prodIndicatorEl.style.width !== pose.width) prodIndicatorEl.style.width = pose.width;
      prodIndicatorEl.style.transform = pose.transform;
      prodIndicatorEl.dataset.ready = "";
    },
  });

  const measureProd = (id: ClipTabId) => {
    const el = prodTabEls.get(id);
    if (!el || !prodListEl) return null;
    const tab = el.getBoundingClientRect();
    const box = prodListEl.getBoundingClientRect();
    return measureIndicator(
      { left: tab.left, width: tab.width, layoutWidth: parseFloat(getComputedStyle(el).width) },
      {
        left: box.left,
        width: box.width,
        layoutWidth: parseFloat(getComputedStyle(prodListEl).width),
        borderLeft: prodListEl.clientLeft,
        scrollLeft: prodListEl.scrollLeft,
      },
    );
  };

  const measureClip = (id: ClipTabId) => {
    const el = tabEls.get(id);
    if (!el || !railEl) return null;
    const total = railEl.clientWidth;
    if (total <= 0) return null;
    const left = el.offsetLeft;
    const right = Math.max(0, total - (el.offsetLeft + el.offsetWidth));
    return { left, right };
  };

  const applyInset = (left: number, right: number) => {
    if (!overlayEl) return;
    overlayEl.style.clipPath = `inset(3px ${right.toFixed(2)}px 3px ${left.toFixed(2)}px round var(--tab-r))`;
  };

  const syncClip = (id: ClipTabId, animate: boolean) => {
    const next = measureClip(id);
    if (!next) return;
    if (!placed || !animate) {
      motion.stop();
      placed = next;
      applyInset(next.left, next.right);
      return;
    }
    const start = performance.now();
    const from = motion.stop() ?? { value: [placed.left, placed.right], velocity: [0, 0] };
    placed = next;
    applyInset(next.left, next.right);
    const channels = springChannels(from, [next.left, next.right], {
      restDelta: 0.5,
      restSpeed: 8,
    });
    const handle = motion.play({
      channels,
      layers: [
        {
          el: overlayEl,
          pose: ([l, r]) => ({
            clipPath: `inset(3px ${Math.max(0, r).toFixed(2)}px 3px ${Math.max(0, l).toFixed(2)}px round var(--tab-r))`,
          }),
        },
      ],
      preset: SPRING_CONTROL,
      playbackRate: speedRate(speed()),
    });
    const setupMs = performance.now() - start;
    setLastStats(
      `Synced at ${speed()}×, clip-path setup ${setupMs.toFixed(2)} ms, ${handle.duration} ms spring`,
    );
  };

  onMount(() => {
    prodController.place(measureProd(value()), false);
    syncClip(value(), false);
    const observer = new ResizeObserver(() => {
      prodController.resize(measureProd(value()));
      syncClip(value(), false);
    });
    if (prodListEl) observer.observe(prodListEl);
    if (railEl) observer.observe(railEl);
    onCleanup(() => {
      observer.disconnect();
      prodController.stop();
      motion.stop();
    });
  });

  createEffect(
    on(
      value,
      (current) => {
        prodController.place(measureProd(current), true);
        if (placed) syncClip(current, true);
      },
      { defer: true },
    ),
  );

  const cycle = () => {
    const idx = CLIP_TABS.findIndex((item) => item.id === value());
    const next = CLIP_TABS[(idx + 1) % CLIP_TABS.length].id;
    setValue(next);
  };

  const enabledTabs = CLIP_TABS.map(() => true);

  const onRailKeyDown = (e: KeyboardEvent, buttons: Map<ClipTabId, HTMLButtonElement>) => {
    if (e.defaultPrevented || isImeKeyEvent(e) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
      return;
    const current = CLIP_TABS.findIndex((item) => item.id === value());
    const nextIdx = resolveTabKey(e.key, enabledTabs, current, "radiogroup");
    if (nextIdx === null) return;
    e.preventDefault();
    const nextId = CLIP_TABS[nextIdx].id;
    setValue(nextId);
    buttons.get(nextId)?.focus();
  };

  return (
    <div class={styles.abStack} data-tabs-clip-probe>
      <div class={styles.abGrid}>
        <div class={styles.abColumn}>
          <div class={styles.abHead}>
            <code class={styles.laneName}>Production Tabs rail</code>
            <Caption>width + translate3d, preserves specular and corner-shape</Caption>
          </div>
          <div
            ref={(el) => (prodListEl = el)}
            class={`${tabsStyles.tabs} ${tabsStyles.rail}`}
            role="radiogroup"
            aria-label="Production tabs rail probe"
            onKeyDown={(e) => onRailKeyDown(e, prodTabEls)}
          >
            <span
              ref={(el) => (prodIndicatorEl = el)}
              class={tabsStyles.indicator}
              aria-hidden="true"
            />
            <For each={CLIP_TABS}>
              {(item) => (
                <button
                  ref={(el) => prodTabEls.set(item.id, el)}
                  type="button"
                  role="radio"
                  tabIndex={value() === item.id ? 0 : -1}
                  aria-checked={value() === item.id ? "true" : "false"}
                  class={`${tabsStyles.tab} ${value() === item.id ? tabsStyles.active : ""}`}
                  onClick={() => setValue(item.id)}
                >
                  <span class={tabsStyles.label}>{item.label}</span>
                </button>
              )}
            </For>
          </div>
        </div>

        <div class={styles.abColumn}>
          <div class={styles.abHead}>
            <code class={styles.laneName}>Experimental clip-path ink-sync</code>
            <Caption>clip-path: inset(), main-thread in WebKit</Caption>
          </div>
          <div
            ref={(el) => (railEl = el)}
            class={styles.clipRail}
            role="radiogroup"
            aria-label="Experimental clip-path rail probe"
            onKeyDown={(e) => onRailKeyDown(e, tabEls)}
          >
            <For each={CLIP_TABS}>
              {(item) => (
                <button
                  ref={(el) => tabEls.set(item.id, el)}
                  type="button"
                  role="radio"
                  tabIndex={value() === item.id ? 0 : -1}
                  aria-checked={value() === item.id ? "true" : "false"}
                  class={styles.clipTab}
                  onClick={() => setValue(item.id)}
                >
                  {item.label}
                </button>
              )}
            </For>
            <div ref={(el) => (overlayEl = el)} class={styles.clipOverlay} aria-hidden="true">
              <For each={CLIP_TABS}>
                {(item) => <span class={styles.clipOverlayTab}>{item.label}</span>}
              </For>
            </div>
          </div>
        </div>
      </div>

      <div class={styles.controls}>
        <Button variant="secondary" size="sm" onClick={cycle} data-tabs-probe-cycle>
          Cycle active tab
        </Button>
        <Caption>{lastStats()}</Caption>
      </div>
    </div>
  );
}

function FlickPad() {
  const { speed } = specimenSettings;
  let pad!: HTMLDivElement;
  let puck!: HTMLSpanElement;
  let ghost!: HTMLSpanElement;
  let readout: ReadoutApi | undefined;
  const motion = createSpringSlot();
  let current = { x: 0, y: 0 };
  let target = { x: 0, y: 0 };
  let activePreset: SpringPreset = SPRING_FLICK;
  const tracker = new VelocityTracker();
  const [throwSpeed, setThrowSpeed] = createSignal(0);
  let limits = { maxX: 0, maxY: 0 };
  let grab: { id: number; dx: number; dy: number } | undefined;
  let dragged = false;

  const bounds = () => {
    limits = {
      maxX: Math.max(pad.clientWidth - PAD_PUCK, 0),
      maxY: Math.max(pad.clientHeight - PAD_PUCK, 0),
    };
    return limits;
  };
  const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);
  const band = (value: number, max: number) =>
    value < 0
      ? rubberband(value, PAD_PUCK / 2)
      : value > max
        ? max + rubberband(value - max, PAD_PUCK / 2)
        : value;

  const place = (el: HTMLElement, x: number, y: number) => {
    el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`;
  };

  const write = () => {
    place(puck, band(current.x, limits.maxX), band(current.y, limits.maxY));
  };

  const readLive = () =>
    motion.current()?.state() ?? { value: [current.x, current.y], velocity: [0, 0] };

  const stopMotion = () => motion.stop() ?? { value: [current.x, current.y], velocity: [0, 0] };

  const send = (
    x: number,
    y: number,
    preset: SpringPreset,
    fromState?: { value: number[]; velocity: number[] },
  ) => {
    const live = fromState ?? readLive();
    stopMotion();
    activePreset = preset;
    target = { x, y };
    current = { x, y };
    write();
    place(ghost, x, y);
    ghost.dataset.visible = "true";
    const next = motion.play({
      channels: [
        { from: live.value[0], to: x, velocity: live.velocity[0], rest: REST_PX },
        { from: live.value[1], to: y, velocity: live.velocity[1], rest: REST_PX },
      ],
      layers: [
        {
          el: puck,
          pose: ([px, py]) => ({
            transform: `translate3d(${band(px, limits.maxX).toFixed(2)}px, ${band(py, limits.maxY).toFixed(2)}px, 0)`,
          }),
        },
      ],
      preset,
      playbackRate: speedRate(speed()),
      onRest: () => {
        readout?.rest();
        ghost.dataset.visible = "false";
      },
    });
    if (next.isRunning()) readout?.begin(next.duration);
  };

  const throwFrom = (vx: number, vy: number, fromPos?: { x: number; y: number }) => {
    const { maxX, maxY } = bounds();
    const live = fromPos ? { value: [fromPos.x, fromPos.y], velocity: [vx, vy] } : readLive();
    const x = live.value[0];
    const y = live.value[1];
    setThrowSpeed(Math.round(Math.hypot(vx, vy)));
    send(clamp(projectMomentum(x, vx), maxX), clamp(projectMomentum(y, vy), maxY), SPRING_FLICK, {
      value: [x, y],
      velocity: [vx, vy],
    });
  };

  const center = () => {
    const { maxX, maxY } = bounds();
    send(maxX / 2, maxY / 2, SPRING_UI);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (grab || e.button !== 0) return;
    dragged = false;
    if (e.target !== puck) return;
    e.preventDefault();
    const live = stopMotion();
    readout?.rest();
    const box = pad.getBoundingClientRect();
    const { maxX, maxY } = bounds();
    const x = clamp(live.value[0], maxX);
    const y = clamp(live.value[1], maxY);
    current = { x, y };
    target = { x, y };
    write();
    grab = { id: e.pointerId, dx: e.clientX - box.left - x, dy: e.clientY - box.top - y };
    pad.setPointerCapture(e.pointerId);
    puck.dataset.dragging = "true";
    tracker.reset();
    tracker.add(e.clientX, e.clientY, e.timeStamp);
    ghost.dataset.visible = "false";
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!grab || e.pointerId !== grab.id) return;
    const box = pad.getBoundingClientRect();
    current = {
      x: clamp(e.clientX - box.left - grab.dx, limits.maxX),
      y: clamp(e.clientY - box.top - grab.dy, limits.maxY),
    };
    target = { ...current };
    write();
    tracker.add(e.clientX, e.clientY, e.timeStamp);
  };

  const release = (e: PointerEvent) => {
    if (!grab || e.pointerId !== grab.id) return;
    grab = undefined;
    dragged = true;
    delete puck.dataset.dragging;
    const { vx, vy } = e.type === "pointerup" ? tracker.velocity(e.timeStamp) : { vx: 0, vy: 0 };
    tracker.reset();
    throwFrom(vx, vy, current);
  };

  const onClick = (e: MouseEvent) => {
    if (dragged) {
      dragged = false;
      return;
    }
    if (grab || e.target === puck) return;
    const { maxX, maxY } = bounds();
    const box = pad.getBoundingClientRect();
    send(
      clamp(e.clientX - box.left - PAD_PUCK / 2, maxX),
      clamp(e.clientY - box.top - PAD_PUCK / 2, maxY),
      SPRING_UI,
    );
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isImeKeyEvent(e) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
      return;
    const direction = ARROWS[e.key];
    if (!direction || grab) return;
    e.preventDefault();
    throwFrom(direction[0] * KEY_THROW, direction[1] * KEY_THROW);
  };

  onMount(() => {
    const { maxX, maxY } = bounds();
    current = { x: maxX / 2, y: maxY / 2 };
    target = { ...current };
    write();
    const observer = new ResizeObserver(() => {
      const next = bounds();
      const x = clamp(target.x, next.maxX);
      const y = clamp(target.y, next.maxY);
      if (grab || (x === target.x && y === target.y)) {
        write();
        return;
      }
      if (motion.current()) {
        send(x, y, activePreset);
      } else {
        current = { x, y };
        target = { x, y };
        write();
      }
    });
    observer.observe(pad);
    onCleanup(() => {
      observer.disconnect();
      stopMotion();
    });
  });

  return (
    <div class={styles.flick}>
      <div
        ref={(el) => (pad = el)}
        class={styles.pad}
        role="application"
        tabIndex={0}
        aria-label="Flick pad"
        aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
        data-spring-pad
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onClick={onClick}
        onKeyDown={onKeyDown}
      >
        <span
          ref={(el) => (ghost = el)}
          class={styles.ghost}
          data-visible="false"
          aria-hidden="true"
        />
        <span ref={(el) => (puck = el)} class={styles.padPuck} aria-hidden="true" />
      </div>
      <div class={styles.controls}>
        <Button variant="secondary" size="sm" onClick={center}>
          Center
        </Button>
        <Caption>{`Throw ${throwSpeed().toLocaleString("en-US")} px/s`}</Caption>
        <Readout onReady={(api) => (readout = api)} />
      </div>
    </div>
  );
}

function shuffled(rows: readonly Row[]): Row[] {
  const next = [...rows];
  while (next.every((row, i) => row === rows[i])) {
    for (let i = next.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [next[i], next[j]] = [next[j], next[i]];
    }
  }
  return next;
}

function FlipList() {
  let list!: HTMLDivElement;
  let flip: FlipHandle | undefined;
  const [order, setOrder] = createSignal<readonly Row[]>(ROWS);
  onCleanup(() => flip?.cancel());

  const commit = (next: readonly Row[]) => {
    const active = document.activeElement;
    const activeEl = active instanceof HTMLElement && list.contains(active) ? active : null;
    const focusKey = activeEl?.dataset.move;
    const before = captureRects(list);
    setOrder(next);
    flip = playFlip(list, before);
    if (!focusKey || !activeEl || (document.activeElement === activeEl && !isDisabled(activeEl)))
      return;
    const [id] = focusKey.split(":");
    const target =
      list.querySelector<HTMLButtonElement>(
        `[data-move="${CSS.escape(focusKey)}"]:not(:disabled, [aria-disabled="true"])`,
      ) ??
      list.querySelector<HTMLButtonElement>(
        `[data-move^="${CSS.escape(id)}:"]:not(:disabled, [aria-disabled="true"])`,
      );
    if (target) {
      ignoreHeldKey("Enter");
      target.focus({ preventScroll: true });
    }
  };

  const move = (id: string, delta: -1 | 1) => {
    const rows = [...order()];
    const from = rows.findIndex((row) => row.id === id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= rows.length) return;
    [rows[from], rows[to]] = [rows[to], rows[from]];
    commit(rows);
  };

  return (
    <div class={styles.flipStack}>
      <div
        ref={(el) => (list = el)}
        class={styles.flipList}
        data-flip-list
        onKeyDown={(e) => void blockRepeatedEnter(e)}
      >
        <For each={order()}>
          {(row, i) => (
            <div class={styles.flipRow} data-flip-key={row.id}>
              <span class={styles.flipTitle}>{row.title}</span>
              <ReorderControls
                id={row.id}
                label={row.title}
                index={i()}
                count={order().length}
                onMove={(delta) => move(row.id, delta)}
              />
            </div>
          )}
        </For>
      </div>
      <div class={styles.controls}>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => commit(shuffled(order()))}
          data-flip-shuffle
        >
          <Shuffle size={14} strokeWidth={1.85} aria-hidden="true" />
          Shuffle
        </Button>
      </div>
    </div>
  );
}

const HAPTIC_USES: Record<Haptic, { label: string; use: string }> = {
  select: { label: "Select", use: "A value changes, a row moves a step, or an action arms" },
  commit: { label: "Commit", use: "A message, an answer, or a recording is handed over" },
  record: { label: "Record", use: "The microphone opens" },
  confirm: { label: "Confirm", use: "Work stops, or a confirmed action takes effect" },
};

function HapticList() {
  return (
    <div class={styles.haptics}>
      <For each={Object.keys(HAPTIC_USES) as Haptic[]}>
        {(moment) => (
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => haptic(moment)}
              data-haptic={moment}
            >
              {HAPTIC_USES[moment].label}
            </Button>
            <span class={styles.hapticUse}>{HAPTIC_USES[moment].use}</span>
          </>
        )}
      </For>
    </div>
  );
}

export function MotionSection() {
  const { speed, setSpeed } = specimenSettings;
  const slowmoFactor = createMemo(() => 1 / speedRate(speed()));

  return (
    <Section id="motion" title="Motion" source="src/lib/motion/spring.ts src/lib/motion/flip.ts">
      <div
        class={styles.workbenchBar}
        data-motion-speed={speed()}
        style={{ "--motion-slowmo": String(slowmoFactor()) }}
      >
        <div class={styles.speedBar}>
          <span class={styles.speedLabel}>Playback speed</span>
          <Tabs
            variant="rail"
            aria-label="Motion playback speed"
            items={SPEED_ITEMS}
            value={speed()}
            onChange={setSpeed}
          />
          <Caption>Scales springs and CSS motion specimens without changing physics</Caption>
        </div>

        <div class={styles.workbenchGrid}>
          <Specimen
            id="springs"
            title="Springs"
            source="SPRING_CONTROL SPRING_UI SPRING_FLICK"
            note="Reverse mid-flight: each puck keeps its velocity and bends toward the new side on a compositor spring, and the readout updates when all settle."
            wide
          >
            <SpringLanes />
          </Specimen>

          <Specimen
            id="spring-tuner"
            title="Spring tuner"
            source="dampingRatio settleMs SpringPreset"
            note="Adjust stiffness, damping, and mass live, reverse mid-flight at 0.25×/0.5×/1×, and copy a ready-to-paste SpringPreset."
            wide
          >
            <SpringTuner />
          </Specimen>

          <Specimen
            id="hover-glide-ab"
            title="Hover glide A/B"
            source="attachHoverGlide SPRING_UI vs SPRING_CONTROL"
            note="Sweep the pointer across both lists to compare softer SPRING_UI against production SPRING_CONTROL."
            wide
          >
            <HoverGlideAB />
          </Specimen>

          <Specimen
            id="asymmetric-hover-and-press"
            title="Asymmetric hover & ghost press"
            source="--dur-press --press-control"
            note="Switch to 0.25× to inspect 0ms-in / 150ms-out standalone hover vs symmetric hover, and tactile press scale on solid/icon buttons vs fill-only text ghost buttons."
          >
            <AsymmetricHoverAndPress />
          </Specimen>

          <Specimen
            id="state-swap-blur-ab"
            title="State swap blur(2px)"
            source="--swap-blur --swap-scale .onGlass"
            note="Toggle icons and pending states at 0.25× to compare the off-glass blur(2px) crossfade against .onGlass, which clears --swap-blur to none."
          >
            <StateSwapBlurAB />
          </Specimen>

          <Specimen
            id="tabs-rail-clip-path-probe"
            title="Tabs rail: width vs clip-path probe"
            source="src/lib/interaction/tabs.ts"
            note="Dev probe comparing production width + translate3d against clip-path: inset() ink sync. Kept as a workbench specimen because WebKit animates clip-path on the main thread and loses outer specular/corner-shape parity."
            wide
          >
            <TabsClipPathProbe />
          </Specimen>

          <Specimen
            id="flick"
            title="Flick"
            source="VelocityTracker projectMomentum"
            note="Throw the puck, or focus the pad and press an arrow key: release velocity projects a resting point, then SPRING_FLICK carries it there. Tap the pad to retarget it on SPRING_UI."
          >
            <FlickPad />
          </Specimen>

          <Specimen
            id="flip-reorder"
            title="FLIP reorder"
            source="captureRects playFlip"
            note="Only an explicit move or shuffle glides. Reorder again mid-flight and each row bends from where it is."
          >
            <FlipList />
          </Specimen>

          <Specimen
            id="haptics"
            title="Haptics"
            source="haptic"
            note="Press each one in the iPhone app to feel it. Everywhere else they do nothing."
          >
            <HapticList />
          </Specimen>
        </div>
      </div>
    </Section>
  );
}
