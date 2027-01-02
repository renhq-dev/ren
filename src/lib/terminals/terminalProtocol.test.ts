import { flush as flushSync, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenDaemonClient } from "../daemon/daemon";
import {
  activeTerminalColors,
  BLACK_TERMINAL_COLORS,
  ARCTIC_INK_TERMINAL_COLORS,
  attachTerminal,
  createTerminalOwnership,
  createTerminalStream,
  encodeTerminalKey,
  toControlInput,
  type TerminalStatus,
} from "./terminalProtocol";
import { must } from "../../test/assert";

const bytes = (text: string) => new TextEncoder().encode(text);
const queuedScreen = () => {
  const queue: Array<{ data: string | Uint8Array; done?: () => void }> = [];
  let contents = "";
  return {
    write: (data: string | Uint8Array, done?: () => void) =>
      void queue.push({ data, ...(done ? { done } : {}) }),
    reset: () => {
      contents = "";
    },
    drain: () => {
      for (const { data, done } of queue.splice(0)) {
        contents += typeof data === "string" ? data : new TextDecoder().decode(data);
        done?.();
      }
      return contents;
    },
  };
};

describe("terminalProtocol", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("replays snapshot then live bytes, drops stale pre-replay output, distinguishes exit/error, and ignores post-detach events", () => {
    type Observe = RenDaemonClient["observeTerminal"];
    type Observer = Parameters<ReturnType<Observe>["subscribe"]>[0];
    let receive!: Parameters<Observe>[1];
    let observer!: Observer;
    const release = vi.fn(async () => {});
    const observeTerminal = vi.fn(
      (_id, onEvent, _opts) => (
        (receive = onEvent),
        {
          subscriptionId: "sub",
          ready: Promise.resolve(),
          subscribe: (next: Observer) => ((observer = next), () => {}),
          release,
        }
      ),
    );
    const screen = queuedScreen();
    const statuses: TerminalStatus[] = [];
    const detach = attachTerminal({
      client: { observeTerminal: observeTerminal as unknown as Observe },
      terminalId: "a",
      screen,
      onStatus: (s) => statuses.push(s),
    });

    expect(must(observeTerminal.mock.calls[0])[2]).toEqual({
      restore: { mode: "full-snapshot" },
      answersQueries: true,
    });
    observer.snapshot({} as Parameters<Observer["snapshot"]>[0]);
    flushSync();
    receive({ terminalId: "a", subscriptionId: "sub", type: "output", data: bytes("stale") });
    receive({ terminalId: "a", subscriptionId: "sub", type: "replay", replay: { type: "begin" } });
    receive({
      terminalId: "a",
      subscriptionId: "sub",
      type: "replay",
      replay: { type: "data", data: bytes("hi ") },
    });
    receive({ terminalId: "a", subscriptionId: "sub", type: "output", data: bytes("live") });
    expect([screen.drain(), statuses]).toEqual([
      "hi live",
      [{ kind: "attaching" }, { kind: "live" }],
    ]);

    observer.update({ type: "terminal_stream_exit", payload: { terminalId: "a" } });
    expect(statuses.at(-1)).toEqual({ kind: "exited" });
    detach();
    expect(release).toHaveBeenCalledTimes(1);
    receive({ terminalId: "a", subscriptionId: "sub", type: "output", data: bytes("late") });
    expect(screen.drain()).toBe("hi live");
  });

  it("manages stream lifecycle across open/close/reconnect and enforces terminal ownership claims", () => {
    const [open, setOpen] = createSignal(true);
    const [client, setClient] = createSignal<string | null>("host-a");
    const [screen, setScreen] = createSignal<string>();
    const [attempt, setAttempt] = createSignal(0);
    const log: string[] = [];
    let report: (s: TerminalStatus) => void = () => {};
    const stream = createRoot((dispose) => ({
      dispose,
      ...createTerminalStream({
        open,
        client,
        screen,
        attempt,
        attach: (h, t, onStatus) => (
          (log.push(`attach ${h} ${t}`), (report = onStatus)),
          () => log.push(`detach ${h}`)
        ),
      }),
    }));
    setScreen("xterm");
    flushSync();
    report({ kind: "live" });
    flushSync();
    expect(stream.live()).toBe(true);
    setAttempt(1);
    flushSync();
    setClient("host-b");
    flushSync();
    setOpen(false);
    flushSync();
    expect(stream.live()).toBe(false);
    expect(log.at(-1)).toBe("detach host-b");
    setClient(null);
    flushSync();
    setClient("host-c");
    flushSync();
    expect(log.at(-1)).toBe("detach host-b");
    setOpen(true);
    flushSync();
    expect(log).toEqual([
      "attach host-a xterm",
      "detach host-a",
      "attach host-a xterm",
      "detach host-a",
      "attach host-b xterm",
      "detach host-b",
      "attach host-c xterm",
    ]);
    stream.dispose();
    expect(log.at(-1)).toBe("detach host-c");

    let time = 0;
    const sent: unknown[] = [];
    const own = createTerminalOwnership(
      (m) => sent.push(m),
      () => time,
    );
    own.attach({ rows: 30, cols: 100 }, { foreground: true });
    expect(sent.splice(0)).toEqual([
      { type: "resize", rows: 30, cols: 100, intent: "claim" },
      { type: "palette", defaultColors: ARCTIC_INK_TERMINAL_COLORS, intent: "update" },
    ]);
    own.layout({ rows: 30, cols: 100 });
    expect(sent).toEqual([]);
    own.input();
    own.input();
    time += 5000;
    own.input();
    expect(sent.filter((m) => (m as { type: string }).type === "resize")).toHaveLength(2);
    sent.length = 0;
    own.attach({ rows: 31, cols: 101 }, { foreground: true });
    expect(sent.splice(0)).toEqual([
      { type: "resize", rows: 31, cols: 101, intent: "update" },
      { type: "palette", defaultColors: ARCTIC_INK_TERMINAL_COLORS, intent: "update" },
    ]);

    createTerminalOwnership(
      (m) => sent.push(m),
      () => time,
    ).attach({ rows: 30, cols: 100 }, { foreground: false });
    expect(sent).toEqual([]);
  });

  it("encodes control inputs and cursor-mode arrow keys", () => {
    expect(Array.from("aczACZ").map(toControlInput)).toEqual([
      "\x01",
      "\x03",
      "\x1a",
      "\x01",
      "\x03",
      "\x1a",
    ]);
    expect(["1", "ñ", "pasted", ""].map(toControlInput)).toEqual(["1", "ñ", "pasted", ""]);
    expect(encodeTerminalKey("up", { ctrl: false, applicationCursor: false })).toBe("\x1b[A");
    expect(encodeTerminalKey("up", { ctrl: false, applicationCursor: true })).toBe("\x1bOA");
    expect(encodeTerminalKey("left", { ctrl: true, applicationCursor: true })).toBe("\x1b[1;5D");
    expect(encodeTerminalKey("interrupt", { ctrl: false, applicationCursor: false })).toBe("\x03");
  });

  it("resolves activeTerminalColors for Slate and AMOLED and sends ownership-preserving palette updates", () => {
    expect(activeTerminalColors()).toEqual(ARCTIC_INK_TERMINAL_COLORS);

    const dataset: Record<string, string | undefined> = { surface: "amoled" };
    vi.stubGlobal("document", { documentElement: { dataset } });
    expect(activeTerminalColors()).toEqual(BLACK_TERMINAL_COLORS);

    const sent: unknown[] = [];
    const own = createTerminalOwnership((m) => sent.push(m));
    own.palette();
    expect(sent).toEqual([]);

    own.attach({ rows: 24, cols: 80 }, { foreground: true });
    expect(sent.splice(0)).toEqual([
      { type: "resize", rows: 24, cols: 80, intent: "claim" },
      { type: "palette", defaultColors: BLACK_TERMINAL_COLORS, intent: "update" },
    ]);

    delete dataset.surface;
    expect(activeTerminalColors()).toEqual(ARCTIC_INK_TERMINAL_COLORS);
    own.palette();
    expect(sent.splice(0)).toEqual([
      { type: "palette", defaultColors: ARCTIC_INK_TERMINAL_COLORS, intent: "update" },
    ]);

    dataset.surface = "amoled";
    own.attach({ rows: 24, cols: 80 }, { foreground: true });
    expect(sent.splice(0)).toEqual([
      { type: "resize", rows: 24, cols: 80, intent: "update" },
      { type: "palette", defaultColors: BLACK_TERMINAL_COLORS, intent: "update" },
    ]);

    own.focus();
    expect(sent.splice(0)).toEqual([
      { type: "resize", rows: 24, cols: 80, intent: "claim" },
      { type: "palette", defaultColors: BLACK_TERMINAL_COLORS, intent: "claim" },
    ]);
  });

  it("reclaims immediately on viewer focus even within the input throttle window and folds post-fit claims into one resize", () => {
    let time = 1000;
    const sentA: unknown[] = [];
    const sentB: unknown[] = [];
    const viewerA = createTerminalOwnership(
      (m) => sentA.push(m),
      () => time,
    );
    const viewerB = createTerminalOwnership(
      (m) => sentB.push(m),
      () => time,
    );

    viewerA.attach({ rows: 24, cols: 95 }, { foreground: true });
    viewerA.focus();
    sentA.length = 0;

    time += 400;
    viewerB.attach({ rows: 40, cols: 150 }, { foreground: true });
    viewerB.focus();
    expect(sentB.some((m) => (m as { cols?: number }).cols === 150)).toBe(true);

    time += 300;
    viewerA.focus();
    expect(sentA.splice(0)).toEqual([
      { type: "resize", rows: 24, cols: 95, intent: "claim" },
      { type: "palette", defaultColors: ARCTIC_INK_TERMINAL_COLORS, intent: "claim" },
    ]);

    viewerA.layout({ rows: 30, cols: 62 }, { claim: true });
    expect(sentA.splice(0)).toEqual([
      { type: "resize", rows: 30, cols: 62, intent: "claim" },
      { type: "palette", defaultColors: ARCTIC_INK_TERMINAL_COLORS, intent: "claim" },
    ]);

    viewerA.layout({ rows: 30, cols: 62 });
    expect(sentA).toEqual([]);
  });
});
