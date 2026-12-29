import type { SubscribeTerminalRequest } from "@ren/protocol/messages";
import type { Own } from "../connection/index.js";
import type { DaemonClientCore } from "../daemon-client-core.js";
import { followSubscription, type FollowedSubscription } from "../followed-subscription/index.js";
import { requireHostFeature } from "../host-features/index.js";
import { toRequestOptions, type RenRequestOptions } from "../request-options/index.js";
import type { TerminalReplayEvent } from "../terminal-stream-router.js";

export interface RenTerminal {
  id: string;
  /** Null for a terminal that belongs to no workspace. */
  workspaceId: string | null;
  cwd: string;
  name: string;
  /** Manual or shell-reported terminal title, when set. */
  title?: string;
}

export type RenTerminalStreamEvent =
  | { readonly type: "output"; readonly data: Uint8Array }
  | { readonly type: "replay"; readonly replay: TerminalReplayEvent }
  | {
      /** Stream ended; `error` indicates observation failure rather than PTY exit. */
      readonly type: "exit";
      readonly error?: string;
    }
  | { readonly type: "error"; readonly error: string };

export interface RenTerminalSubscribeOptions {
  /** Defaults to `{ mode: "full-snapshot" }`. */
  restore?: SubscribeTerminalRequest["restore"];
  signal?: AbortSignal;
  requestId?: string;
}

export type RenTerminalSubscription = FollowedSubscription;

function parseTerminal(value: unknown): RenTerminal {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid terminal payload");
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    (record.workspaceId !== undefined && typeof record.workspaceId !== "string") ||
    typeof record.cwd !== "string" ||
    typeof record.name !== "string"
  ) {
    throw new Error("Invalid terminal payload");
  }
  return {
    id: record.id,
    workspaceId: record.workspaceId ?? null,
    cwd: record.cwd,
    name: record.name,
    ...(typeof record.title === "string" ? { title: record.title } : {}),
  };
}

export interface RenTerminalCreateOptions {
  workspaceId: string;
  /** Process working directory; defaults to the workspace directory. */
  cwd?: string;
  name?: string;
  command?: string;
  args?: string[];
  size?: { rows: number; cols: number };
  requestId?: string;
}

export interface RenTerminalListOptions {
  /** Ownership filter. When supplied, cwd does not restrict the results. */
  workspaceId?: string;
  /** Workspace root directory filter for unscoped listings. */
  cwd?: string;
  requestId?: string;
}

export interface RenTerminalListResult {
  entries: RenTerminal[];
  requestId: string;
}

export interface RenTerminalCaptureOptions {
  start?: number;
  end?: number;
  stripAnsi?: boolean;
  requestId?: string;
}

export type RenTerminalCaptureResult = Awaited<ReturnType<DaemonClientCore["captureTerminal"]>>;

export interface RenTerminalHandle {
  readonly id: string;
  current(): RenTerminal | null;
  refresh(options?: { requestId?: string }): Promise<RenTerminal | null>;
  /** Sends literal input and returns its UTF-16 length. Does not await command execution. */
  write(data: string): number;
  /** Expands CLI key tokens; other strings are literal. Returns the input's UTF-16 length. */
  sendKeys(keys: readonly string[]): number;
  capture(options?: RenTerminalCaptureOptions): Promise<RenTerminalCaptureResult>;
  kill(requestId?: string): Promise<void>;
  rename(title: string, options?: RenRequestOptions): Promise<void>;
  /**
   * Streams the replay and then live PTY bytes until released, aborted, exited, or the owning API
   * is disposed. Await `ready` before writing input whose output must be observed. After a
   * reconnect a new replay starts.
   */
  subscribe(
    listener: (event: RenTerminalStreamEvent) => void,
    options?: RenTerminalSubscribeOptions,
  ): RenTerminalSubscription;
}

export interface RenTerminalActions {
  create(options: RenTerminalCreateOptions): Promise<RenTerminalHandle>;
  list(options?: RenTerminalListOptions): Promise<RenTerminalListResult>;
  ref(terminal: string | RenTerminal): RenTerminalHandle;
}

export interface RenWorkspaceTerminalActions {
  create(options?: Omit<RenTerminalCreateOptions, "workspaceId">): Promise<RenTerminalHandle>;
  list(options?: { requestId?: string }): Promise<RenTerminalListResult>;
}

type TerminalClient = Pick<
  DaemonClientCore,
  | "ensureConnected"
  | "hostFeatures"
  | "createTerminal"
  | "listTerminals"
  | "sendTerminalInput"
  | "captureTerminal"
  | "killTerminal"
  | "renameTerminal"
  | "observeTerminal"
>;

/** A caller with no API to dispose releases its subscriptions itself. */
const unowned: Own = (create) => create().handle;

/** @package */
export function createTerminalActions(
  daemonClient: TerminalClient,
  resolveWorkspaceDirectory: (workspaceId: string) => Promise<string>,
  own: Own = unowned,
): RenTerminalActions {
  /** For calls that fail at once without a connection. */
  function connectedClient(): TerminalClient {
    // COMPAT(workspaceTerminals): added in v0.7.3, remove gate after 2027-09-05.
    requireHostFeature(
      daemonClient,
      "workspaceTerminals",
      "Update the host to use workspace terminals through the SDK.",
    );
    return daemonClient;
  }

  function client(): TerminalClient {
    daemonClient.ensureConnected();
    return connectedClient();
  }

  const list = async (options: RenTerminalListOptions = {}): Promise<RenTerminalListResult> => {
    const result = await client().listTerminals(options.cwd, options.requestId, {
      workspaceId: options.workspaceId,
    });
    return {
      entries: result.terminals.map((terminal) => parseTerminal(terminal)),
      requestId: result.requestId,
    };
  };

  const ref = (terminal: string | RenTerminal): RenTerminalHandle => {
    const id = typeof terminal === "string" ? terminal : terminal.id;
    let current = typeof terminal === "string" ? null : terminal;
    const write = (data: string): number => {
      client().sendTerminalInput(id, { type: "input", data });
      return data.length;
    };
    return {
      id,
      current: () => current,
      refresh: async (options) => {
        const result = await list(options);
        current = result.entries.find((entry) => entry.id === id) ?? null;
        return current;
      },
      write,
      sendKeys: (keys) => write(keys.map(resolveKeyToken).join("")),
      capture: (options = {}) => {
        const { requestId, ...captureOptions } = options;
        return client().captureTerminal(id, captureOptions, requestId);
      },
      kill: async (requestId) => {
        const result = await client().killTerminal(id, requestId);
        if (!result.success) throw new Error(`Failed to kill terminal ${id}`);
        current = null;
      },
      rename: async (title, options) => {
        const result = await connectedClient().renameTerminal({
          terminalId: id,
          title,
          ...toRequestOptions(options),
        });
        if (!result.success) throw new Error(result.error ?? `Failed to rename terminal ${id}`);
        // The host stores the trimmed title.
        if (current) current = { ...current, title: title.trim() };
      },
      subscribe: (listener, options = {}) =>
        own(() => followTerminal(connectedClient(), id, listener, options)),
    };
  };

  return {
    create: async ({ workspaceId, cwd, name, requestId, ...options }) => {
      const driver = client();
      if (!workspaceId) throw new Error("workspaceId is required");
      const directory = cwd ?? (await resolveWorkspaceDirectory(workspaceId));
      const result = await driver.createTerminal(directory, name, requestId, {
        ...options,
        workspaceId,
      });
      if (result.error || !result.terminal) {
        throw new Error(result.error ?? "The daemon did not create a terminal");
      }
      return ref(parseTerminal(result.terminal));
    },
    list,
    ref,
  };
}

/** Rebuilds each event so no wire field, such as the stream slot, reaches the listener. */
function followTerminal(
  client: TerminalClient,
  terminalId: string,
  listener: (event: RenTerminalStreamEvent) => void,
  { restore, signal, requestId }: RenTerminalSubscribeOptions,
) {
  signal?.throwIfAborted();
  const observation = client.observeTerminal(
    terminalId,
    (event) =>
      listener(
        event.type === "output"
          ? { type: "output", data: event.data }
          : { type: "replay", replay: event.replay },
      ),
    { restore, requestId },
  );
  return followSubscription<unknown, RenTerminalStreamEvent>({
    observation,
    events: {
      // The host replays the screen again, which the replay events already announce.
      restored: () => null,
      update: (message) => {
        if (message.type !== "terminal_stream_exit") return null;
        const { error } = message.payload;
        return error === undefined ? { type: "exit" } : { type: "exit", error };
      },
      failed: (error) => ({ type: "error", error }),
      ends: (event) => event.type === "exit",
    },
    handler: listener,
    reportError: (error) => console.error("Terminal subscription failed", error),
    signal,
  });
}

function resolveKeyToken(key: string): string {
  switch (key) {
    case "Enter":
      return "\r";
    case "Tab":
      return "\t";
    case "Escape":
      return "\u001b";
    case "Space":
      return " ";
    case "BSpace":
      return "\u007f";
    case "C-c":
      return "\u0003";
    case "C-d":
      return "\u0004";
    case "C-z":
      return "\u001a";
    case "C-l":
      return "\u000c";
    case "C-a":
      return "\u0001";
    case "C-e":
      return "\u0005";
    default:
      return key;
  }
}
