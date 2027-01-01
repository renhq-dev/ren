import { createRenderEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPresence,
  createPresenceValue,
  PRESENCE_EXIT_MS,
  type PresenceState,
} from "./presence";

const CLOSED = { mounted: false, visible: false, exiting: false };
const OPEN = { mounted: true, visible: true, exiting: false };
const EXITING = { mounted: true, visible: false, exiting: true };

let dispose: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  dispose = () => {};
});

afterEach(() => {
  dispose();
  vi.useRealTimers();
});

const mount = <T>(create: () => T): T =>
  createRoot((d) => {
    dispose = d;
    return create();
  });

const read = ({ mounted, visible, exiting }: PresenceState) => ({
  mounted: mounted(),
  visible: visible(),
  exiting: exiting(),
});

describe("createPresence", () => {
  it("renders open and exit phases together with their source", () => {
    const [open, setOpen] = createSignal(false);
    const frames: unknown[] = [];
    mount(() => {
      const presence = createPresence(open);
      createRenderEffect(
        () => [open(), read(presence)],
        (frame) => {
          frames.push(frame);
        },
      );
    });
    flush();
    setOpen(true);
    flush();
    setOpen(false);
    flush();
    expect(frames).toEqual([
      [false, CLOSED],
      [true, OPEN],
      [false, EXITING],
    ]);
  });

  it("follows its source and reads the exit time when it closes", () => {
    const [open, setOpen] = createSignal(false);
    const [exitMs, setExitMs] = createSignal(PRESENCE_EXIT_MS);
    const presence = mount(() => createPresence(open, exitMs));
    flush();
    setOpen(true);
    flush();
    expect(read(presence)).toEqual(OPEN);
    expect(presence.animated()).toBe(true);
    setExitMs(320);
    setOpen(false);
    flush();
    vi.advanceTimersByTime(319);
    flush();
    expect(read(presence)).toEqual(EXITING);
    vi.advanceTimersByTime(1);
    flush();
    expect(read(presence)).toEqual(CLOSED);

    setOpen(true);
    flush();
    setExitMs(0);
    setOpen(false);
    flush();
    expect(read(presence)).toEqual(CLOSED);
  });

  it("keeps the original deadline through a delay change and cancels it on reopen", () => {
    const [open, setOpen] = createSignal(true);
    const [delay, setDelay] = createSignal(160);
    const presence = mount(() => createPresence(open, delay));
    flush();
    setOpen(false);
    flush();
    vi.advanceTimersByTime(80);
    setDelay(320);
    flush();
    vi.advanceTimersByTime(80);
    flush();
    expect(read(presence)).toEqual(CLOSED);
    setOpen(true);
    flush();
    setOpen(false);
    flush();
    expect(read(presence)).toEqual(EXITING);
    setOpen(true);
    flush();
    vi.advanceTimersByTime(320);
    flush();
    expect(read(presence)).toEqual(OPEN);
  });

  it("holds a caught exit until rest, and ignores rest after reopening", () => {
    const [open, setOpen] = createSignal(true);
    const presence = mount(() => createPresence(open));
    flush();
    setOpen(false);
    flush();
    presence.pauseExit();
    flush();
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    flush();
    expect(read(presence)).toEqual(EXITING);
    presence.finishExit();
    flush();
    expect(read(presence)).toEqual(CLOSED);
    setOpen(true);
    flush();
    presence.finishExit();
    flush();
    expect(read(presence)).toEqual(OPEN);
  });

  it("leaves no exit timer behind once disposed", () => {
    const [open, setOpen] = createSignal(true);
    mount(() => createPresence(open));
    flush();
    setOpen(false);
    flush();
    expect(vi.getTimerCount()).toBe(1);
    dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("createPresenceValue", () => {
  const setup = (initial: string | null, resettable = false) => {
    const [value, setValue] = createSignal<string | null | undefined>(initial);
    const [key, setKey] = createSignal("thread-a");
    const presence = mount(() =>
      createPresenceValue(value, PRESENCE_EXIT_MS, resettable ? key : undefined),
    );
    flush();
    return { presence, setValue, setKey };
  };

  it("resets the exiting value together with the thread", () => {
    const [thread, setThread] = createSignal("a");
    const [open, setOpen] = createSignal(true);
    const frames: unknown[] = [];
    mount(() => {
      const value = createPresenceValue(() => (open() ? thread() : null), PRESENCE_EXIT_MS, thread);
      createRenderEffect(
        () => [thread(), open(), value.value(), value.exiting()],
        (frame) => {
          frames.push(frame);
        },
      );
    });
    flush();
    setOpen(false);
    flush();
    setThread("b");
    flush();
    setOpen(true);
    flush();
    expect(frames).toEqual([
      ["a", true, "a", false],
      ["a", false, "a", true],
      ["b", false, null, false],
      ["b", true, "b", false],
    ]);
  });

  it("keeps the last value through the exit and drops it afterwards", () => {
    const { presence, setValue } = setup(null);
    expect(presence.value()).toBeNull();
    setValue("first");
    flush();
    expect([presence.value(), presence.visible()]).toEqual(["first", true]);
    setValue("second");
    flush();
    expect(presence.value()).toBe("second");
    setValue(undefined);
    flush();
    expect([presence.value(), presence.exiting()]).toEqual(["second", true]);
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    flush();
    expect([presence.value(), presence.exiting()]).toEqual([null, false]);
  });

  it("shows the new value when it reopens during the exit", () => {
    const { presence, setValue } = setup("first");
    setValue(null);
    flush();
    vi.advanceTimersByTime(80);
    setValue("second");
    flush();
    expect([presence.value(), presence.visible(), presence.exiting()]).toEqual([
      "second",
      true,
      false,
    ]);
    vi.advanceTimersByTime(1000);
    flush();
    expect(presence.value()).toBe("second");
  });

  it("swaps or drops the value without motion when the reset key changes", () => {
    const { presence, setValue, setKey } = setup(null, true);
    setValue("first");
    flush();
    expect(presence.animated()).toBe(true);
    setKey("thread-b");
    flush();
    expect([presence.value(), presence.visible(), presence.animated()]).toEqual([
      "first",
      true,
      false,
    ]);
    setValue(null);
    flush();
    expect([presence.value(), presence.exiting()]).toEqual(["first", true]);
    setKey("thread-c");
    flush();
    expect([presence.value(), presence.exiting()]).toEqual([null, false]);
    setValue("next");
    flush();
    expect(presence.animated()).toBe(true);
  });
});
