import { createSignal, For, onCleanup, onMount } from "solid-js";
import Shuffle from "lucide-solid/icons/shuffle";
import { speedRate, type WorkbenchSpeedId } from "./workbenchUrl";
import { isDisabled } from "../../lib/interaction/disabled";
import { ignoreHeldKey } from "../../lib/interaction/heldEnter";
import { blockRepeatedEnter, isImeKeyEvent } from "../../lib/interaction/keyGuards";
import { captureRects, playFlip, type FlipHandle } from "../../lib/motion/flip";
import { rubberband } from "../../lib/motion/gestureMath";
import {
  createSpringSlot,
  dampingRatio,
  projectMomentum,
  REST_PX,
  REST_UNIT,
  SPRING_CONTROL,
  SPRING_FLICK,
  SPRING_UI,
  VelocityTracker,
  type SpringPreset,
} from "../../lib/motion/spring";
import { haptic, type Haptic } from "../../lib/platform/platform";
import { Button } from "../ui/Button";
import { ReorderControls } from "../ui/ReorderControls";
import { Tabs } from "../ui/Tabs";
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

const ROWS = [
  { id: "login", title: "Fix login redirect" },
  { id: "usage", title: "Ship the usage strip" },
  { id: "notes", title: "Draft release notes" },
  { id: "rail", title: "Audit the icon rail" },
] as const;

type Row = (typeof ROWS)[number];

const ratio = (preset: SpringPreset) => `ζ ${dampingRatio(preset).toFixed(2)}`;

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
      (motion, i) => motion.stop() ?? { value: [resting[i] ?? 0], velocity: [0] },
    );
    let maxDuration = 0;
    let anyRunning = false;
    for (let i = 0; i < LANES.length; i++) {
      const lane = LANES[i];
      const puck = pucks[i];
      const motion = motions[i];
      const state = live[i];
      if (!lane || !puck || !motion || !state) continue;
      resting[i] = next;
      puck.style.transform = pose(next);
      const handle = motion.play({
        channels: [
          {
            from: state.value[0] ?? 0,
            to: next,
            velocity: state.velocity[0] ?? 0,
            rest: REST_UNIT,
          },
        ],
        layers: [{ el: puck, pose: ([p = next]) => ({ transform: pose(p) }) }],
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
        { from: live.value[0] ?? x, to: x, velocity: live.velocity[0] ?? 0, rest: REST_PX },
        { from: live.value[1] ?? y, to: y, velocity: live.velocity[1] ?? 0, rest: REST_PX },
      ],
      layers: [
        {
          el: puck,
          pose: ([px = x, py = y]) => ({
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
    const x = live.value[0] ?? 0;
    const y = live.value[1] ?? 0;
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
    const x = clamp(live.value[0] ?? 0, maxX);
    const y = clamp(live.value[1] ?? 0, maxY);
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
      const a = next[i];
      const b = next[j];
      if (a && b) {
        next[i] = b;
        next[j] = a;
      }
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
    if (!focusKey || (document.activeElement === activeEl && !isDisabled(activeEl))) return;
    const [id] = focusKey.split(":");
    const target =
      list.querySelector<HTMLButtonElement>(
        `[data-move="${CSS.escape(focusKey)}"]:not(:disabled, [aria-disabled="true"])`,
      ) ??
      (id
        ? list.querySelector<HTMLButtonElement>(
            `[data-move^="${CSS.escape(id)}:"]:not(:disabled, [aria-disabled="true"])`,
          )
        : null);
    if (target) {
      ignoreHeldKey("Enter");
      target.focus({ preventScroll: true });
    }
  };

  const move = (id: string, delta: -1 | 1) => {
    const rows = [...order()];
    const from = rows.findIndex((row) => row.id === id);
    const to = from + delta;
    const fromRow = rows[from];
    const toRow = rows[to];
    if (!fromRow || !toRow) return;
    rows[from] = toRow;
    rows[to] = fromRow;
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

  return (
    <Section id="motion" title="Motion" source="src/lib/motion/spring.ts src/lib/motion/flip.ts">
      <div class={styles.workbenchBar} data-motion-speed={speed()}>
        <div class={styles.speedBar}>
          <span class={styles.speedLabel}>Playback speed</span>
          <Tabs
            variant="rail"
            aria-label="Motion playback speed"
            items={SPEED_ITEMS}
            value={speed()}
            onChange={setSpeed}
          />
          <Caption>Scales spring specimens without changing physics</Caption>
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
