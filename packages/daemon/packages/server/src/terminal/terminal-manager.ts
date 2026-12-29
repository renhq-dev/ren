import {
  replayTerminal,
  type TerminalReplaySink,
  type TerminalReplayMetadata,
  type TerminalReplayOptions,
} from "./terminal-replay.js";
import {
  createTerminal,
  type LocalTerminalSession,
  type TerminalSession,
} from "./terminal.js";
import { createTerminalId } from "@ren/protocol/terminal-id";
import { TerminalIdInUseError } from "./terminal-id-in-use-error.js";
import { type CaptureTerminalLinesResult } from "./terminal-capture.js";
import { resolve, sep } from "node:path";
import { assertAbsolutePath, isSameOrDescendantPath } from "../server/path-utils.js";
import type { TerminalDefaultColors } from "@ren/protocol/messages";
import type { DaemonCaller } from "../server/authorization/index.js";

export interface TerminalListItem {
  id: string;
  name: string;
  cwd: string;
  workspaceId?: string;
  title?: string;
}

export interface TerminalsChangedEvent {
  cwd: string;
  terminals: TerminalListItem[];
}

export type TerminalsChangedListener = (input: TerminalsChangedEvent) => void;

/**
 * Who asked for a terminal: an agent's ren tool or a `ren.json` worktree terminal; anything else is a client. `input` is the command ren types
 * into the shell once it starts.
 */
export interface TerminalOrigin {
  source: "client" | "agent" | "worktree";
  input?: string;
  caller?: DaemonCaller;
}

export interface TerminalManager {
  /**
   * Set when this host's terminals cannot be served at all (a worker from a newer ren holds
   * them). Callers that answer terminal requests report it instead of an empty list.
   */
  getUnavailableError?(): Error | null;
  getTerminals(cwd: string, options?: { workspaceId?: string }): Promise<TerminalSession[]>;
  createTerminal(options: {
    /** Where the terminal comes from, for plugins' `terminal.create.before` hooks. */
    origin?: TerminalOrigin;
    id?: string;
    cwd: string;
    workspaceId?: string;
    name?: string;
    title?: string;
    env?: Record<string, string>;
    defaultColors?: TerminalDefaultColors;
    command?: string;
    args?: string[];
    rows?: number;
    cols?: number;
    baseEnv?: Record<string, string>;
    renCliPath?: string | null;
  }): Promise<TerminalSession>;
  registerCwdEnv(options: { cwd: string; env: Record<string, string> }): void;
  getTerminal(id: string): TerminalSession | undefined;
  replayTerminal(
    id: string,
    options: TerminalReplayOptions | undefined,
    sink: TerminalReplaySink,
  ): Promise<TerminalReplayMetadata | null>;
  setTerminalTitle(id: string, title: string): Promise<boolean>;
  killTerminal(id: string): void;
  killTerminalAndWait(
    id: string,
    options?: { gracefulTimeoutMs?: number; forceTimeoutMs?: number },
  ): Promise<void>;
  captureTerminal(
    id: string,
    options?: { start?: number; end?: number; stripAnsi?: boolean },
  ): Promise<CaptureTerminalLinesResult>;
  listDirectories(): string[];
  killAll(): void;
  subscribeTerminalsChanged(listener: TerminalsChangedListener): () => void;
}

/** The in-process manager the terminal worker runs: it owns each PTY, so it knows its pid. */
export interface LocalTerminalManager extends TerminalManager {
  createTerminal(
    options: Parameters<TerminalManager["createTerminal"]>[0],
  ): Promise<LocalTerminalSession>;
  getTerminal(id: string): LocalTerminalSession | undefined;
  getTerminalProcessId(id: string): number | null;
}

export function createTerminalManager(): LocalTerminalManager {
  const terminalsByCwd = new Map<string, TerminalSession[]>();
  const terminalsById = new Map<string, LocalTerminalSession>();
  const terminalExitUnsubscribeById = new Map<string, () => void>();
  const terminalTitleUnsubscribeById = new Map<string, () => void>();
  const terminalsChangedListeners = new Set<TerminalsChangedListener>();
  const defaultEnvByRootCwd = new Map<string, Record<string, string>>();

  function removeSessionById(id: string, options: { kill: boolean }): void {
    const session = terminalsById.get(id);
    if (!session) {
      return;
    }

    const unsubscribeExit = terminalExitUnsubscribeById.get(id);
    if (unsubscribeExit) {
      unsubscribeExit();
      terminalExitUnsubscribeById.delete(id);
    }
    const unsubscribeTitle = terminalTitleUnsubscribeById.get(id);
    if (unsubscribeTitle) {
      unsubscribeTitle();
      terminalTitleUnsubscribeById.delete(id);
    }

    terminalsById.delete(id);

    const terminals = terminalsByCwd.get(session.cwd);
    if (terminals) {
      const index = terminals.findIndex((terminal) => terminal.id === id);
      if (index !== -1) {
        terminals.splice(index, 1);
      }
      if (terminals.length === 0) {
        terminalsByCwd.delete(session.cwd);
      }
    }

    if (options.kill) {
      session.kill();
    }

    emitTerminalsChanged({ cwd: session.cwd });
  }

  function resolveDefaultEnvForCwd(cwd: string): Record<string, string> | undefined {
    const normalizedCwd = resolve(cwd);
    let bestMatchRoot: string | null = null;

    for (const rootCwd of defaultEnvByRootCwd.keys()) {
      const matches = normalizedCwd === rootCwd || normalizedCwd.startsWith(`${rootCwd}${sep}`);
      if (!matches) {
        continue;
      }
      if (!bestMatchRoot || rootCwd.length > bestMatchRoot.length) {
        bestMatchRoot = rootCwd;
      }
    }

    return bestMatchRoot ? defaultEnvByRootCwd.get(bestMatchRoot) : undefined;
  }

  const pendingIds = new Set<string>();

  function registerSession(session: LocalTerminalSession): LocalTerminalSession {
    terminalsById.set(session.id, session);
    const unsubscribeExit = session.onExit(() => {
      removeSessionById(session.id, { kill: false });
    });
    const unsubscribeTitle = session.onTitleChange(() => {
      emitTerminalsChanged({ cwd: session.cwd });
    });
    terminalExitUnsubscribeById.set(session.id, unsubscribeExit);
    terminalTitleUnsubscribeById.set(session.id, unsubscribeTitle);
    return session;
  }

  function toTerminalListItem(input: { session: TerminalSession }): TerminalListItem {
    return {
      id: input.session.id,
      name: input.session.name,
      cwd: input.session.cwd,
      workspaceId: input.session.workspaceId,
      title: input.session.getTitle(),
    };
  }

  function emitTerminalsChanged(input: { cwd: string }): void {
    if (terminalsChangedListeners.size === 0) {
      return;
    }

    const terminals = (terminalsByCwd.get(input.cwd) ?? []).map((session) =>
      toTerminalListItem({ session }),
    );
    const event: TerminalsChangedEvent = {
      cwd: input.cwd,
      terminals,
    };

    for (const listener of terminalsChangedListeners) {
      try {
        listener(event);
      } catch {
        // no-op
      }
    }
  }

  return {
    async getTerminals(
      cwd: string,
      options?: { workspaceId?: string },
    ): Promise<TerminalSession[]> {
      assertAbsolutePath(cwd);

      // Terminals are bucketed by exact cwd, but an agent can open a terminal in
      // a subdirectory of the workspace. A query for the workspace root must
      // surface those too, so aggregate every bucket at or below `cwd`.
      const sessions: TerminalSession[] = [];
      for (const [bucketCwd, bucketSessions] of terminalsByCwd) {
        if (isSameOrDescendantPath(cwd, bucketCwd)) {
          sessions.push(...bucketSessions);
        }
      }

      // When the query carries a workspaceId, two workspaces sharing a cwd must
      // not see each other's terminals. A missing owner is not workspace
      // membership; unscoped callers can still list those legacy terminals.
      if (options?.workspaceId !== undefined) {
        return sessions.filter((session) => session.workspaceId === options.workspaceId);
      }
      return sessions;
    },

    async createTerminal(options: {
      id?: string;
      cwd: string;
      workspaceId?: string;
      name?: string;
      title?: string;
      env?: Record<string, string>;
      defaultColors?: TerminalDefaultColors;
      command?: string;
      args?: string[];
      rows?: number;
      cols?: number;
      baseEnv?: Record<string, string>;
      renCliPath?: string | null;
    }): Promise<LocalTerminalSession> {
      assertAbsolutePath(options.cwd);

      const terminals = terminalsByCwd.get(options.cwd) ?? [];
      const defaultName = `Terminal ${terminals.length + 1}`;
      const inheritedEnv = resolveDefaultEnvForCwd(options.cwd);
      const mergedEnv =
        inheritedEnv || options.env ? { ...inheritedEnv, ...options.env } : undefined;
      const terminalId = options.id ?? createTerminalId();
      if (terminalsById.has(terminalId) || pendingIds.has(terminalId)) {
        throw new TerminalIdInUseError();
      }
      pendingIds.add(terminalId);
      try {
        const session = registerSession(
          await createTerminal({
            id: terminalId,
            cwd: options.cwd,
            workspaceId: options.workspaceId,
            defaultColors: options.defaultColors,
            name: options.name ?? defaultName,
            ...(options.title ? { title: options.title } : {}),
            ...(options.command ? { command: options.command } : {}),
            ...(options.args ? { args: options.args } : {}),
            ...(options.rows !== undefined ? { rows: options.rows } : {}),
            ...(options.cols !== undefined ? { cols: options.cols } : {}),
            env: { ...mergedEnv, REN_DAEMON_TERMINAL_ID: terminalId },
            ...(options.baseEnv ? { baseEnv: options.baseEnv } : {}),
            ...(options.renCliPath === undefined ? {} : { renCliPath: options.renCliPath }),
          }),
        );

        terminals.push(session);
        terminalsByCwd.set(options.cwd, terminals);
        emitTerminalsChanged({ cwd: options.cwd });

        return session;
      } finally {
        pendingIds.delete(terminalId);
      }
    },

    registerCwdEnv(options: { cwd: string; env: Record<string, string> }): void {
      assertAbsolutePath(options.cwd);
      defaultEnvByRootCwd.set(resolve(options.cwd), { ...options.env });
    },

    getTerminal(id: string): LocalTerminalSession | undefined {
      return terminalsById.get(id);
    },

    getTerminalProcessId(id: string): number | null {
      return terminalsById.get(id)?.pid ?? null;
    },

    async replayTerminal(id, options, sink) {
      const session = terminalsById.get(id);
      return session ? replayTerminal(session, options, sink) : null;
    },

    async setTerminalTitle(id: string, title: string): Promise<boolean> {
      const session = terminalsById.get(id);
      if (!session) {
        return false;
      }

      session.setTitle(title);
      return true;
    },

    killTerminal(id: string): void {
      removeSessionById(id, { kill: true });
    },

    async killTerminalAndWait(
      id: string,
      options?: { gracefulTimeoutMs?: number; forceTimeoutMs?: number },
    ): Promise<void> {
      const session = terminalsById.get(id);
      if (!session) {
        return;
      }
      try {
        await session.killAndWait(options);
      } finally {
        removeSessionById(id, { kill: false });
      }
    },

    async captureTerminal(
      id: string,
      options?: { start?: number; end?: number; stripAnsi?: boolean },
    ): Promise<CaptureTerminalLinesResult> {
      const session = terminalsById.get(id);
      if (!session) {
        return {
          lines: [],
          totalLines: 0,
        };
      }
      return session.captureLines(options);
    },

    listDirectories(): string[] {
      return Array.from(terminalsByCwd.keys());
    },

    killAll(): void {
      for (const id of Array.from(terminalsById.keys())) {
        removeSessionById(id, { kill: true });
      }
    },

    subscribeTerminalsChanged(listener: TerminalsChangedListener): () => void {
      terminalsChangedListeners.add(listener);
      return () => {
        terminalsChangedListeners.delete(listener);
      };
    },
  };
}
