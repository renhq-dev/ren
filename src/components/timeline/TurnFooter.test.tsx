import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnFooter } from "./TurnFooter";

describe("TurnFooter", () => {
  const disposers: (() => void)[] = [];

  afterEach(() => {
    while (disposers.length > 0) disposers.pop()?.();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("ref-counts its relative-time interval across mounts and clears it when the last footer unmounts", () => {
    vi.useFakeTimers();
    const start = new Date("2026-12-25T10:00:00.000Z");
    vi.setSystemTime(start);
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    const clearIntervalSpy = vi.spyOn(window, "clearInterval");

    const hostA = document.createElement("div");
    const hostB = document.createElement("div");
    document.body.append(hostA, hostB);

    const disposeA = render(
      () => <TurnFooter text="Hello" timestamp={start.toISOString()} />,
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
    expect(hostA.textContent).toContain("1m");
    expect(hostB.textContent).toContain("1m");

    disposers.pop()?.();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(0);

    disposers.pop()?.();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    vi.setSystemTime(new Date(start.getTime() + 5 * 60_000));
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
});
