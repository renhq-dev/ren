import {
  animateSpring,
  createSpringSlot,
  springChannels,
  type SpringAnimatable,
  type SpringLayer,
  type SpringPreset,
  type SpringRest,
  type SpringState,
  type WaapiSpringHandle,
} from "../motion/spring";

export const PANE_GLIDE_MS = 220;
const SPRING_PANE: SpringPreset = { stiffness: 961, damping: 62, mass: 1 };
const PANE_REST: SpringRest = { restDelta: 0.5, restSpeed: 8 };

export type ChromeSide = "left" | "right";

const SIDES = ["left", "right"] as const;

interface StyledTarget extends SpringAnimatable {
  style?: unknown;
}

interface PaneGlideScene {
  left?: StyledTarget | undefined;
  right?: StyledTarget | undefined;
  leftDivider?: StyledTarget | undefined;
  rightDivider?: StyledTarget | undefined;
  mainLeftEdge?: StyledTarget | undefined;
  mainRightEdge?: StyledTarget | undefined;
  mainInner?: StyledTarget | undefined;
}

export interface PaneGlideRequest {
  from: number;
  to: number;
  width: number;
  onSettle: () => void;
}

interface Track {
  to: number;
  width: number;
  onSettle: () => void;
}

const px = (value: number) => `${Math.round(value * 1000) / 1000}px`;

let scene: PaneGlideScene = {};
let tracks: Partial<Record<ChromeSide, Track>> = {};
const motion = createSpringSlot();

export function mainLeftEdgePose(insets: Record<ChromeSide, number>): Keyframe {
  return {
    transform: `translate3d(${px(insets.left)}, 0, 0)`,
  };
}

export function mainRightEdgePose(insets: Record<ChromeSide, number>): Keyframe {
  return {
    transform: `translate3d(${px(-insets.left - insets.right)}, 0, 0)`,
  };
}

export function mainInnerPose(insets: Record<ChromeSide, number>): Keyframe {
  return {
    transform: `translate3d(${px((insets.left + insets.right) / 2)}, 0, 0)`,
  };
}

export function dividerPose(side: ChromeSide, inset: number): Keyframe {
  const offset = side === "left" ? inset : -inset;
  return {
    transform: `translate3d(${px(offset)}, 0, 0)`,
  };
}

const index = (side: ChromeSide) => SIDES.indexOf(side);

const liveState = (): SpringState =>
  motion.current()?.state() ?? {
    value: SIDES.map((side) => tracks[side]?.to ?? 0),
    velocity: [0, 0],
  };

const insetFor = (side: ChromeSide, value: number): number => {
  const track = tracks[side];
  if (!track || track.width <= 0) return 0;
  return value;
};

function layers(): SpringLayer[] {
  const active = SIDES.filter((side) => tracks[side]);
  const insetsFor = (values: readonly number[]) =>
    Object.fromEntries(
      SIDES.map((side) => [side, insetFor(side, values[index(side)] ?? 0)]),
    ) as Record<ChromeSide, number>;
  const mainLayers = (
    [
      [scene.mainLeftEdge, mainLeftEdgePose],
      [scene.mainRightEdge, mainRightEdgePose],
      [scene.mainInner, mainInnerPose],
    ] as const
  ).flatMap(([el, pose]): SpringLayer[] =>
    el ? [{ el, pose: (values: readonly number[]) => pose(insetsFor(values)) }] : [],
  );
  const dividers = active.flatMap((side): SpringLayer[] => {
    const el = side === "left" ? scene.leftDivider : scene.rightDivider;
    if (!el) return [];
    return [{ el, pose: (values) => dividerPose(side, insetFor(side, values[index(side)] ?? 0)) }];
  });
  const panes = active.flatMap((side): SpringLayer[] => {
    const track = tracks[side];
    if (!track) return [];
    return [
      {
        el: scene[side],
        pose: (values) => {
          const offset =
            side === "left" ? (values[0] ?? 0) - track.width : track.width - (values[1] ?? 0);
          return { transform: `translate3d(${px(offset)}, 0, 0)` };
        },
      },
    ];
  });
  return [...mainLayers, ...dividers, ...panes];
}

function settle(): void {
  const settled = tracks;
  tracks = {};
  for (const side of SIDES) settled[side]?.onSettle();
}

function launch(state: SpringState): void {
  motion.stop();
  if (!SIDES.some((side) => tracks[side])) return;
  const targets = SIDES.map((side, i) => tracks[side]?.to ?? state.value.at(i) ?? 0);
  const channels = springChannels(state, targets, PANE_REST).map((channel, i) => {
    const side = SIDES[i];
    return side && tracks[side]
      ? channel
      : { from: channel.to, to: channel.to, velocity: 0, rest: PANE_REST };
  });
  motion.play({
    channels,
    layers: layers(),
    preset: SPRING_PANE,
    onRest: settle,
  });
}

export function isPaneGliding(side?: ChromeSide): boolean {
  return side ? Boolean(tracks[side]) : SIDES.some((s) => tracks[s]);
}

export function livePaneWidth(side: ChromeSide, resting: number): number {
  return tracks[side] ? (liveState().value[index(side)] ?? resting) : resting;
}

export function stopPaneGlide(side?: ChromeSide): void {
  if (!isPaneGliding(side)) return;
  const state = liveState();
  for (const s of SIDES) if (!side || s === side) delete tracks[s];
  launch(state);
}

export function glidePanes(
  next: PaneGlideScene,
  requests: Partial<Record<ChromeSide, PaneGlideRequest>>,
): void {
  const state = liveState();
  motion.stop();
  for (const side of SIDES) {
    const request = requests[side];
    if (!request) continue;
    if (!tracks[side]) state.value[index(side)] = request.from;
    tracks[side] = { to: request.to, width: request.width, onSettle: request.onSettle };
  }
  scene = next;
  launch(state);
}

interface ChromeUnit extends SpringAnimatable {
  dataset: { chromeSide?: string };
  getBoundingClientRect: () => { left: number; top: number; width: number };
}

type ChromePose = Map<ChromeUnit, { left: number; top: number } | null>;

const MIN_OFFSET_PX = 0.5;
const unitRuns = new Map<ChromeUnit, WaapiSpringHandle>();

const pose = (unit: ChromeUnit) => {
  const rect = unit.getBoundingClientRect();
  return rect.width > 0 ? { left: rect.left, top: rect.top } : null;
};

const unitPose = ([x = 0, y = 0]: readonly number[]): Keyframe => ({
  transform: `translate3d(${px(x)}, ${px(y)}, 0)`,
});

const land = (unit: ChromeUnit) => {
  const run = unitRuns.get(unit);
  unitRuns.delete(unit);
  run?.stop();
};

export function readChromePose(units: Iterable<ChromeUnit>): ChromePose {
  return new Map([...units].map((unit) => [unit, pose(unit)]));
}

export function stopChromeGlide(side?: ChromeSide): void {
  for (const unit of unitRuns.keys()) {
    if (!side || unit.dataset.chromeSide === side) land(unit);
  }
}

export function glideChrome(
  before: ChromePose,
  sides: Partial<Record<ChromeSide, boolean>>,
  enterOffset?: Partial<Record<ChromeSide, number>>,
): void {
  const moving = [...before].filter(([unit]) => sides[unit.dataset.chromeSide as ChromeSide]);
  const live = new Map(moving.map(([unit]) => [unit, unitRuns.get(unit)?.state()]));
  for (const [unit] of moving) land(unit);
  const moves = moving.map(([unit, from]) => {
    const rest = pose(unit);
    const side = unit.dataset.chromeSide as ChromeSide;
    const enter = !from && rest ? enterOffset?.[side] : undefined;
    return {
      unit,
      live: live.get(unit),
      offset:
        from && rest
          ? { x: from.left - rest.left, y: from.top - rest.top }
          : enter
            ? { x: enter, y: 0 }
            : null,
    };
  });
  for (const { unit, live, offset } of moves) {
    if (!offset) continue;
    if (!live && Math.abs(offset.x) < MIN_OFFSET_PX && Math.abs(offset.y) < MIN_OFFSET_PX) continue;
    const run = animateSpring({
      channels: springChannels(
        { value: [offset.x, offset.y], velocity: live?.velocity ?? [0, 0] },
        [0, 0],
        PANE_REST,
      ),
      layers: [{ el: unit, pose: unitPose }],
      preset: SPRING_PANE,
      onRest: () => {
        unitRuns.delete(unit);
      },
    });
    if (run.isRunning()) unitRuns.set(unit, run);
  }
}
