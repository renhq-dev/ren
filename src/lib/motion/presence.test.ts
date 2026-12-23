import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPresence,
  createPresenceController,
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

describe("createPresenceController", () => {
  it("is open as soon as it opens and unmounts once the exit time is up", () => {
    const presence = createPresenceController(false);
    expect(read(presence)).toEqual(CLOSED);
    presence.setOpen(true, 160);
    expect(read(presence)).toEqual(OPEN);
    presence.setOpen(false, 160);
    expect(read(presence)).toEqual(EXITING);
    vi.advanceTimersByTime(159);
    expect(read(presence)).toEqual(EXITING);
    vi.advanceTimersByTime(1);
    expect(read(presence)).toEqual(CLOSED);
  });

  it("stays open when it reopens during the exit", () => {
    const presence = createPresenceController(false);
    presence.setOpen(true, 160);
    presence.setOpen(false, 160);
    vi.advanceTimersByTime(80);
    presence.setOpen(true, 160);
    expect(read(presence)).toEqual(OPEN);
    vi.advanceTimersByTime(1000);
    expect(read(presence)).toEqual(OPEN);
  });

  it("unmounts at once without an exit time, even when already exiting", () => {
    const presence = createPresenceController(true);
    presence.setOpen(false, 0);
    expect(read(presence)).toEqual(CLOSED);
    presence.setOpen(true, 160);
    presence.setOpen(false, 160);
    presence.setOpen(false, 0);
    expect(read(presence)).toEqual(CLOSED);
  });

  it("keeps the first exit deadline when it is closed again while exiting", () => {
    const presence = createPresenceController(true);
    presence.setOpen(false, 160);
    vi.advanceTimersByTime(80);
    presence.setOpen(false, 160);
    vi.advanceTimersByTime(79);
    expect(read(presence)).toEqual(EXITING);
    vi.advanceTimersByTime(1);
    expect(read(presence)).toEqual(CLOSED);
  });

  it("stays closed when it is closed again", () => {
    const presence = createPresenceController(false);
    presence.setOpen(false, 160);
    expect(read(presence)).toEqual(CLOSED);
  });

  it("drops a pending exit on reset", () => {
    const presence = createPresenceController(true);
    presence.setOpen(false, 160);
    presence.reset(false);
    expect(read(presence)).toEqual(CLOSED);
    presence.setOpen(true, 160);
    presence.setOpen(false, 160);
    presence.reset(true);
    vi.advanceTimersByTime(1000);
    expect(read(presence)).toEqual(OPEN);
  });

  it("animates only an opening, never an initial or reset open", () => {
    const presence = createPresenceController(true);
    expect(presence.animated()).toBe(false);
    presence.setOpen(true, 160);
    expect(presence.animated()).toBe(false);
    presence.setOpen(false, 0);
    presence.setOpen(true, 160);
    expect(presence.animated()).toBe(true);
    presence.reset(true);
    expect(presence.animated()).toBe(false);
  });
});

describe("createPresence", () => {
  it("follows its source and reads the exit time when it closes", () => {
    const [open, setOpen] = createSignal(false);
    const [exitMs, setExitMs] = createSignal(PRESENCE_EXIT_MS);
    const presence = mount(() => createPresence(open, exitMs));
    setOpen(true);
    expect(read(presence)).toEqual(OPEN);
    expect(presence.animated()).toBe(true);
    setExitMs(320);
    setOpen(false);
    vi.advanceTimersByTime(319);
    expect(read(presence)).toEqual(EXITING);
    vi.advanceTimersByTime(1);
    expect(read(presence)).toEqual(CLOSED);

    setOpen(true);
    setExitMs(0);
    setOpen(false);
    expect(read(presence)).toEqual(CLOSED);
  });

  it("leaves no exit timer behind once disposed", () => {
    const [open, setOpen] = createSignal(true);
    mount(() => createPresence(open));
    setOpen(false);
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
    return { presence, setValue, setKey };
  };

  it("keeps the last value through the exit and drops it afterwards", () => {
    const { presence, setValue } = setup(null);
    expect(presence.value()).toBeNull();
    setValue("first");
    expect([presence.value(), presence.visible()]).toEqual(["first", true]);
    setValue("second");
    expect(presence.value()).toBe("second");
    setValue(undefined);
    expect([presence.value(), presence.exiting()]).toEqual(["second", true]);
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    expect([presence.value(), presence.exiting()]).toEqual([null, false]);
  });

  it("shows the new value when it reopens during the exit", () => {
    const { presence, setValue } = setup("first");
    setValue(null);
    vi.advanceTimersByTime(80);
    setValue("second");
    expect([presence.value(), presence.visible(), presence.exiting()]).toEqual([
      "second",
      true,
      false,
    ]);
    vi.advanceTimersByTime(1000);
    expect(presence.value()).toBe("second");
  });

  it("swaps or drops the value without motion when the reset key changes", () => {
    const { presence, setValue, setKey } = setup(null, true);
    setValue("first");
    expect(presence.animated()).toBe(true);
    setKey("thread-b");
    expect([presence.value(), presence.visible(), presence.animated()]).toEqual([
      "first",
      true,
      false,
    ]);
    setValue(null);
    expect([presence.value(), presence.exiting()]).toEqual(["first", true]);
    setKey("thread-c");
    expect([presence.value(), presence.exiting()]).toEqual([null, false]);
    setValue("next");
    expect(presence.animated()).toBe(true);
  });
});
