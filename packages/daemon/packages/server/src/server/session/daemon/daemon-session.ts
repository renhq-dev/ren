import type { createDaemonListeners } from "../../listeners.js";
import type pino from "pino";
import type { ProviderAvailability } from "../../agent/agent-manager.js";
import type {
  DaemonClientsSnapshot,
  SessionInboundMessage,
  SessionOutboundMessage,
} from "../../messages.js";
import { getPidLockInfo } from "../../pid-lock.js";
import { readUnconfirmedTerminalCleanup } from "../../../terminal/terminal-worker-reaper.js";
import {
  collectDaemonDiagnostics,
  type DaemonWebSocketRuntimeDiagnosticSnapshot,
} from "./diagnostics.js";
import type { ManagedAgent } from "../../agent/agent-manager.js";
import type { PersistedProjectRecord, PersistedWorkspaceRecord } from "../../workspace-registry.js";
import type { DaemonConfigReloadResult } from "../../daemon-config-store.js";
import { renBuild, renBuiltAt } from "../../ren/build.js";
import {
  DaemonPasswordError,
  type DaemonPasswordStatus,
} from "../../auth/daemon-password-store.js";

export interface DaemonRuntimeConfig {
  listen: string | null;
  worktreesRoot?: string;
  getListenStatus?: () =>
    | ReturnType<ReturnType<typeof createDaemonListeners>["status"]>
    | Promise<ReturnType<ReturnType<typeof createDaemonListeners>["status"]>>;
  isTailscaleEndpoint?: (localEndpoint?: string) => boolean;
}

export interface DaemonSessionHost {
  emit(msg: SessionOutboundMessage): void;
}

export interface DaemonPasswordChangeOutcome {
  passwordConfigured: boolean;
  disconnectedSessionCount: number;
  /** The saved sign-in stored for the calling device during the change. */
  enrolledCredentialId: string | null;
}

export interface DaemonSessionOptions {
  host: DaemonSessionHost;
  renHome: string;
  serverId: string | undefined;
  daemonVersion: string | undefined;
  daemonRuntimeConfig: DaemonRuntimeConfig | undefined;
  listAgents: () => ManagedAgent[];
  listProjects: () => Promise<PersistedProjectRecord[]>;
  countWorkspaces: () => Promise<number>;
  listActiveWorkspaces: () => Promise<PersistedWorkspaceRecord[]>;
  listProviderAvailability: (options?: {
    forceRefresh?: boolean;
  }) => Promise<ProviderAvailability[]>;
  /** Why this host's terminals cannot be served (held by a newer ren's worker), if so. */
  getTerminalsUnavailable?: () => string | null;
  getWebSocketRuntimeMetrics?: () => DaemonWebSocketRuntimeDiagnosticSnapshot | null;
  getObservationMetrics?: () => Record<string, number>;
  listConnectedClients?: (options?: { includeInternal?: boolean }) => DaemonClientsSnapshot;
  getPasswordStatus?: () => DaemonPasswordStatus;
  setDaemonPassword?: (input: {
    password: string | null;
    currentPassword?: string;
  }) => Promise<DaemonPasswordChangeOutcome>;
  logger: pino.Logger;
  reloadConfig: () => Promise<DaemonConfigReloadResult>;
}

/**
 * A client's read surface for the daemon process itself: its runtime status
 * (pid-lock start time, listen address, provider availability). Owns the `daemon.*`
 * RPCs. Reaches no state beyond the never-mutated runtime values injected at
 * construction and the outbound channel.
 */
export class DaemonSession {
  private readonly host: DaemonSessionHost;
  private readonly renHome: string;
  private readonly serverId: string | undefined;
  private readonly daemonVersion: string | undefined;
  private readonly daemonRuntimeConfig: DaemonRuntimeConfig | undefined;
  private readonly listAgents: () => ManagedAgent[];
  private readonly listProjects: () => Promise<PersistedProjectRecord[]>;
  private readonly countWorkspaces: () => Promise<number>;
  private readonly listActiveWorkspaces: () => Promise<PersistedWorkspaceRecord[]>;
  private readonly listProviderAvailability: (options?: {
    forceRefresh?: boolean;
  }) => Promise<ProviderAvailability[]>;
  private readonly getTerminalsUnavailable: () => string | null;
  private readonly getWebSocketRuntimeMetrics: () => DaemonWebSocketRuntimeDiagnosticSnapshot | null;
  private readonly getObservationMetrics: DaemonSessionOptions["getObservationMetrics"];
  private readonly listConnectedClients: DaemonSessionOptions["listConnectedClients"];
  private readonly getPasswordStatus: DaemonSessionOptions["getPasswordStatus"];
  private readonly setDaemonPassword: DaemonSessionOptions["setDaemonPassword"];
  private readonly logger: pino.Logger;
  private readonly reloadConfig: () => Promise<DaemonConfigReloadResult>;

  constructor(options: DaemonSessionOptions) {
    this.host = options.host;
    this.renHome = options.renHome;
    this.serverId = options.serverId;
    this.daemonVersion = options.daemonVersion;
    this.daemonRuntimeConfig = options.daemonRuntimeConfig;
    this.listAgents = options.listAgents;
    this.listProjects = options.listProjects;
    this.countWorkspaces = options.countWorkspaces;
    this.listActiveWorkspaces = options.listActiveWorkspaces;
    this.listProviderAvailability = options.listProviderAvailability;
    this.getTerminalsUnavailable = options.getTerminalsUnavailable ?? (() => null);
    this.getWebSocketRuntimeMetrics = options.getWebSocketRuntimeMetrics ?? (() => null);
    this.getObservationMetrics = options.getObservationMetrics;
    this.listConnectedClients = options.listConnectedClients;
    this.getPasswordStatus = options.getPasswordStatus;
    this.setDaemonPassword = options.setDaemonPassword;
    this.logger = options.logger;
    this.reloadConfig = options.reloadConfig;
  }

  async handleListClientsRequest(
    msg: Extract<SessionInboundMessage, { type: "daemon.clients.list.request" }>,
  ): Promise<void> {
    const snapshot: DaemonClientsSnapshot = this.listConnectedClients?.({
      includeInternal: msg.includeInternal === true,
    }) ?? { sessions: [] };
    this.host.emit({
      type: "daemon.clients.list.response",
      payload: {
        requestId: msg.requestId,
        sessions: snapshot.sessions,
      },
    });
  }

  async handleGetStatusRequest(
    msg: Extract<SessionInboundMessage, { type: "daemon.get_status.request" }>,
  ): Promise<void> {
    // Read outside the degraded-status fallback below: a status that cannot say whether
    // terminal cleanup finished must fail the request, not report that nothing is left.
    const terminalCleanupUnconfirmed = (await readUnconfirmedTerminalCleanup(this.renHome)).map(
      ({ pid, role, reason, detail }) => ({ pid, role, reason, detail }),
    );
    const terminalsUnavailable = this.getTerminalsUnavailable();
    const listenStatus = await this.daemonRuntimeConfig?.getListenStatus?.();
    const passwordStatus = this.getPasswordStatus?.();
    const passwordFields = passwordStatus
      ? {
          passwordConfigured: passwordStatus.configured,
          passwordManagedByEnv: passwordStatus.managedByEnv,
        }
      : {};
    try {
      const pidInfo = await getPidLockInfo(this.renHome);
      const availability =
        msg.includeProviders === false
          ? []
          : await this.listProviderAvailability(
              msg.forceRefresh ? { forceRefresh: true } : undefined,
            );
      const providers = availability.map((p) => ({
        provider: p.provider,
        available: p.available,
        error: p.error ?? null,
      }));
      this.host.emit({
        type: "daemon.get_status.response",
        payload: {
          requestId: msg.requestId,
          serverId: this.serverId ?? "",
          version: this.daemonVersion ?? null,
          renBuild,
          renBuiltAt,
          pid: process.pid,
          nodePath: process.execPath,
          startedAt: pidInfo?.startedAt ?? null,
          listen: this.daemonRuntimeConfig?.listen ?? null,
          providers,
          terminalCleanupUnconfirmed,
          ...listenStatus,
          ...passwordFields,
          ...(terminalsUnavailable ? { terminalsUnavailable } : {}),
        },
      });
    } catch (error) {
      this.logger.error({ err: error }, "Failed to handle daemon status request");
      this.host.emit({
        type: "daemon.get_status.response",
        payload: {
          requestId: msg.requestId,
          serverId: this.serverId ?? "",
          version: this.daemonVersion ?? null,
          renBuild,
          renBuiltAt,
          pid: process.pid,
          nodePath: process.execPath,
          startedAt: null,
          listen: null,
          providers: [],
          terminalCleanupUnconfirmed,
          ...listenStatus,
          ...passwordFields,
          ...(terminalsUnavailable ? { terminalsUnavailable } : {}),
        },
      });
    }
  }

  async handleConfigReloadRequest(
    msg: Extract<SessionInboundMessage, { type: "daemon.config.reload.request" }>,
  ): Promise<void> {
    try {
      this.host.emit({
        type: "daemon.config.reload.response",
        payload: { requestId: msg.requestId, ...(await this.reloadConfig()) },
      });
    } catch (error) {
      this.logger.error({ err: error }, "Failed to reload daemon config");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: error instanceof Error ? error.message : String(error),
          code: "handler_error",
        },
      });
    }
  }

  async handleSetPasswordRequest(
    msg: Extract<SessionInboundMessage, { type: "daemon.auth.password.set.request" }>,
  ): Promise<void> {
    try {
      if (!this.setDaemonPassword) {
        throw new Error("Daemon password management is unavailable");
      }
      const result = await this.setDaemonPassword({
        password: msg.password,
        currentPassword: msg.currentPassword,
      });
      this.host.emit({
        type: "daemon.auth.password.set.response",
        payload: {
          requestId: msg.requestId,
          passwordConfigured: result.passwordConfigured,
          disconnectedSessionCount: result.disconnectedSessionCount,
          enrolledCredentialId: result.enrolledCredentialId,
        },
      });
    } catch (error) {
      if (error instanceof DaemonPasswordError) {
        this.host.emit({
          type: "rpc_error",
          payload: {
            requestId: msg.requestId,
            requestType: msg.type,
            error: error.message,
            code: error.code,
          },
        });
        return;
      }
      // Never log msg or password fields on failure.
      this.logger.error(
        { errorName: error instanceof Error ? error.name : "Error" },
        "Failed to update daemon password",
      );
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: error instanceof Error ? error.message : String(error),
          code: "handler_error",
        },
      });
    }
  }

  async handleDiagnosticsRequest(
    msg: Extract<SessionInboundMessage, { type: "diagnostics.request" }>,
  ): Promise<void> {
    try {
      const diagnostic = await collectDaemonDiagnostics({
        renHome: this.renHome,
        serverId: this.serverId,
        daemonVersion: this.daemonVersion,
        daemonRuntimeConfig: this.daemonRuntimeConfig,
        listAgents: this.listAgents,
        listProjects: this.listProjects,
        countWorkspaces: this.countWorkspaces,
        listActiveWorkspaces: this.listActiveWorkspaces,
        listProviderAvailability: this.listProviderAvailability,
        getWebSocketRuntimeMetrics: this.getWebSocketRuntimeMetrics,
        getObservationMetrics: this.getObservationMetrics,
        logger: this.logger,
      });
      this.host.emit({
        type: "diagnostics.response",
        payload: {
          requestId: msg.requestId,
          diagnostic,
        },
      });
    } catch (error) {
      this.logger.error({ err: error }, "Failed to handle diagnostics request");
      this.host.emit({
        type: "diagnostics.response",
        payload: {
          requestId: msg.requestId,
          diagnostic: `ren diagnostics\n  Error: ${
            error instanceof Error ? error.message : String(error)
          }`,
        },
      });
    }
  }
}
