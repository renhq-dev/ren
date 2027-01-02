import { createSignal, flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatFullTimestamp } from "../../lib/timeFormat";
import { TurnFooter } from "./TurnFooter";

describe("TurnFooter", () => {
  const disposers: (() => void)[] = [];

  afterEach(() => {
    while (disposers.length > 0) disposers.pop()?.();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each(["animationend", "animationcancel"])("clears arrival on its own %s only", (type) => {
    disposers.push(render(() => <TurnFooter text="Hello" arrive />, document.body));
    const footer = document.body.querySelector("[data-arrive]")!;
    footer.querySelector("button")!.dispatchEvent(new Event(type, { bubbles: true }));
    flushSync();
    expect(footer.hasAttribute("data-arrive")).toBe(true);
    footer.dispatchEvent(new Event(type, { bubbles: true }));
    flushSync();
    expect(footer.hasAttribute("data-arrive")).toBe(false);
  });

  it("ref-counts its relative-time interval across mounts and clears it when the last footer unmounts", () => {
    vi.useFakeTimers();
    const start = new Date("2026-12-25T10:00:00.000Z");
    vi.setSystemTime(start);
    flushSync();
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    const clearIntervalSpy = vi.spyOn(window, "clearInterval");

    const hostA = document.createElement("div");
    const hostB = document.createElement("div");
    document.body.append(hostA, hostB);

    const disposeA = render(
      () => <TurnFooter text="Hello" timestamp={start.toISOString()} durationMs={12_000} />,
      hostA,
    );
    disposers.push(disposeA);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    expect(clearIntervalSpy).toHaveBeenCalledTimes(0);

    const disposeB = render(
      () => <TurnFooter text="World" timestamp={start.toISOString()} />,
      hostB,
    );
    disposers.push(disposeB);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60_000);
    flushSync();
    const time = hostA.querySelector("time")!;
    time.focus();
    expect(document.activeElement).toBe(time);
    expect(time.dateTime).toBe(start.toISOString());
    expect(time.hasAttribute("aria-label")).toBe(false);
    expect(time.dataset.tooltip).toBe(formatFullTimestamp(start.toISOString()));
    expect(time.textContent).toContain("1m");
    expect(time.textContent).toContain("12s");
    expect(hostB.textContent).toContain("1m");

    disposers.pop()?.();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(0);

    disposers.pop()?.();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    vi.setSystemTime(new Date(start.getTime() + 5 * 60_000));
    flushSync();
    const disposeC = render(
      () => <TurnFooter text="Again" timestamp={start.toISOString()} />,
      hostA,
    );
    disposers.push(disposeC);
    expect(setIntervalSpy).toHaveBeenCalledTimes(2);
    expect(hostA.textContent).toContain("5m");

    disposers.pop()?.();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps blocked Fork and Rewind focusable via aria-disabled with descriptions and hands off focus on fork error dismiss", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const onFork = vi.fn(async () => {
      throw new Error("Fork failed");
    });
    const dispose = render(
      () => (
        <TurnFooter
          text="Hello"
          align="right"
          onRewind={() => {}}
          rewindBlocked="Reconnect before rewinding"
          onFork={onFork}
        />
      ),
      host,
    );
    disposers.push(dispose);

    const rewindBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Rewind to here"]')!;
    expect(rewindBtn.disabled).toBe(false);
    expect(rewindBtn.getAttribute("aria-disabled")).toBe("true");
    expect(rewindBtn.getAttribute("aria-description")).toBe("Reconnect before rewinding");
    expect(rewindBtn.dataset.tooltip).toBe(rewindBtn.getAttribute("aria-label"));
    expect(rewindBtn.dataset.tooltipDetail).toBe(rewindBtn.getAttribute("aria-description"));
    expect(rewindBtn.dataset.tooltipTone).toBe("warn");

    const forkBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Fork from here"]')!;
    forkBtn.click();
    flushSync();
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());

    expect(host.querySelector('[role="alert"]')!.hasAttribute("data-tooltip")).toBe(false);
    const dismissBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss error"]')!;
    dismissBtn.focus();
    dismissBtn.click();
    flushSync();
    await Promise.resolve();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(forkBtn);
  });

  it("omits the footer container when text is dynamically empty and no metadata or actions are present", () => {
    const [text, setText] = createSignal("");
    const host = document.createElement("div");
    document.body.append(host);
    disposers.push(render(() => <TurnFooter text={text()} align="right" />, host));

    expect(host.childElementCount).toBe(0);

    setText("   ");
    flushSync();
    expect(host.childElementCount).toBe(0);

    setText("Hello");
    flushSync();
    expect(host.childElementCount).toBe(1);
    expect(host.querySelector('button[aria-label="Copy message"]')).toBeTruthy();

    setText("");
    flushSync();
    expect(host.childElementCount).toBe(0);
  });

  it("renders metadata-only right-aligned footers with timestamp and preformatted duration without a Copy action", () => {
    const start = new Date().toISOString();
    const [timestamp, setTimestamp] = createSignal<string | undefined>(start);
    const [duration, setDuration] = createSignal<string | undefined>("4m 2s");
    const host = document.createElement("div");
    document.body.append(host);
    disposers.push(
      render(
        () => <TurnFooter align="right" timestamp={timestamp()} duration={duration()} />,
        host,
      ),
    );

    const footer = host.querySelector<HTMLElement>("[class*='footer']")!;
    expect(footer.className).toContain("right");
    expect(footer.querySelector("[data-footer-action]")).toBeNull();
    const time = footer.querySelector("time")!;
    expect(time.dateTime).toBe(start);
    expect(time.dataset.tooltip).toBe(formatFullTimestamp(start));
    expect(time.textContent).toContain("4m 2s");

    setTimestamp(undefined);
    flushSync();
    expect(footer.querySelector("time")).toBeNull();
    expect(footer.textContent).toBe("4m 2s");

    setDuration(undefined);
    flushSync();
    expect(host.childElementCount).toBe(0);
  });
});
