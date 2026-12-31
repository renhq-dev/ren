import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SPLASH_EXIT_MS, type BootPhase } from "../../lib/boot";
import { COPY_FEEDBACK_MS } from "../../lib/copyFeedback";
import { describeUnreachable } from "../../lib/daemon/reachability";
import { setLocale } from "../../lib/i18n/runtime";
import { SplashScreen } from "./SplashScreen";

let dispose: (() => void) | null = null;
let frames: FrameRequestCallback[] = [];

function paint() {
  const pending = frames;
  frames = [];
  pending.forEach((run) => run(performance.now()));
}

beforeEach(() => {
  vi.useFakeTimers();
  frames = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => frames.push(run));
  document.head.innerHTML = '<style id="ren-boot-splash-style"></style>';
  document.body.innerHTML = `
    <div id="ren-boot-splash" data-enter="" role="status" aria-busy="true" aria-label="Loading ren">
      <div class="ren-boot-anchor"><span class="ren-boot-mark">ren<span class="ren-boot-shimmer" aria-hidden="true"><span class="ren-boot-shimmer-copy">ren</span></span></span></div>
    </div>
    <div id="root"></div>`;
});

afterEach(async () => {
  dispose?.();
  dispose = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  await setLocale("en", "en");
});

const splash = () => document.getElementById("ren-boot-splash");
const retryButton = () =>
  [...(splash()?.querySelectorAll("button") ?? [])].find((button) => !button.ariaLabel);

function mount(initial: BootPhase) {
  const [phase, setPhase] = createSignal<BootPhase>(initial);
  const onExited = vi.fn();
  dispose = render(
    () => <SplashScreen phase={phase()} error={null} onRetry={() => {}} onExited={onExited} />,
    document.getElementById("root")!,
  );
  return {
    setPhase: (next: BootPhase) => {
      setPhase(next);
      flush();
    },
    onExited,
  };
}

describe("SplashScreen", () => {
  it("starts the two-part exit on the second frame after ready, however long the frames wait, and keeps the splash until its 280ms background fade has played", () => {
    const { setPhase, onExited } = mount("booting");
    setPhase("ready");
    expect(splash()?.dataset.phase).toBe("ready");
    expect(splash()?.getAttribute("aria-busy")).toBe("false");

    vi.advanceTimersByTime(1000);
    expect(splash()).not.toBeNull();
    paint();
    vi.advanceTimersByTime(1000);
    expect(splash()?.hasAttribute("data-exit")).toBe(false);
    expect(onExited).not.toHaveBeenCalled();

    paint();
    expect(splash()?.hasAttribute("data-exit")).toBe(true);
    vi.advanceTimersByTime(SPLASH_EXIT_MS + 59);
    expect(splash()).not.toBeNull();
    expect(onExited).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(splash()).toBeNull();
    expect(document.getElementById("ren-boot-splash-style")).toBeNull();
    expect(onExited).toHaveBeenCalledTimes(1);
  });

  it("never holds a boot that is ready on mount, and leaves the wordmark entry flag to the inline script", () => {
    splash()?.removeAttribute("data-enter");
    const { onExited } = mount("ready");
    expect(splash()?.dataset.phase).toBe("ready");
    expect(splash()?.hasAttribute("data-enter")).toBe(false);
    paint();
    paint();
    vi.advanceTimersByTime(SPLASH_EXIT_MS + 60);
    expect(splash()).toBeNull();
    expect(onExited).toHaveBeenCalledTimes(1);
  });

  it("keeps the slow hint and the error Retry under the wordmark until ready", () => {
    const { setPhase, onExited } = mount("booting");
    expect(splash()?.textContent).not.toContain("Still connecting");

    setPhase("slow");
    expect(splash()?.textContent).toContain("Still connecting…");

    setPhase("error");
    expect(splash()?.getAttribute("aria-label")).toBe("Connection error");
    expect(splash()?.textContent).toContain("Couldn't reach ren");
    expect(splash()?.querySelector("button")?.textContent).toBe("Retry");

    paint();
    paint();
    vi.advanceTimersByTime(10_000);
    expect(splash()).not.toBeNull();
    expect(splash()?.hasAttribute("data-exit")).toBe(false);
    expect(onExited).not.toHaveBeenCalled();
  });

  it("names the unreachable daemon, how to start it, and the automatic retry only while one is running", () => {
    const [retrying, setRetrying] = createSignal(true);
    dispose = render(
      () => (
        <SplashScreen
          phase="error"
          error="Couldn't reach ren at 127.0.0.1:6768"
          command="pnpm run up"
          retrying={retrying()}
          onRetry={() => {}}
          onExited={() => {}}
        />
      ),
      document.getElementById("root")!,
    );
    const text = () => splash()?.textContent ?? "";
    expect(text()).toContain("Couldn't reach ren at 127.0.0.1:6768");
    expect(text()).toContain("Start it with");
    expect(splash()?.querySelector("code")?.textContent).toBe("pnpm run up");
    expect(text()).toContain("Retrying…");
    setRetrying(false);
    flush();
    expect(text()).not.toContain("Retrying…");
    expect(retryButton()?.textContent).toBe("Retry");
  });

  it("copies the start command and shows it was copied until the feedback ends", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const onRetry = vi.fn();
    dispose = render(
      () => (
        <SplashScreen
          phase="error"
          error={null}
          command="pnpm run up"
          onRetry={onRetry}
          onExited={() => {}}
        />
      ),
      document.getElementById("root")!,
    );
    const copy = splash()!.querySelector<HTMLButtonElement>(
      'button[aria-label="Copy pnpm run up"]',
    )!;
    expect(copy.dataset.tooltip).toBe("Copy");

    copy.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenCalledExactlyOnceWith("pnpm run up");
    expect(copy.dataset.tooltip).toBe("Copied");
    expect(onRetry).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(COPY_FEEDBACK_MS);
    expect(copy.dataset.tooltip).toBe("Copy");
  });

  it("shows a copyable production start command when the daemon is unreachable on a deployed build", () => {
    const copy = describeUnreachable({ kind: "daemon", address: "127.0.0.1:6768" }, false);
    dispose = render(
      () => (
        <SplashScreen
          phase="error"
          error={copy.title}
          command={copy.command}
          hint={copy.hint}
          onRetry={() => {}}
          onExited={() => {}}
        />
      ),
      document.getElementById("root")!,
    );
    const text = splash()?.textContent ?? "";
    expect(text).toContain("Couldn't reach ren at 127.0.0.1:6768");
    expect(text).toContain("Check that ren is running on the primary host, then retry.");
    expect(text).not.toContain("pnpm run up");
    expect(splash()?.querySelector("code")?.textContent).toBe("ren restart");
    expect(splash()?.querySelector('button[aria-label="Copy ren restart"]')).not.toBeNull();
  });

  it("separates raw technical daemon or probe errors out of the card heading into a diagnostic block", () => {
    dispose = render(
      () => (
        <SplashScreen
          phase="error"
          error="connect ECONNREFUSED 127.0.0.1:6768"
          onRetry={() => {}}
          onExited={() => {}}
        />
      ),
      document.getElementById("root")!,
    );
    expect(splash()?.querySelector("h1")?.textContent).toBe("Couldn't reach ren");
    expect(splash()?.textContent).toContain("connect ECONNREFUSED 127.0.0.1:6768");
    dispose();

    dispose = render(
      () => (
        <SplashScreen
          phase="error"
          error="probe failed: connection refused"
          onRetry={() => {}}
          onExited={() => {}}
        />
      ),
      document.getElementById("root")!,
    );
    expect(splash()?.querySelector("h1")?.textContent).toBe("Couldn't reach ren");
    expect(splash()?.textContent).toContain("probe failed: connection refused");
  });

  it("keeps today's line and a working Retry when the server can't name the daemon", () => {
    const onRetry = vi.fn();
    const copy = describeUnreachable({ kind: "server" }, true);
    dispose = render(
      () => (
        <SplashScreen
          phase="error"
          error={copy.title}
          command={copy.command}
          retrying
          onRetry={onRetry}
          onExited={() => {}}
        />
      ),
      document.getElementById("root")!,
    );
    const text = splash()?.textContent ?? "";
    expect(text).toContain("Couldn't reach ren");
    expect(text).not.toContain("Start it with");
    expect(splash()?.querySelector("code")).toBeNull();
    expect(text).toContain("Retrying…");
    retryButton()!.click();
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("renders localized splash labels and error controls from src/lib/i18n/", async () => {
    await setLocale("en-XA", "en");
    const { setPhase } = mount("slow");
    expect(splash()?.getAttribute("aria-label")?.startsWith("[")).toBe(true);
    expect(splash()?.textContent?.includes("[")).toBe(true);
    setPhase("error");
    expect(splash()?.getAttribute("aria-label")?.startsWith("[")).toBe(true);
    expect(splash()?.querySelector("h1")?.textContent?.startsWith("[")).toBe(true);
  });
});
