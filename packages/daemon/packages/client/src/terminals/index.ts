import type { DaemonClientCore } from "../daemon-client-core.js";

export interface RenTerminal {
  id: string;
  /** Null for a terminal that belongs to no workspace. */
  workspaceId: string | null;
  cwd: string;
  name: string;
}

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
  | "getLastServerInfoMessage"
  | "createTerminal"
  | "listTerminals"
  | "sendTerminalInput"
  | "captureTerminal"
  | "killTerminal"
>;

/** @package */
export function createTerminalActions(
  daemonClient: TerminalClient,
  resolveWorkspaceDirectory: (workspaceId: string) => Promise<string>,
): RenTerminalActions {
  function client(): TerminalClient {
    daemonClient.ensureConnected();
    // COMPAT(workspaceTerminals): added in v0.7.3, remove gate after 2027-09-05.
    if (daemonClient.getLastServerInfoMessage()?.features?.workspaceTerminals !== true) {
      throw new Error("Update the host to use workspace terminals through the SDK.");
    }
    return daemonClient;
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
