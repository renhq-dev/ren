import type { SpringAnimatable, SpringAnimation } from "../lib/motion/spring";

export class FakeAnimation implements SpringAnimation {
  currentTime: number | null = 0;
  oncancel: ((...args: never[]) => unknown) | null = null;
  onfinish: ((...args: never[]) => unknown) | null = null;
  cancelled = false;
  finished = false;

  readonly el: FakeAnimatable;
  readonly keyframes: Keyframe[];
  readonly options: KeyframeAnimationOptions;

  constructor(el: FakeAnimatable, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    this.el = el;
    this.keyframes = keyframes;
    this.options = options;
  }

  get duration(): number {
    return Number(this.options.duration ?? 0);
  }

  cancel(): void {
    this.cancelled = true;
    this.currentTime = null;
    this.el.running.delete(this);
    this.oncancel?.();
  }

  seek(ms: number): void {
    this.currentTime = Math.min(ms, this.duration);
  }

  progress(): number {
    return this.duration > 0
      ? Math.min(1, Math.max(0, (this.currentTime ?? 0) / this.duration))
      : 1;
  }

  sample(property: string): string {
    const values = this.keyframes.map((frame) => {
      const value = (frame as Record<string, unknown>)[property];
      return typeof value === "string" || typeof value === "number" ? String(value) : "";
    });
    const position = this.progress() * (values.length - 1);
    const index = Math.min(values.length - 2, Math.max(0, Math.floor(position)));
    if (values.length === 1) return values[0] ?? "";
    return interpolateTokens(values[index] ?? "", values[index + 1] ?? "", position - index);
  }

  ends(): Keyframe[] {
    const first = this.keyframes[0];
    const last = this.keyframes.at(-1);
    return first && last ? [first, last] : [];
  }

  finish(): void {
    if (this.cancelled || this.finished) return;
    this.finished = true;
    this.currentTime = this.duration;
    this.el.running.delete(this);
    this.onfinish?.();
  }
}

export class FakeAnimatable implements SpringAnimatable {
  readonly animations: FakeAnimation[] = [];
  readonly running = new Set<FakeAnimation>();

  animate(keyframes: Keyframe[], options: KeyframeAnimationOptions): FakeAnimation {
    const animation = new FakeAnimation(this, keyframes, options);
    this.animations.push(animation);
    this.running.add(animation);
    return animation;
  }

  last(): FakeAnimation | undefined {
    return this.animations.at(-1);
  }

  live(property: string): string | null {
    const running = [...this.running].filter(
      (animation) => property in (animation.keyframes[0] ?? {}),
    );
    const latest = running.at(-1);
    return latest ? latest.sample(property) : null;
  }
}

const NUMBER = /-?\d*\.?\d+(?:e-?\d+)?/g;

function interpolateTokens(from: string, to: string, t: number): string {
  const targets = to.match(NUMBER) ?? [];
  let i = 0;
  return from.replace(NUMBER, (token) => {
    const next = Number(targets[i++] ?? token);
    const value = Number(token) + (next - Number(token)) * t;
    return String(Math.round(value * 1000) / 1000);
  });
}
