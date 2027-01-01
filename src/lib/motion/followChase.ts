import { evaluateSpring } from "../platform/springPhysics";
import { prefersReducedMotion } from "../platform/media";
import type { SpringPreset, SpringRest } from "./spring";

export type ScrollMetrics = Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">;
export const maxScrollTop = (m: ScrollMetrics) => Math.max(0, m.scrollHeight - m.clientHeight);

const FOLLOW_CHASE_SPRING: SpringPreset = { stiffness: 484, damping: 44, mass: 1 };
const FOLLOW_CHASE_REST: SpringRest = { restDelta: 0.6, restSpeed: 8 };
export const STICK_EPSILON_PX = 2;

interface FollowChaseOptions {
  measure: () => ScrollMetrics;
  isEnabled: () => boolean;
  canFollow: () => boolean;
  inGrace: (now: number) => boolean;
  keepBottomOnResize: () => boolean;
  begin: () => void;
  setFollowTop: (top: number) => void;
  snapBottom: (target: number) => void;
}

interface Chase {
  value: number;
  offset: number;
  velocity: number;
  lastMs: number;
  target: number;
  frame: number;
}

export function createFollowChase(options: FollowChaseOptions) {
  const { measure, isEnabled, inGrace, keepBottomOnResize, snapBottom, setFollowTop } = options;
  let chase: Chase | null = null;

  const cancelChase = () => {
    if (chase?.frame) cancelAnimationFrame(chase.frame);
    chase = null;
  };

  const stepChase = (now: number, initial?: ScrollMetrics) => {
    if (!chase) return;
    chase.frame = 0;
    if (!isEnabled() || !options.canFollow()) {
      cancelChase();
      return;
    }
    if (!initial && keepBottomOnResize()) return;
    const cur = initial ?? measure();
    const target = maxScrollTop(cur);
    if (
      inGrace(now) ||
      prefersReducedMotion() ||
      target <= cur.scrollTop ||
      target - cur.scrollTop > cur.clientHeight * 1.5 ||
      target < chase.target - 0.5
    ) {
      snapBottom(target);
      return;
    }
    const targetChanged = target !== chase.target;
    chase.target = target;
    const dt = Math.min(0.05, Math.max(0, (now - chase.lastMs) / 1000));
    chase.lastMs = now;
    if (cur.scrollTop > chase.value) {
      chase.value = cur.scrollTop;
      chase.offset = chase.value - target;
    } else if (targetChanged) {
      chase.offset = chase.value - target;
    }
    if (dt > 0) {
      const [offset, velocity] = evaluateSpring(
        FOLLOW_CHASE_SPRING,
        chase.offset,
        chase.velocity,
        dt,
      );
      const nextValue = target + offset;
      if (
        !Number.isFinite(nextValue) ||
        !Number.isFinite(velocity) ||
        (Math.abs(offset) <= FOLLOW_CHASE_REST.restDelta &&
          Math.abs(velocity) <= FOLLOW_CHASE_REST.restSpeed)
      ) {
        snapBottom(target);
        return;
      }
      chase.offset = offset;
      chase.value = nextValue;
      chase.velocity = velocity;
    } else if (chase.value === target && chase.offset === 0 && chase.velocity === 0) {
      snapBottom(target);
      return;
    }
    const nextTop = Math.max(0, Math.min(chase.value, target));
    if (Math.abs(nextTop - cur.scrollTop) >= 0.5) setFollowTop(nextTop);
    chase.frame = requestAnimationFrame(stepChase);
  };

  const chaseBottom = (glideTop: number | null, frameNow?: number, resizeQueuedAt = 0) => {
    const cur = measure();
    const target = maxScrollTop(cur);
    const delta = target - cur.scrollTop;
    const now = frameNow ?? performance.now();
    if (
      glideTop !== null &&
      !inGrace(now) &&
      isEnabled() &&
      !prefersReducedMotion() &&
      delta > STICK_EPSILON_PX &&
      target >= glideTop
    ) {
      return;
    }
    if (
      !isEnabled() ||
      inGrace(now) ||
      prefersReducedMotion() ||
      delta <= STICK_EPSILON_PX ||
      delta > cur.clientHeight * 1.5 ||
      (chase && target < chase.target - 0.5)
    ) {
      snapBottom(target);
      return;
    }
    options.begin();
    if (!chase) {
      chase = {
        value: cur.scrollTop,
        velocity: 0,
        offset: cur.scrollTop - target,
        target,
        frame: 0,
        lastMs:
          frameNow !== undefined && resizeQueuedAt > 0 ? Math.min(frameNow, resizeQueuedAt) : now,
      };
    } else if (target !== chase.target) {
      chase.offset = chase.value - target;
      chase.target = target;
    }
    if (frameNow !== undefined && !chase.frame) {
      stepChase(frameNow, cur);
      return;
    }
    if (!chase.frame) chase.frame = requestAnimationFrame(stepChase);
  };

  return {
    chaseBottom,
    cancelChase,
    active: () => chase !== null,
    pending: () => Boolean(chase?.frame),
  };
}
