import { appendFileChunk, type FileReadBuffer } from "./file-read-buffer.js";
import {
  DiffStreamRouter,
  DiffSubscriptionError,
  type DiffCompare,
  type DiffState,
} from "./diff/index.js";
import {
  FrameTransport,
  FrameTransportProtocolError,
  selectFrameCodec,
  type FrameCodec,
} from "@ren/protocol/frame-transport";
import { WS_CLOSE_DAEMON_AUTH_FAILED } from "@ren/protocol/websocket-close-codes";
import {
  HOST_ROUTE_OPCODE,
  encodeHostRouteFrame,
  decodeHostRouteFrame,
  type HostRouteFrame,
} from "@ren/protocol/binary-frames/host-route";
import { messageTooLargeError } from "./daemon-client-transport-utils.js";
import type { HostAdd, HostUpdate, HostDirectory } from "@ren/protocol/hosts";
import { parseHelloRejectedAction } from "@ren/protocol/hello-rejected-action";
import type {
  HelloRejectedAction,
  ProjectRemoveBlockedWorkspace,
} from "@ren/protocol/messages";
import type { DaemonClientsSnapshot, HelloClientInfo } from "@ren/protocol/daemon-clients";
import { toRequestAbortError } from "./request-options/index.js";
import {
  DEFAULT_TIMELINE_PAGE_LIMIT,
  fetchAllAgentTimeline,
  iterateAgentTimelinePages,
  type RenAgentTimelineFetchAllOptions,
  type RenAgentTimelineFetchAllResult,
  type RenAgentTimelinePagesOptions,
} from "./timeline-paging/index.js";
export {
  DEFAULT_TIMELINE_PAGE_LIMIT,
  fetchAllAgentTimeline,
  iterateAgentTimelinePages,
  type RenAgentTimelineFetchAllOptions,
  type RenAgentTimelineFetchAllResult,
  type RenAgentTimelinePagesOptions,
};
import { subscribeTimeline, type TimelineMessage } from "./timeline-subscription/index.js";
import { ProviderSnapshotUpdates } from "./provider-snapshots/index.js";
import {
  OwnedSubscriptions,
  type OwnedSubscription,
  DEFAULT_CLIENT_CAPABILITIES,
  type TimelineSubscription,
} from "./connection/index.js";
import { CreationClient } from "./creation/index.js";
import type { CreationSnapshot, QueuedAgentMessagePayload } from "@ren/protocol/messages";
import { AgentQueueCollection } from "@ren/protocol/sync/resources";
import {
  type CollectionState,
  SyncedStoreRegistry,
  type SyncBackoff,
  type SyncPersistence,
  type SyncRequestOptions,
  type SyncResponse,
  SyncRpcError,
  type SyncStore,
} from "./sync/index.js";
import * as ren from "./ren/requests.js";
import { validateTerminalId } from "@ren/protocol/ren/terminal-id";
export type { PathInspection } from "./ren/requests.js";
import { runWithSendReconnectRecovery } from "./ren/send-recovery.js";
import { terminalList, type TerminalListObservation } from "./ren/terminal-list.js";
export type { TerminalListObservation };
import type { JsonValue } from "@ren/protocol/agent-types";
import type { z } from "zod";
import type { SessionEventSubscription } from "@ren/protocol/messages";
import type { LocalSpeechModel } from "@ren/protocol/speech/rpc-schemas";
import { CLIENT_CAPS, type ClientCapability } from "@ren/protocol/client-capabilities";
import { MAX_WEBSOCKET_MESSAGE_BYTES } from "@ren/protocol/websocket-message-limit";
import type {
  AgentRefreshedStatusPayloadSchema,
  RenameTerminalResponseSchema,
  RestartRequestedStatusPayloadSchema,
  ShutdownRequestedStatusPayloadSchema,
  ActiveTurnBehavior,
  AgentActiveTurnBehavior,
  AgentMessageDisposition,
  ServerInfoStatusPayload,
  TerminalDefaultColors,
} from "@ren/protocol/messages";
import type { DaemonProtocolCodec, OutboundValidationResult } from "./daemon-protocol-codec.js";
import { leanProtocolCodec } from "./daemon-protocol-codec-lean.js";
import type {
  AgentStreamEventPayload,
  AgentSnapshotPayload,
  ProjectPlacementPayload,
  AgentPermissionResolvedMessage,
  CreateAgentRequestMessage,
  FileUploadResponse,
  FileExplorerResponse,
  FetchAgentTimelineResponseMessage,
  AgentForkContextResponseMessage,
  CheckoutStatusResponse,
  CheckoutCommit,
  ParsedDiffFile,
  BranchSuggestionsResponse,
  DirectorySuggestionsResponse,
  ProjectAddResponse,
  ProjectCreateDirectoryResponse,
  OpenProjectResponseMessage,
  WorkspaceGithubSearchRepositoriesResponse,
  ProjectGithubCloneProtocol,
  ProjectGithubCloneResponse,
  ArchiveWorkspaceResponseMessage,
  ListCommandsResponse,
  ProviderControlsListResponseMessage,
  ListProviderModelsResponseMessage,
  ListProviderModesResponseMessage,
  GetProvidersSnapshotResponseMessage,
  RefreshProvidersSnapshotResponseMessage,
  ProviderDiagnosticResponseMessage,
  ProviderInstallationInspectResponseMessage,
  ProviderInstanceSecretsSetResponseMessage,
  ProviderInstallationCheckUpdatesResponseMessage,
  UsageReportEntry,
  DaemonGetStatusResponse,
  DaemonConfigReloadResponse,
  DaemonAuthPasswordSetResponse,
  DiagnosticsResponse,
  AgentRewindResponseMessage,
  AgentProviderSwitchRequest,
  AgentProviderSwitchResponseMessage,
  ListTerminalsResponse,
  CreateTerminalResponse,
  SubscribeTerminalResponse,
  SubscribeTerminalRequest,
  KillTerminalResponse,
  CaptureTerminalResponse,
  TerminalInput,
  SessionInboundMessage,
  SessionOutboundMessage,
  SendAgentMessageRequest,
  RenConfigRaw,
  RenConfigRevision,
  WorkspaceCreateRequest,
  WorkspaceRecoveryState,
  ArchivedWorkspacePayload,
  PluginListItem,
  PluginLogEntry,
  PluginUpdateSelection,
  PluginUpdateProposal,
  PluginUpdatePreview,
  PluginUpdateResult,
  AccessAccountAvatarGetResponse,
  AccessAccountAvatarSetResponse,
  AccessAccountEntry,
  AccessAccountRevokeResponse,
  AccessAccountUpsertExternalInput,
  AccessAccountUpsertExternalResponse,
  AccessAccountUpdateRequest,
  AccessAccountUpdateResponse,
  AccessAvatarSource,
  AccessCredentialRevokeResponse,
  AccessInvitationCreateResponse,
  AccessInvitationListResponse,
  AccessInvitationRevokeResponse,
  AccessInvitationSummary,
  AccessInvitationRequest,
  AccessMode,
  AccessPolicySetResponse,
  AccessSessionEvictResponse,
  AccessSessionSetScopeResponse,
  AccessStatusGetResponse,
  SessionScope,
  WSHelloChallengeMessage,
} from "@ren/protocol/messages";
import type { DeviceKeypair, DeviceKeyStore } from "./device-auth.js";
export type { DeviceKeypair, DeviceKeyStore, PerDaemonDeviceKeys } from "./device-auth.js";
import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPersistenceHandle,
  AgentProviderNotice,
  AgentProvider,
  AgentSessionConfig,
} from "@ren/protocol/agent-types";
import type {
  AgentConfigApply,
  MutableDaemonConfig,
  MutableDaemonConfigPatch,
} from "@ren/protocol/messages";
import {
  asUint8Array,
  decodeTerminalStreamFrame,
} from "@ren/protocol/binary-frames/terminal-wire";
import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@ren/protocol/binary-frames/file-transfer-wire";
import {
  assertPluginWireValue,
  decodePluginFrame,
  encodePluginInputFrame,
  isPluginFrameOpcode,
  PluginFrameOpcode,
} from "@ren/protocol/binary-frames/plugin";
import { DaemonConnectionError } from "./daemon-connection-error.js";
export { DaemonConnectionError } from "./daemon-connection-error.js";
import {
  createWebSocketTransportFactory,
  defaultWebSocketFactory,
} from "./daemon-client-websocket-transport.js";
import {
  decodeMessageData,
  describeTransportClose,
  describeTransportError,
} from "./daemon-client-transport-utils.js";
import type {
  DaemonTransport,
  DaemonTransportFactory,
  WebSocketFactory,
} from "./daemon-client-transport-types.js";
import {
  normalizeProviderSnapshotUpdateMessage,
  normalizeProvidersSnapshotPayload,
} from "./compat/normalize-provider-models.js";
import { TerminalStreamRouter, type TerminalStreamEvent } from "./terminal-stream-router.js";

export interface Logger {
  debug(obj: object, msg?: string): void;
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

const consoleLogger: Logger = {
  debug: () => {},
  info: (obj, msg) => console.log(msg, obj),
  warn: (obj, msg) => console.warn(msg, obj),
  error: (obj, msg) => console.error(msg, obj),
};

const perfNow: () => number =
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? () => performance.now()
    : () => Date.now();

const PROJECT_GITHUB_CLONE_TIMEOUT_MS = 5 * 60 * 1000;

export interface ImportAgentInput {
  providerId: string;
  providerHandleId: string;
  cwd?: string;
  workspaceId?: string;
  /** Import into a fresh workspace for `cwd` instead of the workspace already open there. */
  newWorkspace?: boolean;
  labels?: Record<string, string>;
  requestId?: string;
  timeout?: number;
}

function normalizePassword(value: string | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  return value.length > 0 ? value : null;
}

function compatibleBearerPassword(password: string | null): string | null {
  return password && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(password) ? password : null;
}

type HelloAuth =
  | { kind: "password"; password: string }
  | { kind: "plugin"; pluginId?: string; payload?: Record<string, unknown> }
  | undefined;

export interface DaemonHelloRejection {
  readonly reason: string;
  readonly accepts: readonly string[];
  readonly message?: string;
  readonly action?: HelloRejectedAction;
}

export type DaemonAuthFailureReason = "password_required" | "incorrect_password";

const MAX_HELLO_REJECTION_TOKEN_CODE_POINTS = 64;
const MAX_HELLO_REJECTION_ACCEPTS = 16;
const MAX_HELLO_REJECTION_MESSAGE_CODE_POINTS = 200;

// Strip ANSI CSI sequences without control-character regex literals.
function stripAnsiCsi(input: string): string {
  let out = "";
  let i = 0;
  while (i < input.length) {
    if (input.charCodeAt(i) === 0x1b && input.charCodeAt(i + 1) === 0x5b) {
      i += 2;
      while (i < input.length) {
        const code = input.charCodeAt(i);
        i += 1;
        if (code >= 0x40 && code <= 0x7e) break;
      }
      continue;
    }
    out += input[i]!;
    i += 1;
  }
  return out;
}

function isBidiOrFormatCodePoint(cp: number): boolean {
  return (
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2060 && cp <= 0x2069) ||
    cp === 0x061c ||
    cp === 0xfeff
  );
}

function stripControlAndFormat(input: string, replaceWhitespaceControlsWithSpace: boolean): string {
  let out = "";
  for (const ch of stripAnsiCsi(input)) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (
      replaceWhitespaceControlsWithSpace &&
      (cp === 0x09 || cp === 0x0a || cp === 0x0b || cp === 0x0c || cp === 0x0d)
    ) {
      out += " ";
      continue;
    }
    if (cp <= 0x1f || cp === 0x7f || isBidiOrFormatCodePoint(cp)) {
      continue;
    }
    out += ch;
  }
  return out;
}

function truncateCodePoints(text: string, maxCodePoints: number, ellipsis?: string): string {
  const codePoints = Array.from(text);
  if (codePoints.length <= maxCodePoints) return text;
  if (!ellipsis) return codePoints.slice(0, maxCodePoints).join("");
  const ellipsisLen = Array.from(ellipsis).length;
  const keep = Math.max(0, maxCodePoints - ellipsisLen);
  return `${codePoints.slice(0, keep).join("").trimEnd()}${ellipsis}`;
}

function sanitizeHelloRejectionToken(raw: string): string {
  const cleaned = stripControlAndFormat(raw, false).trim();
  return truncateCodePoints(cleaned, MAX_HELLO_REJECTION_TOKEN_CODE_POINTS);
}

function sanitizeHelloRejectionMessage(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = stripControlAndFormat(raw, true).replace(/\s+/g, " ").trim();
  if (cleaned.length === 0) return undefined;
  return truncateCodePoints(cleaned, MAX_HELLO_REJECTION_MESSAGE_CODE_POINTS, "…");
}

export function normalizeHelloRejection(raw: {
  reason: string;
  accepts?: readonly string[];
  message?: string;
  action?: unknown;
}): DaemonHelloRejection {
  const reason = sanitizeHelloRejectionToken(raw.reason) || "connection_refused";
  const accepts: string[] = [];
  if (reason !== "incompatible_protocol" && Array.isArray(raw.accepts)) {
    const seen = new Set<string>();
    for (const entry of raw.accepts) {
      if (typeof entry !== "string") continue;
      const token = sanitizeHelloRejectionToken(entry);
      if (token.length === 0 || seen.has(token)) continue;
      seen.add(token);
      accepts.push(token);
      if (accepts.length >= MAX_HELLO_REJECTION_ACCEPTS) break;
    }
  }
  const message = sanitizeHelloRejectionMessage(raw.message);
  const action = parseHelloRejectedAction(raw.action);
  return {
    reason,
    accepts,
    ...(message !== undefined ? { message } : {}),
    ...(action !== undefined ? { action } : {}),
  };
}

function describeHelloRejection(rejection: DaemonHelloRejection): string {
  switch (rejection.reason) {
    case "password_required":
      return "Password required";
    case "incorrect_password":
      return "Incorrect password";
    case "incompatible_protocol":
      return "Incompatible protocol version";
    case "auth_required":
      return "Authentication required";
    case "invalid_credential":
      return "Device credential rejected";
    case "credential_revoked":
      return "Device access revoked";
    case "invalid_invite":
      return "Invalid invite";
    case "invite_expired":
      return "Invite expired";
    case "invite_used":
      return "Invite already used";
    case "account_revoked":
      return "Account revoked";
    default:
      return `Connection refused (${rejection.reason})`;
  }
}

export class DaemonHelloRejectedError extends Error {
  readonly rejection: DaemonHelloRejection;
  readonly reason: string;
  readonly accepts: readonly string[];

  constructor(rejection: DaemonHelloRejection, message?: string) {
    super(message ?? describeHelloRejection(rejection));
    this.name = "DaemonHelloRejectedError";
    this.rejection = rejection;
    this.reason = rejection.reason;
    this.accepts = rejection.accepts;
  }
}

export class DaemonAuthenticationError extends DaemonHelloRejectedError {
  override readonly reason: DaemonAuthFailureReason;

  constructor(reason: DaemonAuthFailureReason, rejection?: DaemonHelloRejection) {
    const normalized = rejection ?? normalizeHelloRejection({ reason, accepts: ["password"] });
    super(normalized, reason === "password_required" ? "Password required" : "Incorrect password");
    this.name = "DaemonAuthenticationError";
    this.reason = reason;
  }
}

export function createHelloRejectedError(
  rejection: DaemonHelloRejection,
): DaemonHelloRejectedError {
  if (rejection.reason === "password_required" || rejection.reason === "incorrect_password") {
    return new DaemonAuthenticationError(rejection.reason, rejection);
  }
  return new DaemonHelloRejectedError(rejection);
}

export function getDaemonHelloRejection(error: unknown): DaemonHelloRejection | null {
  return error instanceof DaemonHelloRejectedError ? error.rejection : null;
}

export function getDaemonAuthFailureReason(error: unknown): DaemonAuthFailureReason | null {
  return error instanceof DaemonAuthenticationError ? error.reason : null;
}

function toAuthFailureReason(
  rejection: DaemonHelloRejection | null,
): DaemonAuthFailureReason | null {
  if (!rejection) return null;
  if (rejection.reason === "password_required" || rejection.reason === "incorrect_password") {
    return rejection.reason;
  }
  return null;
}

interface ReconnectInput {
  failure?: Error;
  reason?: string;
  event?: string;
  reasonCode?: string;
  // Attempt now instead of after the backoff delay. Failures of that attempt back off as usual.
  immediate?: boolean;
}

function isDaemonAuthClose(event: unknown): boolean {
  if (!event || typeof event !== "object") return false;
  return "code" in event && event.code === WS_CLOSE_DAEMON_AUTH_FAILED;
}

function helloRejectionFromLegacyClose(event: unknown): DaemonHelloRejection | null {
  if (!event || typeof event !== "object") return null;
  const reason = "reason" in event && typeof event.reason === "string" ? event.reason : "";
  const code = "code" in event && typeof event.code === "number" ? event.code : null;
  if (reason === "Password required") {
    return normalizeHelloRejection({ reason: "password_required", accepts: ["password"] });
  }
  if (reason === "Incorrect password") {
    return normalizeHelloRejection({ reason: "incorrect_password", accepts: ["password"] });
  }
  // COMPAT(evolvableHelloRejection): added in v0.20.0, remove after 2027-06-03.
  // Daemons older than evolvable_hello_rejection close with 4003 without a hello.rejected frame.
  if (
    reason === "Incompatible protocol version" ||
    (code === 4003 && reason.toLowerCase().includes("incompatible protocol"))
  ) {
    return normalizeHelloRejection({ reason: "incompatible_protocol", accepts: [] });
  }
  return null;
}

function chooseConnectionAuth(config: DaemonClientConfig): {
  helloAuth: HelloAuth;
  headers: Record<string, string>;
  protocols?: string[];
} {
  const password = normalizePassword(config.password);
  let helloAuth: HelloAuth;
  if (password) helloAuth = { kind: "password", password };
  else if (config.pluginAuth)
    helloAuth = {
      kind: "plugin",
      ...(config.pluginAuth.pluginId ? { pluginId: config.pluginAuth.pluginId } : {}),
      ...(config.pluginAuth.payload ? { payload: config.pluginAuth.payload } : {}),
    };
  const headers: Record<string, string> = {};
  const compatibleBearer = compatibleBearerPassword(password);
  // COMPAT(headerAuth): added in v0.9.1, remove after 2027-03-24.
  if (compatibleBearer) headers.Authorization = `Bearer ${compatibleBearer}`;
  else if (config.authHeader) headers.Authorization = config.authHeader;
  return {
    helloAuth,
    headers,
    ...(compatibleBearer ? { protocols: [`ren.bearer.${compatibleBearer}`] } : {}),
  };
}

function extractCorrelatedResponseIdentity(input: unknown): CorrelatedResponseIdentity | null {
  if (!input || typeof input !== "object") {
    return null;
  }

  const envelope = input as { type?: unknown; message?: unknown };
  if (envelope.type !== "session" || !envelope.message || typeof envelope.message !== "object") {
    return null;
  }

  const message = envelope.message as { type?: unknown; payload?: unknown };
  if (
    typeof message.type !== "string" ||
    !(
      message.type === "rpc_error" ||
      message.type.endsWith("_response") ||
      message.type.endsWith(".response") ||
      message.type.endsWith("/response")
    )
  ) {
    return null;
  }
  if (!message.payload || typeof message.payload !== "object") {
    return null;
  }

  const payload = message.payload as { requestId?: unknown };
  if (typeof payload.requestId !== "string") {
    return null;
  }

  return {
    requestId: payload.requestId,
    responseType: message.type,
  };
}

export type {
  DaemonTransport,
  DaemonTransportFactory,
  WebSocketFactory,
  WebSocketLike,
} from "./daemon-client-transport-types.js";

export type { TerminalStreamEvent };

export type ConnectionState =
  | { status: "idle" }
  | { status: "connecting"; attempt: number }
  | { status: "connected" }
  | { status: "disconnected"; reason?: string; nextRetryAt?: string; failureCode?: string }
  | { status: "disposed" };

export type DaemonEvent =
  | {
      type: "agent_update";
      agentId: string;
      payload: Extract<SessionOutboundMessage, { type: "agent_update" }>["payload"];
    }
  | {
      type: "workspace_update";
      workspaceId: string;
      payload: Extract<SessionOutboundMessage, { type: "workspace_update" }>["payload"];
    }
  | {
      type: "project.update";
      payload: Extract<SessionOutboundMessage, { type: "project.update" }>["payload"];
    }
  | {
      type: "workspace_setup_progress";
      workspaceId: string;
      payload: Extract<SessionOutboundMessage, { type: "workspace_setup_progress" }>["payload"];
    }
  | {
      type: "agent_stream";
      agentId: string;
      event: AgentStreamEventPayload;
      timestamp: string;
      seq?: number;
      seqStart?: number;
      epoch?: string;
    }
  | { type: "status"; payload: { status: string } & Record<string, unknown> }
  | { type: "agent_deleted"; agentId: string }
  | {
      type: "agent_permission_request";
      agentId: string;
      request: AgentPermissionRequest;
    }
  | {
      type: "agent_permission_resolved";
      agentId: string;
      requestId: string;
      resolution: AgentPermissionResponse;
    }
  | {
      type: "providers_snapshot_update";
      payload: Extract<SessionOutboundMessage, { type: "providers_snapshot_update" }>["payload"];
    }
  | { type: "error"; message: string };

export type DaemonEventHandler = (event: DaemonEvent) => void;

export interface DaemonClientConfig {
  /** Deliver compact bodies/hash references to a caller-owned snapshot cache.
   * The default keeps public SDK snapshot entries expanded. */
  providerSnapshots?: "wire";
  sessionPermissions?: import("@ren/protocol/messages").DaemonPermission[];
  url: string;
  clientId: string;
  clientType?: "mobile" | "browser" | "cli" | "mcp";
  appVersion?: string;
  clientInfo?: HelloClientInfo;
  /** The error a call raises once this client is closed. */
  closedMessage?: string;
  hostLink?: boolean;
  runtimeGeneration?: number | null;
  /** The daemon password, sent on every connection. */
  password?: string;
  /** Device key store for Ed25519 challenge/proof device authentication. */
  deviceKeyStore?: DeviceKeyStore;
  /** Human-readable device label sent during device authentication. */
  deviceLabel?: string;
  /** One-time pairing invitation token, cleared once redeemed. */
  invite?: string;
  /**
   * Which key goes with `invite`. `reuse` (default) sends the daemon's saved key. `enroll` sends a
   * new one and saves it over the old key once the daemon redeems the invitation, so a device can
   * move to another account. A store with one key for every daemon always reuses it: replacing that
   * key would sign the client out everywhere else.
   */
  deviceAuthMode?: "reuse" | "enroll";
  /** Called once after a one-time invite token has been accepted by the daemon. */
  onInviteConsumed?: () => void;
  /** Expected daemon serverId; verified against hello.challenge and server_info when provided. */
  serverId?: string;
  /**
   * Whether to sign in to the daemon that answered. Asked about a daemon this client has not signed
   * in to, before it signs the challenge, so an invitation is still unredeemed. False ends the
   * attempt with `DAEMON_IDENTITY_MISMATCH` and no retry.
   */
  acceptServerId?: (serverId: string) => boolean;
  /** Expected daemon public key; verified against hello.challenge before signing. */
  pinnedDaemonPublicKeyB64?: string;
  /** Optional plugin-defined credential payload sent as `hello.auth` with `kind: "plugin"`. */
  pluginAuth?: { pluginId?: string; payload?: Record<string, unknown> };
  authHeader?: string;
  suppressSendErrors?: boolean;
  transportFactory?: DaemonTransportFactory;
  webSocketFactory?: WebSocketFactory;
  logger?: Logger;
  connectTimeoutMs?: number;
  reconnect?: {
    enabled?: boolean;
    baseDelayMs?: number;
    maxDelayMs?: number;
  };
  capabilities?: Partial<Record<ClientCapability, unknown>>;
  /** Host-supplied stateless per-frame codecs (e.g. Node zlib, Web CompressionStream, native libz). */
  frameCodecs?: readonly FrameCodec[];
  /**
   * Ping the daemon every 10 s and reconnect after missed replies (default true). Turn it off
   * only where the transport reports its own loss (a plugin's IPC channel, an in-process
   * channel): there a ping cannot find a dead link the channel would not, and it costs both
   * processes a wakeup per client every 10 s.
   */
  livenessHeartbeat?: boolean;
  livenessHeartbeatIntervalMs?: number;
  /** Keeps synced resource state between subscriptions. Defaults to 64 entries in memory. */
  syncPersistence?: SyncPersistence;
  /** Retry delays after a synced resource fails. Defaults to 1 s doubling up to 30 s. */
  syncBackoff?: Partial<SyncBackoff>;
}

export interface AccessAccountsSnapshot {
  accounts: AccessAccountEntry[];
  invitations?: AccessInvitationSummary[];
}

export function attachAccessAccountsListener(
  subscription: Pick<
    OwnedSubscription<CorrelatedResponsePayload<"access.accounts.list.response">>,
    "subscribe"
  >,
  listener: (snapshot: AccessAccountsSnapshot) => void,
): () => void {
  return subscription.subscribe({
    snapshot: (snap) => listener(toAccessAccountsSnapshot(snap)),
    update: (message) => {
      if (message.type === "access.accounts.changed") {
        listener(toAccessAccountsSnapshot(message.payload));
      }
    },
  });
}

function toAccessAccountsSnapshot(payload: AccessAccountsSnapshot): AccessAccountsSnapshot {
  return {
    accounts: payload.accounts,
    ...(payload.invitations !== undefined ? { invitations: payload.invitations } : {}),
  };
}

export type AccessStatusResult = AccessStatusGetResponse["payload"];
export type AccessPolicySetResult = AccessPolicySetResponse["payload"];
export type AccessAccountUpdateResult = AccessAccountUpdateResponse["payload"];
export type AccessAccountRevokeResult = AccessAccountRevokeResponse["payload"];
export type AccessAccountUpsertExternalResult = AccessAccountUpsertExternalResponse["payload"];
export type AccessCredentialRevokeResult = AccessCredentialRevokeResponse["payload"];
export type AccessAccountAvatarSetResult = AccessAccountAvatarSetResponse["payload"];
export type AccessAccountAvatarGetResult = AccessAccountAvatarGetResponse["payload"];
export type AccessInvitationCreateResult = AccessInvitationCreateResponse["payload"];
export type AccessInvitationListResult = AccessInvitationListResponse["payload"];
export type AccessInvitationRevokeResult = AccessInvitationRevokeResponse["payload"];
export type AccessSessionEvictTarget = { sessionId: string } | { accountId: string };
export type AccessSessionEvictResult = AccessSessionEvictResponse["payload"];
export type AccessSessionSetScopeResult = AccessSessionSetScopeResponse["payload"];

export interface DaemonClientTrace {
  isEnabled(): boolean;
  beginSection(name: string, args?: Record<string, string>): void;
  endSection(): void;
}

/** An agent message receipt carries the observed delivery outcome and guidance. */
export interface AgentMessageReceipt {
  disposition?: AgentMessageDisposition;
  deliveryStatus?: "queued";
  activeTurnBehavior?: AgentActiveTurnBehavior;
  guidance?: string;
  messageId?: string;
}

/** The provider and settings a chat moves to. */
export interface AgentProviderSwitchTarget {
  provider: AgentProvider;
  model?: string | null;
  modeId?: string | null;
  thinkingOptionId?: string | null;
  providerOptions?: Record<string, unknown>;
}

export interface SendMessageOptions {
  sourceAgentId?: string;
  sourceAgentServerId?: string;
  sessionMode?: string;
  messageId?: string;
  /**
   * Agent sources default to queue: wait for the running turn to end. Non-agent sources default to
   * interrupt and may also pass steer or queue.
   */
  activeTurnBehavior?: AgentActiveTurnBehavior;
  /**
   * Switch the chat to this provider when the message leaves the queue, then run the message
   * there. Requires `activeTurnBehavior: "queue"`. Set the mode with `modeId`, not `sessionMode`.
   */
  providerSwitch?: AgentProviderSwitchTarget;
  images?: Array<{ data: string; mimeType: string }>;
  attachments?: SendAgentMessageRequest["attachments"];
}

export interface SwitchAgentProviderOptions extends AgentProviderSwitchTarget {
  /** What to do with a running turn. Defaults to `"reject"`. */
  activeTurnBehavior?: "reject" | "interrupt";
}

export interface SwitchAgentProviderResult {
  agent: AgentSnapshotPayload;
}

// COMPAT(legacyCompoundProviderSwitch): added in v0.23.0, remove with
// `switchAgentProviderAndSendLegacy` after 2027-06-27.
export interface LegacySwitchAgentProviderAndSendOptions extends AgentProviderSwitchTarget {
  text: string;
  messageId?: string;
  images?: Array<{ data: string; mimeType: string }>;
  attachments?: AgentProviderSwitchRequest["attachments"];
  /** Wait in the host's message queue and switch after the running turn ends. */
  activeTurnBehavior?: "queue";
}

export interface LegacySwitchAgentProviderAndSendResult {
  agent?: AgentSnapshotPayload;
  /** Set when the host queued the switch instead of running it. */
  deliveryStatus?: "queued";
}

/** Thrown when the connected host does not advertise the feature a call needs. */
export class HostFeatureUnsupportedError extends Error {
  constructor(
    /** The `server_info.features` flag the host lacks. */
    readonly feature: string,
    message: string,
  ) {
    super(message);
    this.name = "HostFeatureUnsupportedError";
  }
}

/** Request controls for one RPC. */
export interface DaemonRequestOptions {
  requestId?: string;
  timeout?: number;
}

export class AgentProviderSwitchError extends Error {
  constructor(
    message: string,
    readonly agent?: AgentSnapshotPayload,
  ) {
    super(message);
    this.name = "AgentProviderSwitchError";
  }
}

type AgentConfigOverrides = Partial<Omit<AgentSessionConfig, "provider" | "cwd">>;

export interface CreateAgentRequestOptions extends AgentConfigOverrides {
  agentId?: string;
  onEvent?: (snapshot: CreationSnapshot) => void;
  config?: AgentSessionConfig;
  provider?: AgentProvider;
  cwd?: string;
  env?: CreateAgentRequestMessage["env"];
  workspaceId?: string;
  callerAgentId?: string;
  initialPrompt?: string;
  idempotencyKey?: string;
  clientMessageId?: string;
  outputSchema?: Record<string, unknown>;
  images?: CreateAgentRequestMessage["images"];
  attachments?: CreateAgentRequestMessage["attachments"];
  worktree?: CreateAgentRequestMessage["worktree"];
  autoArchive?: CreateAgentRequestMessage["autoArchive"];
  /** Creates a background agent. A workspace this request creates inherits it. */
  background?: CreateAgentRequestMessage["background"];
  singletonKey?: CreateAgentRequestMessage["singletonKey"];
  requestId?: string;
  labels?: Record<string, string>;
  /** Plugin-owned data stored on the agent. Needs a host with `entityMetadata`. */
  metadata?: CreateAgentRequestMessage["metadata"];
}

export interface CreateWorkspaceRequestOptions {
  source: WorkspaceCreateRequest["source"];
  title?: string;
  /** Plugin-owned data stored on the workspace. Needs a host with `entityMetadata`. */
  metadata?: WorkspaceCreateRequest["metadata"];
  /** Workspace discovery visibility; contents retain normal durability. */
  background?: boolean;
  callerAgentId?: string;
  idempotencyKey?: string;
  workspaceId?: string;
  agent?: Omit<
    CreateAgentRequestOptions,
    "workspaceId" | "onEvent" | "worktree" | "idempotencyKey" | "requestId" | "singletonKey"
  >;
  onEvent?: (snapshot: CreationSnapshot) => void;
  firstAgentContext?: WorkspaceCreateRequest["firstAgentContext"];
  requestId?: string;
}

type CheckoutStatusPayload = CheckoutStatusResponse["payload"];
type BranchSuggestionsPayload = BranchSuggestionsResponse["payload"];
type DirectorySuggestionsPayload = DirectorySuggestionsResponse["payload"];
type WorkspaceCreatePayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.create.response" }
>["payload"];
type FileExplorerPayload = FileExplorerResponse["payload"];
export type FileExplorerDirectoryPayload = NonNullable<FileExplorerPayload["directory"]>;
export interface FileReadResult {
  bytes: Uint8Array;
  mime: string;
  size: number;
  path: string;
  kind: "text" | "image" | "binary";
  modifiedAt: string;
  revision?: string;
}
export interface FileUploadInput {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array | ArrayBuffer;
  modifiedAt?: string;
  requestId?: string;
  chunkSize?: number;
}
export type FileUploadResult = FileUploadResponse["payload"];
export type ListProviderControlsPayload = ProviderControlsListResponseMessage["payload"];
type ListProviderModelsPayload = ListProviderModelsResponseMessage["payload"];
type ListProviderModesPayload = ListProviderModesResponseMessage["payload"];
type GetProvidersSnapshotPayload = GetProvidersSnapshotResponseMessage["payload"];
type RefreshProvidersSnapshotPayload = RefreshProvidersSnapshotResponseMessage["payload"];
type ProviderDiagnosticPayload = ProviderDiagnosticResponseMessage["payload"];
type ProviderInstanceSecretsSetPayload = ProviderInstanceSecretsSetResponseMessage["payload"];
type ProviderInstallationInspectPayload = ProviderInstallationInspectResponseMessage["payload"];
type ProviderInstallationCheckUpdatesPayload =
  ProviderInstallationCheckUpdatesResponseMessage["payload"];
type ProviderInstallationUpdatePayload = Extract<
  SessionOutboundMessage,
  { type: "provider.installation.update.response" }
>["payload"];
interface UsageListReportsPayload {
  requestId: string;
  reports: UsageReportEntry[];
}
type DaemonStatusPayload = DaemonGetStatusResponse["payload"];
type DiagnosticsPayload = DiagnosticsResponse["payload"];
type ReadProjectConfigPayload = Extract<
  SessionOutboundMessage,
  { type: "read_project_config_response" }
>["payload"];
type WriteProjectConfigPayload = Extract<
  SessionOutboundMessage,
  { type: "write_project_config_response" }
>["payload"];

type ListCommandsPayload = ListCommandsResponse["payload"];
type ListCommandsDraftConfig = Pick<
  AgentSessionConfig,
  "provider" | "cwd" | "modeId" | "model" | "thinkingOptionId" | "featureValues" | "providerOptions"
>;
export interface WriteProjectConfigInput {
  repoRoot: string;
  config: RenConfigRaw;
  expectedRevision: RenConfigRevision | null;
  requestId?: string;
}
interface LegacyListCommandsOptions {
  requestId?: string;
  draftConfig?: ListCommandsDraftConfig;
}
type ListCommandsOptions =
  | (LegacyListCommandsOptions & { agentId: string })
  | (LegacyListCommandsOptions & { agentId?: undefined; draftConfig: ListCommandsDraftConfig });
type DictationFinishAcceptedPayload = Extract<
  SessionOutboundMessage,
  { type: "dictation_stream_finish_accepted" }
>["payload"];
type AgentPermissionResolvedPayload = AgentPermissionResolvedMessage["payload"];
type ListTerminalsPayload = ListTerminalsResponse["payload"];
type CreateTerminalPayload = CreateTerminalResponse["payload"];
export type RenameTerminalResult = z.infer<typeof RenameTerminalResponseSchema>["payload"];
type SubscribeTerminalPayload = SubscribeTerminalResponse["payload"];
type KillTerminalPayload = KillTerminalResponse["payload"];
type CaptureTerminalPayload = CaptureTerminalResponse["payload"];
type ScheduleCreatePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/create/response" }
>["payload"];
type ScheduleListPayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/list/response" }
>["payload"];
type ScheduleInspectPayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/inspect/response" }
>["payload"];
type SchedulePausePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/pause/response" }
>["payload"];
type ScheduleResumePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/resume/response" }
>["payload"];
type ScheduleDeletePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/delete/response" }
>["payload"];
type ScheduleRunOncePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/run-once/response" }
>["payload"];
type ScheduleUpdatePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/update/response" }
>["payload"];
export type FetchAgentTimelinePayload = FetchAgentTimelineResponseMessage["payload"];
export type AgentForkContextPayload = AgentForkContextResponseMessage["payload"];

export type FetchAgentTimelineDirection = FetchAgentTimelinePayload["direction"];
export type FetchAgentTimelineProjection = FetchAgentTimelinePayload["projection"];
export type FetchAgentTimelineCursor = NonNullable<FetchAgentTimelinePayload["startCursor"]>;
export interface FetchAgentOptions {
  agentId: string;
  requestId?: string;
  timeout?: number;
}
type LegacyFetchAgentOptions = Omit<FetchAgentOptions, "agentId">;
export interface FetchAgentTimelineOptions {
  /**
   * Extends `tail` and `before` pages back toward the start of the oldest turn reached, within the
   * host's page budget. A large turn can span multiple pages. Older hosts retain item-based paging.
   */
  wholeTurns?: boolean;
  direction?: FetchAgentTimelineDirection;
  cursor?: FetchAgentTimelineCursor;
  limit?: number;
  projection?: FetchAgentTimelineProjection;
  mergeWindow?: boolean;
  requestId?: string;
  timeout?: number;
  signal?: AbortSignal;
}

export interface AgentTimelineSearchOptions extends DaemonRequestOptions {
  agentId: string;
  query: string;
  cursor?: number;
}

export type AgentTimelineSearchPayload = Extract<
  SessionOutboundMessage,
  { type: "agent.timeline.search.response" }
>["payload"];

export type AgentTimelinePromptIndexPayload = Extract<
  SessionOutboundMessage,
  { type: "agent.timeline.list_prompts.response" }
>["payload"];

export type ProviderSubagentListPayload = Extract<
  SessionOutboundMessage,
  { type: "agent.provider_subagents.list.response" }
>["payload"];
export type ProviderSubagentsArchivePayload = Extract<
  SessionOutboundMessage,
  { type: "agent.provider_subagents.archive.response" }
>["payload"];
export type ProviderSubagentTimelinePayload = Extract<
  SessionOutboundMessage,
  { type: "agent.provider_subagents.timeline.get.response" }
>["payload"];
export interface FetchProviderSubagentTimelineOptions {
  direction?: ProviderSubagentTimelinePayload["direction"];
  cursor?: FetchAgentTimelineCursor;
  limit?: number;
  requestId?: string;
  timeout?: number;
}

// COMPAT(daemon-client-object-options): added in v0.1.102; remove after
// 2026-12-29 once SDK callers have migrated to object parameters.
function normalizeFetchAgentOptions(
  input: FetchAgentOptions | string,
  legacyOptions?: LegacyFetchAgentOptions | string,
): FetchAgentOptions {
  if (typeof input !== "string") {
    return input;
  }
  if (typeof legacyOptions === "string") {
    return { agentId: input, requestId: legacyOptions };
  }
  return { agentId: input, ...legacyOptions };
}

function normalizeListCommandsOptions(
  input: ListCommandsOptions | string,
  legacyOptions?: LegacyListCommandsOptions | string,
): ListCommandsOptions {
  if (typeof input !== "string") {
    return input;
  }
  if (typeof legacyOptions === "string") {
    return { agentId: input, requestId: legacyOptions };
  }
  return { agentId: input, ...legacyOptions };
}
export interface AgentForkContextOptions extends DaemonRequestOptions {
  boundaryCursor?: FetchAgentTimelineCursor;
  boundaryMessageId?: string;
  portable?: boolean;
}

type AgentRefreshedStatusPayload = z.infer<typeof AgentRefreshedStatusPayloadSchema>;
type RestartRequestedStatusPayload = z.infer<typeof RestartRequestedStatusPayloadSchema>;
type ShutdownRequestedStatusPayload = z.infer<typeof ShutdownRequestedStatusPayloadSchema>;
export interface ShutdownServerOptions {
  requestId?: string;
  timeout?: number;
  // Leave terminals running for the next daemon. Only daemons advertising
  // `features.terminalsSurviveRestart` honor it; check before sending.
  keepTerminals?: boolean;
}
export interface DaemonStatusOptions {
  includeProviders?: boolean;
  forceRefresh?: boolean;
  requestId?: string;
  timeout?: number;
}
type FetchAgentsPayload = Extract<
  SessionOutboundMessage,
  { type: "fetch_agents_response" }
>["payload"];
type FetchAgentsRequest = Extract<SessionInboundMessage, { type: "fetch_agents_request" }>;
export type FetchAgentsOptions = Omit<FetchAgentsRequest, "type" | "requestId"> & {
  signal?: AbortSignal;
  requestId?: string;
  timeout?: number;
};
export type FetchAgentsEntry = FetchAgentsPayload["entries"][number];
export type FetchAgentsPageInfo = FetchAgentsPayload["pageInfo"];
type FetchAgentHistoryPayload = Extract<
  SessionOutboundMessage,
  { type: "fetch_agent_history_response" }
>["payload"];
type FetchAgentHistoryRequest = Extract<
  SessionInboundMessage,
  { type: "fetch_agent_history_request" }
>;
export type FetchAgentHistoryOptions = Omit<FetchAgentHistoryRequest, "type" | "requestId"> & {
  requestId?: string;
};
export type FetchAgentHistoryEntry = FetchAgentHistoryPayload["entries"][number];
export type FetchAgentHistoryPageInfo = FetchAgentHistoryPayload["pageInfo"];
type FetchRecentProviderSessionsPayload = Extract<
  SessionOutboundMessage,
  { type: "fetch_recent_provider_sessions_response" }
>["payload"];
type FetchRecentProviderSessionsRequest = Extract<
  SessionInboundMessage,
  { type: "fetch_recent_provider_sessions_request" }
>;
export type FetchRecentProviderSessionsOptions = Omit<
  FetchRecentProviderSessionsRequest,
  "type" | "requestId"
> & {
  requestId?: string;
  timeout?: number;
};
export type FetchRecentProviderSessionEntry = FetchRecentProviderSessionsPayload["entries"][number];
type FetchWorkspacesPayload = Extract<
  SessionOutboundMessage,
  { type: "fetch_workspaces_response" }
>["payload"];
type FetchWorkspacesRequest = Extract<SessionInboundMessage, { type: "fetch_workspaces_request" }>;
export type FetchWorkspacesOptions = Omit<FetchWorkspacesRequest, "type" | "requestId"> & {
  signal?: AbortSignal;
  requestId?: string;
};
export type FetchWorkspacesEntry = FetchWorkspacesPayload["entries"][number];
export type FetchWorkspacesPageInfo = FetchWorkspacesPayload["pageInfo"];
export type WorkspaceLabelListPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.list.response" }
>["payload"];
export type WorkspaceLabelAssignmentPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.assignment.set.response" }
>["payload"];
export type WorkspaceLabelUpdatePayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.update.response" }
>["payload"];
export type WorkspaceLabelDeletePayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.delete.response" }
>["payload"];
export type WorkspaceLabelDeleteInspectPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.delete.inspect.response" }
>["payload"];
export type ProjectListPayload = Extract<
  SessionOutboundMessage,
  { type: "project.list.response" }
>["payload"];
type ProjectListRequest = Extract<SessionInboundMessage, { type: "project.list.request" }>;
export type ProjectListOptions = Omit<ProjectListRequest, "type" | "requestId"> & {
  requestId?: string;
};
export interface CreateScheduleOptions {
  prompt: string;
  name?: string | null;
  cadence: {
    type: "cron";
    expression: string;
    timezone?: string;
  };
  target:
    | {
        type: "agent";
        agentId: string;
      }
    | {
        type: "new-agent";
        config: {
          provider: AgentProvider;
          cwd: string;
          modeId?: string;
          model?: string;
          thinkingOptionId?: string;
          archiveOnFinish?: boolean;
          isolation?: "local" | "worktree";
          title?: string | null;
          providerOptions?: AgentSessionConfig["providerOptions"];
          systemPrompt?: string;
          mcpServers?: AgentSessionConfig["mcpServers"];
        };
      };
  maxRuns?: number;
  expiresAt?: string;
  runOnCreate?: boolean;
  requestId?: string;
  timeout?: number;
}
export interface InspectScheduleOptions {
  id: string;
  requestId?: string;
  timeout?: number;
}
export interface UpdateScheduleNewAgentConfig {
  provider?: string;
  model?: string | null;
  modeId?: string | null;
  thinkingOptionId?: string | null;
  archiveOnFinish?: boolean;
  isolation?: "local" | "worktree";
  cwd?: string;
  providerOptions?: AgentSessionConfig["providerOptions"] | null;
  systemPrompt?: string | null;
}
export interface UpdateScheduleOptions {
  id: string;
  name?: string | null;
  prompt?: string;
  cadence?: {
    type: "cron";
    expression: string;
    timezone?: string;
  };
  newAgentConfig?: UpdateScheduleNewAgentConfig;
  maxRuns?: number | null;
  expiresAt?: string | null;
  requestId?: string;
  timeout?: number;
}
export interface RenameTerminalInput {
  terminalId: string;
  title: string;
  requestId?: string;
  timeout?: number;
}
type OpenProjectPayload = OpenProjectResponseMessage["payload"];
type ProjectAddPayload = ProjectAddResponse["payload"];
type ProjectAddedPayload = ProjectAddPayload & {
  project: NonNullable<ProjectAddPayload["project"]>;
  error: null;
};
export type ProjectCreateDirectoryPayload = ProjectCreateDirectoryResponse["payload"];
export type WorkspaceGithubSearchRepositoriesPayload =
  WorkspaceGithubSearchRepositoriesResponse["payload"];
type ProjectGithubClonePayload = ProjectGithubCloneResponse["payload"];
type ArchiveWorkspacePayload = ArchiveWorkspaceResponseMessage["payload"];

export interface FetchAgentResult {
  agent: AgentSnapshotPayload;
  project: ProjectPlacementPayload | null;
}

export interface WaitForFinishResult {
  status: "idle" | "error" | "permission" | "timeout";
  final: AgentSnapshotPayload | null;
  error: string | null;
  lastMessage: string | null;
}

interface Waiter<T> {
  predicate: (msg: SessionOutboundMessage) => T | null;
  resolve(value: T): void;
  reject(error: Error): void;
  timeoutHandle: ReturnType<typeof setTimeout> | null;
  requestId?: string;
  submitted: boolean;
}

interface WaitHandle<T> {
  promise: Promise<T>;
  cancel: (error: Error) => void;
}

interface WaitOptions {
  skipQueue?: boolean;
  requestId?: string;
  requestType?: SessionInboundMessage["type"];
}

interface CorrelatedResponseIdentity {
  requestId: string;
  responseType?: string;
}

interface PendingBinaryFileRead {
  maxBytes?: number;
  cwd: string;
  path: string;
}

interface BinaryFileTransferState extends PendingBinaryFileRead, FileReadBuffer {
  mime: string;
  encoding: Extract<
    FileTransferFrame,
    { opcode: typeof FileTransferOpcode.FileBegin }
  >["metadata"]["encoding"];
  modifiedAt: string;
  revision?: string;
}

type RpcWaitResult<T> = { kind: "ok"; value: T } | { kind: "error"; error: DaemonRpcError };
type GetDaemonConfigResponse = Extract<
  SessionOutboundMessage,
  { type: "get_daemon_config_response" }
>;
type SetDaemonConfigResponse = Extract<
  SessionOutboundMessage,
  { type: "set_daemon_config_response" }
>;
type CorrelatedResponseMessage =
  | Extract<SessionOutboundMessage, { payload: { requestId: string } }>
  | Extract<SessionOutboundMessage, { type: "terminals_changed" }>
  | GetDaemonConfigResponse
  | SetDaemonConfigResponse;
type CorrelatedResponseType = CorrelatedResponseMessage["type"];
type CorrelatedResponsePayloads = {
  [Message in CorrelatedResponseMessage as Message["type"]]: Message["payload"];
};
type CorrelatedResponsePayload<TType extends CorrelatedResponseType> =
  CorrelatedResponsePayloads[TType];
export type AgentBackgroundWorkListPayload =
  CorrelatedResponsePayload<"agent.background_work.list.response">;
export type AgentBackgroundWorkItem = AgentBackgroundWorkListPayload["items"][number];
export type AgentQueueItem = QueuedAgentMessagePayload;
export interface AgentQueueListResult {
  held: boolean;
  items: AgentQueueItem[];
}
export type AgentQueueStore = SyncStore<CollectionState<AgentQueueItem, { held: boolean }>>;
export type AgentQueueWithdrawPayload = CorrelatedResponsePayload<"agent.queue.withdraw.response">;
export type AgentQueueWithdrawResult =
  | { withdrawn: true; item: AgentQueueItem }
  | { withdrawn: false; reason: "not_found" | "already_dispatching" };
export type AgentQueuePromotePayload = CorrelatedResponsePayload<"agent.queue.promote.response">;
export type AgentQueuePromoteResult =
  | { promoted: true; dispatchedIds?: string[] }
  | { promoted: false; reason: "not_found" | "already_dispatching" };

export class DaemonRpcError extends Error {
  readonly requestId: string;
  readonly requestType?: string;
  readonly code?: string;
  readonly serverId?: string;
  readonly userMessage: string;

  constructor(params: {
    requestId: string;
    error: string;
    requestType?: string;
    code?: string;
    serverId?: string;
  }) {
    super(params.error);
    this.name = "DaemonRpcError";
    this.requestId = params.requestId;
    this.requestType = params.requestType;
    this.code = params.code;
    this.serverId = params.serverId;
    this.userMessage = params.error;
    // `message` is what people read. Logs print the stack, so it says which request failed.
    this.stack = stackWithRequest(this);
  }
}

/**
 * The host's sentence followed by the request it refused, for logs and diagnostic reports. People are
 * shown `message`, which is the sentence alone.
 */
export function describeDaemonRpcError(error: DaemonRpcError): string {
  return [
    error.message,
    error.requestType && `requestType=${error.requestType}`,
    error.code && `code=${error.code}`,
  ]
    .filter(Boolean)
    .join(" ");
}

function stackWithRequest(error: DaemonRpcError): string {
  const stack = error.stack ?? "";
  const header = `${error.name}: ${describeDaemonRpcError(error)}`;
  // V8 and Hermes open the stack with the name and message, JavaScriptCore with a call frame.
  if (!stack.startsWith(`${error.name}:`) && !stack.startsWith(`${error.name}\n`)) {
    return `${header}\n${stack}`;
  }
  const messageEnd = stack.indexOf(error.message, error.name.length) + error.message.length;
  const frames = stack.indexOf("\n", messageEnd);
  return frames === -1 ? header : header + stack.slice(frames);
}

export interface RemoveProjectOptions {
  force?: boolean;
  requestId?: string;
  /** Waits without a deadline when omitted. */
  timeout?: number;
}

export class ProjectAddError extends Error {
  /** The host's own reason, or null when it gave none. */
  readonly reason: string | null;
  readonly errorCode: NonNullable<ProjectAddPayload["errorCode"]> | null;

  constructor(input: {
    reason: string | null;
    errorCode: NonNullable<ProjectAddPayload["errorCode"]> | null;
  }) {
    super(input.reason ?? "Project creation failed");
    this.name = "ProjectAddError";
    this.reason = input.reason;
    this.errorCode = input.errorCode;
  }
}

export class ProjectRemoveBlockedError extends Error {
  readonly projectId: string;
  readonly blocked: ProjectRemoveBlockedWorkspace[];
  readonly removedWorkspaceIds: string[];

  constructor(
    message: string,
    input: {
      projectId: string;
      blocked: ProjectRemoveBlockedWorkspace[];
      removedWorkspaceIds: string[];
    },
  ) {
    super(message);
    this.name = "ProjectRemoveBlockedError";
    this.projectId = input.projectId;
    this.blocked = input.blocked;
    this.removedWorkspaceIds = input.removedWorkspaceIds;
  }
}

class DaemonProtocolError extends Error {
  readonly requestId: string;
  readonly responseType?: string;
  readonly code = "invalid_response";

  constructor(identity: CorrelatedResponseIdentity) {
    const responseLabel = identity.responseType ?? "unknown response";
    super(`Response validation failed for ${responseLabel}`);
    this.name = "DaemonProtocolError";
    this.requestId = identity.requestId;
    this.responseType = identity.responseType;
  }
}

class PingTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Ping timed out (${timeoutMs}ms)`);
    this.name = "PingTimeoutError";
  }
}

function toTimeoutError(error: unknown, label: string, timeoutMs: number): Error {
  if (error instanceof PingTimeoutError) {
    return new Error(`${label} timed out (${timeoutMs}ms)`);
  }
  return error instanceof Error ? error : new Error(String(error));
}

interface ConnectionAttempt {
  startedAt: number;
  timeout: ReturnType<typeof setTimeout> | null;
}

/** What a device proof signs over. */
interface DeviceProofChallenge {
  serverId: string;
  daemonPublicKeyB64: string;
  nonce: string;
}

/** The key one hello carries. */
interface HelloDeviceKey {
  keypair: DeviceKeypair;
  /** The daemon the key is for; null until the challenge names it. */
  serverId: string | null;
  /** A new key for redeeming an invitation. */
  enrolling: boolean;
}

const DEFAULT_RECONNECT_BASE_DELAY_MS = 1500;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 30000;
const FOREGROUND_STALE_CONNECT_MS = 3_000;
const DEFAULT_SESSION_RPC_TIMEOUT_MS = 60_000;
// Allow the daemon's 120-second run-start wait to finish and return its result.
const SEND_AGENT_MESSAGE_TIMEOUT_MS = 150_000;
// The daemon allows 90s per provider; retain its result through the delivery margin.
const RECENT_PROVIDER_SESSIONS_TIMEOUT_MS = 100_000;
const REOPEN_AGENT_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const LIVENESS_HEARTBEAT_INTERVAL_MS = 10_000;
const LIVENESS_HEARTBEAT_TIMEOUT_MS = 7_500;
// Window of each check after the app returns to the foreground. A socket that silently died
// while the app was suspended stays OPEN and accepts sends, so only inbound frames prove it.
const FOREGROUND_LIVENESS_TIMEOUT_MS = 1_500;
// A foreground window whose timer fires this much later than scheduled (wall clock) spanned
// another suspension or a blocked JS thread, so its silence is no evidence either way.
const SUSPENDED_WINDOW_SLACK_MS = 500;
const LIVENESS_FAILURE_RECONNECT_THRESHOLD = 2;

/** Default timeout for waiting for connection before sending queued messages */
const DEFAULT_SEND_QUEUE_TIMEOUT_MS = DEFAULT_SESSION_RPC_TIMEOUT_MS;
const DEFAULT_DICTATION_START_TIMEOUT_MS = 30_000;
const DEFAULT_DICTATION_FINISH_ACCEPT_TIMEOUT_MS = DEFAULT_SESSION_RPC_TIMEOUT_MS;
const DEFAULT_DICTATION_FINISH_FALLBACK_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_DICTATION_FINISH_TIMEOUT_GRACE_MS = 5000;
const DEFAULT_DICTATION_FINISH_MAX_TIMEOUT_MS = 30 * 60 * 1000;

export interface DictationStreamErrorOptions {
  retryable: boolean;
  reasonCode?: string;
  missingModelIds?: string[];
  cause?: unknown;
}

export class DictationStreamError extends Error {
  readonly retryable: boolean;
  readonly reasonCode?: string;
  readonly missingModelIds?: string[];

  constructor(message: string, options: DictationStreamErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "DictationStreamError";
    this.retryable = options.retryable;
    if (options.reasonCode !== undefined) {
      this.reasonCode = options.reasonCode;
    }
    if (options.missingModelIds !== undefined) {
      this.missingModelIds = [...options.missingModelIds];
    }
  }
}

export interface StartDictationStreamOptions {
  timeoutMs?: number;
}

function isWaiterTimeoutError(error: unknown): error is DaemonConnectionError {
  return error instanceof DaemonConnectionError && error.code === "DAEMON_REQUEST_TIMEOUT";
}

function toDictationStreamError(error: unknown): unknown {
  if (error instanceof DictationStreamError) {
    return error;
  }
  if (
    isWaiterTimeoutError(error) ||
    (error instanceof DaemonConnectionError && error.code === "DAEMON_CONNECTION_LOST")
  ) {
    return new DictationStreamError(error.message, {
      retryable: true,
      cause: error,
    });
  }
  return error;
}

function normalizeClientId(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function binaryFileKind(mime: string, encoding: string): FileReadResult["kind"] {
  if (mime.startsWith("image/")) {
    return "image";
  }
  if (encoding === "utf-8" || mime.startsWith("text/") || mime === "application/json") {
    return "text";
  }
  return "binary";
}

function concatByteChunks(chunks: Uint8Array[], size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

const transportFrameEncoder = new TextEncoder();

function assertTransportFrameFits(frame: string | Uint8Array | ArrayBuffer): void {
  if (typeof frame !== "string") {
    if (frame.byteLength > MAX_WEBSOCKET_MESSAGE_BYTES)
      throw messageTooLargeError(frame.byteLength, MAX_WEBSOCKET_MESSAGE_BYTES);
    return;
  }
  // UTF-8 needs at most three bytes per UTF-16 unit, so only a string near the limit is measured.
  if (frame.length * 3 <= MAX_WEBSOCKET_MESSAGE_BYTES) return;
  const size = transportFrameEncoder.encode(frame).byteLength;
  if (size > MAX_WEBSOCKET_MESSAGE_BYTES)
    throw messageTooLargeError(size, MAX_WEBSOCKET_MESSAGE_BYTES);
}

function hashForLog(value: string): string {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }
  return `h_${Math.abs(hash).toString(16)}`;
}

function resolveLogServerId(url: string): string | null {
  let parsedUrl: URL | null = null;
  try {
    parsedUrl = new URL(url);
  } catch {
    return null;
  }
  return normalizeClientId(parsedUrl.searchParams.get("serverId")) ?? (parsedUrl.host || null);
}

function toReasonCode(reason: string | null | undefined): string | null {
  if (!reason) {
    return null;
  }
  const normalized = reason.toLowerCase();
  if (normalized.includes("timed out")) {
    return "connect_timeout";
  }
  if (normalized.includes("disposed")) {
    return "disposed";
  }
  if (normalized.includes("client closed")) {
    return "client_closed";
  }
  if (normalized.includes("transport")) {
    return "transport_error";
  }
  if (normalized.includes("failed to connect")) {
    return "connect_failed";
  }
  return "unknown";
}

interface PendingSend {
  send: () => void | Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  timeoutHandle: ReturnType<typeof setTimeout>;
}

interface PingProbe {
  promise: Promise<number>;
  resolve: (value: number) => void;
  reject: (error: Error) => void;
  timeoutHandle: ReturnType<typeof setTimeout>;
  startedAt: number;
  // Wall clock, which keeps running while the OS has JS suspended; perfNow may not.
  startedAtWallMs: number;
  receivedActivity: boolean;
  lastActivityAt: number | null;
  role: PingProbeRole;
}

// Who started the probe. A "heartbeat" probe runs the regular cadence. A
// "foreground" probe is the check that ensureConnected({ verify }) runs after the app
// resumes: two short windows, then reconnect at once.
type PingProbeRole = "heartbeat" | "foreground";

export function supportsUsageReports(features: ServerInfoStatusPayload["features"]): boolean {
  return features?.usageSources === true;
}

/** A usage list selects one agent's accounts or some report IDs, not both. */
export function assertOneUsageSelector(
  options: { agentId?: string; reportIds?: string[] } | undefined,
): void {
  if (options?.agentId !== undefined && options.reportIds !== undefined)
    throw new Error("agentId and reportIds cannot be combined");
}

export class TerminalKeepUnsupportedError extends Error {
  readonly code = "TERMINALS_KEEP_UNSUPPORTED";
  // Own fields reach the CLI's JSON error output, which desktop reads.
  readonly version: string | null;

  constructor(target: string, version: string | null) {
    super(
      `The daemon at ${target}${version ? ` (v${version})` : ""} closes terminals when it stops. Update it first, or run \`ren-daemon daemon stop\` to stop it and close them.`,
    );
    this.name = "TerminalKeepUnsupportedError";
    this.version = version;
  }
}

/**
 * Gate for an explicit "keep terminals" stop. Older daemons drop `keepTerminals` and close the
 * terminals anyway, so read the capability on the connection that will carry the shutdown and
 * refuse before sending it.
 */
// COMPAT(terminalsSurviveRestart): added in v0.12.0, remove gate after 2027-04-21.
export function requireTerminalKeepCapability(
  client: Pick<DaemonClientCore, "hostFeatures" | "getLastServerInfoMessage">,
  target: string,
): void {
  if (client.hostFeatures()?.terminalsSurviveRestart !== true) {
    const version = client.getLastServerInfoMessage()?.version ?? null;
    throw new TerminalKeepUnsupportedError(target, version);
  }
}

function buildFetchAgentsRequest(
  options: FetchAgentsOptions | undefined,
  requestId: string,
  codec: DaemonProtocolCodec,
): SessionInboundMessage {
  return codec.parseInbound({
    type: "fetch_agents_request",
    requestId,
    ...(options?.scope ? { scope: options.scope } : {}),
    ...(options?.filter ? { filter: options.filter } : {}),
    ...(options?.order ? { order: options.order } : {}),
    ...(options?.sort ? { sort: options.sort } : {}),
    ...(options?.page ? { page: options.page } : {}),
    ...(options?.subscribe ? { subscribe: options.subscribe } : {}),
    ...(options?.includeBackground !== undefined
      ? { includeBackground: options.includeBackground }
      : {}),
  });
}

/** Callers can pass a wider object, whose other fields would change what the request does. */
function pickProviderSwitchTarget(target: AgentProviderSwitchTarget): AgentProviderSwitchTarget {
  const { provider, model, modeId, thinkingOptionId, providerOptions } = target;
  return {
    provider,
    ...(model !== undefined ? { model } : {}),
    ...(modeId !== undefined ? { modeId } : {}),
    ...(thinkingOptionId !== undefined ? { thinkingOptionId } : {}),
    ...(providerOptions !== undefined ? { providerOptions } : {}),
  };
}

export class DaemonClientCore {
  private readonly codec: DaemonProtocolCodec = leanProtocolCodec;
  private readonly providerSnapshotUpdates = new ProviderSnapshotUpdates({
    active: (message) => this.owned.owns(message),
    fetch: (cwd) => this.requestProvidersSnapshot({ cwd }),
    emit: (message) => this.deliverSessionMessage(message),
    failed: (error) => this.logger.error({ err: error }, "Failed to resolve provider snapshot"),
  });
  private readonly owned = new OwnedSubscriptions({
    release: async (subscriptionId) => {
      if (!this.isConnected) return;
      const transport = this.transport;
      try {
        await this.sendCorrelatedSessionRequest({
          message: { type: "subscription.release.request", subscriptionId },
          responseType: "subscription.release.response",
        });
      } catch (error) {
        // close() rejects in-flight requests after dropping the transport. That failure says
        // nothing about a live connection, and rethrowing it would abort close() midway.
        if (this.transport !== transport) return;
        this.disposeTransport(1001, "Subscription release failed");
        this.scheduleReconnect({ reason: "Subscription release failed" });
        throw error;
      }
    },
    failed: (error) => this.logger.error({ err: error }, "Subscription failed"),
  });
  private readonly syncStores: SyncedStoreRegistry;
  /**
   * A synced resource partition. Collections fold themselves; streams take a reducer. The store is
   * inert until subscribed and shares one host subscription with every store of the same key.
   */
  readonly sync: SyncedStoreRegistry["store"];
  /** The current state of a synced resource partition, without keeping a subscription. */
  readonly readSync: SyncedStoreRegistry["read"];
  /** Resets active synced partitions and restarts live subscriptions (e.g. on account switch). */
  readonly resetSyncPartitions: SyncedStoreRegistry["resetPartitions"];
  private transport: DaemonTransport | null = null;
  private frameTransport: FrameTransport | null = null;
  private helloAuth: HelloAuth;
  private pendingInvite: string | undefined;
  /**
   * The key sent in this attempt's hello. `serverId` is the daemon the key belongs to, or null for a
   * key made before the daemon said who it is.
   */
  private helloDeviceKey: HelloDeviceKey | null = null;
  private tookNewLogin = false;
  /** Kept across attempts, so a retried invitation carries the key it was first sent with. */
  private enrollmentKeypair: DeviceKeypair | null = null;
  /** The serverId the daemon at this URL last named in a challenge. */
  private endpointServerId: string | null = null;
  /** Set once a connect attempt has reopened to send a daemon's saved key. */
  private retriedWithHostKey = false;
  private sentDeviceAuthHello = false;
  private sentInviteInHello = false;
  private signedChallengeServerId: string | null = null;
  private transportCleanup: Array<() => void> = [];
  private rawMessageListeners: Set<(message: SessionOutboundMessage) => void> = new Set();
  private messageHandlers: Map<
    SessionOutboundMessage["type"],
    Set<(message: SessionOutboundMessage) => void>
  > = new Map();
  private eventListeners: Set<DaemonEventHandler> = new Set();
  private waiters: Set<Waiter<unknown>> = new Set();
  private checkoutStatusInFlight: Map<string, Promise<CheckoutStatusPayload>> = new Map();
  private connectionListeners: Set<(status: ConnectionState) => void> = new Set();
  private reconnectDisabledListeners: Set<() => void> = new Set();
  private connectionGeneration = 0;
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private connectionAttempt: ConnectionAttempt | null = null;
  private pendingGenericTransportErrorTimeout: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private shouldReconnect = true;
  private connectPromise: Promise<void> | null = null;
  private connectResolve: (() => void) | null = null;
  private connectReject: ((error: Error) => void) | null = null;
  private lastErrorValue: string | null = null;
  private destinationServerId: string | undefined;
  private connectionFailure: Error | undefined;
  private helloRejectionValue: DaemonHelloRejection | null = null;
  private connectionState: ConnectionState = { status: "idle" };
  private readonly diffStreams = new DiffStreamRouter({
    modern: (compare) =>
      this.observe(
        "diff.subscribe.response",
        { type: "diff.subscribe.request", ...compare },
        {
          validateSnapshot: (payload) => {
            if (payload.error) throw new DiffSubscriptionError(payload.error);
          },
        },
      ),
    supportsSummary: () => this.hostFeatures()?.renDiffSummary === true,
    failed: (error) => this.logger.error({ err: error }, "Diff observer failed"),
  });
  private readonly terminalStreams = new TerminalStreamRouter();
  private pendingBinaryFileReads = new Map<string, PendingBinaryFileRead>();
  private activeBinaryFileTransfers = new Map<string, BinaryFileTransferState>();
  private completedBinaryFileReads = new Map<string, FileReadResult>();
  private logger: Logger;
  private pendingSendQueue: PendingSend[] = [];
  private readonly logServerId: string | null;
  private readonly logClientIdHash: string;
  private readonly logGeneration: number | null;
  private lastServerInfoMessage: ServerInfoStatusPayload | null = null;
  private pingProbe: PingProbe | null = null;
  private livenessHeartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private consecutiveLivenessFailures = 0;

  constructor(private config: DaemonClientConfig) {
    this.syncStores = new SyncedStoreRegistry({
      host: {
        // Synced resources are generic over their message names; their wire schemas validate them.
        request: (message, responseType, options) =>
          this.sendCorrelatedSessionRequest({
            requestId: options?.requestId,
            timeout: options?.timeout,
            message: message as unknown as SessionInboundMessage,
            responseType: responseType as CorrelatedResponseType,
          }) as unknown as Promise<SyncResponse>,
        observe: (request) => this.observeSync(request),
        namesRefusals: () => this.lastServerInfoMessage?.features?.syncErrorCodes === true,
      },
      persistence: config.syncPersistence,
      backoff: config.syncBackoff,
    });
    this.sync = this.syncStores.store.bind(this.syncStores);
    this.readSync = this.syncStores.read.bind(this.syncStores);
    this.resetSyncPartitions = this.syncStores.resetPartitions.bind(this.syncStores);
    this.logger = config.logger ?? consoleLogger;
    this.pendingInvite = normalizePassword(config.invite) ?? undefined;
    this.logServerId = resolveLogServerId(this.config.url);
    const resolvedClientId = normalizeClientId(this.config.clientId);
    if (!resolvedClientId) {
      throw new Error("Daemon client requires a non-empty clientId");
    }
    this.config.clientId = resolvedClientId;
    this.logClientIdHash = hashForLog(resolvedClientId);
    this.logGeneration =
      typeof this.config.runtimeGeneration === "number" &&
      Number.isFinite(this.config.runtimeGeneration)
        ? this.config.runtimeGeneration
        : null;
  }

  // ============================================================================
  // Connection
  // ============================================================================

  async connect(): Promise<void> {
    this.assertOpen();
    if (this.connectionState.status === "connected") {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.shouldReconnect = true;
    const connection = new Promise<void>((resolve, reject) => {
      this.connectResolve = resolve;
      this.connectReject = reject;
    });
    this.connectPromise = connection;
    this.attemptConnect();
    return connection;
  }

  private attemptConnect(): void {
    if (this.connectionState.status === "disposed") {
      this.rejectConnect(new Error("Daemon client is disposed"));
      return;
    }
    if (!this.shouldReconnect) {
      this.rejectConnect(new Error("Daemon client is closed"));
      return;
    }

    if (this.connectionState.status === "connecting") {
      return;
    }
    void this.openConnectionAttempt("CONNECT_REQUEST");
  }

  private async openConnectionAttempt(
    trigger: "CONNECT_REQUEST" | "STALE_CONNECT_ON_FOREGROUND" | "HOST_KEY_RETRY",
  ): Promise<void> {
    if (trigger !== "HOST_KEY_RETRY") this.retriedWithHostKey = false;
    // This attempt supersedes any retry the last disconnect scheduled. Left
    // armed, that retry would tear down the connection this attempt opens.
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    this.disposeTransport(
      1001,
      trigger === "STALE_CONNECT_ON_FOREGROUND" ? "Stale connection attempt" : "Reconnecting",
    );
    this.lastServerInfoMessage = null;
    this.helloRejectionValue = null;
    this.helloDeviceKey = null;
    this.sentDeviceAuthHello = false;
    this.sentInviteInHello = false;
    this.signedChallengeServerId = null;
    const attempt: ConnectionAttempt = { startedAt: Date.now(), timeout: null };
    this.connectionAttempt = attempt;
    this.updateConnectionState(
      { status: "connecting", attempt: this.reconnectAttempt },
      { event: trigger },
    );

    try {
      const transportUrl = this.resolveTransportUrlForAttempt();
      const selected = chooseConnectionAuth(this.config);
      this.helloAuth = selected.helloAuth;
      const transportFactory =
        this.config.transportFactory ??
        createWebSocketTransportFactory(this.config.webSocketFactory ?? defaultWebSocketFactory);
      const transport = transportFactory({
        url: transportUrl,
        headers: selected.headers,
        ...(selected.protocols ? { protocols: selected.protocols } : {}),
      });
      this.transport = transport;
      this.frameTransport = new FrameTransport({
        get supportsDrain() {
          return transport.supportsDrain;
        },
        get frameBytes() {
          return transport.maxFrameBytes ?? 32 * 1024 * 1024;
        },
        send: (frame) => transport.send(frame),
        onFailure: () => transport.close(4003, "Transport send failed"),
        onProtocolError: () => transport.close(4003, "Invalid frame transport"),
        deliver: (frame) => this.handleTransportMessage(frame),
        onActivity: () => this.recordTransportActivity(),
      });
      this.armHandshakeTimeout(attempt);
      this.transportCleanup = [
        transport.onOpen(() => {
          if (this.pendingGenericTransportErrorTimeout) {
            clearTimeout(this.pendingGenericTransportErrorTimeout);
            this.pendingGenericTransportErrorTimeout = null;
          }
          this.lastErrorValue = null;
          void this.sendHelloMessage();
        }),
        transport.onClose((event) => {
          if (this.pendingGenericTransportErrorTimeout) {
            clearTimeout(this.pendingGenericTransportErrorTimeout);
            this.pendingGenericTransportErrorTimeout = null;
          }
          const rejection = this.helloRejectionValue ?? helloRejectionFromLegacyClose(event);
          this.helloRejectionValue ??= rejection;
          // A transport error may already have scheduled this socket's retry before its close.
          if (this.reconnectTimeout && !this.helloRejectionValue) return;
          // A 4401 close of an admitted session is an eviction, and the daemon explains it when it
          // refuses the next hello. Redial now and report that answer, not the close reason. A
          // redial closed before admission is not "connected", so it backs off instead of looping.
          if (
            this.connectionState.status === "connected" &&
            isDaemonAuthClose(event) &&
            !this.helloRejectionValue &&
            this.willReconnect()
          ) {
            this.scheduleReconnect({
              event: "TRANSPORT_CLOSE",
              reasonCode: "session_evicted",
              immediate: true,
            });
            return;
          }
          const reason = this.helloRejectionValue
            ? describeHelloRejection(this.helloRejectionValue)
            : describeTransportClose(event);
          if (reason) {
            this.lastErrorValue = reason;
          }
          this.scheduleReconnect({
            reason,
            failure: event instanceof Error ? event : undefined,
            event: "TRANSPORT_CLOSE",
            reasonCode: "transport_closed",
          });
        }),
        transport.onError((event) => {
          this.clearConnectionAttempt();
          const reason = describeTransportError(event);
          const isGeneric = reason === "Transport error";
          // Browser WebSocket.onerror often provides no useful details and is followed
          // by a close event (often with code 1006). Prefer surfacing the close details
          // instead of immediately disconnecting with a generic "Transport error".
          if (isGeneric) {
            this.lastErrorValue ??= reason;
            if (!this.pendingGenericTransportErrorTimeout) {
              this.pendingGenericTransportErrorTimeout = setTimeout(() => {
                this.pendingGenericTransportErrorTimeout = null;
                if (
                  this.connectionState.status === "connected" ||
                  this.connectionState.status === "connecting"
                ) {
                  this.lastErrorValue = reason;
                  this.scheduleReconnect({
                    reason,
                    failure: event instanceof Error ? event : undefined,
                    event: "TRANSPORT_ERROR",
                    reasonCode: "transport_error",
                  });
                }
              }, 250);
            }
            return;
          }

          if (this.pendingGenericTransportErrorTimeout) {
            clearTimeout(this.pendingGenericTransportErrorTimeout);
            this.pendingGenericTransportErrorTimeout = null;
          }
          this.lastErrorValue = reason;
          this.scheduleReconnect({
            reason,
            failure: event instanceof Error ? event : undefined,
            event: "TRANSPORT_ERROR",
            reasonCode: "transport_error",
          });
        }),
        transport.onMessage((data) => {
          if (this.transport !== transport) return;
          const frame = typeof data === "string" ? data : asUint8Array(data);
          try {
            if (frame !== null) return this.frameTransport!.receive(frame);
            this.handleTransportMessage(data);
          } catch (error) {
            if (!(error instanceof FrameTransportProtocolError)) throw error;
            transport.close(4003, "Invalid frame transport");
          }
        }),
      ];
    } catch (error) {
      if (this.connectionAttempt !== attempt) return;
      const message = error instanceof Error ? error.message : "Failed to connect";
      this.lastErrorValue = message;
      this.scheduleReconnect({
        reason: message,
        event: "CONNECT_FAILED",
        reasonCode: "connect_failed",
      });
      this.rejectConnect(error instanceof Error ? error : new Error(message));
    }
  }

  private resolveConnect(): void {
    if (this.connectResolve) {
      this.connectResolve();
    }
    this.connectPromise = null;
    this.connectResolve = null;
    this.connectReject = null;
  }

  private rejectConnect(error: Error): void {
    if (this.connectReject) {
      this.connectReject(error);
    }
    this.connectPromise = null;
    this.connectResolve = null;
    this.connectReject = null;
  }

  async close(): Promise<void> {
    if (this.connectionState.status === "disposed") {
      return;
    }
    this.shouldReconnect = false;
    this.rejectConnect(new Error("Daemon client closed"));
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    this.clearConnectionAttempt();
    this.disposeTransport(1000, "Client closed");
    this.providerSnapshotUpdates.clear();
    this.clearWaiters(new Error("Daemon client closed"));
    this.lastServerInfoMessage = null;
    // Transition out of "connected" synchronously when the transport is dropped, before
    // async teardown yields, so listeners/heartbeats never observe status="connected" with a null transport.
    this.updateConnectionState(
      { status: "disposed" },
      { event: "DISPOSE", reason: "Client closed", reasonCode: "disposed" },
    );
    await this.diffStreams.close();
    this.syncStores.clear();
    await this.owned.close();
    this.creations.close();
    this.rejectPendingSendQueue(new Error("Daemon client closed"));
    this.rejectPingProbe(new Error("Daemon client closed"));
    this.terminalStreams.clearSlots();
    this.reconnectDisabledListeners.clear();
  }

  ensureConnected(options?: { verify?: boolean }): void {
    if (this.connectionState.status === "disposed") {
      return;
    }
    if (!this.shouldReconnect) {
      this.shouldReconnect = true;
    }
    if (this.connectionState.status === "connected") {
      if (options?.verify) this.verifyConnectionOnForeground();
      return;
    }
    if (options?.verify) this.reconnectAttempt = 0;
    if (this.connectionState.status === "connecting") {
      if (
        options?.verify &&
        this.config.reconnect?.enabled !== false &&
        this.connectionAttempt &&
        Date.now() - this.connectionAttempt.startedAt >= FOREGROUND_STALE_CONNECT_MS
      ) {
        // Keep work queued while the client opens a fresh transport.
        void this.openConnectionAttempt("STALE_CONNECT_ON_FOREGROUND");
      }
      return;
    }
    if (this.connectPromise) {
      this.attemptConnect();
      return;
    }
    void this.connect().catch((error: unknown) =>
      this.logger.debug({ err: error }, "Connection attempt ended"),
    );
  }

  private recordTransportActivity(): void {
    this.consecutiveLivenessFailures = 0;
    if (this.pingProbe) {
      this.pingProbe.receivedActivity = true;
      this.pingProbe.lastActivityAt = perfNow();
    }
  }

  requireConnectedHosts(): void {
    this.assertOpen();
    if (!this.isConnected)
      throw Object.assign(new Error("The managing daemon is offline"), {
        code: "host_offline",
        serverId: this.destinationServerId,
      });
    if (this.hostFeatures()?.connectedHosts !== true)
      throw Object.assign(new Error("Update the managing daemon to use connected hosts"), {
        code: "unsupported_capability",
      });
  }
  async listHosts(): Promise<HostDirectory> {
    this.requireConnectedHosts();
    return (
      await this.sendCorrelatedSessionRequest({
        message: { type: "hosts.list.request" },
        responseType: "hosts.list.response",
      })
    ).directory;
  }
  observeHosts(): OwnedSubscription<HostDirectory> {
    this.requireConnectedHosts();
    return this.owned.observe(async (accept) => {
      const result = await this.sendCorrelatedSessionRequest({
        message: { type: "hosts.list.request", observe: true },
        responseType: "hosts.list.response",
      });
      if (!result.subscriptionId) throw new Error("Host omitted subscription identity");
      const snapshot = { ...result.directory, subscriptionId: result.subscriptionId };
      accept(snapshot);
      return snapshot;
    });
  }
  async listConnectedClients(options?: {
    includeInternal?: boolean;
  }): Promise<DaemonClientsSnapshot> {
    const result = await this.sendCorrelatedSessionRequest({
      message: {
        type: "daemon.clients.list.request",
        ...(options?.includeInternal ? { includeInternal: true } : {}),
      },
      responseType: "daemon.clients.list.response",
    });
    return { sessions: result.sessions };
  }
  async addHost(input: HostAdd) {
    this.requireConnectedHosts();
    return (
      await this.sendCorrelatedSessionRequest({
        message: { type: "hosts.add.request", input },
        responseType: "hosts.add.response",
      })
    ).host;
  }
  async updateHost(registrationId: string, patch: HostUpdate) {
    this.requireConnectedHosts();
    return (
      await this.sendCorrelatedSessionRequest({
        message: { type: "hosts.update.request", registrationId, patch },
        responseType: "hosts.update.response",
      })
    ).host;
  }
  async setHostLabel(label: string | null): Promise<void> {
    this.requireConnectedHosts();
    await this.sendCorrelatedSessionRequest({
      message: { type: "hosts.set_label.request", label },
      responseType: "hosts.set_label.response",
    });
  }
  async removeHost(registrationId: string): Promise<void> {
    this.requireConnectedHosts();
    await this.sendCorrelatedSessionRequest({
      message: { type: "hosts.remove.request", registrationId },
      responseType: "hosts.remove.response",
    });
  }
  async openHostRoute(serverId: string, scopeId: string): Promise<string> {
    this.requireConnectedHosts();
    try {
      return (
        await this.sendCorrelatedSessionRequest({
          message: { type: "hosts.route.open.request", serverId, scopeId },
          responseType: "hosts.route.open.response",
        })
      ).routeId;
    } catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error("Host route failed"), {
        serverId,
      });
    }
  }
  openHostLink(channelId: string): Promise<string>;
  openHostLink(
    channelId: string,
    options: { flowControl: true },
  ): Promise<{ routeId: string; flowControl: boolean }>;
  async openHostLink(
    channelId: string,
    options?: { flowControl: true },
  ): Promise<string | { routeId: string; flowControl: boolean }> {
    this.requireConnectedHosts();
    if (this.hostFeatures()?.hostMultiplexing !== true)
      throw Object.assign(new Error("Update the destination daemon"), {
        code: "unsupported_capability",
      });
    const response = await this.sendCorrelatedSessionRequest({
      message: {
        type: "hosts.link.open.request",
        channelId,
        ...(options?.flowControl ? { flowControl: true } : {}),
      },
      responseType: "hosts.link.open.response",
    });
    return options?.flowControl
      ? { routeId: response.routeId, flowControl: response.flowControl === true }
      : response.routeId;
  }
  async sendReverseHostMessage(
    message: Extract<SessionInboundMessage, { type: `ren.reverse_host.${string}` }>,
    serialized?: { readonly payload: string; readonly bytes: number },
  ): Promise<void> {
    if (message.type === "ren.reverse_host.unregister.request") {
      await this.sendCorrelatedRequest({
        requestId: message.requestId,
        message,
        responseType: "ren.reverse_host.unregister.response",
        timeout: 2000,
        transmit: () => this.sendSessionMessageStrict(message),
      });
      return;
    }
    await this.sendSessionMessageStrict(message, serialized);
  }
  acknowledgeHostLink(routeId: string, sequence: number): Promise<void> {
    return this.sendSessionMessageStrict({ type: "hosts.link.ack.request", routeId, sequence });
  }
  sendHostFrame(routeId: string, data: string | Uint8Array): Promise<void> {
    if (typeof data === "string") {
      return this.sendSessionMessageStrict({
        type: "hosts.route.frame.request",
        routeId,
        data,
        binary: false,
      });
    } else {
      if (!this.isConnected || !this.transport) throw this.unavailableError();
      return this.sendTransportFrame(encodeHostRouteFrame(routeId, data));
    }
  }
  private readonly hostFrameListeners = new Set<(frame: HostRouteFrame) => void>();
  subscribeHostFrames(handler: (frame: HostRouteFrame) => void): () => void {
    this.hostFrameListeners.add(handler);
    return () => this.hostFrameListeners.delete(handler);
  }
  cancelHostRoute(scopeId: string): void {
    if (this.isConnected && this.transport)
      this.sendSessionMessageStrict({ type: "hosts.route.close.request", scopeId });
  }
  closeHostRoute(routeId: string): void {
    if (this.isConnected && this.transport)
      this.sendSessionMessageStrict({ type: "hosts.route.close.request", routeId });
  }

  getConnectionState(): ConnectionState {
    return this.connectionState;
  }

  subscribeConnectionStatus(listener: (status: ConnectionState) => void): () => void {
    this.connectionListeners.add(listener);
    listener(this.connectionState);
    return () => {
      this.connectionListeners.delete(listener);
    };
  }

  get isConnected(): boolean {
    return this.connectionState.status === "connected";
  }

  get isConnecting(): boolean {
    return this.connectionState.status === "connecting";
  }

  get lastError(): string | null {
    return this.lastErrorValue;
  }

  get helloRejection(): DaemonHelloRejection | null {
    return this.helloRejectionValue;
  }

  get authFailureReason(): DaemonAuthFailureReason | null {
    return toAuthFailureReason(this.helloRejectionValue);
  }

  // ============================================================================
  // Message Subscription
  // ============================================================================

  /** Drain capability inherited by transports routed through this connection. */
  get supportsDrain(): boolean {
    return this.transport?.supportsDrain !== false;
  }

  subscribe(handler: DaemonEventHandler): () => void {
    this.eventListeners.add(handler);
    return () => {
      this.eventListeners.delete(handler);
    };
  }

  subscribeRawMessages(handler: (message: SessionOutboundMessage) => void): () => void {
    this.rawMessageListeners.add(handler);
    return () => {
      this.rawMessageListeners.delete(handler);
    };
  }

  on<TType extends SessionOutboundMessage["type"]>(
    type: TType,
    handler: (message: Extract<SessionOutboundMessage, { type: TType }>) => void,
  ): () => void;
  on(handler: DaemonEventHandler): () => void;
  on(
    arg1: SessionOutboundMessage["type"] | DaemonEventHandler,
    arg2?: (message: SessionOutboundMessage) => void,
  ): () => void {
    if (typeof arg1 === "function") {
      return this.subscribe(arg1);
    }

    const type = arg1;
    const handler = arg2!;

    if (!this.messageHandlers.has(type)) {
      this.messageHandlers.set(type, new Set());
    }
    this.messageHandlers.get(type)!.add(handler);

    return () => {
      const handlers = this.messageHandlers.get(type);
      if (!handlers) {
        return;
      }
      handlers.delete(handler);
      if (handlers.size === 0) {
        this.messageHandlers.delete(type);
      }
    };
  }

  // ============================================================================
  // Core Send Helpers
  // ============================================================================

  private sendJsonMessage(
    _envelopeType: string,
    _messageType: string,
    message: unknown,
    submitted?: () => void,
  ): Promise<void> {
    return this.sendTransportFrame(JSON.stringify(message), submitted);
  }

  private sendSessionPayload(
    payload: SessionInboundMessage,
    serialized?: { readonly payload: string; readonly bytes: number },
  ): Promise<void> {
    const submitted = () => {
      if (!("requestId" in payload) || typeof payload.requestId !== "string") return;
      for (const waiter of this.waiters) {
        if (waiter.requestId === payload.requestId) waiter.submitted = true;
      }
    };
    if (serialized) {
      return this.sendTransportFrame(serialized.payload, submitted, serialized.bytes);
    }
    return this.sendJsonMessage("session", payload.type, { type: "session", message: payload }, submitted);
  }

  private sendTransportFrame(
    frame: string | Uint8Array | ArrayBuffer,
    submitted?: () => void,
    byteLength?: number,
  ): Promise<void> {
    if (!this.transport) {
      throw this.unavailableError();
    }
    // The daemon closes the connection on an oversized message, and creations resubmit on reconnect.
    if (byteLength !== undefined) {
      if (byteLength > MAX_WEBSOCKET_MESSAGE_BYTES)
        throw messageTooLargeError(byteLength, MAX_WEBSOCKET_MESSAGE_BYTES);
    } else {
      assertTransportFrameFits(frame);
    }
    submitted?.();
    const payload = typeof frame === "string" ? frame : asUint8Array(frame)!;
    return this.frameTransport!.send(
      payload,
      byteLength !== undefined ? { byteLength } : undefined,
    );
  }

  /**
   * Send a session message. For fire-and-forget messages (heartbeats, etc.),
   * failures are suppressed if `suppressSendErrors` is configured.
   * For RPC methods that wait for responses, use `sendSessionMessageOrThrow` instead.
   */
  private sendSessionMessage(message: SessionInboundMessage): void {
    if (!this.transport || this.connectionState.status !== "connected") {
      if (this.config.suppressSendErrors) {
        return;
      }
      this.assertOpen();
      throw new Error(`Transport not connected (status: ${this.connectionState.status})`);
    }
    const payload = this.codec.parseInbound(message);
    try {
      this.sendSessionPayload(payload);
    } catch (error) {
      if (this.config.suppressSendErrors) {
        return;
      }
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  private sendBinaryFrame(frame: Uint8Array): Promise<void> {
    if (!this.transport || this.connectionState.status !== "connected") {
      if (this.config.suppressSendErrors) {
        return Promise.resolve();
      }
      this.assertOpen();
      throw new Error(`Transport not connected (status: ${this.connectionState.status})`);
    }
    try {
      return this.sendTransportFrame(frame);
    } catch (error) {
      if (this.config.suppressSendErrors) {
        return Promise.resolve();
      }
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  /**
   * Send a session message for RPC methods that create waiters.
   * If the connection is still being established ("connecting"), the message
   * is queued and will be sent once connected (or rejected after timeout).
   * This prevents waiters from hanging forever when called during connection.
   */
  private sendSessionMessageOrThrow(message: SessionInboundMessage): Promise<void> {
    return this.sendWhenConnected(() => {
      const payload = this.codec.parseInbound(message);
      return this.sendSessionPayload(payload);
    });
  }

  /** Resolves once connected, waiting out a connection that is still being established. */
  private whenConnected(): Promise<void> {
    return this.sendWhenConnected(() => undefined);
  }

  private sendWhenConnected(send: () => void | Promise<void>): Promise<void> {
    const status = this.connectionState.status;

    // If connected, send immediately
    if (this.transport && status === "connected") {
      return Promise.resolve(send());
    }

    // If connecting, queue the message to be sent once connected
    if (status === "connecting") {
      return new Promise((resolve, reject) => {
        const timeoutHandle = setTimeout(() => {
          // Remove from queue
          const idx = this.pendingSendQueue.findIndex((p) => p.resolve === resolve);
          if (idx !== -1) {
            this.pendingSendQueue.splice(idx, 1);
          }
          reject(
            new DaemonConnectionError(
              "Timed out waiting for connection to send message",
              "DAEMON_REQUEST_TIMEOUT",
            ),
          );
        }, DEFAULT_SEND_QUEUE_TIMEOUT_MS);

        this.pendingSendQueue.push({ send, resolve, reject, timeoutHandle });
      });
    }

    // Not connected and not connecting - fail immediately
    return Promise.reject(this.unavailableError());
  }

  /**
   * Flush pending send queue - called when connection is established.
   */
  private flushPendingSendQueue(): void {
    const queue = this.pendingSendQueue;
    this.pendingSendQueue = [];

    for (const pending of queue) {
      clearTimeout(pending.timeoutHandle);
      try {
        if (this.transport && this.connectionState.status === "connected") {
          void Promise.resolve(pending.send()).then(pending.resolve, pending.reject);
        } else {
          pending.reject(new DaemonConnectionError("Connection lost before message could be sent"));
        }
      } catch (error) {
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  /**
   * Reject all pending sends - called when connection fails or is closed.
   */
  private rejectPendingSendQueue(error: Error): void {
    const queue = this.pendingSendQueue;
    this.pendingSendQueue = [];

    for (const pending of queue) {
      clearTimeout(pending.timeoutHandle);
      pending.reject(error);
    }
  }

  private async sendRequest<T>(params: {
    requestId: string;
    message: SessionInboundMessage;
    timeout?: number;
    signal?: AbortSignal;
    select: (msg: SessionOutboundMessage) => T | null;
    options?: { skipQueue?: boolean };
    /** Sends the request in another form, such as a binary frame; defaults to `message`. */
    transmit?: () => Promise<void>;
  }): Promise<T> {
    if (params.signal?.aborted) {
      throw toRequestAbortError(params.signal);
    }
    const timeout = params.timeout ?? DEFAULT_SESSION_RPC_TIMEOUT_MS;
    const { promise, cancel } = this.waitForWithCancel<RpcWaitResult<T>>(
      (msg) => {
        if (msg.type === "rpc_error" && msg.payload.requestId === params.requestId) {
          return {
            kind: "error",
            error: new DaemonRpcError({
              requestId: msg.payload.requestId,
              serverId: this.destinationServerId,
              error: msg.payload.error,
              requestType: msg.payload.requestType,
              code: msg.payload.code,
            }),
          };
        }
        const value = params.select(msg);
        if (value === null) {
          return null;
        }
        return { kind: "ok", value };
      },
      timeout,
      { ...params.options, requestId: params.requestId, requestType: params.message.type },
    );

    const onAbort = () => {
      if (params.signal) cancel(toRequestAbortError(params.signal));
    };
    params.signal?.addEventListener("abort", onAbort, { once: true });

    // The response deadline still applies while the transport waits for drain.
    void promise.catch(() => undefined);
    try {
      const sent = params.transmit
        ? params.transmit()
        : this.sendSessionMessageOrThrow(params.message);
      const result = await Promise.race([promise, sent.then(() => promise)]);
      if (result.kind === "error") throw result.error;
      return result.value;
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      cancel(err);
      throw err;
    } finally {
      params.signal?.removeEventListener("abort", onAbort);
    }
  }

  private async sendCorrelatedRequest<
    TResponseType extends CorrelatedResponseType,
    TResult = CorrelatedResponsePayload<TResponseType>,
  >(params: {
    requestId: string;
    message: SessionInboundMessage;
    timeout?: number;
    signal?: AbortSignal;
    responseType: TResponseType;
    options?: { skipQueue?: boolean };
    selectPayload?: (payload: CorrelatedResponsePayload<TResponseType>) => TResult | null;
    transmit?: () => Promise<void>;
  }): Promise<TResult> {
    return this.sendRequest({
      requestId: params.requestId,
      message: params.message,
      timeout: params.timeout,
      signal: params.signal,
      options: params.options,
      ...(params.transmit ? { transmit: params.transmit } : {}),
      select: (msg) => {
        const correlated = msg as CorrelatedResponseMessage;
        if (correlated.type !== params.responseType) {
          return null;
        }
        const payload = correlated.payload as unknown as CorrelatedResponsePayload<TResponseType>;
        if (payload.requestId !== params.requestId) {
          return null;
        }
        if (!params.selectPayload) {
          return payload as TResult;
        }
        return params.selectPayload(payload);
      },
    });
  }

  private sendCorrelatedSessionRequest<
    TResponseType extends CorrelatedResponseType,
    TResult = CorrelatedResponsePayload<TResponseType>,
  >(params: {
    requestId?: string;
    message: { type: SessionInboundMessage["type"] } & Record<string, unknown>;
    responseType: TResponseType;
    timeout?: number;
    signal?: AbortSignal;
    selectPayload?: (payload: CorrelatedResponsePayload<TResponseType>) => TResult | null;
  }): Promise<TResult> {
    const resolvedRequestId = this.createRequestId(params.requestId);
    const message = this.codec.parseInbound({
      ...params.message,
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: params.responseType,
      timeout: params.timeout,
      signal: params.signal,
      options: { skipQueue: true },
      ...(params.selectPayload ? { selectPayload: params.selectPayload } : {}),
    });
  }

  private sendNamespacedCorrelatedSessionRequest<
    TResponseType extends CorrelatedResponseType,
    TResult = CorrelatedResponsePayload<TResponseType>,
  >(params: {
    requestId?: string;
    message: { type: Extract<SessionInboundMessage["type"], `${string}.request`> } & Record<
      string,
      unknown
    >;
    timeout?: number;
    signal?: AbortSignal;
    selectPayload?: (payload: CorrelatedResponsePayload<TResponseType>) => TResult | null;
  }): Promise<TResult> {
    const responseType = params.message.type.replace(/\.request$/, ".response") as TResponseType;
    return this.sendCorrelatedSessionRequest({
      ...params,
      responseType,
    });
  }

  private unavailableError(): DaemonConnectionError {
    if (this.connectionState.status === "disposed") return this.closedError();
    return new DaemonConnectionError("Transport not connected", "DAEMON_CONNECTION_LOST", {
      serverId: this.destinationServerId,
      cause: this.connectionFailure,
    });
  }

  private sendSessionMessageStrict(
    message: SessionInboundMessage,
    serialized?: { readonly payload: string; readonly bytes: number },
  ): Promise<void> {
    if (!this.transport || this.connectionState.status !== "connected") {
      throw this.unavailableError();
    }
    const payload = this.codec.parseInbound(message);
    try {
      return this.sendSessionPayload(payload, payload === message ? serialized : undefined);
    } catch (error) {
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  async clearAgentAttention(
    agentId: string | string[],
    options: DaemonRequestOptions = {},
  ): Promise<void> {
    await this.clearAgentAttentionWithSnapshots(agentId, options);
  }

  /** `clearAgentAttention`, plus the snapshots of the agents the host still has loaded. */
  async clearAgentAttentionWithSnapshots(
    agentId: string | string[],
    options: DaemonRequestOptions = {},
  ): Promise<{ agents: AgentSnapshotPayload[] }> {
    const requestId = this.createRequestId(options.requestId);
    const message = this.codec.parseInbound({
      type: "clear_agent_attention",
      agentId,
      requestId,
    });
    return this.sendRequest({
      requestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "clear_agent_attention_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async ping(params?: { requestId?: string; timeoutMs?: number }): Promise<{
    requestId: string;
    clientSentAt: number;
    serverReceivedAt: number;
    serverSentAt: number;
    rttMs: number;
  }> {
    const requestId =
      params?.requestId ?? `ping-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const clientSentAt = Date.now();

    const payload = await this.sendRequest({
      requestId,
      message: { type: "ping", requestId, clientSentAt },
      timeout: params?.timeoutMs ?? 5000,
      select: (msg) => {
        if (msg.type !== "pong") return null;
        if (msg.payload.requestId !== requestId) return null;
        if (typeof msg.payload.serverReceivedAt !== "number") return null;
        if (typeof msg.payload.serverSentAt !== "number") return null;
        return msg.payload;
      },
    });

    return {
      requestId,
      clientSentAt,
      serverReceivedAt: payload.serverReceivedAt,
      serverSentAt: payload.serverSentAt,
      rttMs: Date.now() - clientSentAt,
    };
  }

  // One ping is outstanding at a time; a caller that finds one shares it.
  private ensurePingProbe(params: { timeoutMs: number; role: PingProbeRole }): PingProbe {
    if (this.pingProbe) {
      return this.pingProbe;
    }

    const startedAt = perfNow();
    const timeoutMs = params.timeoutMs;
    let resolveProbe: ((value: number) => void) | null = null;
    let rejectProbe: ((error: Error) => void) | null = null;
    const promise = new Promise<number>((resolve, reject) => {
      resolveProbe = resolve;
      rejectProbe = reject;
    });
    const expire = () => {
      if (this.pingProbe !== probe) return;
      this.pingProbe = null;
      const error = new PingTimeoutError(timeoutMs);
      probe.reject(error);
      if (
        probe.role === "foreground" &&
        Date.now() - probe.startedAtWallMs > timeoutMs + SUSPENDED_WINDOW_SLACK_MS
      ) {
        // The app was suspended again inside this window. Discard it, any frame it saw and
        // the misses before it; the heartbeat tick that owns this probe starts the cycle over.
        probe.receivedActivity = false;
        probe.lastActivityAt = null;
        this.consecutiveLivenessFailures = 0;
        return;
      }
      // Keep the deadline fixed so subsequent pings renew the daemon socket lease
      // during a long download. Progress proves life even when its pong is queued.
      if (!probe.receivedActivity) {
        this.recordLivenessFailure(toTimeoutError(error, "Liveness check", timeoutMs), probe.role);
      }
    };
    const probe: PingProbe = {
      promise,
      resolve: (value) => resolveProbe?.(value),
      reject: (error) => rejectProbe?.(error),
      timeoutHandle: setTimeout(expire, timeoutMs),
      receivedActivity: false,
      lastActivityAt: null,
      startedAt,
      startedAtWallMs: Date.now(),
      role: params.role,
    };
    this.pingProbe = probe;

    const rejectSend = (error: unknown) => {
      if (this.pingProbe !== probe) return;
      const sendError = error instanceof Error ? error : new Error(String(error));
      this.rejectPingProbe(sendError);
      this.recordLivenessFailure(sendError, probe.role);
    };
    try {
      void this.sendJsonMessage("ping", "ping", { type: "ping" }).catch(rejectSend);
    } catch (error) {
      rejectSend(error);
    }

    return probe;
  }

  private startLivenessHeartbeat(): void {
    this.stopLivenessHeartbeat();
    this.scheduleNextLivenessHeartbeat();
  }

  private stopLivenessHeartbeat(): void {
    if (!this.livenessHeartbeatTimer) {
      return;
    }
    clearTimeout(this.livenessHeartbeatTimer);
    this.livenessHeartbeatTimer = null;
  }

  private livenessHeartbeatIntervalMs(): number {
    const configured = this.config.livenessHeartbeatIntervalMs;
    return typeof configured === "number" && Number.isFinite(configured) && configured > 0
      ? configured
      : LIVENESS_HEARTBEAT_INTERVAL_MS;
  }

  private scheduleNextLivenessHeartbeat(delayMs = this.livenessHeartbeatIntervalMs()): void {
    if (
      this.config.livenessHeartbeat === false ||
      this.connectionState.status !== "connected" ||
      this.livenessHeartbeatTimer
    ) {
      return;
    }
    this.livenessHeartbeatTimer = setTimeout(() => {
      this.livenessHeartbeatTimer = null;
      this.tickLivenessHeartbeat();
    }, Math.max(0, delayMs));
  }

  /**
   * The app came back to the foreground. Allow two FOREGROUND_LIVENESS_TIMEOUT_MS windows,
   * then tear down and reconnect at once. A probe that straddled the suspension measured the
   * suspension, not the socket, so it is dropped without a miss. Latency measurements wait
   * for the next pong, so replacing the probe they joined does not fail them.
   */
  private verifyConnectionOnForeground(): void {
    if (this.config.livenessHeartbeat === false) return;
    // A cycle already running keeps its deadline and its window count.
    if (this.pingProbe?.role === "foreground") return;
    this.rejectPingProbe(new Error("Probe superseded by foreground check"));
    this.consecutiveLivenessFailures = 0;
    this.tickLivenessHeartbeat("foreground");
  }

  private tickLivenessHeartbeat(check: "heartbeat" | "foreground" = "heartbeat"): void {
    this.stopLivenessHeartbeat();
    const transport = this.transport;
    if (this.connectionState.status !== "connected" || !transport) return;
    const probe = this.ensurePingProbe({
      timeoutMs:
        check === "foreground" ? FOREGROUND_LIVENESS_TIMEOUT_MS : LIVENESS_HEARTBEAT_TIMEOUT_MS,
      role: check,
    });
    void probe.promise
      .then(
        () => ({ alive: true, byPong: true }),
        () => ({ alive: probe.receivedActivity, byPong: false }),
      )
      .then(({ alive, byPong }) => {
        // A replaced transport, or a probe that superseded this one, owns the next step.
        if (this.transport !== transport || this.pingProbe) return;
        if (!alive) {
          // Zero inbound frames in a window: check again now. The second silent
          // window reaches the threshold inside recordLivenessFailure.
          this.tickLivenessHeartbeat(check);
          return;
        }
        const intervalMs = this.livenessHeartbeatIntervalMs();
        const delayMs =
          !byPong && probe.lastActivityAt !== null
            ? Math.max(0, intervalMs - Math.max(0, perfNow() - probe.lastActivityAt))
            : intervalMs;
        this.scheduleNextLivenessHeartbeat(delayMs);
        return;
      });
  }

  // ============================================================================
  // Agent RPCs (requestId-correlated)
  // ============================================================================

  private observe<T extends CorrelatedResponseType>(
    responseType: T,
    message: { type: SessionInboundMessage["type"] } & Record<string, unknown>,
    options?: {
      requestId?: string;
      timeout?: number;
      signal?: AbortSignal;
      validateSnapshot?: (payload: CorrelatedResponsePayload<T>) => void;
    },
  ): OwnedSubscription<CorrelatedResponsePayload<T>> {
    let resetSource = false;
    return this.owned.observe<CorrelatedResponsePayload<T>>(
      async (accept) => {
        resetSource = false;
        if (message.type === "workspace.setup.subscribe.request")
          this.requireWorkspaceSetupObservation();
        if (message.type === "plugin.rpc.subscribe.request") this.requirePluginSubscriptions();
        if (message.type === "access.accounts.list.request") this.requireAccessObservation();
        const requestId = this.createRequestId(options?.requestId);
        const request = this.codec.parseInbound({ ...message, requestId });
        try {
          return await this.sendCorrelatedRequest<T, CorrelatedResponsePayload<T>>({
            message: request,
            responseType,
            requestId,
            timeout: options?.timeout,
            options: { skipQueue: true },
            selectPayload: (payload): CorrelatedResponsePayload<T> | null => {
              if ("error" in payload && typeof payload.error === "string")
                throw new DaemonRpcError({
                  requestId: payload.requestId,
                  requestType: message.type,
                  error: payload.error,
                });
              options?.validateSnapshot?.(payload);
              accept(payload);
              return payload;
            },
          });
        } catch (error) {
          resetSource =
            !(error instanceof DaemonRpcError) &&
            !(error instanceof DiffSubscriptionError) &&
            this.isConnected;
          throw error;
        }
      },
      options?.signal,
      () => {
        // Reject and release this handle before closing a source with an unknown bootstrap outcome.
        // Closing first would classify the failure as a reconnect and replay the failed request.
        if (resetSource) {
          this.disposeTransport(1001, "Subscription request failed");
          this.scheduleReconnect({ reason: "Subscription request failed" });
        }
      },
    );
  }

  observeEvents(
    events: SessionEventSubscription[],
    options?: { signal?: AbortSignal },
  ): OwnedSubscription<CorrelatedResponsePayload<"session.events.set_subscription.response">> {
    return this.observe(
      "session.events.set_subscription.response",
      {
        type: "session.events.set_subscription.request",
        events,
      },
      options,
    );
  }

  observeAgents(
    options: Omit<FetchAgentsOptions, "subscribe"> = {},
  ): OwnedSubscription<FetchAgentsPayload> {
    if (options.includeBackground || options.filter?.includeBackground)
      this.requireBackgroundWorkspaces();
    const { signal, requestId, timeout, ...query } = options;
    return this.observe(
      "fetch_agents_response",
      { ...query, type: "fetch_agents_request", subscribe: {} },
      { signal, requestId, timeout },
    );
  }

  observeWorkspaces(
    options: Omit<FetchWorkspacesOptions, "subscribe"> = {},
  ): OwnedSubscription<FetchWorkspacesPayload> {
    if (options.includeBackground || options.filter?.includeBackground)
      this.requireBackgroundWorkspaces();
    const { signal, requestId, ...query } = options;
    return this.observe(
      "fetch_workspaces_response",
      { ...query, type: "fetch_workspaces_request", subscribe: {} },
      { signal, requestId },
    );
  }

  fetchAgents(
    options: FetchAgentsOptions & { subscribe: {} },
  ): Promise<FetchAgentsPayload & { subscription: OwnedSubscription<FetchAgentsPayload> }>;
  fetchAgents(options?: FetchAgentsOptions): Promise<FetchAgentsPayload>;
  async fetchAgents(
    options?: FetchAgentsOptions,
  ): Promise<FetchAgentsPayload & { subscription?: OwnedSubscription<FetchAgentsPayload> }> {
    if (options?.includeBackground || options?.filter?.includeBackground)
      this.requireBackgroundWorkspaces();
    if (options?.subscribe) {
      if (options.subscribe.subscriptionId !== undefined)
        throw new Error("Subscription IDs are assigned by the host");
      const subscription = this.observeAgents(options);
      return { ...(await subscription.ready), subscription };
    }
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = buildFetchAgentsRequest(options, resolvedRequestId, this.codec);
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options?.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "fetch_agents_response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async fetchAgentHistory(options?: FetchAgentHistoryOptions): Promise<FetchAgentHistoryPayload> {
    if (options?.filter?.includeBackground) this.requireBackgroundWorkspaces();
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = this.codec.parseInbound({
      type: "fetch_agent_history_request",
      requestId: resolvedRequestId,
      ...(options?.filter ? { filter: options.filter } : {}),
      ...(options?.search ? { search: options.search } : {}),
      ...(options?.sort ? { sort: options.sort } : {}),
      ...(options?.page ? { page: options.page } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "fetch_agent_history_response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async fetchRecentProviderSessions(
    options?: FetchRecentProviderSessionsOptions,
  ): Promise<FetchRecentProviderSessionsPayload> {
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = this.codec.parseInbound({
      type: "fetch_recent_provider_sessions_request",
      requestId: resolvedRequestId,
      ...(options?.cwd ? { cwd: options.cwd } : {}),
      ...(options?.providers ? { providers: options.providers } : {}),
      ...(options?.since ? { since: options.since } : {}),
      ...(options?.limit ? { limit: options.limit } : {}),
      ...(options?.query !== undefined ? { query: options.query } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options?.timeout ?? RECENT_PROVIDER_SESSIONS_TIMEOUT_MS,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "fetch_recent_provider_sessions_response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  fetchWorkspaces(
    options: FetchWorkspacesOptions & { subscribe: {} },
  ): Promise<FetchWorkspacesPayload & { subscription: OwnedSubscription<FetchWorkspacesPayload> }>;
  fetchWorkspaces(options?: FetchWorkspacesOptions): Promise<FetchWorkspacesPayload>;
  async fetchWorkspaces(
    options?: FetchWorkspacesOptions,
  ): Promise<
    FetchWorkspacesPayload & { subscription?: OwnedSubscription<FetchWorkspacesPayload> }
  > {
    if (options?.includeBackground || options?.filter?.includeBackground)
      this.requireBackgroundWorkspaces();
    if (options?.subscribe) {
      if (options.subscribe.subscriptionId !== undefined)
        throw new Error("Subscription IDs are assigned by the host");
      const subscription = this.observeWorkspaces(options);
      return { ...(await subscription.ready), subscription };
    }
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = this.codec.parseInbound({
      type: "fetch_workspaces_request",
      ...options,
      requestId: resolvedRequestId,
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "fetch_workspaces_response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  /** Fetches a single active workspace by id via `fetch_workspace_request`. */
  async fetchWorkspace(
    workspaceId: string,
    options?: { requestId?: string; timeout?: number },
  ): Promise<FetchWorkspacesEntry | null> {
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = this.codec.parseInbound({
      type: "fetch_workspace_request",
      requestId: resolvedRequestId,
      workspaceId,
    });
    const payload = await this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options?.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "fetch_workspace_response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    return payload.workspace ?? null;
  }

  /** Finds one workspace by id across pages, background ones included when the host has them. */
  async findWorkspace(
    workspaceId: string,
    options?: { requestId?: string },
  ): Promise<FetchWorkspacesEntry | null> {
    const filter = this.supportsBackgroundWorkspaces()
      ? { query: workspaceId, includeBackground: true }
      : { query: workspaceId };
    let cursor: string | undefined;
    let requestId = options?.requestId;
    do {
      const result = await this.fetchWorkspaces({
        requestId,
        filter,
        page: { limit: 200, ...(cursor ? { cursor } : {}) },
      });
      const match = result.entries.find((entry) => entry.id === workspaceId);
      if (match) return match;
      cursor = result.pageInfo.nextCursor ?? undefined;
      requestId = undefined;
    } while (cursor);
    return null;
  }

  async listProjects(options?: string | ProjectListOptions): Promise<ProjectListPayload> {
    const requestId = typeof options === "string" ? options : options?.requestId;
    const resolvedRequestId = this.createRequestId(requestId);
    const message = this.codec.parseInbound({
      type: "project.list.request",
      requestId: resolvedRequestId,
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "project.list.response") return null;
        if (msg.payload.requestId !== resolvedRequestId) return null;
        return msg.payload;
      },
    });
  }

  async openProject(cwd: string, requestId?: string): Promise<OpenProjectPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "open_project_request",
        cwd,
      },
      responseType: "open_project_response",
      // Opening a path whose checkout is currently archiving waits on the daemon checkout gate;
      // wait for the terminal response or transport disconnect instead of timing out while queued.
      timeout: 0,
    });
  }

  async addProject(
    cwd: string,
    requestId?: string,
    timeout?: number,
  ): Promise<ProjectAddedPayload> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      timeout,
      message: {
        type: "project.add.request",
        cwd,
      },
      responseType: "project.add.response",
    });
    const { project, error } = payload;
    if (error || !project) {
      throw new ProjectAddError({ reason: error, errorCode: payload.errorCode ?? null });
    }
    return { ...payload, project, error: null };
  }

  async createProjectDirectory(
    input: { parentPath: string; name: string },
    requestId?: string,
  ): Promise<ProjectCreateDirectoryPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"project.create_directory.response">({
      requestId,
      message: {
        type: "project.create_directory.request",
        parentPath: input.parentPath,
        name: input.name,
      },
    });
  }

  async searchGithubRepositories(
    input: { query: string; limit?: number },
    requestId?: string,
  ): Promise<WorkspaceGithubSearchRepositoriesPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.github.search_repositories.response">(
      {
        requestId,
        message: {
          type: "workspace.github.search_repositories.request",
          query: input.query,
          limit: input.limit,
        },
      },
    );
  }

  async cloneGithubProject(
    input: { repo: string; targetDirectory: string; cloneProtocol?: ProjectGithubCloneProtocol },
    requestId?: string,
  ): Promise<ProjectGithubClonePayload> {
    const message = {
      type: "project.github.clone.request",
      repo: input.repo,
      targetDirectory: input.targetDirectory,
      ...(input.cloneProtocol ? { cloneProtocol: input.cloneProtocol } : {}),
    } as const;
    return this.sendNamespacedCorrelatedSessionRequest<"project.github.clone.response">({
      requestId,
      message,
      timeout: PROJECT_GITHUB_CLONE_TIMEOUT_MS,
    });
  }

  async inspectWorkspaceArchive(
    workspaceIds: readonly string[],
    requestId?: string,
  ): Promise<
    Extract<SessionOutboundMessage, { type: "workspace.archive.inspect.response" }>["payload"]
  > {
    if (this.hostFeatures()?.workspaceArchiveWarnings !== true) {
      throw new Error("Update the host to inspect workspace archive warnings");
    }
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.archive.inspect.response">({
      requestId,
      message: {
        type: "workspace.archive.inspect.request",
        workspaceIds: [...workspaceIds],
      },
    });
  }

  async archiveWorkspace(
    workspaceId: string,
    requestId?: string,
    options?: { force?: boolean },
  ): Promise<ArchiveWorkspacePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "archive_workspace_request",
        workspaceId,
        ...(options?.force === true ? { force: true } : {}),
      },
      responseType: "archive_workspace_response",
      // Archive may wait for a queued checkout operation and then run teardown/manager removal,
      // each bounded on the daemon; wait for the terminal response or transport disconnect.
      timeout: 0,
    });
  }

  observeWorkspaceSetup(
    workspaceId: string,
    options?: { signal?: AbortSignal },
  ): OwnedSubscription<CorrelatedResponsePayload<"workspace.setup.subscribe.response">> {
    return this.observe(
      "workspace.setup.subscribe.response",
      { type: "workspace.setup.subscribe.request", workspaceId },
      options,
    );
  }

  private requireWorkspaceSetupObservation(): void {
    const features = this.hostFeatures();
    if (
      features?.workspaceSetupObservation !== true ||
      features.ownedSubscriptions !== true ||
      this.config.capabilities?.[CLIENT_CAPS.workspaceSetupObservation] === false ||
      this.config.capabilities?.[CLIENT_CAPS.ownedSubscriptions] === false
    )
      throw new Error("Update the host to view workspace setup details");
  }

  async runWorkspaceSetup(
    workspaceId: string,
    requestId?: string,
  ): Promise<Extract<SessionOutboundMessage, { type: "workspace.setup.run.response" }>["payload"]> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.setup.run.response">({
      requestId,
      message: { type: "workspace.setup.run.request", workspaceId },
    });
  }

  async fetchAgent(options: FetchAgentOptions): Promise<FetchAgentResult | null>;
  async fetchAgent(agentId: string, requestId?: string): Promise<FetchAgentResult | null>;
  async fetchAgent(
    agentId: string,
    options?: LegacyFetchAgentOptions,
  ): Promise<FetchAgentResult | null>;
  async fetchAgent(
    input: FetchAgentOptions | string,
    legacyOptions?: LegacyFetchAgentOptions | string,
  ): Promise<FetchAgentResult | null> {
    const options = normalizeFetchAgentOptions(input, legacyOptions);
    const resolvedRequestId = this.createRequestId(options.requestId);
    const message = this.codec.parseInbound({
      type: "fetch_agent_request",
      requestId: resolvedRequestId,
      agentId: options.agentId,
    });
    const payload = await this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "fetch_agent_response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    if (!payload.agent) {
      return null;
    }
    return { agent: payload.agent, project: payload.project ?? null };
  }

  // ============================================================================
  // Agent Lifecycle
  // ============================================================================

  private readonly creations = new CreationClient({
    requestId: () => this.createRequestId(),
    request: (kind, input) =>
      kind === "workspace"
        ? this.sendCorrelatedSessionRequest({
            requestId: input.requestId as string | undefined,
            message: { ...input, type: "workspace.create.request" },
            responseType: "workspace.create.response",
            timeout: 0,
          })
        : this.sendCorrelatedSessionRequest({
            requestId: input.requestId as string | undefined,
            message: { ...input, type: "agent.create.request" },
            responseType: "agent.create.response",
            timeout: 0,
          }),
    observe: (kind, idempotencyKey, next, error) => {
      const observation = this.observe("creation.subscribe.response", {
        type: "creation.subscribe.request",
        kind,
        idempotencyKey,
      });
      observation.subscribe({
        snapshot: (result) => next(result.snapshot),
        update: (message) => {
          if (message.type === "workspace.create.update" || message.type === "agent.create.update")
            next(message.payload);
        },
        error,
      });
      return () => {
        void observation.release().catch(error);
      };
    },
  });

  // Entity metadata is gated once at the transport boundary.
  private requireEntityMetadata(): void {
    if (this.hostFeatures()?.entityMetadata !== true) {
      throw new Error("Update the host to use metadata.");
    }
  }

  // An older host drops `unmatched` and leaves the agent waiting for someone, so refuse to send it.
  // COMPAT(toolPolicyEvaluation): added in v0.21.0, remove after 2027-06-08.
  private requireToolPolicyEvaluation(policy: AgentSessionConfig["toolPolicy"]): void {
    const needsEvaluation =
      policy?.unmatched !== undefined ||
      policy?.denyMessage !== undefined ||
      policy?.preapproved.some((ref) => ref.kind === "tool");
    if (needsEvaluation && this.hostFeatures()?.toolPolicyEvaluation !== true) {
      throw new Error("Update the host to use this tool policy.");
    }
  }

  // Background workspaces are gated once at the transport boundary.
  private requireBackgroundWorkspaces(): void {
    if (this.hostFeatures()?.backgroundWorkspaces !== true) {
      throw new Error("Update the host to use background workspaces.");
    }
  }

  private requireProjectlessWorkspaces(): void {
    if (this.hostFeatures()?.projectlessWorkspaces !== true) {
      throw new Error("Update the host to use projectless workspaces.");
    }
  }

  supportsBackgroundWorkspaces(): boolean {
    this.assertOpen();
    return this.lastServerInfoMessage?.features?.backgroundWorkspaces === true;
  }

  // Background on a request that creates its workspace predates background agents: older hosts
  // apply it to the new workspace. Placing a background agent in an existing workspace, or
  // under a caller, needs a host that knows background agents.
  private requireBackgroundCreation(options: CreateAgentRequestOptions): void {
    if (options.workspaceId === undefined && options.callerAgentId === undefined) {
      this.requireBackgroundWorkspaces();
    } else if (this.hostFeatures()?.backgroundAgents !== true) {
      throw new Error("Update the host to use background agents.");
    }
  }

  async createAgentResult(
    options: CreateAgentRequestOptions,
  ): Promise<{ agent: AgentSnapshotPayload; reused?: boolean }> {
    this.assertOpen();
    if (options.singletonKey !== undefined && this.hostFeatures()?.renSingletonAgents !== true) {
      throw new Error("Update the host to use singletonKey.");
    }
    if (options.background !== undefined) this.requireBackgroundCreation(options);
    if (options.metadata !== undefined) this.requireEntityMetadata();
    const config = resolveAgentConfig(options);
    this.requireToolPolicyEvaluation(config.toolPolicy);
    const result = await this.creations.createAgent({
      ...options,
      config,
    });
    if (result.error || !result.agent) throw new Error(result.error ?? "Agent creation failed");
    const reused = result.reused ?? result.creation?.reused;
    return {
      agent: result.agent,
      ...(reused !== undefined ? { reused } : {}),
    };
  }

  async createAgent(options: CreateAgentRequestOptions): Promise<AgentSnapshotPayload> {
    return (await this.createAgentResult(options)).agent;
  }

  async deleteAgent(agentId: string, options: DaemonRequestOptions = {}): Promise<void> {
    const requestId = this.createRequestId(options.requestId);
    const message = this.codec.parseInbound({
      type: "delete_agent_request",
      agentId,
      requestId,
    });
    await this.sendRequest({
      requestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent_deleted") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async archiveAgent(agentId: string): Promise<{ archivedAt: string }> {
    const requestId = this.createRequestId();
    const message = this.codec.parseInbound({
      type: "archive_agent_request",
      agentId,
      requestId,
    });
    const result = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent_archived") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    return { archivedAt: result.archivedAt };
  }

  async detachAgent(agentId: string): Promise<void> {
    const payload = await this.sendNamespacedCorrelatedSessionRequest<"agent.detach.response">({
      message: {
        type: "agent.detach.request",
        agentId,
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "detachAgent rejected");
    }
  }

  async updateAgent(
    agentId: string,
    updates: { name?: string; labels?: Record<string, string> },
    options: DaemonRequestOptions = {},
  ): Promise<void> {
    const requestId = this.createRequestId(options.requestId);
    const message = this.codec.parseInbound({
      type: "update_agent_request",
      agentId,
      ...(updates.name !== undefined ? { name: updates.name } : {}),
      ...(updates.labels && Object.keys(updates.labels).length > 0
        ? { labels: updates.labels }
        : {}),
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "update_agent_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "updateAgent rejected");
    }
  }

  async renameProject(
    projectId: string,
    customName: string | null,
    requestId?: string,
    timeout?: number,
  ): Promise<{ customName: string | null }> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      timeout,
      message: {
        type: "project.rename.request",
        projectId,
        customName,
      },
      responseType: "project.rename.response",
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "renameProject rejected");
    }
    return { customName: payload.customName };
  }

  setProjectDefaultBaseBranch(id: string, branch: string | null, requestId?: string) {
    const send = this.sendNamespacedCorrelatedSessionRequest<"project.default_base_branch.set.response">;
    return ren.setProjectDefaultBaseBranch(send.bind(this), id, branch, requestId);
  }

  async removeProject(
    projectId: string,
    optionsOrRequestId?: string | RemoveProjectOptions,
  ): Promise<{ removedWorkspaceIds: string[] }> {
    const options: RemoveProjectOptions =
      typeof optionsOrRequestId === "string"
        ? { requestId: optionsOrRequestId }
        : (optionsOrRequestId ?? {});
    const payload = await this.sendNamespacedCorrelatedSessionRequest<"project.remove.response">({
      requestId: options.requestId,
      message: {
        type: "project.remove.request",
        projectId,
        ...(options.force === true ? { force: true } : {}),
      },
      // Project removal archives each active workspace and may run teardown/manager disposal,
      // each bounded on the daemon; wait for the terminal response or transport disconnect.
      timeout: options.timeout ?? 0,
    });
    if (!payload.accepted) {
      if (payload.blocked && payload.blocked.length > 0) {
        throw new ProjectRemoveBlockedError(payload.error ?? "Project removal blocked", {
          projectId: payload.projectId,
          blocked: payload.blocked,
          removedWorkspaceIds: payload.removedWorkspaceIds,
        });
      }
      throw new Error(payload.error ?? "removeProject rejected");
    }
    return { removedWorkspaceIds: payload.removedWorkspaceIds };
  }

  /** Top-level keys replace; `null` removes the key. Resolves to the agent's metadata afterwards. */
  async setAgentMetadata(
    agentId: string,
    patch: Record<string, JsonValue>,
    requestId?: string,
  ): Promise<Record<string, JsonValue>> {
    this.requireEntityMetadata();
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"agent.metadata.update.response">({
        requestId,
        message: { type: "agent.metadata.update.request", agentId, patch },
      });
    if (!payload.accepted || !payload.metadata) {
      throw new Error(payload.error ?? "setAgentMetadata rejected");
    }
    return payload.metadata;
  }

  /** Top-level keys replace; `null` removes the key. Resolves to the workspace's metadata afterwards. */
  async setWorkspaceMetadata(
    workspaceId: string,
    patch: Record<string, JsonValue>,
    requestId?: string,
  ): Promise<Record<string, JsonValue>> {
    this.requireEntityMetadata();
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"workspace.metadata.update.response">({
        requestId,
        message: { type: "workspace.metadata.update.request", workspaceId, patch },
      });
    if (!payload.accepted || !payload.metadata) {
      throw new Error(payload.error ?? "setWorkspaceMetadata rejected");
    }
    return payload.metadata;
  }

  async setWorkspaceTitle(
    workspaceId: string,
    title: string | null,
    requestId?: string,
  ): Promise<{ title: string | null }> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.title.set.request",
        workspaceId,
        title,
      },
      responseType: "workspace.title.set.response",
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setWorkspaceTitle rejected");
    }
    return { title: payload.title };
  }

  async setWorkspaceBaseBranch(options: {
    workspaceId: string;
    baseRef: string;
    requestId?: string;
  }): Promise<{ baseRef: string | null }> {
    const { requestId, workspaceId, baseRef } = options;
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"workspace.base_branch.set.response">({
        requestId,
        message: { type: "workspace.base_branch.set.request", workspaceId, baseRef },
      });
    if (!payload.accepted)
      throw new Error(payload.error ?? "Changing the workspace base branch failed");
    return { baseRef: payload.baseRef };
  }

  async inspectWorkspaceRecovery(
    workspaceId: string,
    requestId?: string,
    timeout?: number,
  ): Promise<WorkspaceRecoveryState> {
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"workspace.recovery.inspect.response">({
        requestId,
        timeout,
        message: {
          type: "workspace.recovery.inspect.request",
          workspaceId,
        },
      });
    return payload.state;
  }

  /** Latest archive first. Gate on `server_info.features.workspaceArchiveList`. */
  async listArchivedWorkspaces(
    options: {
      limit: number;
      query?: string;
      workspaceId?: string;
      includeBackground?: boolean;
      /** Rows archived before this one. Only a host with `features.archiveHeads` honours it. */
      before?: { archivedAt: string; workspaceId: string };
      signal?: AbortSignal;
      timeout?: number;
    },
    requestId?: string,
  ): Promise<{ workspaces: ArchivedWorkspacePayload[]; hasMore: boolean }> {
    const { signal, timeout, ...request } = options;
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"workspace.archive.list.response">({
        requestId,
        signal,
        timeout,
        message: { type: "workspace.archive.list.request", ...request },
      });
    return { workspaces: payload.workspaces, hasMore: payload.hasMore };
  }

  async restoreWorkspace(workspaceId: string, requestId?: string, timeout?: number): Promise<void> {
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"workspace.recovery.restore.response">({
        requestId,
        message: {
          type: "workspace.recovery.restore.request",
          workspaceId,
        },
        // Restore may wait behind an active archive/removal before running a bounded restore stage;
        // wait for the terminal response or transport disconnect instead of timing out mid-workflow.
        timeout: timeout ?? 0,
      });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "Workspace recovery was rejected by the host");
    }
  }

  async resumeAgent(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    options?: { agentId?: string },
  ): Promise<AgentSnapshotPayload> {
    this.requireToolPolicyEvaluation(overrides?.toolPolicy);
    const requestId = this.createRequestId();
    const message = this.codec.parseInbound({
      type: "resume_agent_request",
      requestId,
      handle,
      ...(options?.agentId ? { agentId: options.agentId } : {}),
      ...(overrides ? { overrides } : {}),
    });

    const status = await this.sendRequest({
      requestId,
      message,
      timeout: REOPEN_AGENT_TIMEOUT_MS,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const resumed = this.codec.parseAgentResumedStatus(msg.payload);
        if (resumed && resumed.requestId === requestId) {
          return resumed;
        }
        return null;
      },
    });

    return status.agent;
  }

  async importAgent(input: ImportAgentInput): Promise<AgentSnapshotPayload> {
    const requestId = this.createRequestId(input.requestId);
    const message = this.codec.parseInbound({
      type: "import_agent_request",
      requestId,
      providerId: input.providerId,
      providerHandleId: input.providerHandleId,
      ...(input.cwd ? { cwd: input.cwd } : {}),
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.newWorkspace ? { newWorkspace: true } : {}),
      ...(input.labels && Object.keys(input.labels).length > 0 ? { labels: input.labels } : {}),
    });

    const status = await this.sendRequest({
      requestId,
      message,
      timeout: input.timeout ?? REOPEN_AGENT_TIMEOUT_MS,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const resumed = this.codec.parseAgentResumedStatus(msg.payload);
        if (resumed && resumed.requestId === requestId) {
          return resumed;
        }

        const failed = this.codec.parseAgentCreateFailedStatus(msg.payload);
        if (failed && failed.requestId === requestId) {
          return failed;
        }

        return null;
      },
    });

    if (status.status === "agent_create_failed") {
      throw new Error(status.error);
    }

    return status.agent;
  }

  async refreshAgent(agentId: string, requestId?: string): Promise<AgentRefreshedStatusPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = this.codec.parseInbound({
      type: "refresh_agent_request",
      agentId,
      requestId: resolvedRequestId,
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const refreshed = this.codec.parseAgentRefreshedStatus(msg.payload);
        if (refreshed && refreshed.requestId === resolvedRequestId) {
          return refreshed;
        }
        return null;
      },
    });
  }

  async fetchAgentTimeline(
    agentId: string,
    options: FetchAgentTimelineOptions = {},
  ): Promise<FetchAgentTimelinePayload> {
    // COMPAT(wholeTurnTimeline): added after v0.13.2 (#8010); remove after 2027-04-27 once the daemon floor supports whole-turn pages.
    // Reading history predates this capability and must keep working on older hosts.
    if (this.connectionState.status === "connecting") await this.whenConnected();
    const supportsWholeTurns = this.hostFeatures()?.wholeTurnTimeline === true;
    const resolvedRequestId = this.createRequestId(options.requestId);
    const message = this.codec.parseInbound({
      type: "fetch_agent_timeline_request",
      ...(supportsWholeTurns && options.wholeTurns !== undefined
        ? { wholeTurns: options.wholeTurns }
        : {}),
      agentId,
      requestId: resolvedRequestId,
      ...(options.direction ? { direction: options.direction } : {}),
      ...(options.cursor ? { cursor: options.cursor } : {}),
      ...(typeof options.limit === "number" ? { limit: options.limit } : {}),
      ...(options.projection ? { projection: options.projection } : {}),
      ...(options.mergeWindow === true ? { mergeWindow: true } : {}),
    });

    const payload = await this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options.timeout,
      signal: options.signal,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "fetch_agent_timeline_response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });

    if (payload.error) {
      throw new Error(payload.error);
    }

    return payload;
  }

  /**
   * Walks bounded timeline pages one RPC at a time (`tail` -> `before`, or `after` forward).
   * Validates monotonic cursors, rejects mid-walk resets or epoch changes, honors `signal`,
   * and never issues `limit: 0`.
   */
  fetchAgentTimelinePages(
    agentId: string,
    options?: RenAgentTimelinePagesOptions,
  ): AsyncIterable<FetchAgentTimelinePayload> {
    return iterateAgentTimelinePages(
      (pageOptions) => this.fetchAgentTimeline(agentId, pageOptions),
      options,
    );
  }

  /**
   * Collects timeline history chronologically by walking bounded `fetchAgentTimelinePages()` RPCs.
   * Never issues `limit: 0`. Pass `maxEntries` and `signal` when bounding work.
   */
  fetchAllAgentTimeline(
    agentId: string,
    options?: RenAgentTimelineFetchAllOptions,
  ): Promise<RenAgentTimelineFetchAllResult> {
    return fetchAllAgentTimeline(
      (pageOptions) => this.fetchAgentTimeline(agentId, pageOptions),
      options,
    );
  }

  fetchAgentPrompts(options: ren.FetchAgentPromptsOptions) {
    const send = this.sendNamespacedCorrelatedSessionRequest<"agent.timeline.prompts.response">;
    return ren.fetchAgentPrompts(send.bind(this), options);
  }

  async searchAgentTimeline({
    agentId,
    query,
    cursor,
    requestId: requestedId,
    timeout,
  }: AgentTimelineSearchOptions): Promise<AgentTimelineSearchPayload> {
    const requestId = this.createRequestId(requestedId);
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      timeout,
      message: { type: "agent.timeline.search.request", requestId, agentId, query, cursor },
      responseType: "agent.timeline.search.response",
    });
    if (payload.error) throw new Error(payload.error);
    return payload;
  }

  async listProviderSubagents(
    parentAgentId: string,
    options: { requestId?: string; timeout?: number } = {},
  ): Promise<ProviderSubagentListPayload> {
    // COMPAT(providerSubagents): added in v0.1.107, remove gate after 2027-01-12.
    if (this.hostFeatures()?.providerSubagents !== true) {
      throw new HostFeatureUnsupportedError(
        "providerSubagents",
        "Update the host to list provider subagents.",
      );
    }
    const requestId = this.createRequestId(options.requestId);
    const message = this.codec.parseInbound({
      type: "agent.provider_subagents.list.request",
      parentAgentId,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (response) =>
        response.type === "agent.provider_subagents.list.response" &&
        response.payload.requestId === requestId
          ? response.payload
          : null,
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    return payload;
  }

  supportsRunningProviderSubagents(): boolean {
    return this.hostFeatures()?.renProviderSubagentsRunning === true;
  }

  listRunningProviderSubagents(options: { requestId?: string; timeout?: number } = {}) {
    if (!this.supportsRunningProviderSubagents()) {
      return Promise.reject(
        new HostFeatureUnsupportedError(
          "renProviderSubagentsRunning",
          "Update the host to list running provider subagents.",
        ),
      );
    }
    const send =
      this.sendNamespacedCorrelatedSessionRequest<"agent.provider_subagents.list_running.response">;
    return ren.listRunningProviderSubagents(send.bind(this), options);
  }

  listProviderSubagentsBatch(
    parentAgentIds: readonly string[],
    options: { requestId?: string; timeout?: number } = {},
  ) {
    if (!this.supportsRunningProviderSubagents()) {
      return Promise.reject(
        new HostFeatureUnsupportedError(
          "renProviderSubagentsRunning",
          "Update the host to list provider subagents in batch.",
        ),
      );
    }
    const send =
      this.sendNamespacedCorrelatedSessionRequest<"agent.provider_subagents.list_batch.response">;
    return ren.listProviderSubagentsBatch(send.bind(this), parentAgentIds, options);
  }

  async listAgentBackgroundWork(
    agentId: string,
    options: { requestId?: string; timeout?: number } = {},
  ): Promise<AgentBackgroundWorkItem[]> {
    this.assertAgentBackgroundWorkSupported();
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"agent.background_work.list.response">({
        requestId: options.requestId,
        timeout: options.timeout,
        message: { type: "agent.background_work.list.request", agentId },
      });
    if (payload.error) throw new Error(payload.error);
    return payload.items;
  }

  async stopAgentBackgroundWork(
    agentId: string,
    item: AgentBackgroundWorkItem,
    options: { requestId?: string; timeout?: number } = {},
  ): Promise<void> {
    // COMPAT(agentBackgroundWorkStop): added after v0.15.0, remove after 2027-05-03.
    if (this.hostFeatures()?.agentBackgroundWorkStop !== true)
      throw new Error("Update the host to stop background work.");
    if (!item.canStop || !item.stopToken) throw new Error("Background work cannot be stopped.");
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"agent.background_work.stop.response">({
        requestId: options.requestId,
        timeout: options.timeout ?? 30000,
        message: {
          type: "agent.background_work.stop.request",
          agentId,
          itemId: item.id,
          stopToken: item.stopToken,
        },
      });
    if (payload.error) throw new Error(payload.error);
  }

  observeAgentBackgroundWork(
    options: { signal?: AbortSignal } = {},
  ): OwnedSubscription<CorrelatedResponsePayload<"session.events.set_subscription.response">> {
    if (this.lastServerInfoMessage) this.assertAgentBackgroundWorkSupported();
    return this.observeEvents(["agent.background_work.update"], options);
  }

  private assertAgentBackgroundWorkSupported(): void {
    // COMPAT(agentBackgroundWork): added after v0.11.0-beta.5, remove gate after 2027-04-06.
    if (this.hostFeatures()?.agentBackgroundWork !== true) {
      throw new Error("Update the host to see an agent's background work.");
    }
  }

  async listAgentQueue(
    agentId: string,
    options: SyncRequestOptions = {},
  ): Promise<AgentQueueListResult> {
    this.assertAgentMessageQueueSupported();
    const { items, meta } = await this.readSync(AgentQueueCollection, { agentId }, options);
    return { held: meta.held, items: [...items] };
  }

  /** The agent's queue, kept current while subscribed. */
  agentQueue(agentId: string): AgentQueueStore {
    this.assertAgentMessageQueueSupported();
    return this.sync(AgentQueueCollection, { agentId });
  }

  // A failed subscription request that is not a host answer means the connection is unusable.
  private observeSync<T extends { subscriptionId: string }>(
    request: (accept: (value: T) => void) => Promise<T>,
  ): OwnedSubscription<T> {
    let resetSource = false;
    return this.owned.observe(
      async (accept) => {
        resetSource = false;
        try {
          return await request(accept);
        } catch (error) {
          resetSource =
            !(error instanceof DaemonRpcError) &&
            !(error instanceof SyncRpcError) &&
            this.isConnected;
          // The host's permission gate answers before its sync handler, so it names no sync code.
          if (error instanceof DaemonRpcError && error.code === "access_denied") {
            throw new SyncRpcError(error.userMessage, "forbidden", { cause: error });
          }
          throw error;
        }
      },
      undefined,
      () => {
        if (resetSource) {
          this.disposeTransport(1001, "Subscription request failed");
          this.scheduleReconnect({ reason: "Subscription request failed" });
        }
      },
    );
  }

  async withdrawAgentQueueItem(
    agentId: string,
    messageId: string,
    options: { requestId?: string; timeout?: number } = {},
  ): Promise<AgentQueueWithdrawResult> {
    this.assertAgentMessageQueueSupported();
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"agent.queue.withdraw.response">({
        requestId: options.requestId,
        timeout: options.timeout,
        message: { type: "agent.queue.withdraw.request", agentId, messageId },
      });
    if (payload.error) throw new Error(payload.error);
    if (payload.withdrawn) {
      if (!payload.item) throw new Error("Missing withdrawn queue item.");
      return { withdrawn: true, item: payload.item };
    }
    if (!payload.reason) throw new Error("Missing queue withdraw failure reason.");
    return { withdrawn: false, reason: payload.reason };
  }

  async promoteAgentQueueItem(
    agentId: string,
    messageId: string,
    activeTurnBehavior: ActiveTurnBehavior,
    options: { requestId?: string; timeout?: number } = {},
  ): Promise<AgentQueuePromoteResult> {
    this.assertAgentMessageQueueSupported();
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"agent.queue.promote.response">({
        requestId: options.requestId,
        timeout: options.timeout ?? SEND_AGENT_MESSAGE_TIMEOUT_MS,
        message: {
          type: "agent.queue.promote.request",
          agentId,
          messageId,
          activeTurnBehavior,
        },
      });
    if (payload.error) throw new Error(payload.error);
    if (payload.promoted) {
      return payload.dispatchedIds
        ? { promoted: true, dispatchedIds: payload.dispatchedIds }
        : { promoted: true };
    }
    if (!payload.reason) throw new Error("Missing queue promote failure reason.");
    return { promoted: false, reason: payload.reason };
  }

  private assertAgentMessageQueueSupported(): void {
    // COMPAT(agentMessageQueue): added in v0.18.2, remove gate after 2027-06-01.
    if (this.hostFeatures()?.agentMessageQueue !== true) {
      throw new HostFeatureUnsupportedError(
        "agentMessageQueue",
        "Update the host to view or manage an agent's message queue.",
      );
    }
  }

  async fetchProviderSubagentTimeline(
    parentAgentId: string,
    subagentId: string,
    options: FetchProviderSubagentTimelineOptions = {},
  ): Promise<ProviderSubagentTimelinePayload> {
    // COMPAT(projectedSubagentTimeline): added after v0.8.0, remove after 2027-03-14.
    if (this.hostFeatures()?.projectedSubagentTimeline !== true) {
      throw new HostFeatureUnsupportedError(
        "projectedSubagentTimeline",
        "Update the host to view subagent conversations.",
      );
    }
    const requestId = this.createRequestId(options.requestId);
    const message = this.codec.parseInbound({
      type: "agent.provider_subagents.timeline.get.request",
      parentAgentId,
      subagentId,
      requestId,
      ...(options.direction ? { direction: options.direction } : {}),
      ...(options.cursor ? { cursor: options.cursor } : {}),
      ...(typeof options.limit === "number" ? { limit: options.limit } : {}),
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (response) =>
        response.type === "agent.provider_subagents.timeline.get.response" &&
        response.payload.requestId === requestId
          ? response.payload
          : null,
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    return payload;
  }

  observeTimeline(
    agentIds: string[],
    options?: {
      signal?: AbortSignal;
      /** The caller's position per chat; the response answers whether each is at the head. */
      cursors?: Record<string, { epoch: string; seq: number }>;
    },
  ): OwnedSubscription<CorrelatedResponsePayload<"agent.timeline.set_subscription.response">> {
    return this.observe(
      "agent.timeline.set_subscription.response",
      {
        type: "agent.timeline.set_subscription.request",
        agentIds,
        // COMPAT(timelineFreshnessCheck): added after v0.15.3, remove after 2027-05-09.
        ...(options?.cursors && this.lastServerInfoMessage?.features?.timelineFreshnessCheck === true
          ? { cursors: options.cursors }
          : {}),
      },
      options,
    );
  }

  subscribeAgentTimeline(
    agentId: string,
    handler: (message: TimelineMessage) => void,
  ): TimelineSubscription {
    return subscribeTimeline(agentId, this.observeTimeline([agentId]), handler, (error) =>
      this.logger.error({ err: error }, "Timeline observation failed"),
    ).handle;
  }

  async buildAgentForkContext(
    agentId: string,
    options: AgentForkContextOptions = {},
  ): Promise<AgentForkContextPayload> {
    // COMPAT(agentForkContext): added in v0.1.102, remove gate after 2026-12-28.
    if (this.hostFeatures()?.agentForkContext !== true) {
      throw new HostFeatureUnsupportedError(
        "agentForkContext",
        "Update the host to build an agent's fork context.",
      );
    }
    // COMPAT(agentForkContextCursor): added in v0.1.108, remove gate after 2027-01-14.
    if (options.boundaryCursor && this.hostFeatures()?.agentForkContextCursor !== true) {
      throw new HostFeatureUnsupportedError(
        "agentForkContextCursor",
        "Update the host to fork from a timeline position.",
      );
    }
    if (
      options.portable === true &&
      this.hostFeatures()?.agentForkContextPortable !== true
    ) {
      throw new Error("Update the ren host to build portable fork context.");
    }
    const resolvedRequestId = this.createRequestId(options.requestId);
    const message = this.codec.parseInbound({
      type: "agent.fork_context.request",
      agentId,
      requestId: resolvedRequestId,
      ...(options.boundaryCursor ? { boundaryCursor: options.boundaryCursor } : {}),
      ...(options.boundaryMessageId ? { boundaryMessageId: options.boundaryMessageId } : {}),
      ...(options.portable === true ? { portable: true } : {}),
    });

    const payload = await this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options.timeout ?? 15000,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.fork_context.response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });

    if (payload.error) {
      throw new Error(payload.error);
    }

    return payload;
  }

  // ============================================================================
  // Agent Interaction
  // ============================================================================

  preflightAgentMessage(options: SendMessageOptions): AgentActiveTurnBehavior | undefined {
    this.assertAgentSenderSupported(options);
    return this.activeTurnBehaviorForHost(options);
  }

  async sendAgentMessage(
    agentId: string,
    text: string,
    options: SendMessageOptions = {},
  ): Promise<AgentMessageReceipt> {
    if (options.providerSwitch && this.hostFeatures()?.imperativeProviderSwitch !== true) {
      this.assertAgentSenderSupported(options);
      return this.sendWithLegacyProviderSwitch(agentId, text, {
        ...options,
        providerSwitch: options.providerSwitch,
      });
    }
    const activeTurnBehavior = this.preflightAgentMessage(options);
    const messageId =
      typeof options.messageId === "string" && options.messageId.trim().length > 0
        ? options.messageId
        : crypto.randomUUID();
    const initialRequestId = this.createRequestId();
    const template = structuredClone(
      this.codec.parseInbound({
        type: "send_agent_message_request",
        requestId: initialRequestId,
        agentId,
        text,
        sourceAgentId: options.sourceAgentId,
        sourceAgentServerId: options.sourceAgentServerId,
        sessionMode: options.sessionMode,
        messageId,
        activeTurnBehavior,
        ...(options.providerSwitch ? { providerSwitch: pickProviderSwitchTarget(options.providerSwitch) } : {}),
        images: options.images,
        attachments: options.attachments,
      }),
    );
    let attemptIndex = 0;
    const payload = await this.runIdempotentSend(SEND_AGENT_MESSAGE_TIMEOUT_MS, (timeout) => {
      const requestId = attemptIndex++ === 0 ? initialRequestId : this.createRequestId();
      const message = requestId === initialRequestId ? template : { ...template, requestId };
      return this.sendRequest({
        requestId,
        message,
        timeout,
        options: { skipQueue: true },
        select: (msg) => {
          if (msg.type !== "send_agent_message_response") {
            return null;
          }
          if (msg.payload.requestId !== requestId) {
            return null;
          }
          return msg.payload;
        },
      });
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "sendAgentMessage rejected");
    }
    return {
      ...(payload.disposition ? { disposition: payload.disposition } : {}),
      ...(payload.deliveryStatus ? { deliveryStatus: payload.deliveryStatus } : {}),
      ...(payload.activeTurnBehavior ? { activeTurnBehavior: payload.activeTurnBehavior } : {}),
      ...(payload.guidance ? { guidance: payload.guidance } : {}),
      ...(payload.messageId ? { messageId: payload.messageId } : {}),
    };
  }

  /** Moves the chat to another provider without sending a prompt. */
  async switchAgentProvider(
    agentId: string,
    options: SwitchAgentProviderOptions,
    requestOptions?: DaemonRequestOptions,
  ): Promise<SwitchAgentProviderResult>;
  async switchAgentProvider(
    agentId: string,
    options: LegacySwitchAgentProviderAndSendOptions,
    requestOptions?: DaemonRequestOptions,
  ): Promise<LegacySwitchAgentProviderAndSendResult>;
  async switchAgentProvider(
    agentId: string,
    options: SwitchAgentProviderOptions | LegacySwitchAgentProviderAndSendOptions,
    requestOptions: DaemonRequestOptions = {},
  ): Promise<SwitchAgentProviderResult | LegacySwitchAgentProviderAndSendResult> {
    if ("text" in options) {
      return this.switchAgentProviderAndSendLegacy(agentId, options, requestOptions);
    }
    // COMPAT(imperativeProviderSwitch): added in v0.23.0, drop the gate after 2027-06-27.
    if (this.hostFeatures()?.imperativeProviderSwitch !== true) {
      throw new HostFeatureUnsupportedError(
        "imperativeProviderSwitch",
        "Update the ren host to switch providers without sending a prompt.",
      );
    }
    const { activeTurnBehavior } = options;
    const payload = await this.requestAgentProviderSwitch(
      {
        agentId,
        ...pickProviderSwitchTarget(options),
        ...(activeTurnBehavior ? { activeTurnBehavior } : {}),
      },
      requestOptions,
    );
    if (!payload.agent) {
      throw new AgentProviderSwitchError("The host switched providers but returned no agent.");
    }
    return { agent: payload.agent };
  }

  /**
   * Switches provider and sends a prompt in one request, the only form older hosts accept.
   *
   * COMPAT(legacyCompoundProviderSwitch): added in v0.23.0, remove after 2027-06-27 once daemon
   * floor >= v0.23.0. Newer hosts take `switchAgentProvider`, or `sendAgentMessage` with
   * `providerSwitch`.
   */
  async switchAgentProviderAndSendLegacy(
    agentId: string,
    options: LegacySwitchAgentProviderAndSendOptions,
    requestOptions: DaemonRequestOptions = {},
  ): Promise<LegacySwitchAgentProviderAndSendResult> {
    if (this.hostFeatures()?.providerSwitching !== true) {
      throw new HostFeatureUnsupportedError(
        "providerSwitching",
        "Update the ren host to switch providers in an existing chat.",
      );
    }
    // An older host drops the field and switches right away, so require the queue.
    if (options.activeTurnBehavior === "queue") this.assertAgentMessageQueueSupported();
    const messageId =
      typeof options.messageId === "string" && options.messageId.trim().length > 0
        ? options.messageId
        : crypto.randomUUID();
    const initialRequestId = this.createRequestId(requestOptions.requestId);
    const template = structuredClone(
      this.codec.parseInbound({
        type: "agent.provider.switch.request",
        requestId: initialRequestId,
        agentId,
        ...pickProviderSwitchTarget(options),
        text: options.text,
        messageId,
        images: options.images,
        attachments: options.attachments,
        ...(options.activeTurnBehavior ? { activeTurnBehavior: options.activeTurnBehavior } : {}),
      }),
    );
    let attemptIndex = 0;
    const payload: AgentProviderSwitchResponseMessage["payload"] = await this.runIdempotentSend(
      requestOptions.timeout ?? DEFAULT_SESSION_RPC_TIMEOUT_MS,
      (timeout) => {
        const requestId = attemptIndex++ === 0 ? initialRequestId : this.createRequestId();
        const message = requestId === initialRequestId ? template : { ...template, requestId };
        return this.sendRequest({
          requestId,
          message,
          timeout,
          options: { skipQueue: true },
          select: (msg) => {
            if (msg.type !== "agent.provider.switch.response") {
              return null;
            }
            if (msg.payload.requestId !== requestId) {
              return null;
            }
            return msg.payload;
          },
        });
      },
    );
    if (!payload.accepted) {
      throw new AgentProviderSwitchError(
        payload.error ?? "switchAgentProvider rejected",
        payload.agent,
      );
    }
    return {
      ...(payload.agent ? { agent: payload.agent } : {}),
      ...(payload.deliveryStatus ? { deliveryStatus: payload.deliveryStatus } : {}),
    };
  }

  /**
   * An older host drops `providerSwitch` from a send and runs the message on the current provider.
   *
   * COMPAT(legacyCompoundProviderSwitch): added in v0.23.0, remove after 2027-06-27.
   */
  private async sendWithLegacyProviderSwitch(
    agentId: string,
    text: string,
    options: SendMessageOptions & { providerSwitch: AgentProviderSwitchTarget },
  ): Promise<AgentMessageReceipt> {
    const isExpressible =
      options.activeTurnBehavior === "queue" &&
      !options.sourceAgentId &&
      !options.sourceAgentServerId &&
      !options.sessionMode;
    if (this.hostFeatures()?.providerSwitching !== true || !isExpressible) {
      throw new HostFeatureUnsupportedError(
        "imperativeProviderSwitch",
        "Update the ren host to send a message that switches providers.",
      );
    }
    const messageId = options.messageId ?? crypto.randomUUID();
    const { deliveryStatus } = await this.switchAgentProviderAndSendLegacy(agentId, {
      ...options.providerSwitch,
      text,
      messageId,
      images: options.images,
      attachments: options.attachments,
      activeTurnBehavior: "queue",
    });
    return { ...(deliveryStatus ? { deliveryStatus } : {}), messageId };
  }

  private async requestAgentProviderSwitch(
    request: Omit<AgentProviderSwitchRequest, "type" | "requestId">,
    requestOptions: DaemonRequestOptions = {},
  ): Promise<AgentProviderSwitchResponseMessage["payload"]> {
    const requestId = this.createRequestId(requestOptions.requestId);
    const message = this.codec.parseInbound({
      type: "agent.provider.switch.request",
      requestId,
      ...request,
    });
    const payload: AgentProviderSwitchResponseMessage["payload"] = await this.sendRequest({
      requestId,
      message,
      timeout: requestOptions.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.provider.switch.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new AgentProviderSwitchError(
        payload.error ?? "switchAgentProvider rejected",
        payload.agent,
      );
    }
    return payload;
  }

  private assertAgentSenderSupported(options: SendMessageOptions): void {
    if (options.sourceAgentId && this.hostFeatures()?.agentMessageProvenance !== true) {
      throw new Error("Update the ren host to send messages with agent provenance.");
    }
    if (options.sourceAgentServerId && this.hostFeatures()?.agentMessageBatching !== true) {
      throw new Error("Update the ren host to send messages with a qualified agent address.");
    }
  }

  private runIdempotentSend<T>(
    totalTimeoutMs: number,
    attempt: (timeoutMs: number) => Promise<T>,
  ): Promise<T> {
    return runWithSendReconnectRecovery(
      {
        totalTimeoutMs,
        getStatus: () => this.connectionState.status,
        getGeneration: () => this.connectionGeneration,
        canReconnect: () =>
          this.connectionState.status !== "disposed" &&
          this.connectionState.status !== "idle" &&
          this.shouldReconnect &&
          this.config.reconnect?.enabled !== false &&
          !this.helloRejectionValue,
        getTerminalError: () =>
          this.helloRejectionValue ? createHelloRejectedError(this.helloRejectionValue) : null,
        subscribeStatus: (listener) => this.subscribeConnectionStatus(listener),
        subscribeReconnectDisabled: (listener) => {
          this.reconnectDisabledListeners.add(listener);
          return () => {
            this.reconnectDisabledListeners.delete(listener);
          };
        },
      },
      attempt,
    );
  }

  /** The behavior to put on the wire for this host. */
  private activeTurnBehaviorForHost(
    options: SendMessageOptions,
  ): AgentActiveTurnBehavior | undefined {
    const requested = options.activeTurnBehavior;
    if (!options.sourceAgentId) {
      // COMPAT(nonAgentMessageQueue): added in v0.18.2, remove after 2027-06-01 once daemon
      // floor >= v0.18.2. Older hosts reject activeTurnBehavior "queue" without sourceAgentId.
      if (requested === "queue" && this.hostFeatures()?.nonAgentMessageQueue !== true) {
        throw new Error(
          "Update the ren host to queue a message behind a running turn without an agent sender.",
        );
      }
      return requested;
    }
    if (this.hostFeatures()?.agentActiveTurnBehaviors === true) return requested;
    // COMPAT(agentActiveTurnBehaviors): added in v0.17.2, remove after 2027-05-22 once daemon
    // floor >= v0.17.2. Older hosts reject queue and read an agent's steer as queue, so queue
    // goes out as the host's own agent default and a real steer needs an update.
    if (requested === "steer")
      throw new Error(
        "Update the ren host to steer a running turn from an agent. Leave the behavior out to queue the message, or use interrupt.",
      );
    return requested === "interrupt" ? "interrupt" : undefined;
  }

  async sendMessage(
    agentId: string,
    text: string,
    options?: SendMessageOptions,
  ): Promise<AgentMessageReceipt> {
    return this.sendAgentMessage(agentId, text, options);
  }

  async rewindAgent(
    agentId: string,
    messageId: string,
    mode: "conversation" | "files" | "both",
    options: DaemonRequestOptions = {},
  ): Promise<AgentRewindResponseMessage["payload"]> {
    // COMPAT(rewind): added in v0.1.X, drop the gate when floor >= v0.1.X.
    if (this.hostFeatures()?.rewind !== true) {
      throw new HostFeatureUnsupportedError("rewind", "Update the host to rewind an agent.");
    }
    const requestId = this.createRequestId(options.requestId);
    const message = this.codec.parseInbound({
      type: "agent.rewind.request",
      requestId,
      agentId,
      messageId,
      mode,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.rewind.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.ok) {
      throw new Error(payload.error ?? "Agent rewind failed");
    }
    return payload;
  }

  async cancelAgent(agentId: string): Promise<void> {
    await this.cancelAgentRun(agentId);
  }

  /** `cancelAgent`, plus the agent's snapshot when the host still has it loaded. */
  async cancelAgentRun(
    agentId: string,
    options: DaemonRequestOptions = {},
  ): Promise<{ agent: AgentSnapshotPayload | null }> {
    const requestId = this.createRequestId(options.requestId);
    const message = this.codec.parseInbound({
      type: "cancel_agent_request",
      agentId,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "cancel_agent_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    return { agent: payload.agent };
  }

  private expectedProviderWireField(options?: {
    expectedProvider?: AgentProvider;
  }): { expectedProvider: AgentProvider } | Record<string, never> {
    if (
      options?.expectedProvider &&
      this.hostFeatures()?.providerSwitching === true
    ) {
      return { expectedProvider: options.expectedProvider };
    }
    return {};
  }

  async setAgentMode(
    agentId: string,
    modeId: string,
    options?: { expectedProvider?: AgentProvider },
  ): Promise<AgentProviderNotice | null> {
    const requestId = this.createRequestId();
    const message = this.codec.parseInbound({
      type: "set_agent_mode_request",
      agentId,
      modeId,
      ...this.expectedProviderWireField(options),
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "set_agent_mode_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setAgentMode rejected");
    }
    return payload.notice ?? null;
  }

  async setAgentModel(
    agentId: string,
    modelId: string | null,
    options?: { expectedProvider?: AgentProvider },
  ): Promise<void> {
    const requestId = this.createRequestId();
    const message = this.codec.parseInbound({
      type: "set_agent_model_request",
      agentId,
      modelId,
      ...this.expectedProviderWireField(options),
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "set_agent_model_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setAgentModel rejected");
    }
  }

  /**
   * Changes the agent's own provider options: top-level keys replace, `null` removes the key.
   * A daemon without `providerOptionControls` takes each key as a feature write.
   */
  async setAgentOptions(
    agentId: string,
    patch: Record<string, unknown>,
    options?: { expectedProvider?: AgentProvider },
  ): Promise<AgentProviderNotice | null> {
    return this.applyAgentConfig(agentId, { options: patch }, options);
  }

  async setAgentThinkingOption(
    agentId: string,
    thinkingOptionId: string | null,
    options?: { expectedProvider?: AgentProvider },
  ): Promise<AgentProviderNotice | null> {
    const requestId = this.createRequestId();
    const message = this.codec.parseInbound({
      type: "set_agent_thinking_request",
      agentId,
      thinkingOptionId,
      ...this.expectedProviderWireField(options),
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "set_agent_thinking_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setAgentThinkingOption rejected");
    }
    return payload.notice ?? null;
  }

  /**
   * Applies a whole agent-config bundle in one request. Use this instead of
   * chaining the single-field setters when the values belong together so client
   * interruption and other mutations cannot interleave between steps. A
   * provider rejection can still leave earlier steps applied.
   * Gated on `server_info.features.agentConfigApply`.
   */
  async applyAgentConfig(
    agentId: string,
    config: AgentConfigApply,
    options?: DaemonRequestOptions & { expectedProvider?: AgentProvider },
  ): Promise<AgentProviderNotice | null> {
    // COMPAT(agentConfigApply): added in v0.3.2, remove gate after 2027-02-11.
    if (this.hostFeatures()?.agentConfigApply !== true) {
      throw new HostFeatureUnsupportedError(
        "agentConfigApply",
        "Update the host to apply agent settings together.",
      );
    }
    const requestId = this.createRequestId(options?.requestId);
    const message = this.codec.parseInbound({
      type: "agent.config.apply.request",
      agentId,
      config,
      ...this.expectedProviderWireField(options),
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      timeout: options?.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.config.apply.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "applyAgentConfig rejected");
    }
    return payload.notice ?? null;
  }

  async restartServer(
    reason?: string,
    requestId?: string,
    options?: { timeout?: number; killTerminals?: boolean },
  ): Promise<RestartRequestedStatusPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = this.codec.parseInbound({
      type: "restart_server_request",
      ...(reason && reason.trim().length > 0 ? { reason } : {}),
      requestId: resolvedRequestId,
      ...(options?.killTerminals ? { killTerminals: true } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options?.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const restarted = this.codec.parseRestartRequestedStatus(msg.payload);
        if (!restarted) {
          return null;
        }
        if (restarted.requestId !== resolvedRequestId) {
          return null;
        }
        return restarted;
      },
    });
  }

  async shutdownServer(options?: ShutdownServerOptions): Promise<ShutdownRequestedStatusPayload> {
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = this.codec.parseInbound({
      type: "shutdown_server_request",
      requestId: resolvedRequestId,
      ...(options?.keepTerminals ? { keepTerminals: true } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options?.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const shutdown = this.codec.parseShutdownRequestedStatus(msg.payload);
        if (!shutdown) {
          return null;
        }
        if (shutdown.requestId !== resolvedRequestId) {
          return null;
        }
        return shutdown;
      },
    });
  }

  // ============================================================================
  // Audio / Voice
  // ============================================================================

  async startDictationStream(
    dictationId: string,
    format: string,
    options?: StartDictationStreamOptions,
  ): Promise<void> {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_DICTATION_START_TIMEOUT_MS;
    const ack = this.waitForWithCancel(
      (msg) => {
        if (msg.type !== "dictation_stream_ack") {
          return null;
        }
        if (msg.payload.dictationId !== dictationId) {
          return null;
        }
        if (msg.payload.ackSeq !== -1) {
          return null;
        }
        return msg.payload;
      },
      timeoutMs,
      { skipQueue: true },
    );
    const ackPromise = ack.promise.then(() => undefined);

    const streamError = this.waitForWithCancel(
      (msg) => {
        if (msg.type !== "dictation_stream_error") {
          return null;
        }
        if (msg.payload.dictationId !== dictationId) {
          return null;
        }
        return msg.payload;
      },
      timeoutMs,
      { skipQueue: true },
    );
    const errorPromise = streamError.promise.then((payload) => {
      throw new DictationStreamError(payload.error, payload);
    });

    const cleanupError = new Error("Cancelled dictation start waiter");
    try {
      const sent = this.sendSessionMessageStrict({
        type: "dictation_stream_start",
        dictationId,
        format,
      });
      const response = Promise.race([ackPromise, errorPromise]);
      await Promise.race([response, sent.then(() => response)]);
    } catch (error) {
      throw toDictationStreamError(error);
    } finally {
      ack.cancel(cleanupError);
      streamError.cancel(cleanupError);
      void ackPromise.catch(() => undefined);
      void errorPromise.catch(() => undefined);
    }
  }

  sendDictationStreamChunk(
    dictationId: string,
    seq: number,
    audio: string,
    format: string,
  ): Promise<void> {
    return this.sendSessionMessageStrict({
      type: "dictation_stream_chunk",
      dictationId,
      seq,
      audio,
      format,
    });
  }

  async finishDictationStream(
    dictationId: string,
    finalSeq: number,
  ): Promise<{ dictationId: string; text: string }> {
    const final = this.waitForWithCancel(
      (msg) => {
        if (msg.type !== "dictation_stream_final") {
          return null;
        }
        if (msg.payload.dictationId !== dictationId) {
          return null;
        }
        return msg.payload;
      },
      0,
      { skipQueue: true },
    );

    const streamError = this.waitForWithCancel(
      (msg) => {
        if (msg.type !== "dictation_stream_error") {
          return null;
        }
        if (msg.payload.dictationId !== dictationId) {
          return null;
        }
        return msg.payload;
      },
      0,
      { skipQueue: true },
    );

    const finishAccepted = this.waitForWithCancel<DictationFinishAcceptedPayload>(
      (msg) => {
        if (msg.type !== "dictation_stream_finish_accepted") {
          return null;
        }
        if (msg.payload.dictationId !== dictationId) {
          return null;
        }
        return msg.payload;
      },
      DEFAULT_DICTATION_FINISH_ACCEPT_TIMEOUT_MS,
      { skipQueue: true },
    );

    const finalPromise = final.promise;
    const errorPromise = streamError.promise.then((payload) => {
      throw new DictationStreamError(payload.error, payload);
    });
    const finishAcceptedPromise = finishAccepted.promise;

    const finalOutcomePromise = finalPromise.then((payload) => ({
      kind: "final" as const,
      payload,
    }));
    const errorOutcomePromise = errorPromise.then(
      () => ({
        kind: "error" as const,
        error: new Error("Unexpected dictation stream error state"),
      }),
      (error) => ({
        kind: "error" as const,
        error: error instanceof Error ? error : new Error(String(error)),
      }),
    );
    const finishAcceptedOutcomePromise = finishAcceptedPromise.then(
      (payload) => ({ kind: "accepted" as const, payload }),
      (error) => {
        if (isWaiterTimeoutError(error)) {
          return { kind: "accepted_timeout" as const };
        }
        return {
          kind: "accepted_error" as const,
          error: error instanceof Error ? error : new Error(String(error)),
        };
      },
    );

    const waitForFinalResult = async (
      timeoutMs: number,
    ): Promise<{ dictationId: string; text: string }> => {
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        const outcome = await Promise.race([finalOutcomePromise, errorOutcomePromise]);
        if (outcome.kind === "error") {
          throw outcome.error;
        }
        return outcome.payload;
      }

      const hardCeilingMs = Math.max(DEFAULT_DICTATION_FINISH_MAX_TIMEOUT_MS, timeoutMs);
      let inactivityHandle: ReturnType<typeof setTimeout> | null = null;
      let hardCeilingHandle: ReturnType<typeof setTimeout> | null = null;
      let settled = false;
      let resolveTimeoutPromise!: (value: { kind: "timeout"; timeoutMs: number }) => void;
      const timeoutPromise = new Promise<{ kind: "timeout"; timeoutMs: number }>((resolve) => {
        resolveTimeoutPromise = resolve;
      });

      const resolveTimeout = (elapsedLimitMs: number) => {
        if (settled) {
          return;
        }
        settled = true;
        resolveTimeoutPromise({ kind: "timeout", timeoutMs: elapsedLimitMs });
      };

      const armInactivityTimer = () => {
        if (settled) {
          return;
        }
        if (inactivityHandle) {
          clearTimeout(inactivityHandle);
        }
        inactivityHandle = setTimeout(() => resolveTimeout(timeoutMs), timeoutMs);
      };

      armInactivityTimer();
      hardCeilingHandle = setTimeout(() => resolveTimeout(hardCeilingMs), hardCeilingMs);

      const unsubscribeAck = this.on("dictation_stream_ack", (message) => {
        if (message.payload.dictationId === dictationId) {
          armInactivityTimer();
        }
      });
      const unsubscribePartial = this.on("dictation_stream_partial", (message) => {
        if (message.payload.dictationId === dictationId) {
          armInactivityTimer();
        }
      });

      try {
        const outcome = await Promise.race([
          finalOutcomePromise,
          errorOutcomePromise,
          timeoutPromise,
        ]);

        if (outcome.kind === "timeout") {
          throw new DictationStreamError(
            `Timeout waiting for dictation finalization (${outcome.timeoutMs}ms)`,
            { retryable: true },
          );
        }
        if (outcome.kind === "error") {
          throw outcome.error;
        }
        return outcome.payload;
      } finally {
        settled = true;
        if (inactivityHandle) {
          clearTimeout(inactivityHandle);
        }
        if (hardCeilingHandle) {
          clearTimeout(hardCeilingHandle);
        }
        unsubscribeAck();
        unsubscribePartial();
      }
    };

    const cleanupError = new Error("Cancelled dictation finish waiter");
    try {
      const sent = this.sendSessionMessageStrict({
        type: "dictation_stream_finish",
        dictationId,
        finalSeq,
      });
      const response = Promise.race([
        finalOutcomePromise,
        errorOutcomePromise,
        finishAcceptedOutcomePromise,
      ]);
      const firstOutcome = await Promise.race([response, sent.then(() => response)]);

      if (firstOutcome.kind === "final") {
        return firstOutcome.payload;
      }
      if (firstOutcome.kind === "error") {
        throw firstOutcome.error;
      }
      if (firstOutcome.kind === "accepted_error") {
        throw firstOutcome.error;
      }

      if (firstOutcome.kind === "accepted") {
        return await waitForFinalResult(
          firstOutcome.payload.timeoutMs + DEFAULT_DICTATION_FINISH_TIMEOUT_GRACE_MS,
        );
      }

      return await waitForFinalResult(DEFAULT_DICTATION_FINISH_FALLBACK_TIMEOUT_MS);
    } catch (error) {
      throw toDictationStreamError(error);
    } finally {
      final.cancel(cleanupError);
      streamError.cancel(cleanupError);
      finishAccepted.cancel(cleanupError);
      void finalPromise.catch(() => undefined);
      void finalOutcomePromise.catch(() => undefined);
      void errorPromise.catch(() => undefined);
      void finishAcceptedPromise.catch(() => undefined);
    }
  }

  cancelDictationStream(dictationId: string): void {
    this.sendSessionMessageStrict({ type: "dictation_stream_cancel", dictationId });
  }

  // ============================================================================
  // Git Operations
  // ============================================================================

  async getCheckoutStatus(
    cwd: string,
    options?: { requestId?: string },
  ): Promise<CheckoutStatusPayload> {
    const requestId = options?.requestId;

    if (!requestId) {
      const existing = this.checkoutStatusInFlight.get(cwd);
      if (existing) {
        return existing;
      }
    }

    const resolvedRequestId = this.createRequestId(requestId);
    const message = this.codec.parseInbound({
      type: "checkout_status_request",
      cwd,
      requestId: resolvedRequestId,
    });

    const responsePromise = this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "checkout_status_response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });

    if (!requestId) {
      this.checkoutStatusInFlight.set(cwd, responsePromise);
      void responsePromise
        .finally(() => {
          if (this.checkoutStatusInFlight.get(cwd) === responsePromise) {
            this.checkoutStatusInFlight.delete(cwd);
          }
        })
        .catch(() => undefined);
    }

    return responsePromise;
  }

  observeDiff(compare: DiffCompare): OwnedSubscription<DiffState> {
    return this.diffStreams.observe(compare);
  }

  async listCheckoutCommits(
    cwd: string,
    requestId?: string,
  ): Promise<{ baseRef: string | null; commits: CheckoutCommit[] }> {
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"checkout.commits.list.response">({
        requestId,
        message: {
          type: "checkout.commits.list.request",
          cwd,
        },
        timeout: 60000,
      });
    if (payload.error) {
      throw new Error(payload.error.message);
    }
    return { baseRef: payload.baseRef, commits: payload.commits };
  }

  async getCommitFileDiff(
    cwd: string,
    sha: string,
    path: string,
    options?: string | { requestId?: string; ignoreWhitespace?: boolean },
  ): Promise<{ file: ParsedDiffFile | null }> {
    const { requestId, ignoreWhitespace } =
      typeof options === "string" ? { requestId: options } : (options ?? {});
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"checkout.commits.file_diff.response">({
        requestId,
        message: {
          type: "checkout.commits.file_diff.request",
          ignoreWhitespace,
          cwd,
          sha,
          path,
        },
        timeout: 60000,
      });
    if (payload.error) {
      throw new Error(payload.error.message);
    }
    return { file: payload.file };
  }

  async createWorkspace(
    input: CreateWorkspaceRequestOptions,
    requestId?: string,
  ): Promise<WorkspaceCreatePayload> {
    this.assertOpen();
    const resolvedRequestId = this.createRequestId(requestId ?? input.requestId);
    if (input.source.kind === "managed_directory") this.requireProjectlessWorkspaces();
    if (input.background !== undefined || input.callerAgentId) this.requireBackgroundWorkspaces();
    if (input.agent?.background !== undefined)
      throw new Error("Configure background on the workspace, not its initial agent.");
    if (input.metadata !== undefined || input.agent?.metadata !== undefined)
      this.requireEntityMetadata();
    let agentConfig = input.agent
      ? resolveAgentConfig(input.agent, firstAgentCwdSource(input.source))
      : undefined;
    this.requireToolPolicyEvaluation(agentConfig?.toolPolicy);
    if (
      input.source.kind === "directory" &&
      input.source.reuseExisting !== undefined &&
      this.hostFeatures()?.renDirectoryWorkspaceReuse !== true
    ) {
      throw new Error("Update the host to use reuseExisting.");
    }
    const result = await this.creations.createWorkspace({
      ...input,
      requestId: resolvedRequestId,
      ...(input.agent && agentConfig ? { agent: { ...input.agent, config: agentConfig } } : {}),
    });
    const reused = result.reused ?? result.creation?.reused;
    return {
      ...result,
      workspace: result.workspace ?? null,
      agent: result.agent ?? undefined,
      ...(reused !== undefined ? { reused } : {}),
      setupTerminalId: result.setupTerminalId ?? null,
      requestId: result.requestId ?? resolvedRequestId,
    };
  }

  async getBranchSuggestions(
    options: { cwd: string; query?: string; limit?: number; refMode?: "exact" },
    requestId?: string,
  ): Promise<BranchSuggestionsPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "branch_suggestions_request",
        cwd: options.cwd,
        query: options.query,
        limit: options.limit,
        refMode: options.refMode,
      },
      responseType: "branch_suggestions_response",
    });
  }

  async getDirectorySuggestions(
    options: {
      query: string;
      limit?: number;
    },
    requestId?: string,
  ): Promise<DirectorySuggestionsPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "directory_suggestions_request",
        query: options.query,
        limit: options.limit,
      },
      responseType: "directory_suggestions_response",
      // Home-tree scans on large home dirs can take several seconds; don't cut
      // the suggestion request off early (it would surface as an empty list).
    });
  }

  inspectPath(path: string, requestId?: string) {
    const send = this.sendNamespacedCorrelatedSessionRequest<"path.inspect.response">;
    return ren.inspectPath(send.bind(this), path, requestId);
  }

  // ============================================================================
  // File Explorer
  // ============================================================================

  private async requestFileExplorer(
    cwd: string,
    path: string,
    mode: "list" | "file",
    requestId?: string,
    maxBytes?: number,
    timeout?: number,
  ): Promise<FileExplorerPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "file_explorer_request",
        cwd,
        path,
        mode,
        ...(maxBytes ? { maxBytes } : {}),
      },
      responseType: "file_explorer_response",
      timeout,
    });
  }

  async listDirectory(
    cwd: string,
    path: string,
    requestId?: string,
  ): Promise<FileExplorerDirectoryPayload> {
    const payload = await this.requestFileExplorer(cwd, path, "list", requestId);
    if (payload.error) {
      throw new Error(payload.error);
    }
    if (!payload.directory) {
      throw new Error("Directory listing unavailable.");
    }
    return payload.directory;
  }

  /**
   * `timeout` bounds the whole transfer, not each frame. `0` disables the timer (as
   * `workspace.create` does) for files that legitimately take longer than the default over a
   * slow link; a dead connection still rejects on disconnect.
   */
  async readFile(
    cwd: string,
    path: string,
    requestId?: string,
    maxBytes?: number,
    timeout?: number,
  ): Promise<FileReadResult> {
    const resolvedRequestId = this.createRequestId(requestId);
    maxBytes ||= undefined;
    this.pendingBinaryFileReads.set(resolvedRequestId, { cwd, path, maxBytes });
    try {
      const payload = await this.requestFileExplorer(
        cwd,
        path,
        "file",
        resolvedRequestId,
        maxBytes,
        timeout,
      );
      if (payload.error) {
        throw new Error(payload.error);
      }
      const result = this.completedBinaryFileReads.get(resolvedRequestId);
      this.completedBinaryFileReads.delete(resolvedRequestId);
      if (!result) {
        throw new Error("File unavailable.");
      }
      return result;
    } finally {
      this.pendingBinaryFileReads.delete(resolvedRequestId);
      this.activeBinaryFileTransfers.delete(resolvedRequestId);
    }
  }

  private assertUploadTransportConnected(uploadTransport: DaemonTransport | null): void {
    if (this.transport !== uploadTransport || this.connectionState.status !== "connected") {
      throw new DaemonConnectionError("Connection changed during file upload");
    }
  }

  private async streamUploadFileChunks(params: {
    bytes: Uint8Array;
    chunkSize: number;
    requestId: string;
    uploadTransport: DaemonTransport | null;
    isSettled: () => boolean;
    responsePromise: Promise<FileUploadResult>;
    sendFrame: (frame: Uint8Array) => Promise<unknown>;
  }): Promise<boolean> {
    const { bytes, chunkSize, requestId, uploadTransport, isSettled, responsePromise, sendFrame } =
      params;
    const unpaced = uploadTransport?.supportsDrain === false;
    // On transports without bufferedAmount backpressure (React Native / Android OkHttp),
    // confirm a 1 MiB window has drained via a correlated session ping/pong before queuing
    // more chunks so OkHttp's 16 MiB outbound queue never overflows and closes with code 1001.
    const unpacedFlushWindowBytes = 1024 * 1024;
    let unpacedBytesSinceFlush = 0;

    for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
      // Native WebSocket.send encodes binary synchronously. Let rendering and
      // incoming messages run between bounded pieces on every platform.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (isSettled()) return true;
      this.assertUploadTransportConnected(uploadTransport);
      const chunkEnd = Math.min(offset + chunkSize, bytes.byteLength);
      const chunk = bytes.subarray(offset, chunkEnd);
      await sendFrame(
        encodeFileTransferFrame({
          opcode: FileTransferOpcode.FileChunk,
          requestId,
          payload: chunk,
        }),
      );
      if (!unpaced) continue;
      unpacedBytesSinceFlush += chunk.byteLength;
      if (unpacedBytesSinceFlush < unpacedFlushWindowBytes || chunkEnd >= bytes.byteLength) {
        continue;
      }
      unpacedBytesSinceFlush = 0;
      if (isSettled()) return true;
      this.assertUploadTransportConnected(uploadTransport);
      const flushPing = this.ping({ timeoutMs: 0 });
      void flushPing.catch(() => undefined);
      await Promise.race([flushPing, responsePromise]);
      if (isSettled()) return true;
    }

    return false;
  }

  async uploadFile(input: FileUploadInput): Promise<FileUploadResult> {
    const chunkSize = input.chunkSize ?? 128 * 1024;
    if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
      throw new Error("Invalid chunkSize: expected a positive integer.");
    }
    const bytes = asUint8Array(input.bytes);
    if (!bytes) {
      throw new Error("File bytes are required.");
    }
    // The file frames bypass the send queue, so start only on an open connection.
    await this.whenConnected();
    const uploadTransport = this.transport;
    const resolvedRequestId = this.createRequestId(input.requestId);
    const modifiedAt = input.modifiedAt ?? new Date().toISOString();
    // Do not start the 60s RPC deadline while chunks are still streaming; slow uplinks can
    // legitimately take longer than 60s to finish sending all chunks. The response deadline
    // starts once FileEnd is sent.
    const responsePromise = this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message: {
        type: "file.upload.request",
        fileName: input.fileName,
        mimeType: input.mimeType,
        size: bytes.byteLength,
        modifiedAt,
        requestId: resolvedRequestId,
      },
      responseType: "file.upload.response",
      timeout: 0,
      options: { skipQueue: true },
    });

    let settled = false;
    void responsePromise.then(
      () => {
        settled = true;
        return undefined;
      },
      () => {
        settled = true;
        return undefined;
      },
    );
    const sendFrame = (frame: Uint8Array) =>
      Promise.race([this.sendBinaryFrame(frame), responsePromise]);
    try {
      await sendFrame(
        encodeFileTransferFrame({
          opcode: FileTransferOpcode.FileBegin,
          requestId: resolvedRequestId,
          metadata: {
            mime: input.mimeType,
            size: bytes.byteLength,
            encoding: "binary",
            modifiedAt,
            fileName: input.fileName,
          },
        }),
      );

      if (settled) return await responsePromise;
      const settledDuringChunks = await this.streamUploadFileChunks({
        bytes,
        chunkSize,
        requestId: resolvedRequestId,
        uploadTransport,
        isSettled: () => settled,
        responsePromise,
        sendFrame,
      });
      if (settledDuringChunks) return await responsePromise;

      await sendFrame(
        encodeFileTransferFrame({
          opcode: FileTransferOpcode.FileEnd,
          requestId: resolvedRequestId,
        }),
      );
    } catch (error) {
      this.rejectWaitersForRequestId(
        resolvedRequestId,
        error instanceof Error ? error : new Error(String(error)),
      );
      throw error;
    }

    if (settled) return await responsePromise;
    let responseDeadline: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeoutError = new DaemonConnectionError(
        `No response to file.upload.request after ${DEFAULT_SESSION_RPC_TIMEOUT_MS}ms`,
        "DAEMON_REQUEST_TIMEOUT",
      );
      responseDeadline = setTimeout(() => {
        this.rejectWaitersForRequestId(resolvedRequestId, timeoutError);
      }, DEFAULT_SESSION_RPC_TIMEOUT_MS);
      return await responsePromise;
    } finally {
      if (responseDeadline !== null) clearTimeout(responseDeadline);
    }
  }

  // ============================================================================
  // Provider Models / Commands
  // ============================================================================

  async listProviderModels(
    provider: AgentProvider,
    options?: { cwd?: string; requestId?: string },
  ): Promise<ListProviderModelsPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "list_provider_models_request",
        provider,
        cwd: options?.cwd,
      },
      responseType: "list_provider_models_response",
      // Provider SDK cold starts (especially model discovery) can exceed 60s.
      timeout: 90000,
    });
  }

  async listProviderModes(
    provider: AgentProvider,
    options?: { cwd?: string; requestId?: string },
  ): Promise<ListProviderModesPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "list_provider_modes_request",
        provider,
        cwd: options?.cwd,
      },
      responseType: "list_provider_modes_response",
      timeout: 90000,
    });
  }

  /**
   * The controls a draft agent would show and the options it would run with: `config.json`
   * defaults merged with the draft's own `providerOptions`, resolved by the daemon.
   */
  async listProviderControls(
    draftConfig: ListCommandsDraftConfig,
    options?: { requestId?: string },
  ): Promise<ListProviderControlsPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "provider.controls.list.request", draftConfig },
      responseType: "provider.controls.list.response",
      timeout: 90000,
    });
  }

  async getProvidersSnapshot(options?: {
    cwd?: string;
    waitFor?: "all" | { provider: AgentProvider };
    ifNoneMatch?: string;
    /** Hashes of snapshot bodies the caller holds; the daemon omits a body it names. */
    knownHashes?: string[];
    requestId?: string;
  }): Promise<GetProvidersSnapshotPayload> {
    const payload = await this.requestProvidersSnapshot(options);
    return normalizeProvidersSnapshotPayload(payload, this.config.providerSnapshots !== "wire");
  }

  private requestProvidersSnapshot(options?: {
    cwd?: string;
    waitFor?: "all" | { provider: AgentProvider };
    ifNoneMatch?: string;
    knownHashes?: string[];
    requestId?: string;
  }): Promise<GetProvidersSnapshotPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "get_providers_snapshot_request",
        cwd: options?.cwd,
        waitFor: options?.waitFor,
        ifNoneMatch: options?.ifNoneMatch,
        knownHashes: options?.knownHashes,
      },
      responseType: "get_providers_snapshot_response",
    });
  }

  async getDaemonConfig(
    requestId?: string,
    options?: { includeProfileUsage?: boolean },
  ): Promise<GetDaemonConfigResponse["payload"]> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "get_daemon_config_request",
        includeProfileUsage: options?.includeProfileUsage,
      },
      responseType: "get_daemon_config_response",
    });
  }

  async getDaemonStatus(options?: DaemonStatusOptions): Promise<DaemonStatusPayload> {
    if (this.hostFeatures()?.daemonStatusRpc !== true) {
      throw new Error("Update the host to read daemon status.");
    }
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "daemon.get_status.request",
        includeProviders: options?.includeProviders,
        ...(options?.forceRefresh !== undefined ? { forceRefresh: options.forceRefresh } : {}),
      },
      responseType: "daemon.get_status.response",
      timeout: options?.timeout,
    });
  }

  async reloadDaemonConfig(requestId?: string): Promise<DaemonConfigReloadResponse["payload"]> {
    this.requireDaemonConfigReloadSupport();
    return this.sendNamespacedCorrelatedSessionRequest({
      requestId,
      message: { type: "daemon.config.reload.request" },
    });
  }

  async setDaemonPassword(
    input: { password: string | null; currentPassword?: string },
    requestId?: string,
  ): Promise<DaemonAuthPasswordSetResponse["payload"]> {
    this.requireDaemonPasswordManagementSupport();
    return this.sendNamespacedCorrelatedSessionRequest<"daemon.auth.password.set.response">({
      requestId,
      message: {
        type: "daemon.auth.password.set.request",
        password: input.password,
        ...(input.currentPassword !== undefined ? { currentPassword: input.currentPassword } : {}),
      },
    });
  }

  // ============================================================================
  // Daemon Access & Accounts
  // ============================================================================

  private requireDaemonAccounts(): void {
    // COMPAT(daemonAccounts): added in v0.24.0, remove after 2027-06-18.
    if (this.hostFeatures()?.daemonAccounts !== true) {
      throw Object.assign(new Error("Update the host to use daemon accounts and access control."), {
        code: "unsupported_capability",
      });
    }
  }

  /**
   * Account updates route by the host's subscription id. Without host-owned subscriptions the
   * client substitutes a local id that never matches them, so observation is refused up front.
   */
  private requireAccessObservation(): void {
    this.requireDaemonAccounts();
    const info = this.getLastServerInfoMessage();
    if (
      info?.features?.ownedSubscriptions !== true ||
      this.config.capabilities?.[CLIENT_CAPS.ownedSubscriptions] === false
    ) {
      throw Object.assign(new Error("Update the host to watch daemon accounts."), {
        code: "unsupported_capability",
      });
    }
  }

  async getAccessStatus(requestId?: string): Promise<AccessStatusResult> {
    this.requireDaemonAccounts();
    return this.sendNamespacedCorrelatedSessionRequest<"access.status.get.response">({
      requestId,
      message: { type: "access.status.get.request" },
    });
  }

  async setAccessPolicy(
    input: { mode?: AccessMode },
    requestId?: string,
  ): Promise<AccessPolicySetResult> {
    this.requireDaemonAccounts();
    return this.sendNamespacedCorrelatedSessionRequest<"access.policy.set.response">({
      requestId,
      message: {
        type: "access.policy.set.request",
        ...(input.mode !== undefined ? { mode: input.mode } : {}),
      },
    });
  }

  async listAccessAccounts(requestId?: string): Promise<AccessAccountsSnapshot> {
    this.requireDaemonAccounts();
    const result =
      await this.sendNamespacedCorrelatedSessionRequest<"access.accounts.list.response">({
        requestId,
        message: { type: "access.accounts.list.request" },
      });
    return {
      accounts: result.accounts,
      ...(result.invitations !== undefined ? { invitations: result.invitations } : {}),
    };
  }

  observeAccessAccounts(
    listener?: (snapshot: AccessAccountsSnapshot) => void,
  ): OwnedSubscription<CorrelatedResponsePayload<"access.accounts.list.response">> {
    const subscription = this.observe("access.accounts.list.response", {
      type: "access.accounts.list.request",
      observe: true,
    });
    if (listener) {
      attachAccessAccountsListener(subscription, listener);
    }
    return subscription;
  }

  async updateAccessAccount(
    patch: Omit<AccessAccountUpdateRequest, "type" | "requestId">,
    requestId?: string,
  ): Promise<AccessAccountUpdateResult> {
    this.requireDaemonAccounts();
    return this.sendNamespacedCorrelatedSessionRequest<"access.account.update.response">({
      requestId,
      message: { ...patch, type: "access.account.update.request" },
    });
  }

  async revokeAccessAccount(
    accountId: string,
    requestId?: string,
  ): Promise<AccessAccountRevokeResult> {
    this.requireDaemonAccounts();
    return this.sendNamespacedCorrelatedSessionRequest<"access.account.revoke.response">({
      requestId,
      message: { type: "access.account.revoke.request", accountId },
    });
  }

  async revokeAccessCredential(
    credentialId: string,
    requestId?: string,
  ): Promise<AccessCredentialRevokeResult> {
    this.requireDaemonAccounts();
    return this.sendNamespacedCorrelatedSessionRequest<"access.credential.revoke.response">({
      requestId,
      message: { type: "access.credential.revoke.request", credentialId },
    });
  }

  async setAccessAccountAvatar(
    input: { accountId?: string; source: AccessAvatarSource },
    requestId?: string,
  ): Promise<AccessAccountAvatarSetResult> {
    this.requireDaemonAccounts();
    return this.sendNamespacedCorrelatedSessionRequest<"access.account.avatar.set.response">({
      requestId,
      message: {
        type: "access.account.avatar.set.request",
        ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
        source: input.source,
      },
    });
  }

  async getAccessAccountAvatar(
    accountId: string,
    requestId?: string,
  ): Promise<AccessAccountAvatarGetResult> {
    this.requireDaemonAccounts();
    return this.sendNamespacedCorrelatedSessionRequest<"access.account.avatar.get.response">({
      requestId,
      message: { type: "access.account.avatar.get.request", accountId },
    });
  }

  async createAccessInvitation(
    input: AccessInvitationRequest,
    requestId?: string,
  ): Promise<AccessInvitationCreateResult> {
    this.requireDaemonAccounts();
    return this.sendNamespacedCorrelatedSessionRequest<"access.invitation.create.response">({
      requestId,
      message: {
        type: "access.invitation.create.request",
        targetKind: input.targetKind,
        ...(input.targetAccountId !== undefined ? { targetAccountId: input.targetAccountId } : {}),
        ...(input.targetLabel !== undefined ? { targetLabel: input.targetLabel } : {}),
        ...(input.targetPermissions !== undefined
          ? { targetPermissions: input.targetPermissions }
          : {}),
        ...(input.expiresInMs !== undefined ? { expiresInMs: input.expiresInMs } : {}),
      },
    });
  }

  async listAccessInvitations(requestId?: string): Promise<AccessInvitationListResult> {
    this.requireDaemonAccounts();
    return this.sendNamespacedCorrelatedSessionRequest<"access.invitation.list.response">({
      requestId,
      message: { type: "access.invitation.list.request" },
    });
  }

  async revokeAccessInvitation(
    invitationId: string,
    requestId?: string,
  ): Promise<AccessInvitationRevokeResult> {
    this.requireDaemonAccounts();
    return this.sendNamespacedCorrelatedSessionRequest<"access.invitation.revoke.response">({
      requestId,
      message: { type: "access.invitation.revoke.request", invitationId },
    });
  }

  async upsertExternalAccessAccount(
    input: AccessAccountUpsertExternalInput,
    requestId?: string,
  ): Promise<AccessAccountUpsertExternalResult> {
    this.requireDaemonAccounts();
    return this.sendNamespacedCorrelatedSessionRequest<"access.account.upsert_external.response">({
      requestId,
      message: {
        ...input,
        permissions: [...input.permissions],
        type: "access.account.upsert_external.request",
      },
    });
  }

  async evictAccessSessions(
    target: AccessSessionEvictTarget,
    requestId?: string,
  ): Promise<AccessSessionEvictResult> {
    this.requireDaemonAccounts();
    return this.sendNamespacedCorrelatedSessionRequest<"access.session.evict.response">({
      requestId,
      message: {
        type: "access.session.evict.request",
        ...("sessionId" in target
          ? { sessionId: target.sessionId }
          : { accountId: target.accountId }),
      },
    });
  }

  async setAccessSessionScope(
    sessionId: string,
    scope: SessionScope | null,
    requestId?: string,
  ): Promise<AccessSessionSetScopeResult> {
    this.requireDaemonAccounts();
    return this.sendNamespacedCorrelatedSessionRequest<"access.session.set_scope.response">({
      requestId,
      message: {
        type: "access.session.set_scope.request",
        sessionId,
        scope,
      },
    });
  }

  async collectDiagnostics(requestId?: string): Promise<DiagnosticsPayload> {
    return this.sendNamespacedCorrelatedSessionRequest({
      requestId,
      message: {
        type: "diagnostics.request",
      },
    });
  }

  async patchDaemonConfig(
    config: MutableDaemonConfigPatch,
    requestId?: string,
  ): Promise<{ requestId: string; config: MutableDaemonConfig }> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "set_daemon_config_request",
        config,
      },
      responseType: "set_daemon_config_response",
    });
  }

  async listLocalSpeechModels(requestId?: string): Promise<LocalSpeechModel[]> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "speech.local_models.list.request" },
      responseType: "speech.local_models.list.response",
    });
    if (payload.error) throw new Error(payload.error);
    return payload.models;
  }

  async downloadLocalSpeechModel(modelId: string, requestId?: string): Promise<void> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "speech.local_models.download.request", modelId },
      responseType: "speech.local_models.download.response",
    });
    if (payload.error) throw new Error(payload.error);
  }

  async deleteLocalSpeechModel(modelId: string, requestId?: string): Promise<void> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "speech.local_models.delete.request", modelId },
      responseType: "speech.local_models.delete.response",
    });
    if (payload.error) throw new Error(payload.error);
  }

  async readProjectConfig(repoRoot: string, requestId?: string): Promise<ReadProjectConfigPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "read_project_config_request",
        repoRoot,
      },
      responseType: "read_project_config_response",
    });
  }

  async writeProjectConfig(input: WriteProjectConfigInput): Promise<WriteProjectConfigPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: input.requestId,
      message: {
        type: "write_project_config_request",
        repoRoot: input.repoRoot,
        config: input.config,
        expectedRevision: input.expectedRevision,
      },
      responseType: "write_project_config_response",
    });
  }

  async refreshProvidersSnapshot(options?: {
    cwd?: string;
    providers?: AgentProvider[];
    requestId?: string;
  }): Promise<RefreshProvidersSnapshotPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "refresh_providers_snapshot_request",
        cwd: options?.cwd,
        providers: options?.providers,
      },
      responseType: "refresh_providers_snapshot_response",
      timeout: 120000,
    });
  }

  async getProviderDiagnostic(
    provider: AgentProvider,
    options?: { requestId?: string },
  ): Promise<ProviderDiagnosticPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider_diagnostic_request",
        provider,
      },
      responseType: "provider_diagnostic_response",
      timeout: 180000,
    });
  }

  /** Install and update links plus installed state. Requires `features.providerInstallation`. */
  async inspectProviderInstallation(
    provider: AgentProvider,
    options?: { refresh?: boolean; requestId?: string },
  ): Promise<ProviderInstallationInspectPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"provider.installation.inspect.response">({
      requestId: options?.requestId,
      message: {
        type: "provider.installation.inspect.request",
        provider,
        ...(options?.refresh ? { refresh: true } : {}),
      },
      timeout: 60_000,
    });
  }

  /** Whether the provider reports a newer version. Requires `features.providerInstallation`. */
  async checkProviderUpdates(
    provider: AgentProvider,
    options?: { refresh?: boolean; requestId?: string },
  ): Promise<ProviderInstallationCheckUpdatesPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"provider.installation.check_updates.response">(
      {
        requestId: options?.requestId,
        message: {
          type: "provider.installation.check_updates.request",
          provider,
          ...(options?.refresh ? { refresh: true } : {}),
        },
        timeout: 60_000,
      },
    );
  }

  /**
   * Store (string) or clear (null) secrets of a provider instance. Resolves with which secret
   * fields now have a value, never the values.
   */
  async setProviderInstanceSecrets(
    provider: AgentProvider,
    secrets: Record<string, string | null>,
    options?: { requestId?: string },
  ): Promise<ProviderInstanceSecretsSetPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"provider.instance.secrets.set.response">({
      requestId: options?.requestId,
      message: { type: "provider.instance.secrets.set.request", provider, secrets },
      timeout: 15_000,
    });
  }

  /** Starts the provider's update, or joins the running one. Follow it with `observeProviderUpdates`. */
  async updateProvider(
    provider: AgentProvider,
    options?: { requestId?: string },
  ): Promise<ProviderInstallationUpdatePayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"provider.installation.update.response">({
      requestId: options?.requestId,
      message: { type: "provider.installation.update.request", provider },
      timeout: 60_000,
    });
  }

  /**
   * The provider's running update, or null, then `provider.installation.update.progress` as updates
   * start, report output and settle, and `provider.installation.update.cleared` when a refresh drops a
   * failed update. Survives reconnects: each new snapshot replaces the previous one, and an update
   * that settled while disconnected reads as null. An update that already finished is never sent.
   */
  observeProviderUpdates(
    provider: AgentProvider,
    options?: { signal?: AbortSignal },
  ): OwnedSubscription<
    CorrelatedResponsePayload<"provider.installation.update.subscribe.response">
  > {
    return this.observe(
      "provider.installation.update.subscribe.response",
      { type: "provider.installation.update.subscribe.request", provider },
      options,
    );
  }

  async listUsageReports(
    options?: {
      agentId?: string;
      requestId?: string;
      timeout?: number;
      forceRefresh?: boolean;
      reportIds?: string[];
    },
    onReport?: (report: UsageReportEntry) => void,
  ): Promise<UsageListReportsPayload> {
    const features = this.hostFeatures();
    if (!supportsUsageReports(features)) {
      throw new Error("Update the host to see usage.");
    }
    assertOneUsageSelector(options);
    const requestId = this.createRequestId(options?.requestId);
    const reports: UsageReportEntry[] = [];
    let active = true;
    const unsubscribe = this.subscribeRawMessages((message) => {
      if (
        !active ||
        !("payload" in message) ||
        !("requestId" in message.payload) ||
        message.payload.requestId !== requestId
      )
        return;
      if (message.type === "usage.list_reports.response" || message.type === "rpc_error") {
        active = false;
        return;
      }
      if (message.type !== "usage.list_reports.update") return;
      reports.push(message.payload.report);
      onReport?.(message.payload.report);
    });
    try {
      const response = await this.sendRequest({
        requestId,
        timeout: options?.timeout,
        message: {
          type: "usage.list_reports.request",
          requestId,
          forceRefresh: options?.forceRefresh,
          reportIds: options?.reportIds,
          agentId: options?.agentId,
        },
        select: (message) =>
          message.type === "usage.list_reports.response" && message.payload.requestId === requestId
            ? message.payload
            : null,
      });
      if (response.error !== null) throw new Error(response.error);
      return { requestId, reports };
    } finally {
      active = false;
      unsubscribe();
    }
  }

  async listCommands(options: ListCommandsOptions): Promise<ListCommandsPayload>;
  async listCommands(agentId: string, requestId?: string): Promise<ListCommandsPayload>;
  async listCommands(
    agentId: string,
    options?: LegacyListCommandsOptions,
  ): Promise<ListCommandsPayload>;
  async listCommands(
    input: ListCommandsOptions | string,
    legacyOptions?: LegacyListCommandsOptions | string,
  ): Promise<ListCommandsPayload> {
    const options = normalizeListCommandsOptions(input, legacyOptions);
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "list_commands_request",
        agentId: options.agentId,
        ...(options.draftConfig ? { draftConfig: options.draftConfig } : {}),
      },
      responseType: "list_commands_response",
    });
  }

  // ============================================================================
  // Permissions
  // ============================================================================

  async respondToPermission(
    agentId: string,
    requestId: string,
    response: AgentPermissionResponse,
  ): Promise<void> {
    this.sendSessionMessage({
      type: "agent_permission_response",
      agentId,
      requestId,
      response,
    });
  }

  async listPlugins(): Promise<PluginListItem[]> {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "plugin.list.request", requestId },
      responseType: "plugin.list.response",
    });
    return payload.plugins;
  }

  async getPluginLogs(pluginId: string): Promise<PluginLogEntry[]> {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "plugin.logs.get.request", requestId, pluginId },
      responseType: "plugin.logs.get.response",
    });
    return payload.entries;
  }

  private requireAuthentication(): void {
    if (this.hostFeatures()?.pluginAuthentication !== true)
      throw new Error("Update the host to use plugin authentication.");
  }

  readonly authentication = {
    listSources: async () => {
      this.requireAuthentication();
      const requestId = this.createRequestId();
      return this.sendCorrelatedSessionRequest({
        requestId,
        message: { type: "authentication.list_sources.request", requestId },
        responseType: "authentication.list_sources.response",
      });
    },
    start: async (sourceId: string, methodId: string, options?: { isLocalClient?: boolean }) => {
      this.requireAuthentication();
      const requestId = this.createRequestId();
      const effectiveIsLocalClient =
        options?.isLocalClient === false || this.transport?.local === false
          ? false
          : options?.isLocalClient;
      return this.sendCorrelatedSessionRequest({
        requestId,
        message: {
          type: "authentication.start.request",
          requestId,
          sourceId,
          methodId,
          ...(effectiveIsLocalClient !== undefined
            ? { isLocalClient: effectiveIsLocalClient }
            : {}),
        },
        responseType: "authentication.start.response",
      });
    },
    input: async (attemptId: string, promptId: string, value: string) => {
      this.requireAuthentication();
      const requestId = this.createRequestId();
      return this.sendCorrelatedSessionRequest({
        requestId,
        message: { type: "authentication.input.request", requestId, attemptId, promptId, value },
        responseType: "authentication.input.response",
      });
    },
    cancel: async (attemptId: string) => {
      this.requireAuthentication();
      const requestId = this.createRequestId();
      return this.sendCorrelatedSessionRequest({
        requestId,
        message: { type: "authentication.cancel.request", requestId, attemptId },
        responseType: "authentication.cancel.response",
      });
    },
    disconnect: async (sourceId: string) => {
      this.requireAuthentication();
      const requestId = this.createRequestId();
      return this.sendCorrelatedSessionRequest({
        requestId,
        message: { type: "authentication.disconnect.request", requestId, sourceId },
        responseType: "authentication.disconnect.response",
      });
    },
    revoke: async (sourceId: string) => {
      this.requireAuthentication();
      const requestId = this.createRequestId();
      return this.sendCorrelatedSessionRequest({
        requestId,
        message: { type: "authentication.revoke.request", requestId, sourceId },
        responseType: "authentication.revoke.response",
      });
    },
    observeSources: (options?: { signal?: AbortSignal }) => {
      this.requireAuthentication();
      return this.observe(
        "authentication.list_sources.response",
        { type: "authentication.list_sources.request", subscribe: true },
        options,
      );
    },
    observeAttempt: (attemptId: string, options?: { signal?: AbortSignal }) => {
      this.requireAuthentication();
      return this.observe(
        "authentication.observe_attempt.response",
        { type: "authentication.observe_attempt.request", attemptId },
        options,
      );
    },
  };

  async installDirectoryPlugin(path: string, id?: string): Promise<PluginListItem> {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "plugin.directory.install.request", requestId, path, ...(id ? { id } : {}) },
      responseType: "plugin.directory.install.response",
    });
    return payload.plugin;
  }

  async installPluginSource(input: {
    source: string;
    id?: string;
    ref?: string;
  }): Promise<PluginListItem> {
    const requestId = this.createRequestId();
    // COMPAT(pluginSourceInstallation): added in v0.8.0; remove after 2027-03-16 once daemon floor supports source identifiers.
    if (this.hostFeatures()?.pluginSourceInstallation !== true) {
      throw new Error("Update the host to install plugin sources.");
    }
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "plugin.source.install.request",
        requestId,
        source: input.source,
        ...(input.id ? { id: input.id } : {}),
        ...(input.ref ? { ref: input.ref } : {}),
      },
      responseType: "plugin.source.install.response",
      timeout: 5 * 60 * 1000,
    });
    return payload.plugin;
  }

  private requirePluginUpdates(): void {
    // COMPAT(pluginSourceUpdates): added in v0.8.0; remove after 2027-03-16 once daemon floor supports reviewed updates.
    if (this.hostFeatures()?.pluginSourceUpdates !== true)
      throw new Error("Update the host to review plugin updates.");
  }

  async previewPluginUpdates(
    input: { pluginId?: string; target?: PluginUpdateSelection } = {},
  ): Promise<PluginUpdatePreview[]> {
    this.requirePluginUpdates();
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "plugin.source.update.preview.request", requestId, ...input },
      responseType: "plugin.source.update.preview.response",
      timeout: 300_000,
    });
    return payload.plugins;
  }

  async applyPluginUpdates(proposals: PluginUpdateProposal[]): Promise<PluginUpdateResult[]> {
    this.requirePluginUpdates();
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "plugin.source.update.apply.request", requestId, proposals },
      responseType: "plugin.source.update.apply.response",
      timeout: 300_000,
    });
    return payload.plugins;
  }

  async reloadPlugin(pluginId: string): Promise<PluginListItem> {
    return this.managePlugin("reload", pluginId);
  }

  async enablePlugin(pluginId: string): Promise<PluginListItem> {
    return this.managePlugin("enable", pluginId);
  }

  async disablePlugin(pluginId: string): Promise<PluginListItem> {
    return this.managePlugin("disable", pluginId);
  }

  async setPluginRequired(pluginId: string, required: boolean): Promise<PluginListItem> {
    // COMPAT(pluginRequired): added in v0.20.4, remove gate after 2027-06-09 once daemon floor supports required plugins.
    if (this.hostFeatures()?.pluginRequired !== true) {
      throw new Error("Update the host to configure required plugins.");
    }
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "plugin.set_required.request", requestId, pluginId, required },
      responseType: "plugin.set_required.response",
    });
    return payload.plugin;
  }

  async removePlugin(pluginId: string): Promise<void> {
    const requestId = this.createRequestId();
    await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "plugin.remove.request", requestId, pluginId },
      responseType: "plugin.remove.response",
    });
  }

  private async managePlugin(
    action: "reload" | "enable" | "disable",
    pluginId: string,
  ): Promise<PluginListItem> {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: `plugin.${action}.request`, requestId, pluginId },
      responseType: `plugin.${action}.response`,
      // Reload tears the plugin down and starts it again before the daemon answers, and it queues
      // behind other plugin lifecycle work. Wait for that answer instead of failing the reload at
      // the request deadline while the daemon keeps loading it.
      ...(action === "reload" ? { timeout: 0 } : {}),
    });
    return payload.plugin;
  }

  /**
   * A `Uint8Array` input or output crosses the wire as a binary frame. Any other value is JSON and
   * must not contain a `Uint8Array`.
   */
  async invokePluginRpc(pluginId: string, method: string, input: unknown): Promise<unknown> {
    assertPluginWireValue(input, "input");
    const requestId = this.createRequestId();
    if (!(input instanceof Uint8Array)) {
      const payload = await this.sendCorrelatedSessionRequest({
        requestId,
        message: {
          type: "plugin.rpc.invoke.request",
          requestId,
          pluginId,
          method,
          input,
        },
        responseType: "plugin.rpc.invoke.response",
      });
      return payload.output;
    }
    this.requirePluginSubscriptions();
    const frame = encodePluginInputFrame({ requestId, pluginId, method, payload: input });
    const payload = await this.sendCorrelatedRequest({
      requestId,
      message: { type: "plugin.rpc.invoke.request", requestId, pluginId, method, input: null },
      responseType: "plugin.rpc.invoke.response",
      options: { skipQueue: true },
      transmit: () => this.sendBinaryFrame(frame),
    });
    return payload.output;
  }

  /** One subscription to a plugin subscription handler; events arrive as updates and binary. */
  observePluginRpc(
    pluginId: string,
    method: string,
    input: unknown,
    options?: { signal?: AbortSignal },
  ): OwnedSubscription<CorrelatedResponsePayload<"plugin.rpc.subscribe.response">> {
    assertPluginWireValue(input, "input");
    return this.observe(
      "plugin.rpc.subscribe.response",
      { type: "plugin.rpc.subscribe.request", pluginId, method, input },
      options,
    );
  }

  private requirePluginSubscriptions(): void {
    if (this.hostFeatures()?.pluginSubscriptions !== true)
      throw new Error("Update the host to use plugin subscriptions and binary plugin RPC");
  }

  /** The host confirms an answer on this connection only when both sides own subscriptions. */
  assertPermissionConfirmationSupported(): void {
    this.ensureConnected();
    if (this.config.capabilities?.[CLIENT_CAPS.ownedSubscriptions] === false) {
      throw new Error(
        "Enable the ownedSubscriptions capability to wait for permission confirmation.",
      );
    }
    // COMPAT(ownedSubscriptions): added in v0.8.0, remove gate after 2027-06-25. Older hosts only
    // confirm to a connection that subscribes to agent events.
    if (this.hostFeatures()?.ownedSubscriptions !== true) {
      throw new HostFeatureUnsupportedError(
        "ownedSubscriptions",
        "Update the host to wait for permission confirmation.",
      );
    }
  }

  async respondToPermissionAndWait(
    agentId: string,
    requestId: string,
    response: AgentPermissionResponse,
    timeout = 15000,
  ): Promise<AgentPermissionResolvedPayload> {
    const message = this.codec.parseInbound({
      type: "agent_permission_response",
      agentId,
      requestId,
      response,
    });
    return this.sendRequest({
      requestId,
      message,
      timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent_permission_resolved") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        if (msg.payload.agentId !== agentId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  // ============================================================================
  // Waiting / Streaming Helpers
  // ============================================================================

  async waitForFinish(agentId: string, timeout = 60000): Promise<WaitForFinishResult> {
    const requestId = this.createRequestId();
    const hasTimeout = Number.isFinite(timeout) && timeout > 0;
    const message = this.codec.parseInbound({
      type: "wait_for_finish_request",
      requestId,
      agentId,
      ...(hasTimeout ? { timeoutMs: timeout } : {}),
    });
    const payload = await this.sendCorrelatedRequest({
      requestId,
      message,
      responseType: "wait_for_finish_response",
      timeout: hasTimeout ? timeout + 5000 : 0,
      options: { skipQueue: true },
    });
    return {
      status: payload.status,
      final: payload.final,
      error: payload.error,
      lastMessage: payload.lastMessage,
    };
  }

  // ============================================================================
  // Terminals
  // ============================================================================

  observeTerminals(input: {
    cwd?: string;
    workspaceId?: string;
    signal?: AbortSignal;
  }): TerminalListObservation {
    // COMPAT(terminalCollection): added in v0.16, remove after 2027-06.
    if (input.cwd === undefined && this.hostFeatures()?.terminalCollection !== true)
      throw new Error("Update the host to list terminals across workspaces.");
    const { signal, ...query } = input;
    const observation = this.observe(
      "terminals_changed",
      { type: "subscribe_terminals_request", ...query },
      { signal },
    );
    return terminalList(observation);
  }

  async listTerminals(
    cwd?: string,
    requestId?: string,
    options?: { workspaceId?: string },
  ): Promise<ListTerminalsPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = this.codec.parseInbound({
      type: "list_terminals_request",
      ...(cwd === undefined ? {} : { cwd }),
      ...(options?.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "list_terminals_response",
      options: { skipQueue: true },
    });
  }

  async createTerminal(
    cwd: string,
    name?: string,
    requestId?: string,
    options?: {
      agentId?: string;
      /** Requires `server_info.features.terminalCreateWithId`; older hosts ignore it. */
      terminalId?: string;
      command?: string;
      args?: string[];
      workspaceId?: string;
      size?: { rows: number; cols: number };
      defaultColors?: TerminalDefaultColors;
    },
  ): Promise<CreateTerminalPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = this.codec.parseInbound({
      type: "create_terminal_request",
      cwd,
      name,
      agentId: options?.agentId,
      terminalId: validateTerminalId(options?.terminalId),
      command: options?.command,
      args: options?.args,
      ...(options?.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
      ...(options?.size !== undefined ? { size: options.size } : {}),
      ...(options?.defaultColors !== undefined ? { defaultColors: options.defaultColors } : {}),
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "create_terminal_response",
      options: { skipQueue: true },
    });
  }

  async renameTerminal(input: RenameTerminalInput): Promise<RenameTerminalResult> {
    return this.sendCorrelatedSessionRequest({
      requestId: input.requestId,
      timeout: input.timeout,
      message: {
        type: "terminal.rename.request",
        terminalId: input.terminalId,
        title: input.title,
      },
      responseType: "terminal.rename.response",
    });
  }

  /**
   * Defaults to a full ANSI replay. Replay begin/data/end and live output arrive in receive.
   * Subscribe to the returned handle
   * for terminal_stream_exit: payload.error means observation failure, not PTY exit.
   * Either outcome detaches this slot and releases the handle automatically.
   */
  observeTerminal(
    terminalId: string,
    receive: (event: TerminalStreamEvent) => void,
    options?: {
      restore?: SubscribeTerminalRequest["restore"];
      answersQueries?: boolean;
      signal?: AbortSignal;
      requestId?: string;
    },
  ): OwnedSubscription<SubscribeTerminalPayload> {
    options?.signal?.throwIfAborted();
    const observation = this.observe(
      "subscribe_terminal_response",
      {
        type: "subscribe_terminal_request",
        terminalId,
        restore: options?.restore ?? { mode: "full-snapshot" },
        ...(options?.answersQueries ? { answersQueries: true } : {}),
      },
      options,
    );
    let detach = () => {};
    let released = false;
    const release = () => {
      released = true;
      detach();
      return observation.release();
    };
    const abort = () => {
      void release().catch((error) => this.logger.error({ err: error }, "Terminal release failed"));
    };
    options?.signal?.addEventListener("abort", abort, { once: true });
    void observation.closed.then(() => options?.signal?.removeEventListener("abort", abort));
    observation.subscribe({
      snapshot: (payload) => {
        detach();
        if (released || options?.signal?.aborted || payload.error !== null) return;
        const subscriptionId = payload.subscriptionId;
        detach = this.terminalStreams.attach(subscriptionId, terminalId, payload.slot, (event) => {
          if (released || observation.subscriptionId !== subscriptionId) return;
          try {
            receive(event);
          } catch (error) {
            this.logger.error({ err: error }, "Terminal observer failed");
          }
        });
      },
      update: (message) => {
        if (message.type === "terminal_stream_exit") {
          detach();
          queueMicrotask(abort);
        }
      },
      error: () => {
        detach();
      },
    });
    return {
      get subscriptionId() {
        return observation.subscriptionId;
      },
      ready: observation.ready,
      closed: observation.closed,
      subscribe: observation.subscribe,
      release,
    };
  }

  sendTerminalInput(terminalId: string, message: TerminalInput["message"]): void {
    this.sendSessionMessage({ type: "terminal_input", terminalId, message });
  }

  async killTerminal(terminalId: string, requestId?: string): Promise<KillTerminalPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = this.codec.parseInbound({
      type: "kill_terminal_request",
      terminalId,
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "kill_terminal_response",
      options: { skipQueue: true },
    });
  }

  async captureTerminal(
    terminalId: string,
    options?: { start?: number; end?: number; stripAnsi?: boolean },
    requestId?: string,
  ): Promise<CaptureTerminalPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = this.codec.parseInbound({
      type: "capture_terminal_request",
      terminalId,
      ...(options?.start === undefined ? {} : { start: options.start }),
      ...(options?.end === undefined ? {} : { end: options.end }),
      ...(options?.stripAnsi === undefined ? {} : { stripAnsi: options.stripAnsi }),
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "capture_terminal_response",
      options: { skipQueue: true },
    });
  }

  async scheduleCreate(options: CreateScheduleOptions): Promise<ScheduleCreatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      timeout: options.timeout,
      message: {
        type: "schedule/create",
        prompt: options.prompt,
        cadence: options.cadence,
        target: options.target,
        ...(options.name ? { name: options.name } : {}),
        ...(typeof options.maxRuns === "number" ? { maxRuns: options.maxRuns } : {}),
        ...(options.expiresAt ? { expiresAt: options.expiresAt } : {}),
        ...(typeof options.runOnCreate === "boolean" ? { runOnCreate: options.runOnCreate } : {}),
      },
      responseType: "schedule/create/response",
    });
  }

  async scheduleList(requestId?: string, timeout?: number): Promise<ScheduleListPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      timeout,
      message: {
        type: "schedule/list",
      },
      responseType: "schedule/list/response",
    });
  }

  async scheduleInspect(options: InspectScheduleOptions): Promise<ScheduleInspectPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      timeout: options.timeout,
      message: {
        type: "schedule/inspect",
        scheduleId: options.id,
      },
      responseType: "schedule/inspect/response",
    });
  }

  async schedulePause(options: InspectScheduleOptions): Promise<SchedulePausePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      timeout: options.timeout,
      message: {
        type: "schedule/pause",
        scheduleId: options.id,
      },
      responseType: "schedule/pause/response",
    });
  }

  async scheduleResume(options: InspectScheduleOptions): Promise<ScheduleResumePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      timeout: options.timeout,
      message: {
        type: "schedule/resume",
        scheduleId: options.id,
      },
      responseType: "schedule/resume/response",
    });
  }

  async scheduleDelete(options: InspectScheduleOptions): Promise<ScheduleDeletePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      timeout: options.timeout,
      message: {
        type: "schedule/delete",
        scheduleId: options.id,
      },
      responseType: "schedule/delete/response",
    });
  }

  async scheduleRunOnce(options: InspectScheduleOptions): Promise<ScheduleRunOncePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      timeout: options.timeout,
      message: {
        type: "schedule/run-once",
        scheduleId: options.id,
      },
      responseType: "schedule/run-once/response",
    });
  }

  async scheduleUpdate(options: UpdateScheduleOptions): Promise<ScheduleUpdatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      timeout: options.timeout,
      message: {
        type: "schedule/update",
        scheduleId: options.id,
        ...(options.name !== undefined ? { name: options.name } : {}),
        ...(options.prompt !== undefined ? { prompt: options.prompt } : {}),
        ...(options.cadence !== undefined ? { cadence: options.cadence } : {}),
        ...(options.newAgentConfig !== undefined ? { newAgentConfig: options.newAgentConfig } : {}),
        ...(options.maxRuns !== undefined ? { maxRuns: options.maxRuns } : {}),
        ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
      },
      responseType: "schedule/update/response",
    });
  }

  // ============================================================================
  // Internals
  // ============================================================================

  /** The configured reason, for clients derived from this one. */
  getClosedMessage(): string | undefined {
    return this.config.closedMessage;
  }

  /** Throws once this client is closed, saying why. */
  assertOpen(): void {
    if (this.connectionState.status === "disposed") throw this.closedError();
  }

  private closedError(): DaemonConnectionError {
    return new DaemonConnectionError(
      this.config.closedMessage ?? "Daemon client is disposed",
      "DAEMON_CONNECTION_LOST",
      { serverId: this.destinationServerId },
    );
  }

  /**
   * Feature flags to reject a call on. Only a connected host has them: without one the call fails
   * as a transport error, never as a host that needs updating.
   */
  hostFeatures(): ServerInfoStatusPayload["features"] {
    if (!this.isConnected || !this.lastServerInfoMessage) throw this.unavailableError();
    return this.lastServerInfoMessage.features;
  }

  private createRequestId(requestId?: string): string {
    return requestId ?? crypto.randomUUID();
  }

  getLastServerInfoMessage(): ServerInfoStatusPayload | null {
    return this.lastServerInfoMessage;
  }

  private requireDaemonConfigReloadSupport(): void {
    // COMPAT(daemonConfigReload): added in v0.4.0, remove gate after 2027-02-14.
    if (this.hostFeatures()?.daemonConfigReload !== true) {
      throw new Error("Update the host to reload daemon configuration.");
    }
  }

  private requireDaemonPasswordManagementSupport(): void {
    // COMPAT(daemonPasswordManagement): added in v0.19.x, remove gate after 2027-06-15.
    if (this.hostFeatures()?.daemonPasswordManagement !== true) {
      throw new Error("Update the host to manage the daemon password.");
    }
  }

  private resolveTransportUrlForAttempt(): string {
    return this.config.url;
  }

  private resolvePinnedServerId(): string | null {
    const explicit = normalizeClientId(this.config.serverId);
    return explicit;
  }

  private resolvePinnedDaemonPublicKeyB64(): string | null {
    return normalizePassword(this.config.pinnedDaemonPublicKeyB64);
  }

  private failDeviceAuthHandshake(
    message: string,
    code: "DAEMON_IDENTITY_MISMATCH" | "DAEMON_CONNECTION_LOST" = "DAEMON_IDENTITY_MISMATCH",
  ): void {
    this.setReconnectEnabled(false);
    this.lastErrorValue = message;
    const failure = new DaemonConnectionError(message, code, {
      serverId: this.resolvePinnedServerId() ?? undefined,
    });
    this.disposeTransport(WS_CLOSE_DAEMON_AUTH_FAILED, message);
    this.scheduleReconnect({
      failure,
      reason: message,
      event: code,
      reasonCode: "auth_identity_mismatch",
    });
  }

  /** The one decision behind loading the key, the hello `device` field and the capability. */
  private resolveDeviceKeyStore(): DeviceKeyStore | null {
    if (this.config.capabilities?.[CLIENT_CAPS.deviceAuth] === false) {
      return null;
    }
    return this.config.deviceKeyStore ?? null;
  }

  private handleHelloChallenge(challenge: WSHelloChallengeMessage): void {
    if (!this.sentDeviceAuthHello) {
      return;
    }
    const deviceKey = this.helloDeviceKey;
    if (!deviceKey) {
      this.failDeviceAuthHandshake(
        "Device keypair unavailable for challenge response",
        "DAEMON_CONNECTION_LOST",
      );
      return;
    }
    if (!challenge.nonce || !challenge.daemonPublicKeyB64) {
      this.failDeviceAuthHandshake(
        "Invalid device authentication challenge",
        "DAEMON_IDENTITY_MISMATCH",
      );
      return;
    }

    const pinnedDaemonPublicKeyB64 = this.resolvePinnedDaemonPublicKeyB64();
    if (pinnedDaemonPublicKeyB64 && challenge.daemonPublicKeyB64 !== pinnedDaemonPublicKeyB64) {
      this.failDeviceAuthHandshake("Daemon public key mismatch", "DAEMON_IDENTITY_MISMATCH");
      return;
    }

    const pinnedServerId = this.resolvePinnedServerId();
    const challengeServerId = normalizeClientId(challenge.serverId);
    if (pinnedServerId && challengeServerId && challengeServerId !== pinnedServerId) {
      this.failDeviceAuthHandshake("Daemon serverId mismatch", "DAEMON_IDENTITY_MISMATCH");
      return;
    }
    const effectiveServerId = challengeServerId ?? pinnedServerId;
    if (!effectiveServerId) {
      this.failDeviceAuthHandshake(
        "Daemon serverId is required for device authentication",
        "DAEMON_IDENTITY_MISMATCH",
      );
      return;
    }

    if (this.turnedDown(effectiveServerId)) {
      return;
    }

    this.endpointServerId = effectiveServerId;

    const proof = {
      serverId: effectiveServerId,
      daemonPublicKeyB64: challenge.daemonPublicKeyB64,
      nonce: challenge.nonce,
    };
    const perDaemon = this.resolveDeviceKeyStore()?.perDaemon;
    // A new key belongs to whichever daemon redeems it.
    if (deviceKey.enrolling) deviceKey.serverId = effectiveServerId;
    // The hello already carried this daemon's key, or the store has one key for every daemon.
    if (deviceKey.serverId === effectiveServerId || !perDaemon) {
      void this.sendDeviceProof(deviceKey.keypair, proof);
      return;
    }
    void this.answerWithHostKey(perDaemon.getKeypair(effectiveServerId), deviceKey, proof);
  }

  /** Ends the attempt when `acceptServerId` says no to the daemon that answered. */
  private turnedDown(serverId: string): boolean {
    if (serverId === this.destinationServerId) return false;
    if (this.config.acceptServerId?.(serverId) ?? true) return false;
    this.failDeviceAuthHandshake("Daemon not accepted", "DAEMON_IDENTITY_MISMATCH");
    return true;
  }

  /**
   * The hello went out before the client knew which daemon it was talking to. If that daemon calls
   * for another key, reopen once and send it; otherwise the key sent becomes this daemon's key.
   */
  private async answerWithHostKey(
    savedKeypair: Promise<DeviceKeypair | null>,
    deviceKey: HelloDeviceKey,
    proof: DeviceProofChallenge,
  ): Promise<void> {
    const transport = this.transport;
    try {
      const saved = await savedKeypair;
      if (this.transport !== transport) return;
      // Without a saved key, another daemon's key is still the wrong one to give this daemon.
      const wrongKey = saved
        ? saved.publicKeyB64 !== deviceKey.keypair.publicKeyB64
        : deviceKey.serverId !== null;
      if (wrongKey && !this.retriedWithHostKey) {
        this.retriedWithHostKey = true;
        void this.openConnectionAttempt("HOST_KEY_RETRY");
        return;
      }
      if (!saved) deviceKey.serverId ??= proof.serverId;
      void this.sendDeviceProof(deviceKey.keypair, proof);
    } catch (error) {
      this.abandonHandshake(transport, error, {
        event: "DEVICE_KEY_READ_FAILED",
        fallbackReason: "Failed to read the device keypair",
      });
    }
  }

  private async sendDeviceProof(
    keypair: DeviceKeypair,
    challenge: DeviceProofChallenge,
  ): Promise<void> {
    const transport = this.transport;
    try {
      const { signDeviceAuthChallenge } = await import("./device-auth.js");
      if (this.transport !== transport) return;
      const signatureB64 = signDeviceAuthChallenge({
        privateKeyBytes: keypair.privateKeyBytes,
        ...challenge,
      });
      this.signedChallengeServerId = challenge.serverId;
      this.sendHandshakeFrame("hello.proof", "HELLO_PROOF_SEND_FAILED", {
        type: "hello.proof",
        alg: "ed25519",
        signatureB64,
      });
    } catch (error) {
      this.abandonHandshake(transport, error, {
        event: "HELLO_PROOF_SEND_FAILED",
        fallbackReason: "Failed to sign device authentication challenge",
      });
    }
  }

  /** A failed handshake write ends this connection attempt through the normal reconnect path. */
  private sendHandshakeFrame(
    type: "hello" | "hello.proof",
    failureEvent: "HELLO_SEND_FAILED" | "HELLO_PROOF_SEND_FAILED",
    message: unknown,
  ): void {
    const transport = this.transport;
    const failed = (error: unknown) =>
      this.abandonHandshake(transport, error, {
        event: failureEvent,
        fallbackReason: `Failed to send ${type}`,
      });
    try {
      this.sendJsonMessage(type, type, message).catch(failed);
    } catch (error) {
      failed(error);
    }
  }

  /** A handshake step that cannot finish ends the attempt through the normal reconnect path. */
  private abandonHandshake(
    transport: DaemonTransport | null,
    error: unknown,
    failure: { event: string; fallbackReason: string },
  ): void {
    if (this.transport !== transport) return;
    const reason = error instanceof Error ? error.message : failure.fallbackReason;
    this.lastErrorValue = reason;
    // The socket is still open; close it before retrying or reporting the failure.
    this.disposeTransport(1011, reason);
    this.scheduleReconnect({ reason, event: failure.event, reasonCode: "transport_error" });
  }

  private buildHelloCapabilities(hasDeviceKey: boolean): Record<string, unknown> {
    const capabilities: Record<string, unknown> = {
      ...DEFAULT_CLIENT_CAPABILITIES,
      ...this.config.capabilities,
    };
    if (hasDeviceKey) {
      capabilities[CLIENT_CAPS.deviceAuth] = true;
    } else {
      delete capabilities[CLIENT_CAPS.deviceAuth];
    }
    const frameOverride = this.config.capabilities?.[CLIENT_CAPS.frameCodecs];
    if (frameOverride === false) {
      delete capabilities[CLIENT_CAPS.frameCodecs];
    } else {
      const advertised = this.advertisedFrameCodecs();
      if (Array.isArray(frameOverride) || advertised.length > 0) {
        capabilities[CLIENT_CAPS.frameCodecs] = Array.from(
          new Set(advertised.map((codec) => codec.id)),
        );
      }
    }
    return capabilities;
  }

  private buildHelloDevicePayload(keypair: DeviceKeypair) {
    const deviceLabel =
      this.config.deviceLabel?.trim() || this.config.clientInfo?.name?.trim() || undefined;
    return {
      alg: keypair.alg,
      publicKeyB64: keypair.publicKeyB64,
      ...(deviceLabel ? { label: deviceLabel.slice(0, 128) } : {}),
    };
  }

  private async sendHelloMessage(): Promise<void> {
    const transport = this.transport;
    if (!transport) {
      this.scheduleReconnect({
        reason: "Transport unavailable before hello",
        event: "HELLO_TRANSPORT_MISSING",
        reasonCode: "transport_error",
      });
      return;
    }

    try {
      const choosing = this.chooseHelloDeviceKey();
      // Without a key store the hello goes out in the same tick as the socket opening.
      const deviceKey = choosing ? await choosing : null;
      if (this.transport !== transport) return;
      this.helloDeviceKey = deviceKey;
      const keypair = deviceKey?.keypair ?? null;
      const auth = this.helloAuth;
      const invite = this.pendingInvite;
      this.sentDeviceAuthHello = keypair !== null;
      this.sentInviteInHello = invite !== undefined;
      this.sendHandshakeFrame("hello", "HELLO_SEND_FAILED", {
        type: "hello",
        ...(this.config.sessionPermissions
          ? { sessionPermissions: this.config.sessionPermissions }
          : {}),
        clientId: this.config.clientId,
        clientType: this.config.clientType ?? "cli",
        protocolVersion: 1,
        ...(auth ? { auth } : {}),
        ...(keypair ? { device: this.buildHelloDevicePayload(keypair) } : {}),
        ...(invite ? { invite } : {}),
        capabilities: this.buildHelloCapabilities(keypair !== null),
        ...(this.config.appVersion ? { appVersion: this.config.appVersion } : {}),
        ...(this.config.clientInfo ? { clientInfo: this.config.clientInfo } : {}),
        ...(this.config.hostLink ? { hostLink: true } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to send hello message";
      this.lastErrorValue = message;
      this.scheduleReconnect({
        reason: message,
        event: "HELLO_SEND_FAILED",
        reasonCode: "transport_error",
      });
    }
  }

  private chooseHelloDeviceKey(): Promise<HelloDeviceKey> | null {
    const store = this.resolveDeviceKeyStore();
    if (!store) return null;
    const serverId = this.resolvePinnedServerId() ?? this.endpointServerId;
    const enrolling = this.config.deviceAuthMode === "enroll" && this.pendingInvite !== undefined;
    if (enrolling && store.perDaemon) {
      this.enrollmentKeypair ??= store.perDaemon.createKeypair();
      return Promise.resolve({ keypair: this.enrollmentKeypair, serverId, enrolling: true });
    }
    return store
      .getOrCreateKeypair(serverId ?? undefined)
      .then((keypair) => ({ keypair, serverId, enrolling: false }));
  }

  private disposeTransport(code = 1001, reason = "Reconnecting"): void {
    this.helloDeviceKey = null;
    this.sentDeviceAuthHello = false;
    this.sentInviteInHello = false;
    this.signedChallengeServerId = null;
    this.frameTransport?.close();
    this.frameTransport = null;
    this.owned.disconnected();
    this.syncStores.disconnected();
    this.diffStreams.disconnected();
    this.providerSnapshotUpdates.clear();
    this.stopLivenessHeartbeat();
    this.cleanupTransport();
    if (this.transport) {
      try {
        this.transport.close(code, reason);
      } catch {
        // no-op
      }
      this.transport = null;
    }
  }

  private cleanupTransport(): void {
    this.clearConnectionAttempt();
    if (this.pendingGenericTransportErrorTimeout) {
      clearTimeout(this.pendingGenericTransportErrorTimeout);
      this.pendingGenericTransportErrorTimeout = null;
    }
    for (const cleanup of this.transportCleanup) {
      try {
        cleanup();
      } catch {
        // no-op
      }
    }
    this.transportCleanup = [];
  }

  private armHandshakeTimeout(attempt: ConnectionAttempt): void {
    const timeoutMs = Math.max(1, this.config.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS);
    attempt.timeout = setTimeout(() => {
      if (this.connectionAttempt !== attempt) return;
      this.disposeTransport(1001, "Connection timed out");
      this.scheduleReconnect({
        reason: "Connection timed out",
        event: "CONNECT_TIMEOUT",
        reasonCode: "connect_timeout",
      });
    }, timeoutMs);
  }

  private clearConnectionAttempt(): void {
    const attempt = this.connectionAttempt;
    if (!attempt) return;
    if (attempt.timeout !== null) clearTimeout(attempt.timeout);
    this.connectionAttempt = null;
  }

  private handleTransportMessage(data: unknown): void {
    const rawData =
      data && typeof data === "object" && "data" in data ? (data as { data: unknown }).data : data;

    if (
      typeof Blob !== "undefined" &&
      rawData instanceof Blob &&
      typeof rawData.arrayBuffer === "function"
    ) {
      const transport = this.transport;
      void rawData
        .arrayBuffer()
        .then((buffer) => {
          if (this.transport === transport) this.handleTransportMessage(buffer);
          return;
        })
        .catch(() => {
          // Ignore failed blob decoding and allow reconnect logic to recover.
        });
      return;
    }

    // UTF-8 encoding a multi-megabyte message costs seconds on a JS fallback encoder. A JSON
    // message starts with "{", which no binary opcode uses, so it needs no bytes. Other text can
    // still be a binary frame: legacy relay peers deliver UTF-8-valid frames as strings.
    const isJsonText = typeof rawData === "string" && rawData.startsWith("{");
    const rawBytes = isJsonText ? null : asUint8Array(rawData);
    if (rawBytes && this.tryHandleBinaryFrame(rawBytes)) {
      return;
    }
    const payload = decodeMessageData(rawData);
    if (!payload) {
      return;
    }
    this.handleJsonPayload(payload);
  }

  private handleJsonPayload(payload: string): void {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(payload);
    } catch {
      return;
    }

    const parsed: OutboundValidationResult = this.codec.validateOutbound(parsedJson);
    if (!parsed.success) {
      const responseIdentity = extractCorrelatedResponseIdentity(parsedJson);
      const envelopeType =
        parsedJson != null &&
        typeof parsedJson === "object" &&
        "type" in parsedJson &&
        typeof parsedJson.type === "string"
          ? parsedJson.type
          : "unknown";
      const msgType = responseIdentity?.responseType ?? envelopeType;
      this.logger.warn({ msgType, error: parsed.error.message }, "Message validation failed");
      if (responseIdentity) {
        this.rejectWaitersForRequestId(
          responseIdentity.requestId,
          new DaemonProtocolError(responseIdentity),
        );
      }
      return;
    }

    this.consecutiveLivenessFailures = 0;

    if (parsed.data.type === "pong") {
      this.resolvePingProbe();
      return;
    }

    if (parsed.data.type === "hello.rejected") {
      const rejection = normalizeHelloRejection(parsed.data);
      this.helloRejectionValue = rejection;
      this.lastErrorValue = describeHelloRejection(rejection);
      // The same hello gets the same answer, so only a new attempt from the caller can change it.
      this.setReconnectEnabled(false);
      return;
    }

    if (parsed.data.type === "hello.challenge") {
      this.handleHelloChallenge(parsed.data);
      return;
    }

    this.handleSessionMessage(parsed.data.message);
  }

  /**
   * Logs and drops a session message whose pre-delivery normalization/mapping hit a
   * shape violation (TypeError/RangeError reading fields of missing payload parts).
   * Returns false for other errors so callers rethrow them: application listener
   * invocation stays outside this guard and keeps its propagation contract.
   */
  private discardMalformedSessionMessage(message: SessionOutboundMessage, error: unknown): boolean {
    if (!(error instanceof TypeError) && !(error instanceof RangeError)) {
      return false;
    }
    this.logger.warn(
      {
        msgType: message.type,
        error: error instanceof Error ? error.message : String(error),
      },
      "Discarding session message that failed dispatch",
    );
    return true;
  }

  private handlePluginFrame(rawBytes: Uint8Array): void {
    const frame = decodePluginFrame(rawBytes);
    this.consecutiveLivenessFailures = 0;
    if (frame?.opcode === PluginFrameOpcode.Event) {
      this.owned.receiveBinary(frame.subscriptionId, frame.payload);
      return;
    }
    if (frame?.opcode === PluginFrameOpcode.Output) {
      // The binary form of plugin.rpc.invoke.response.
      this.resolveWaiters({
        type: "plugin.rpc.invoke.response",
        payload: { requestId: frame.requestId, output: frame.payload },
      });
    }
  }

  private tryHandleBinaryFrame(rawBytes: Uint8Array): boolean {
    const hostFrame = decodeHostRouteFrame(rawBytes);
    if (rawBytes[0] === HOST_ROUTE_OPCODE && !hostFrame) {
      this.disposeTransport(1008, "Invalid host routing frame");
      this.scheduleReconnect({ reason: "Invalid host routing frame", event: "INVALID_HOST_FRAME" });
      return true;
    }
    if (hostFrame) {
      for (const handler of this.hostFrameListeners) handler(hostFrame);
      return true;
    }
    if (rawBytes[0] >= 0x40 && rawBytes[0] <= 0x4f) {
      this.diffStreams.receive(rawBytes);
      return true;
    }
    if (isPluginFrameOpcode(rawBytes[0])) {
      this.handlePluginFrame(rawBytes);
      return true;
    }
    const fileFrame = decodeFileTransferFrame(rawBytes);
    if (fileFrame) {
      this.consecutiveLivenessFailures = 0;
      this.handleFileTransferFrame(fileFrame);
      return true;
    }

    const frame = decodeTerminalStreamFrame(rawBytes);
    if (!frame) {
      return false;
    }
    this.consecutiveLivenessFailures = 0;
    this.terminalStreams.handleFrame(frame);
    return true;
  }

  private handleFileTransferFrame(frame: FileTransferFrame): void {
    if (frame.opcode === FileTransferOpcode.FileBegin) {
      const pending = this.pendingBinaryFileReads.get(frame.requestId);
      if (!pending) {
        return;
      }
      if (pending.maxBytes && frame.metadata.size > pending.maxBytes) {
        this.rejectWaitersForRequestId(frame.requestId, new Error("File exceeds requested size limit."));
        return;
      }
      this.activeBinaryFileTransfers.set(frame.requestId, {
        ...pending,
        mime: frame.metadata.mime,
        size: frame.metadata.size,
        encoding: frame.metadata.encoding,
        modifiedAt: frame.metadata.modifiedAt,
        revision: frame.metadata.revision,
        chunks: [],
        receivedBytes: 0,
      });
      return;
    }

    const transfer = this.activeBinaryFileTransfers.get(frame.requestId);
    if (!transfer) {
      return;
    }

    if (frame.opcode === FileTransferOpcode.FileChunk) {
      if (!appendFileChunk(transfer, frame.payload)) {
        const receivedBytes = transfer.receivedBytes + frame.payload.byteLength;
        this.activeBinaryFileTransfers.delete(frame.requestId);
        transfer.chunks.length = 0;
        this.logger.warn(
          {
            requestId: frame.requestId,
            expectedBytes: transfer.size,
            receivedBytes,
          },
          "Discarding file transfer that exceeds its announced size",
        );
        this.rejectWaitersForRequestId(
          frame.requestId,
          new Error(
            `File transfer exceeds announced size: expected ${transfer.size} bytes, received ${receivedBytes}.`,
          ),
        );
        return;
      }
      return;
    }

    const received = transfer.receivedBytes;
    if (received !== transfer.size) {
      this.activeBinaryFileTransfers.delete(frame.requestId);
      this.rejectWaitersForRequestId(
        frame.requestId,
        new Error(
          `File transfer incomplete: expected ${transfer.size} bytes, received ${received}.`,
        ),
      );
      return;
    }

    const bytes = concatByteChunks(transfer.chunks, transfer.size);
    this.activeBinaryFileTransfers.delete(frame.requestId);
    this.completedBinaryFileReads.set(frame.requestId, {
      bytes,
      mime: transfer.mime,
      size: transfer.size,
      path: transfer.path,
      kind: binaryFileKind(transfer.mime, transfer.encoding),
      modifiedAt: transfer.modifiedAt,
      revision: transfer.revision,
    });
    this.handleSessionMessage({
      type: "file_explorer_response",
      payload: {
        cwd: transfer.cwd,
        path: transfer.path,
        mode: "file",
        directory: null,
        error: null,
        requestId: frame.requestId,
      },
    });
  }

  private updateConnectionState(
    next: ConnectionState,
    metadata?: { event: string; reason?: string; reasonCode?: string },
  ): void {
    const previous = this.connectionState;
    this.connectionState = next;
    const reasonFromNext =
      next.status === "disconnected" && typeof next.reason === "string" ? next.reason : null;
    const reason = metadata?.reason ?? reasonFromNext;
    const reasonCode = metadata?.reasonCode ?? toReasonCode(reason);
    this.logger.debug(
      {
        serverId: this.logServerId,
        clientIdHash: this.logClientIdHash,
        from: previous.status,
        to: next.status,
        event: metadata?.event ?? "STATE_UPDATE",
        generation: this.logGeneration,
        reasonCode,
        reason,
      },
      "DaemonClientTransition",
    );
    for (const listener of this.connectionListeners) {
      try {
        listener(next);
      } catch {
        // no-op
      }
    }
  }

  /** The daemon password for later connections. The connection already admitted stays as it is. */
  setPassword(password: string | undefined): void {
    this.config = { ...this.config, password };
  }

  setReconnectEnabled(enabled: boolean): void {
    this.config = { ...this.config, reconnect: { ...this.config.reconnect, enabled } };
    if (!enabled) {
      if (this.reconnectTimeout) {
        clearTimeout(this.reconnectTimeout);
        this.reconnectTimeout = null;
      }
      for (const listener of this.reconnectDisabledListeners) {
        try {
          listener();
        } catch {}
      }
    }
  }

  private willReconnect(): boolean {
    return this.shouldReconnect && this.config.reconnect?.enabled !== false;
  }

  private scheduleReconnect(input?: ReconnectInput): void {
    this.clearConnectionAttempt();
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    const wasDisposed = this.connectionState.status === "disposed";
    const reason = input?.reason;

    if (typeof reason === "string" && reason.trim().length > 0) {
      this.lastErrorValue = reason.trim();
    }

    this.owned.disconnected();
    this.syncStores.disconnected();
    this.diffStreams.disconnected();
    this.providerSnapshotUpdates.clear();

    // Clear all pending waiters and queued sends since the connection was lost
    // and responses from the previous connection will never arrive.
    const connectionError = new DaemonConnectionError(
      reason ?? "Connection lost",
      "DAEMON_CONNECTION_LOST",
      {
        serverId: this.destinationServerId,
        cause: input?.failure,
      },
    );
    this.connectionFailure = input?.failure;
    this.clearWaiters(connectionError, true);
    this.rejectPendingSendQueue(connectionError);
    this.rejectPingProbe(connectionError);
    this.terminalStreams.clearSlots();
    this.lastServerInfoMessage = null;

    if (this.helloRejectionValue) this.setReconnectEnabled(false);

    if (wasDisposed) {
      this.rejectConnect(new Error(reason ?? "Daemon client is disposed"));
      return;
    }
    // Null redials without a timer. Decided once, so what subscribers hear is what runs.
    const retryDelayMs = input?.immediate ? null : this.backoffDelayMs();
    this.emitDisconnectedStateForReconnect(reason, input, retryDelayMs);
    // A listener may have disabled reconnect while hearing about the disconnect.
    if (!this.willReconnect()) {
      this.rejectConnect(
        this.helloRejectionValue
          ? createHelloRejectedError(this.helloRejectionValue)
          : (input?.failure ?? new Error(reason ?? "Transport disconnected before connect")),
      );
      return;
    }

    if (retryDelayMs === null) {
      void this.attemptConnect();
      return;
    }
    this.armReconnectTimer(retryDelayMs);
  }

  private backoffDelayMs(): number {
    const baseDelay = this.config.reconnect?.baseDelayMs ?? DEFAULT_RECONNECT_BASE_DELAY_MS;
    const maxDelay = this.config.reconnect?.maxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS;
    return Math.min(baseDelay * 2 ** this.reconnectAttempt, maxDelay);
  }

  private emitDisconnectedStateForReconnect(
    reason: string | undefined,
    input: ReconnectInput | undefined,
    retryDelayMs: number | null,
  ): void {
    this.updateConnectionState(
      {
        status: "disconnected",
        ...(input?.failure && "code" in input.failure && typeof input.failure.code === "string"
          ? { failureCode: input.failure.code }
          : {}),
        ...(this.willReconnect() && retryDelayMs !== null
          ? { nextRetryAt: new Date(Date.now() + retryDelayMs).toISOString() }
          : {}),
        ...(reason ? { reason } : {}),
      },
      {
        event: input?.event ?? "TRANSPORT_CLOSE",
        ...(reason ? { reason } : {}),
        ...(input?.reasonCode ? { reasonCode: input.reasonCode } : {}),
      },
    );
  }

  private armReconnectTimer(delayMs: number): void {
    const attempt = this.reconnectAttempt;
    this.reconnectAttempt = attempt + 1;
    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null;
      if (!this.shouldReconnect) {
        return;
      }
      this.attemptConnect();
    }, delayMs);
  }

  private resolvePingProbe(): void {
    const probe = this.pingProbe;
    if (!probe) {
      return;
    }
    this.pingProbe = null;
    clearTimeout(probe.timeoutHandle);
    probe.resolve(perfNow() - probe.startedAt);
  }

  private rejectPingProbe(error: Error): void {
    const probe = this.pingProbe;
    if (!probe) {
      return;
    }
    this.pingProbe = null;
    clearTimeout(probe.timeoutHandle);
    probe.reject(error);
  }

  private recordLivenessFailure(error: Error, role: PingProbeRole): void {
    const immediateLoss =
      error instanceof DaemonConnectionError && error.code === "DAEMON_CONNECTION_LOST";
    this.consecutiveLivenessFailures += 1;
    const threshold = immediateLoss ? 1 : LIVENESS_FAILURE_RECONNECT_THRESHOLD;
    if (this.consecutiveLivenessFailures < threshold) {
      return;
    }
    this.consecutiveLivenessFailures = 0;
    this.lastErrorValue = error.message;
    this.disposeTransport(1001, immediateLoss ? "Connection lost" : "Liveness check timed out");
    this.scheduleReconnect({
      reason: error.message,
      event: immediateLoss ? "TRANSPORT_ERROR" : "LIVENESS_TIMEOUT",
      reasonCode: immediateLoss ? "transport_error" : "liveness_timeout",
      // The foreground cycle already waited two windows; the user is looking at the app.
      immediate: role === "foreground" || immediateLoss,
    });
  }

  private handleSessionMessage(msg: SessionOutboundMessage): void {
    try {
      if (
        msg.type === "providers_snapshot_update" &&
        this.config.providerSnapshots !== "wire" &&
        msg.payload.snapshotHash &&
        !msg.payload.compactSnapshot
      ) {
        if (this.owned.owns(msg)) this.providerSnapshotUpdates.receive(msg);
        return;
      }
    } catch (error) {
      // Only pre-delivery normalization is guarded here, before any listener,
      // waiter, or owned-store delivery in deliverSessionMessage.
      if (!this.discardMalformedSessionMessage(msg, error)) {
        throw error;
      }
      return;
    }
    this.deliverSessionMessage(msg);
  }

  /** Codecs this client may use on any connection, including hosts routed through it. */
  getFrameCodecs(): readonly FrameCodec[] {
    const installed = this.config.frameCodecs;
    if (!installed?.length) return [];
    const override = this.config.capabilities?.[CLIENT_CAPS.frameCodecs];
    if (override === false) return [];
    if (Array.isArray(override)) {
      const allowed = new Set(override.filter((id): id is string => typeof id === "string"));
      return installed.filter((codec) => allowed.has(codec.id));
    }
    return installed;
  }

  /** Compression costs CPU and saves no bandwidth when bytes never leave this machine. */
  private advertisedFrameCodecs(): readonly FrameCodec[] {
    const explicit = Array.isArray(this.config.capabilities?.[CLIENT_CAPS.frameCodecs]);
    if (this.transport?.local === true && !explicit) return [];
    return this.getFrameCodecs();
  }

  private applyServerFrameNegotiation(serverInfo: ServerInfoStatusPayload): void {
    if (!this.frameTransport) return;
    this.frameTransport.enabled =
      serverInfo.features?.binaryChunkingV1 === true &&
      this.config.capabilities?.[CLIENT_CAPS.binaryChunkingV1] !== false;
    // COMPAT(frameCodecs): added in v0.20.0; older daemons omit features.frameCodecs and stay uncompressed.
    this.frameTransport.codec = selectFrameCodec(
      serverInfo.features?.frameCodecs,
      this.advertisedFrameCodecs(),
    );
  }

  /** The daemon took a new login from this client: it redeemed the invitation and kept a new key. */
  get signedInAnew(): boolean {
    return this.tookNewLogin;
  }

  private saveAdmittedDeviceKey(serverInfo: ServerInfoStatusPayload, proved: boolean): void {
    const { serverId } = serverInfo;
    const deviceKey = this.helloDeviceKey;
    if (deviceKey?.serverId !== serverId) return;
    // A new key replaces the saved one only when the daemon took it: proof, then an account.
    if (deviceKey.enrolling && (!proved || serverInfo.currentAccount === undefined)) return;
    if (deviceKey.enrolling) {
      this.tookNewLogin = true;
    }
    void this.resolveDeviceKeyStore()
      ?.perDaemon?.saveKeypair(serverId, deviceKey.keypair)
      .catch((error: unknown) => {
        this.logger.warn({ err: error }, "Failed to save the device keypair");
      });
  }

  private applyServerInfo(serverInfo: ServerInfoStatusPayload): boolean {
    const expectedServerId = this.signedChallengeServerId ?? this.resolvePinnedServerId();
    if (expectedServerId !== null && serverInfo.serverId !== expectedServerId) {
      this.failDeviceAuthHandshake("Daemon serverId mismatch", "DAEMON_IDENTITY_MISMATCH");
      return false;
    }
    const proved = this.signedChallengeServerId !== null;
    this.signedChallengeServerId = null;
    // A daemon that issued no challenge is first named here.
    if (!proved && this.turnedDown(serverInfo.serverId)) {
      return false;
    }
    // Only an account in server_info shows the daemon redeemed the invitation; an older daemon
    // ignores the field, and the token must stay usable.
    if (
      this.sentInviteInHello &&
      this.pendingInvite !== undefined &&
      serverInfo.currentAccount !== undefined
    ) {
      this.pendingInvite = undefined;
      this.sentInviteInHello = false;
      this.tookNewLogin = true;
      try {
        this.config.onInviteConsumed?.();
      } catch (error) {
        this.logger.warn({ err: error }, "onInviteConsumed callback failed");
      }
    }
    this.applyServerFrameNegotiation(serverInfo);
    this.lastServerInfoMessage = serverInfo;
    this.destinationServerId = serverInfo.serverId;
    this.connectionFailure = undefined;
    if (this.connectionState.status === "connecting") {
      // Only on admission: a later server_info must not write back a key removed since. Saved before
      // anyone hears about the connection, so a reconnect they start finds it.
      this.saveAdmittedDeviceKey(serverInfo, proved);
      this.clearConnectionAttempt();
      this.reconnectAttempt = 0;
      this.connectionGeneration += 1;
      this.updateConnectionState({ status: "connected" }, { event: "HELLO_SERVER_INFO" });
      this.startLivenessHeartbeat();
      this.diffStreams.connected(true);
      this.owned.restore();
      this.syncStores.connected();
      this.creations.reconnect();
      this.flushPendingSendQueue();
      this.resolveConnect();
    }
    return true;
  }

  private deliverSessionMessage(msg: SessionOutboundMessage): void {
    let consumerMessage: SessionOutboundMessage;
    try {
      consumerMessage = normalizeProviderSnapshotUpdateMessage(
        msg,
        this.config.providerSnapshots !== "wire",
      );
    } catch (error) {
      // Snapshot normalization is pre-delivery mapping, guarded like toEvent below.
      // This also covers the synthesized emit path, which enters here directly.
      if (!this.discardMalformedSessionMessage(msg, error)) {
        throw error;
      }
      return;
    }

    if (consumerMessage.type === "status") {
      const serverInfo = this.codec.parseServerInfo(consumerMessage.payload);
      if (serverInfo && !this.applyServerInfo(serverInfo)) {
        return;
      }
    }

    let event: DaemonEvent | null;
    try {
      event = this.toEvent(consumerMessage);
    } catch (error) {
      // Event mapping is pre-delivery: a malformed payload drops the frame here
      // instead of crashing before listeners/waiters below.
      if (!this.discardMalformedSessionMessage(consumerMessage, error)) {
        throw error;
      }
      return;
    }

    if (this.rawMessageListeners.size > 0) {
      for (const handler of this.rawMessageListeners) {
        try {
          handler(consumerMessage);
        } catch {
          // no-op
        }
      }
    }

    const handlers = this.messageHandlers.get(consumerMessage.type);
    if (handlers) {
      for (const handler of handlers) {
        try {
          handler(consumerMessage);
        } catch {
          // no-op
        }
      }
    }

    // Application listeners stay outside the dispatch guard: every listener runs,
    // waiters and owned stores still receive the message, and only then does the
    // first listener error propagate (existing listener-error contract).
    const listenerFailure = event ? this.invokeEventListeners(event) : null;

    if (
      consumerMessage.type === "workspace.create.update" ||
      consumerMessage.type === "agent.create.update"
    ) {
      if (!consumerMessage.payload.subscriptionId) this.creations.receive(consumerMessage.payload);
    }
    this.resolveWaiters(consumerMessage);
    this.owned.receive(consumerMessage);

    if (listenerFailure?.failed) {
      throw listenerFailure.failure;
    }
  }

  private invokeEventListeners(event: DaemonEvent): { failed: boolean; failure: unknown } {
    let firstFailure: unknown;
    let failed = false;
    for (const handler of this.eventListeners) {
      try {
        handler(event);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstFailure = error;
        }
      }
    }
    return { failed, failure: firstFailure };
  }

  private resolveWaiters(msg: SessionOutboundMessage): void {
    for (const waiter of Array.from(this.waiters)) {
      try {
        const result = waiter.predicate(msg);
        if (result === null) continue;
        this.waiters.delete(waiter);
        if (waiter.timeoutHandle) clearTimeout(waiter.timeoutHandle);
        waiter.resolve(result);
      } catch (error) {
        this.waiters.delete(waiter);
        if (waiter.timeoutHandle) clearTimeout(waiter.timeoutHandle);
        waiter.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  private rejectWaitersForRequestId(requestId: string, error: Error): void {
    for (const waiter of Array.from(this.waiters)) {
      if (waiter.requestId !== requestId) {
        continue;
      }
      this.waiters.delete(waiter);
      if (waiter.timeoutHandle) {
        clearTimeout(waiter.timeoutHandle);
      }
      waiter.reject(error);
    }
  }

  private clearWaiters(error: Error, connectionLost = false): void {
    for (const waiter of Array.from(this.waiters)) {
      if (waiter.timeoutHandle) {
        clearTimeout(waiter.timeoutHandle);
      }
      waiter.reject(
        connectionLost && waiter.submitted && error instanceof DaemonConnectionError
          ? new DaemonConnectionError(error.message, error.code, {
              serverId: error.serverId,
              outcome: "unknown",
              cause: error.cause instanceof Error ? error.cause : undefined,
            })
          : error,
      );
    }
    this.waiters.clear();
  }

  private toEvent(msg: SessionOutboundMessage): DaemonEvent | null {
    switch (msg.type) {
      case "agent_update":
        return {
          type: "agent_update",
          agentId: msg.payload.kind === "upsert" ? msg.payload.agent.id : msg.payload.agentId,
          payload: msg.payload,
        };
      case "workspace_update":
        return {
          type: "workspace_update",
          workspaceId: msg.payload.kind === "upsert" ? msg.payload.workspace.id : msg.payload.id,
          payload: msg.payload,
        };
      case "project.update":
        return { type: "project.update", payload: msg.payload };
      case "workspace_setup_progress":
        return {
          type: "workspace_setup_progress",
          workspaceId: msg.payload.workspaceId,
          payload: msg.payload,
        };
      case "agent_stream":
        return {
          type: "agent_stream",
          agentId: msg.payload.agentId,
          event: msg.payload.event,
          timestamp: msg.payload.timestamp,
          ...(typeof msg.payload.seq === "number" ? { seq: msg.payload.seq } : {}),
          ...(typeof msg.payload.seqStart === "number" ? { seqStart: msg.payload.seqStart } : {}),
          ...(typeof msg.payload.epoch === "string" ? { epoch: msg.payload.epoch } : {}),
        };
      case "status":
        return { type: "status", payload: msg.payload };
      case "agent_deleted":
        return { type: "agent_deleted", agentId: msg.payload.agentId };
      case "agent_permission_request":
        return {
          type: "agent_permission_request",
          agentId: msg.payload.agentId,
          request: msg.payload.request,
        };
      case "agent_permission_resolved":
        return {
          type: "agent_permission_resolved",
          agentId: msg.payload.agentId,
          requestId: msg.payload.requestId,
          resolution: msg.payload.resolution,
        };
      case "providers_snapshot_update":
        return {
          type: "providers_snapshot_update",
          payload: msg.payload,
        };
      default:
        return null;
    }
  }

  private waitForWithCancel<T>(
    predicate: (msg: SessionOutboundMessage) => T | null,
    timeout = 30000,
    options?: WaitOptions,
  ): WaitHandle<T> {
    // Capture stack trace at call site, not inside setTimeout
    const timeoutError = new DaemonConnectionError(
      options?.requestType
        ? `No response to ${options.requestType} after ${timeout}ms`
        : `Timeout waiting for message (${timeout}ms)`,
      "DAEMON_REQUEST_TIMEOUT",
    );

    let waiter: Waiter<T> | null = null;
    let settled = false;
    let rejectFn: ((error: Error) => void) | null = null;

    const promise = new Promise<T>((resolve, reject) => {
      const wrappedResolve = (value: T) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const wrappedReject = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      rejectFn = wrappedReject;

      const timeoutHandle =
        timeout > 0
          ? setTimeout(() => {
              if (waiter) {
                this.waiters.delete(waiter);
              }
              wrappedReject(timeoutError);
            }, timeout)
          : null;

      waiter = {
        predicate,
        resolve: wrappedResolve,
        reject: wrappedReject,
        timeoutHandle,
        requestId: options?.requestId,
        submitted: false,
      };
      this.waiters.add(waiter);
    });

    const cancel = (error: Error) => {
      if (settled) {
        return;
      }

      if (waiter) {
        this.waiters.delete(waiter);
        if (waiter.timeoutHandle) {
          clearTimeout(waiter.timeoutHandle);
        }
      }

      if (rejectFn) {
        rejectFn(error);
        return;
      }

      // Extremely unlikely: cancel called before the Promise executor ran.
      queueMicrotask(() => {
        if (!settled && rejectFn) {
          rejectFn(error);
        }
      });
    };

    return { promise, cancel };
  }
}

/**
 * Where the agent runs. A `managed_directory` workspace's directory does not exist until the host
 * creates it, so its first agent goes without a cwd and the host starts it in that directory.
 */
type AgentCwdSource = "caller" | "host";

function firstAgentCwdSource(source: CreateWorkspaceRequestOptions["source"]): AgentCwdSource {
  return source.kind === "managed_directory" ? "host" : "caller";
}

function resolveAgentConfig(
  options: CreateAgentRequestOptions,
  cwdSource: AgentCwdSource = "caller",
): AgentSessionConfig {
  const {
    config,
    provider,
    cwd,
    agentId: _agentId,
    onEvent: _onEvent,
    idempotencyKey: _idempotencyKey,
    clientMessageId: _clientMessageId,
    callerAgentId: _callerAgentId,
    outputSchema: _outputSchema,
    attachments: _attachments,
    worktree: _worktree,
    autoArchive: _autoArchive,
    background: _background,
    env: _env,
    workspaceId: _workspaceId,
    initialPrompt: _initialPrompt,
    images: _images,
    requestId: _requestId,
    labels: _labels,
    metadata: _metadata,
    ...overrides
  } = options;

  const baseConfig: Partial<AgentSessionConfig> = {
    ...(provider ? { provider } : {}),
    ...(cwd ? { cwd } : {}),
    ...overrides,
  };

  const merged = config ? { ...baseConfig, ...config } : baseConfig;

  if (!merged.provider || (cwdSource === "caller" && !merged.cwd)) {
    throw new Error("createAgent requires provider and cwd");
  }

  return {
    ...merged,
    provider: merged.provider,
    cwd: merged.cwd ?? "",
  };
}

export type { DiffCompare, DiffState, DiffEntry, ResolvedShas } from "./diff/index.js";
