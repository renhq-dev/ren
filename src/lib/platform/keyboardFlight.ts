import { flush } from "solid-js";
import { evaluateSpring, type SpringPreset } from "./springPhysics";

export interface KeyboardSpring extends SpringPreset {
  settlingDuration: number;
}

export interface FlightPart {
  el: () => HTMLElement | null | undefined;
  y: () => number | null;
  settle?: () => void;
  reflowsOnClose?: () => boolean;
  dockDrop?: (from: number, to: number) => number;
  centeredTravel?: (distance: number) => number;
  travel?: (distance: number) => number;
  begin?: (ms: number) => void;
  order?: number;
  maxOffset?: () => number;
}

interface KeyboardFlightOptions {
  write: (inset: number) => void;
  afterCommit?: (() => void) | undefined;
  instant?: (() => boolean) | undefined;
  onFlyingChange?: ((flying: boolean) => void) | undefined;
}

interface KeyboardFlight {
  to: (inset: number, duration: number, easing: string, spring?: KeyboardSpring) => boolean;
  trackInteractive: (liveInset: number) => void;
  isInteractive: () => boolean;
  set: (inset: number) => void;
  dispose: () => void;
}

const MIN_OFFSET_PX = 0.5;
const RESIDUAL_MS = 160;
const RESIDUAL_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const LAND_FALLBACK_SLACK_MS = 1000;
const FALLBACK_EASE = "ease";
const MIN_FLIGHT_GRACE_MS = 420;
const FLIGHT_GRACE_SLACK_MS = 60;
const EASING_PATTERN =
  /^(?:linear|ease|ease-in|ease-out|ease-in-out|cubic-bezier\(\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*\))$/;

const registry = new Set<FlightPart>();
type Sample = (seconds: number) => [number, number];
const animations = new WeakMap<
  FlightPart,
  { animation: Animation; el: HTMLElement; sample?: Sample | undefined }
>();
const interactive = new Map<FlightPart, HTMLElement>();
const retargets = new Set<(glide: boolean) => void>();

export function addFlightPart(part: FlightPart): () => void {
  registry.add(part);
  return () => {
    registry.delete(part);
    stopPart(part);
  };
}

export function retargetFlight(glide: boolean) {
  for (const retarget of retargets) retarget(glide);
}

export function flightGraceMs(duration: number): number {
  return Math.max(MIN_FLIGHT_GRACE_MS, Math.round(duration) + FLIGHT_GRACE_SLACK_MS);
}

export function readFlightEasing(value: string | null | undefined): string {
  const ease = (value ?? "").trim();
  return EASING_PATTERN.test(ease) ? ease : FALLBACK_EASE;
}

export function readTranslateY(value: string | null | undefined): number {
  const parts = (value ?? "").trim().split(/\s+/);
  const rawY = parts[1];
  if (rawY === undefined) return 0;
  const y = Number.parseFloat(rawY);
  return Number.isFinite(y) ? y : 0;
}

export function planFlight(committed: number, target: number): "now" | "land" | "hold" {
  if (target < committed) return "now";
  return target > committed ? "land" : "hold";
}

function currentOffset(part: FlightPart): number {
  const el = part.el();
  if (!el) return 0;
  if (interactive.get(part) === el) return readTranslateY(el.style.translate);
  if (!animations.has(part)) return 0;
  return readTranslateY(getComputedStyle(el).translate);
}

function clearInteractive(part: FlightPart) {
  const el = interactive.get(part);
  if (!el) return;
  el.style.translate = "";
  el.style.willChange = "";
  interactive.delete(part);
}

function stopPart(part: FlightPart) {
  clearInteractive(part);
  const running = animations.get(part);
  if (!running) return;
  running.el.style.willChange = "";
  running.animation.cancel();
  animations.delete(part);
}

function glidePart(
  part: FlightPart,
  rawFrom: number,
  rawTo: number,
  duration: number,
  easing: string,
  onSettled: () => void,
  spring?: KeyboardSpring,
  velocity = 0,
  clampOpen = false,
  lookahead = false,
) {
  const el = part.el();
  if (!el || typeof el.animate !== "function") return;
  const limit = part.maxOffset?.() ?? Infinity;
  const from = Math.min(rawFrom, limit);
  const to = Math.min(rawTo, limit);
  if (Math.abs(from - to) <= MIN_OFFSET_PX && Math.abs(to) <= MIN_OFFSET_PX) return;
  const sample: Sample | undefined =
    spring &&
    ((seconds) => {
      const [x, v] = evaluateSpring(spring, from - to, velocity, seconds);
      return [to + x, v];
    });
  const steps = sample ? Math.ceil(duration * 0.12) : 1;
  const frames = Array.from({ length: steps + 1 }, (_, i) => {
    const y = i === steps ? to : (sample?.((i * duration) / steps / 1000)[0] ?? from);
    const offset = Math.min(clampOpen ? 0 : limit, y);
    return { translate: `0 ${offset}px` };
  });
  const animation = el.animate(frames, {
    duration,
    easing: sample ? "linear" : easing,
    fill: "forwards",
  });
  if (sample && lookahead) animation.currentTime = 16;
  el.style.willChange = "translate";
  animations.set(part, { animation, el, sample });
  const settled = () => {
    if (Math.abs(to) <= MIN_OFFSET_PX && animations.get(part)?.animation === animation)
      stopPart(part);
    onSettled();
  };
  void (async () => {
    try {
      await animation.finished;
    } catch {
      settled();
      return;
    }
    settled();
  })();
}

export function createKeyboardFlight(options: KeyboardFlightOptions): KeyboardFlight {
  let committed = 0;
  let target = 0;
  let landTimer = 0;
  let landing = 0;
  let flightUntil = 0;
  let flightEasing = FALLBACK_EASE;
  let flying = false;
  let pendingCommit: "settle" | "notify" | null = null;

  const syncFlying = () => {
    const next = interactive.size > 0 || [...registry].some((part) => animations.has(part));
    if (next !== flying) {
      flying = next;
      options.onFlyingChange?.(next);
    }
    if (!next && pendingCommit) {
      const settle = pendingCommit === "settle";
      pendingCommit = null;
      if (settle) for (const part of mounted()) part.settle?.();
      options.afterCommit?.();
    }
  };

  const stopAll = () => {
    for (const part of registry) stopPart(part);
  };

  const mounted = () =>
    [...registry].filter((part) => part.el()).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  const commit = (inset: number, list?: FlightPart[]) => {
    committed = inset;
    options.write(inset);
    pendingCommit = list ? "notify" : "settle";
    if (list) for (const part of list) part.settle?.();
  };

  const settleFrom = (
    list: FlightPart[],
    before: (number | null)[],
    duration: number,
    easing: string,
    spring?: KeyboardSpring,
  ) => {
    flush();
    const landed = list.map((part) => part.y());
    list.forEach((part, i) => {
      const from = before[i] ?? null;
      const after = landed[i] ?? null;
      if (from === null || after === null) return;
      glidePart(part, from - after, 0, duration, easing, syncFlying, spring);
    });
  };

  const land = () => {
    cancelLand();
    const list = mounted();
    const before = list.map((part) => part.y());
    stopAll();
    commit(target, list);
    settleFrom(list, before, RESIDUAL_MS, RESIDUAL_EASE);
    syncFlying();
  };

  const cancelLand = () => {
    window.clearTimeout(landTimer);
    landTimer = 0;
    landing++;
  };

  const landAfter = (list: FlightPart[], ms: number) => {
    const ticket = landing;
    const finish = () => {
      if (ticket === landing) land();
    };
    const running = list.flatMap((part) => animations.get(part)?.animation ?? []);
    landTimer = window.setTimeout(finish, running.length > 0 ? ms + LAND_FALLBACK_SLACK_MS : ms);
    if (running.length > 0)
      void Promise.allSettled(running.map((animation) => animation.finished)).then(finish);
  };

  const retarget = (glide: boolean) => {
    if (!landTimer) return;
    const ticket = landing;
    queueMicrotask(() => {
      if (ticket !== landing) return;
      if (!glide) {
        flight.set(target);
        return;
      }
      const remaining = Math.max(RESIDUAL_MS, flightUntil - performance.now());
      flightUntil = 0;
      flight.to(target, remaining, flightEasing);
    });
  };

  const flight: KeyboardFlight = {
    isInteractive: () => interactive.size > 0,
    trackInteractive(liveInset) {
      if (!Number.isFinite(liveInset) || committed <= 0) return;
      for (const [part, el] of interactive) {
        if (part.el() !== el || !el.isConnected) clearInteractive(part);
      }
      const list = mounted().filter((part) => part.el()?.isConnected);
      const drop = Math.abs(list.find((part) => part.dockDrop)?.dockDrop?.(committed, 0) ?? 0);
      const delta = -Math.max(0, Math.min(committed - liveInset, committed - drop));
      const canvas = list.find((part) => part.centeredTravel);
      const distance = canvas?.centeredTravel?.(delta) ?? delta;
      for (const part of list) {
        const el = part.el();
        const travel = -(part.travel?.(distance) ?? distance);
        const offset = Math.max(0, Math.min(travel, -delta, part.maxOffset?.() ?? Infinity));
        if (!el || offset <= MIN_OFFSET_PX) {
          clearInteractive(part);
          continue;
        }
        if (interactive.get(part) !== el) {
          stopPart(part);
          interactive.set(part, el);
          el.style.willChange = "translate";
        }
        Object.assign(el.style, { translate: `0 ${offset}px` });
      }
      syncFlying();
    },
    to(inset, duration, easing, spring) {
      const now = performance.now();
      if (!flight.isInteractive() && inset === target && now < flightUntil) return false;
      const revisingOpen = !!landTimer && committed === 0 && inset > 0 && inset !== target;
      const ms =
        spring && duration > 0
          ? spring.settlingDuration * 1000
          : Math.max(0, revisingOpen ? Math.min(duration, flightUntil - now) : duration);
      cancelLand();
      target = inset;
      flightUntil = now + ms;
      flightEasing = easing;
      const list = mounted();
      if (ms === 0 || list.length === 0 || options.instant?.()) {
        stopAll();
        commit(inset, list);
        syncFlying();
        return true;
      }
      const plan = planFlight(committed, inset);
      for (const part of list) part.begin?.(ms);
      const canvas = list.find((part) => part.centeredTravel);
      if (plan === "now" && (canvas || list.some((part) => part.reflowsOnClose?.()))) {
        const before = list.map((part) => part.y());
        stopAll();
        commit(inset, list);
        settleFrom(list, before, ms, easing, spring);
        syncFlying();
        return true;
      }
      const dock = list.find((part) => part.dockDrop);
      const drop = dock?.dockDrop?.(committed, inset) ?? 0;
      const delta = inset - committed - drop;
      const distance = canvas?.centeredTravel?.(delta) ?? delta;
      const glides = list.map((part) => {
        const travel = plan === "hold" ? 0 : (part.travel?.(distance) ?? distance);
        const running = animations.get(part);
        const active =
          spring && running?.sample?.(Number(running.animation.currentTime ?? 0) / 1000);
        const clampOpen =
          !!spring && committed === 0 && inset > 0 && !canvas && !part.travel && drop > 0;
        const start = active?.[0] ?? (clampOpen && !running ? drop : currentOffset(part));
        return {
          part,
          velocity: active?.[1] ?? 0,
          clampOpen,
          from: start + (plan === "now" ? travel : 0),
          to: plan === "land" ? -travel : 0,
        };
      });
      stopAll();
      for (const { part, from, to, velocity, clampOpen } of glides) {
        glidePart(
          part,
          from,
          to,
          ms,
          easing,
          syncFlying,
          spring,
          velocity,
          clampOpen,
          revisingOpen,
        );
      }
      if (plan === "land") landAfter(list, ms);
      if (plan === "now") commit(inset);
      syncFlying();
      return plan === "now";
    },
    set(inset) {
      cancelLand();
      flightUntil = 0;
      target = inset;
      const list = mounted();
      stopAll();
      commit(inset, list);
      syncFlying();
    },
    dispose() {
      cancelLand();
      retargets.delete(retarget);
      pendingCommit = null;
      stopAll();
      syncFlying();
    },
  };
  retargets.add(retarget);
  return flight;
}
