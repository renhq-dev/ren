import type { RawIdInput } from "../daemon/hostRef";
import { createEffect, createSignal, onSettled, untrack, type Accessor } from "solid-js";
import type { RenDaemonClient, TerminalStreamEvent } from "../daemon/client";
import { errorText } from "../errorText";

type TerminalMessage = Parameters<RenDaemonClient["sendTerminalInput"]>[1];
export type TerminalList = Pick<
  Awaited<ReturnType<RenDaemonClient["observeTerminals"]>["ready"]>,
  "terminals"
>;

export function createTerminalInputQueue() {
  const entries: string[] = [];
  const [count, setCount] = createSignal(0);
  return {
    count,
    push(data: string) {
      if (entries.length < 512) setCount(entries.push(data));
    },
    drain() {
      setCount(0);
      return entries.splice(0);
    },
  };
}

export type TerminalStartup =
  | { kind: "creating" | "attaching"; input: ReturnType<typeof createTerminalInputQueue> | null }
  | { kind: "failed"; message: string };

export type TerminalInfo = TerminalList["terminals"][number] & { startup?: TerminalStartup };

export interface TerminalSignInSession {
  parentHarnessId: string;
  accountId: string;
  label: string;
}

type TerminalSize = Pick<Extract<TerminalMessage, { type: "resize" }>, "rows" | "cols">;

interface TerminalScreen {
  reset: () => void;
  write: (data: string | Uint8Array, onParsed?: () => void) => void;
}

export type TerminalStatus =
  | { kind: "attaching" }
  | { kind: "live" }
  | { kind: "exited" }
  | { kind: "error"; message: string };

export interface TerminalPaneNotice {
  kind: "error" | "exited";
  message: string;
  retry?: () => void;
  dismiss?: () => void;
}

export function createTerminalPaneNoticeSync<T>(
  notice: Accessor<T | null>,
  report: Accessor<((next: T | null) => void) | undefined>,
): void {
  createEffect(
    () => ({ publish: report(), value: notice() }),
    ({ publish, value }) => {
      publish?.(value);
    },
  );
  onSettled(() => () => untrack(report)?.(null));
}

export type TerminalKey = "escape" | "tab" | "up" | "down" | "left" | "right" | "interrupt";

export const ARCTIC_INK_TERMINAL_COLORS = {
  background: "#11151b",
  foreground: "#eef0f5",
  cursor: "#7db1f2",
};

export const BLACK_TERMINAL_COLORS = {
  background: "#090b0e",
  foreground: "#e6eaf2",
  cursor: "#7db1f2",
};

export function activeTerminalColors() {
  return typeof document !== "undefined" && document.documentElement.dataset.surface === "amoled"
    ? BLACK_TERMINAL_COLORS
    : ARCTIC_INK_TERMINAL_COLORS;
}

const RECLAIM_INTERVAL_MS = 5000;

const ARROW_FINALS: Partial<Record<TerminalKey, string>> = {
  up: "A",
  down: "B",
  right: "C",
  left: "D",
};

function applyTerminalEvent(screen: TerminalScreen, event: TerminalStreamEvent): void {
  if (event.type === "output") {
    screen.write(event.data);
  } else if (event.replay.type === "begin") {
    screen.write("", () => screen.reset());
  } else if (event.replay.type === "data") {
    screen.write(event.replay.data);
  }
}

export function attachTerminal(options: {
  client: Pick<RenDaemonClient, "observeTerminal">;
  terminalId: RawIdInput;
  screen: TerminalScreen;
  onStatus: (status: TerminalStatus) => void;
}): () => void {
  const { client, terminalId, screen, onStatus } = options;
  let active = true;

  const end = (status: TerminalStatus) => {
    if (!active) return;
    active = false;
    onStatus(status);
  };
  const fail = (err: unknown) => end({ kind: "error", message: errorText(err) });

  onStatus({ kind: "attaching" });
  try {
    const handle = client.observeTerminal(
      terminalId,
      (event) => {
        if (active) applyTerminalEvent(screen, event);
      },
      { restore: { mode: "full-snapshot" }, answersQueries: true },
    );
    handle.subscribe({
      snapshot: () => {
        if (active) onStatus({ kind: "live" });
      },
      update: (message) => {
        if (message.type !== "terminal_stream_exit") return;
        if (message.payload.error) fail(message.payload.error);
        else end({ kind: "exited" });
      },
      error: fail,
    });
    return () => {
      active = false;
      void handle.release().catch(() => {});
    };
  } catch (err) {
    fail(err);
    return () => {};
  }
}

export function createTerminalStream<C, S>(options: {
  open: Accessor<boolean>;
  client: Accessor<C | null>;
  screen: Accessor<S | undefined>;
  attempt: Accessor<number>;
  attach: (client: C, screen: S, onStatus: (status: TerminalStatus) => void) => () => void;
}) {
  const [status, setStatus] = createSignal<TerminalStatus>({ kind: "attaching" });
  createEffect(
    () => {
      void options.attempt();
      const client = options.client();
      const screen = options.screen();
      return { client, screen, open: untrack(options.open) };
    },
    ({ client, screen, open }) => {
      if (!client || !screen || !open) return undefined;
      return options.attach(client, screen, setStatus);
    },
  );
  return {
    status,
    live: () => options.open() && options.client() !== null && status().kind === "live",
  };
}

export function createTerminalOwnership(
  send: (message: TerminalMessage) => void,
  now: () => number = Date.now,
) {
  let size: TerminalSize | null = null;
  let sent: TerminalSize | null = null;
  let claimedAt: number | null = null;
  let attached = false;

  const sendSize = (intent: "claim" | "update") => {
    if (!size) return;
    sent = size;
    send({ type: "resize", rows: size.rows, cols: size.cols, intent });
  };
  const sendPalette = (intent: "claim" | "update") =>
    send({ type: "palette", defaultColors: activeTerminalColors(), intent });
  const claim = () => {
    claimedAt = now();
    sendSize("claim");
    sendPalette("claim");
  };

  return {
    attach(next: TerminalSize, { foreground }: { foreground: boolean }) {
      size = next;
      claimedAt = null;
      if (attached) {
        sendSize("update");
        sendPalette("update");
        return;
      }
      attached = true;
      if (!foreground) return;
      sendSize("claim");
      sendPalette("update");
    },
    layout(next: TerminalSize, options?: { claim?: boolean }) {
      size = next;
      if (options?.claim) {
        claim();
        return;
      }
      if (sent?.rows !== next.rows || sent.cols !== next.cols) sendSize("update");
    },
    palette() {
      if (attached) sendPalette("update");
    },
    focus: claim,
    input() {
      if (claimedAt === null || now() - claimedAt >= RECLAIM_INTERVAL_MS) claim();
    },
  };
}

export function toControlInput(data: string): string {
  if (data.length !== 1) return data;
  if (data === " ") return "\x00";
  if (data === "?") return "\x7f";
  if (data === "/") return "\x1f";
  const code = data.toUpperCase().charCodeAt(0);
  return code >= 0x40 && code <= 0x5f ? String.fromCharCode(code & 0x1f) : data;
}

export function encodeTerminalKey(
  key: TerminalKey,
  { ctrl, applicationCursor }: { ctrl: boolean; applicationCursor: boolean },
): string {
  if (key === "escape") return "\x1b";
  if (key === "tab") return "\t";
  if (key === "interrupt") return "\x03";
  const final = ARROW_FINALS[key];
  if (ctrl) return `\x1b[1;5${final}`;
  return `${applicationCursor ? "\x1bO" : "\x1b["}${final}`;
}
