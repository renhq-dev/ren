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

export type ChromeSide = (typeof SIDES)[number];

const SIDES = ["left", "right"] as const;

interface StyledTarget extends SpringAnimatable {
  style?: unknown;
}

export interface BarEdgeGlide {
  el: StyledTarget;
  trackEl?: StyledTarget | undefined;
  side: ChromeSide;
  fromShift: number;
  toShift: number;
  fromInset: number;
  toInset: number;
  fromEndShift?: number | undefined;
  toEndShift?: number | undefined;
  endFromInset?: number | undefined;
  endToInset?: number | undefined;
  trailingInset?: number | undefined;
}

export interface BarInnerGlide {
  el: StyledTarget;
  side: ChromeSide;
  delta: number;
  fromInset: number;
  toInset: number;
}

export interface BarFadeGlide {
  el: StyledTarget;
  side: ChromeSide;
  from: number;
  to: number;
  fromInset: number;
  toInset: number;
}

export interface BarGlidePlan {
  edges: readonly BarEdgeGlide[];
  inners?: readonly BarInnerGlide[] | undefined;
  fades?: readonly BarFadeGlide[] | undefined;
}

interface PaneGlideScene {
  left?: StyledTarget | undefined;
  right?: StyledTarget | undefined;
  leftDivider?: StyledTarget | undefined;
  rightDivider?: StyledTarget | undefined;
  mainLeftEdge?: StyledTarget | undefined;
  mainRightEdge?: StyledTarget | undefined;
  mainInner?: StyledTarget | undefined;
  noticeOverlay?: StyledTarget | undefined;
  noticeRest?: Record<ChromeSide, number> | undefined;
  barPlan?: BarGlidePlan | undefined;
  resolveBarPlan?:
    | ((
        fromInsets: Record<ChromeSide, number>,
        toInsets: Record<ChromeSide, number>,
      ) => BarGlidePlan)
    | undefined;
}

export interface PaneGlideRequest {
  from: number;
  to: number;
  width: number;
  onSettle: () => void;
}

type Track = Omit<PaneGlideRequest, "from">;

const px = (value: number) => `${Math.round(value * 1000) / 1000}px`;
const translateX = (value: number): Keyframe => ({
  transform: `translate3d(${px(value)}, 0, 0)`,
});

let scene: PaneGlideScene = {};
let tracks: Partial<Record<ChromeSide, Track>> = {};
const motion = createSpringSlot();

export function mainLeftEdgePose(insets: Record<ChromeSide, number>): Keyframe {
  return translateX(insets.left);
}

export function mainRightEdgePose(insets: Record<ChromeSide, number>): Keyframe {
  return translateX(-insets.left - insets.right);
}

export function mainInnerPose(insets: Record<ChromeSide, number>): Keyframe {
  return translateX((insets.left + insets.right) / 2);
}

export function dividerPose(side: ChromeSide, inset: number): Keyframe {
  return translateX(side === "left" ? inset : -inset);
}

function noticeOverlayPose(
  insets: Record<ChromeSide, number>,
  rest: Record<ChromeSide, number>,
): Keyframe {
  return translateX((insets.left - insets.right - (rest.left - rest.right)) / 2);
}

const remainingFor = (current: number, from: number, to: number): number => {
  const span = to - from;
  return Math.abs(span) < 0.5 ? 0 : (to - current) / span;
};

const barEdgeOffsets = (
  edge: Omit<BarEdgeGlide, "el" | "trackEl">,
  insets: Record<ChromeSide, number>,
  clipRight = false,
) => {
  const rem = remainingFor(insets[edge.side], edge.fromInset, edge.toInset);
  const center = (insets.left - insets.right) / 2;
  const shift = edge.toShift + (edge.fromShift - edge.toShift) * rem;
  if (!clipRight) return { center, shift, clipOffset: 0 };
  const endRem =
    edge.endFromInset !== undefined && edge.endToInset !== undefined
      ? remainingFor(insets.right, edge.endFromInset, edge.endToInset)
      : 0;
  const toEnd = edge.toEndShift ?? 0;
  const fromEnd = edge.fromEndShift ?? toEnd;
  const rightLimitShift = toEnd + (fromEnd - toEnd) * endRem - (edge.trailingInset ?? 0);
  return { center, shift, clipOffset: Math.max(0, shift - rightLimitShift) };
};

export function barEdgePose(
  edge: Omit<BarEdgeGlide, "el" | "trackEl">,
  insets: Record<ChromeSide, number>,
  clipRight = false,
): Keyframe {
  const { center, shift, clipOffset } = barEdgeOffsets(edge, insets, clipRight);
  return translateX(shift - clipOffset - center);
}

export function barTrackPose(
  edge: Omit<BarEdgeGlide, "el" | "trackEl">,
  insets: Record<ChromeSide, number>,
): Keyframe {
  return translateX(barEdgeOffsets(edge, insets, true).clipOffset);
}

export function barInnerPose(
  inner: Omit<BarInnerGlide, "el">,
  insets: Record<ChromeSide, number>,
): Keyframe {
  const rem = remainingFor(insets[inner.side], inner.fromInset, inner.toInset);
  return translateX(inner.delta * rem);
}

export function barFadePose(
  fade: Omit<BarFadeGlide, "el">,
  insets: Record<ChromeSide, number>,
): Keyframe {
  const rem = remainingFor(insets[fade.side], fade.fromInset, fade.toInset);
  const opacity = Math.max(0, Math.min(1, fade.to + (fade.from - fade.to) * rem));
  return { opacity: Math.round(opacity * 1000) / 1000 };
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

const insetsFor = ([left = 0, right = 0]: readonly number[]) => ({
  left: insetFor("left", left),
  right: insetFor("right", right),
});

const noticeInsetsFor = ([left = 0, right = 0]: readonly number[]) => ({
  left: tracks.left ? insetFor("left", left) : (scene.noticeRest?.left ?? 0),
  right: tracks.right ? insetFor("right", right) : (scene.noticeRest?.right ?? 0),
});

function layers(): SpringLayer[] {
  const active = SIDES.filter((side) => tracks[side]);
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
        pose: (values) =>
          translateX(
            side === "left" ? (values[0] ?? 0) - track.width : track.width - (values[1] ?? 0),
          ),
      },
    ];
  });
  const barEdges = (scene.barPlan?.edges ?? []).flatMap((edge): SpringLayer[] => {
    const clipRight =
      edge.side === "left" &&
      Boolean(edge.trackEl) &&
      Math.max(edge.fromShift, edge.toShift) -
        Math.min(edge.fromEndShift ?? 0, edge.toEndShift ?? 0) +
        (edge.trailingInset ?? 0) >
        0.5;
    const outer: SpringLayer = {
      el: edge.el,
      pose: (values: readonly number[]) => barEdgePose(edge, insetsFor(values), clipRight),
    };
    if (!clipRight || !edge.trackEl) return [outer];
    return [
      outer,
      {
        el: edge.trackEl,
        pose: (values: readonly number[]) => barTrackPose(edge, insetsFor(values)),
      },
    ];
  });
  const barInners = (scene.barPlan?.inners ?? []).map((inner): SpringLayer => ({
    el: inner.el,
    pose: (values: readonly number[]) => barInnerPose(inner, insetsFor(values)),
  }));
  const barFades = (scene.barPlan?.fades ?? []).map((fade): SpringLayer => ({
    el: fade.el,
    pose: (values: readonly number[]) => barFadePose(fade, insetsFor(values)),
  }));
  const noticeRest = {
    left: tracks.left ? tracks.left.to : (scene.noticeRest?.left ?? 0),
    right: tracks.right ? tracks.right.to : (scene.noticeRest?.right ?? 0),
  };
  const notices: SpringLayer[] =
    scene.noticeOverlay && typeof scene.noticeOverlay.animate === "function"
      ? [
          {
            el: scene.noticeOverlay,
            pose: (values: readonly number[]) =>
              noticeOverlayPose(noticeInsetsFor(values), noticeRest),
          },
        ]
      : [];
  return [...mainLayers, ...barEdges, ...barInners, ...barFades, ...dividers, ...panes, ...notices];
}

function settle(): void {
  const settled = tracks;
  tracks = {};
  scene = {};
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

export function attachNoticeOverlay(el: StyledTarget | undefined): void {
  if (scene.noticeOverlay === el) return;
  scene = { ...scene, noticeOverlay: el };
  if (el && typeof el.animate === "function" && isPaneGliding()) {
    launch(liveState());
  }
}

export function stopPaneGlide(side?: ChromeSide): void {
  if (!isPaneGliding(side)) return;
  const state = liveState();
  for (const s of SIDES) if (!side || s === side) delete tracks[s];
  if (!SIDES.some((s) => tracks[s])) {
    scene = {};
    motion.stop();
    return;
  }
  if (scene.barPlan) {
    scene = {
      ...scene,
      barPlan: side
        ? {
            edges: scene.barPlan.edges.map((edge) =>
              edge.side === side
                ? { ...edge, fromShift: edge.toShift, fromInset: 0, toInset: 0 }
                : side === "right"
                  ? { ...edge, fromEndShift: edge.toEndShift, endFromInset: 0, endToInset: 0 }
                  : edge,
            ),
            inners: scene.barPlan.inners?.filter((inner) => inner.side !== side),
            fades: scene.barPlan.fades?.filter((fade) => fade.side !== side),
          }
        : undefined,
    };
  }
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
  const fromInsets = insetsFor(state.value);
  const toInsets: Record<ChromeSide, number> = {
    left: insetFor("left", tracks.left?.to ?? 0),
    right: insetFor("right", tracks.right?.to ?? 0),
  };
  scene = {
    ...next,
    barPlan: next.resolveBarPlan?.(fromInsets, toInsets) ?? next.barPlan,
  };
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
  const moving = [...before].flatMap(([unit, from]) => {
    const side = SIDES.find((s) => s === unit.dataset.chromeSide);
    return side && sides[side] ? [{ unit, from, side, live: unitRuns.get(unit)?.state() }] : [];
  });
  for (const { unit } of moving) land(unit);
  const moves = moving.map(({ unit, from, side, live }) => {
    const rest = pose(unit);
    const enter = !from && rest ? enterOffset?.[side] : undefined;
    return {
      unit,
      live,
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
