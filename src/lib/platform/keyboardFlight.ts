export interface FlightPart {
  el: () => HTMLElement | null | undefined;
  y: () => number | null;
  settle?: () => void;
  sync?: () => void;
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
  to: (inset: number, duration: number, easing: string) => boolean;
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
const animations = new WeakMap<FlightPart, Animation>();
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
  if (!el || !animations.has(part)) return 0;
  return readTranslateY(getComputedStyle(el).translate);
}

function stopPart(part: FlightPart) {
  animations.get(part)?.cancel();
  animations.delete(part);
}

function glidePart(
  part: FlightPart,
  rawFrom: number,
  rawTo: number,
  duration: number,
  easing: string,
  onSettled: () => void,
) {
  const el = part.el();
  if (!el || typeof el.animate !== "function") return;
  const limit = part.maxOffset?.() ?? Infinity;
  const from = Math.min(rawFrom, limit);
  const to = Math.min(rawTo, limit);
  if (Math.abs(from - to) <= MIN_OFFSET_PX && Math.abs(to) <= MIN_OFFSET_PX) return;
  const animation = el.animate([{ translate: `0 ${from}px` }, { translate: `0 ${to}px` }], {
    duration,
    easing,
    fill: "forwards",
  });
  animations.set(part, animation);
  const settled = () => {
    if (Math.abs(to) <= MIN_OFFSET_PX && animations.get(part) === animation) stopPart(part);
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
  let claimed = false;
  let flightUntil = 0;
  let flightEasing = FALLBACK_EASE;
  let flying = false;

  const syncFlying = () => {
    const next = [...registry].some((part) => animations.has(part));
    if (next === flying) return;
    flying = next;
    options.onFlyingChange?.(next);
  };

  const stopAll = () => {
    for (const part of registry) stopPart(part);
  };

  const mounted = () =>
    [...registry].filter((part) => part.el()).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  const commit = (inset: number, list: FlightPart[]) => {
    committed = inset;
    options.write(inset);
    options.afterCommit?.();
    for (const part of list) part.settle?.();
  };

  const settleFrom = (
    list: FlightPart[],
    before: (number | null)[],
    duration: number,
    easing: string,
  ) => {
    list.forEach((part, i) => {
      const from = before[i] ?? null;
      const after = part.y();
      if (from === null || after === null) return;
      glidePart(part, from - after, 0, duration, easing, syncFlying);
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
    const running = list.flatMap((part) => animations.get(part) ?? []);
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
    to(inset, duration, easing) {
      if (!claimed) {
        claimed = true;
        options.write(committed);
      }
      const ms = Math.max(0, duration);
      const now = performance.now();
      if (inset === target && now < flightUntil) return false;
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
      const offsets = list.map(currentOffset);
      const before = list.map((part) => part.y());
      stopAll();
      for (const part of list) part.begin?.(ms);
      const plan = planFlight(committed, inset);
      if (plan !== "land") {
        if (plan === "now") commit(inset, list);
        settleFrom(list, before, ms, easing);
        syncFlying();
        return plan === "now";
      }
      const layout = list.map((part) => part.y());
      const probe = (next: number) => {
        options.write(next);
        for (const part of list) part.sync?.();
      };
      probe(inset);
      const landed = list.map((part) => part.y());
      probe(committed);
      list.forEach((part, i) => {
        const from = layout[i] ?? null;
        const to = landed[i] ?? null;
        glidePart(
          part,
          offsets[i] ?? 0,
          from === null || to === null ? 0 : to - from,
          ms,
          easing,
          syncFlying,
        );
      });
      landAfter(list, ms);
      syncFlying();
      return false;
    },
    set(inset) {
      cancelLand();
      claimed = true;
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
      stopAll();
      syncFlying();
    },
  };
  retargets.add(retarget);
  return flight;
}
