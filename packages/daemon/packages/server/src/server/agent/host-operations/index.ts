import type { JsonValue } from "@ren/protocol/agent-types";
import { parentAddressLabels } from "@ren/protocol/agent-labels";
import { SingletonKeySchema } from "@ren/protocol/ren/singleton";
import { MAX_HOST_CHANNEL_FRAME_BYTES } from "@ren/protocol/binary-frames/index";
import { CLIENT_CAPS } from "@ren/protocol/client-capabilities";
import type {
  DaemonPermission,
  WorkspaceArchiveWarning,
} from "@ren/protocol/messages";
import { resolveWorkspaceIsolation } from "@ren/protocol/workspace-isolation";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  DaemonClient,
  DaemonConnectionError,
  type FetchWorkspacesEntry,
} from "@ren/client/internal/daemon-client";
import type { DaemonTransportFactory } from "@ren/client/internal/daemon-client-transport-types";
import type { HostDirectory } from "@ren/protocol/hosts";
import type { ConnectedHosts } from "../../connected-hosts/index.js";
import {
  CreateAgentSettingsInputSchema,
  normalizeSystemPrompt,
  resolveRequiredProviderModel,
} from "../mcp-shared.js";
import {
  toAgentMcpListItem,
  toWorkspaceMcpInspectPayload,
  toWorkspaceMcpListItem,
} from "../discovery-projections.js";
import { projectProfiles } from "../tools/usage-projection.js";
import { inspectProvider, toProviderSummary } from "../../ren/provider-discovery.js";
import { remoteInput } from "../../ren/host-operation-inputs.js";
import { messageFilesSchema, readMessageFiles, storeMessageFiles } from "../../ren/message-files.js";
import { AgentLabelsInputSchema } from "../../ren/label-keys.js";
import { fetchRemoteAgentActivity } from "../../ren/context-handoff/index.js";
import {
  inheritAgentBackground,
  inheritWorkspaceBackground,
  type BackgroundCaller,
} from "../create-agent/intent.js";
import { ensureValidJson } from "../../json-utils.js";
import { applyRecordPatch } from "../../record-patch.js";
import {
  RenToolInputError,
  type RenToolExecutionContext,
  type RenToolResult,
} from "../tools/types.js";
import type { AgentCallerPolicy } from "../agent-caller-policy.js";
import {
  describeSubscribedUpdates,
  TOP_LEVEL_QUEUED_PROMPT_GUIDANCE,
} from "../agent-messages/guidance.js";
import type { AgentFrame, ObservedAgent } from "./internal/agent-frame.js";
import { remoteObservation } from "./internal/remote-observation.js";

export {
  type AgentFrame,
  type ObservedAgent,
  observeAgent,
  streamEventFrame,
} from "./internal/agent-frame.js";
export {
  isLegacySettledToken,
  remoteSettledToken,
  type SettledAgent,
} from "./internal/legacy-settlement.js";
export { isRemoteSnapshotActive } from "./internal/remote-observation.js";

export class HostOperationRejectedError extends Error {
  readonly code: unknown;
  constructor(error: unknown) {
    super(error instanceof Error ? error.message : String(error), { cause: error });
    this.name = "HostOperationRejectedError";
    this.code = error instanceof Error && "code" in error ? error.code : undefined;
  }
}
function isAmbiguousPromptFailure(error: unknown): boolean {
  if (error instanceof DaemonConnectionError) return true;
  return error instanceof Error && error.message.startsWith("Timeout waiting for message");
}
export interface HostOperationContext extends RenToolExecutionContext {
  /** The calling agent as the remote host cannot see it; absent for callers with no agent. */
  remoteCaller?: {
    canSteer: boolean;
    isSubscribed: (resolvedAgentId: string) => boolean;
  };
}
export type HostOperation = (
  input: Record<string, unknown>,
  context: HostOperationContext,
) => Promise<RenToolResult>;
export interface HostOperations {
  createAgent: HostOperation;
  createWorkspace: HostOperation;
  listWorkspaces: HostOperation;
  inspectWorkspace: HostOperation;
  updateWorkspace: HostOperation;
  archiveWorkspace: HostOperation;
  archiveAgent: HostOperation;
  cancelAgent: HostOperation;
  sendPrompt: HostOperation;
  getStatus: HostOperation;
  getActivity: HostOperation;
  listAgents: HostOperation;
  listProfiles: HostOperation;
  listProviders: HostOperation;
  listModels: HostOperation;
  inspectProvider: HostOperation;
}
/** Connection authority at the host boundary, independent of child lifecycle. */
export class HostObservationError extends Error {
  constructor(
    readonly reason: "connecting" | "unreachable" | "removed",
    cause?: unknown,
  ) {
    super(`Host observation ${reason}`, { cause });
    this.name = "HostObservationError";
  }
}
export interface AgentObservation {
  /**
   * The agent when the observation began, or null when it does not exist. Work that is queued but
   * not started counts as running. Every frame given to the handler is newer.
   */
  current: ObservedAgent | null;
  /** The agent's last message in that turn, or its latest message when no turn is given. */
  readTurnReply(turnId?: string): Promise<string | null>;
  release(): Promise<void>;
}
export interface HostObservation {
  observe(
    agentId: string,
    handler: (frame: AgentFrame) => void,
    signal: AbortSignal,
    onError: (error: unknown) => void,
  ): Promise<AgentObservation>;
}
export interface ToolHosts {
  directory(): Promise<HostDirectory>;
  use<T>(
    serverId: string,
    action: (client: DaemonClient) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
}

// A creation normally survives a disconnect until the client reconnects.
// MCP routes are single-use and replaying a creation could duplicate it.
class RoutedToolClient extends DaemonClient {
  private resolveLoss!: (error: DaemonConnectionError) => void;
  private readonly loss = new Promise<DaemonConnectionError>((resolve) => {
    this.resolveLoss = resolve;
  });

  disconnectRoute(message: string) {
    this.resolveLoss(new DaemonConnectionError(message, "DAEMON_CONNECTION_LOST"));
  }

  private async untilDisconnected<T>(creation: Promise<T>): Promise<T> {
    const result = await Promise.race([creation, this.loss]);
    if (result instanceof DaemonConnectionError) throw result;
    return result;
  }

  override createAgent(...args: Parameters<DaemonClient["createAgent"]>) {
    return this.untilDisconnected(super.createAgent(...args));
  }

  override createAgentResult(...args: Parameters<DaemonClient["createAgentResult"]>) {
    return this.untilDisconnected(super.createAgentResult(...args));
  }

  override createWorkspace(...args: Parameters<DaemonClient["createWorkspace"]>) {
    return this.untilDisconnected(super.createWorkspace(...args));
  }
}

/**
 * Routes MCP tool calls to connected hosts with the caller's authority. The destination then
 * bounds it further by its admission of the link. Agent MCP holds every permission; MCP Server
 * passes the permissions of the caller's credential (or default permissions when auth is off).
 */
export function createToolHosts(
  hosts: Pick<ConnectedHosts, "list" | "openRoute">,
  permissions: readonly DaemonPermission[],
): ToolHosts {
  return {
    directory: () => hosts.list(),
    async use(serverId, action, signal) {
      const lifetime = new AbortController();
      let routeFailure: unknown;
      const transportFactory: DaemonTransportFactory = () => {
        const opens = new Set<() => void>();
        const closes = new Set<(event?: unknown) => void>();
        const errors = new Set<(event: unknown) => void>();
        const messages = new Set<(data: unknown, binary: boolean) => void>();
        let closed = false;
        let route: Awaited<ReturnType<ConnectedHosts["openRoute"]>> | undefined;
        void hosts
          .openRoute({
            serverId,
            scopeId: randomUUID(),
            sourceId: "mcp",
            originSessionId: "mcp",
            permissions,
            signal: signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal,
            frame: (data) => {
              for (const listener of messages) listener(data, typeof data !== "string");
            },
            ended: (code, message) => {
              client.disconnectRoute(message);
              for (const listener of errors)
                listener(Object.assign(new Error(message), { code, serverId }));
              for (const listener of closes) listener();
            },
          })
          .then((opened) => {
            route = opened;
            if (closed) opened.close();
            else for (const listener of opens) listener();
            return undefined;
          })
          .catch((error) => {
            routeFailure = error;
            for (const listener of errors) listener(error);
            for (const listener of closes) listener(error);
          });
        return {
          maxFrameBytes: MAX_HOST_CHANNEL_FRAME_BYTES,
          send: (data) => {
            if (!route) throw new Error("Host route is not open");
            try {
              route.send(data instanceof ArrayBuffer ? new Uint8Array(data) : data);
            } catch (error) {
              if (
                error instanceof Error &&
                "code" in error &&
                (error.code === "DAEMON_CONNECTION_LOST" || error.code === "host_offline")
              ) {
                client.disconnectRoute(error.message);
              }
              throw error;
            }
          },
          close: () => {
            closed = true;
            route?.close();
          },
          onOpen: (listener) => {
            opens.add(listener);
            return () => opens.delete(listener);
          },
          onClose: (listener) => {
            closes.add(listener);
            return () => closes.delete(listener);
          },
          onError: (listener) => {
            errors.add(listener);
            return () => errors.delete(listener);
          },
          onMessage: (listener) => {
            messages.add(listener);
            return () => messages.delete(listener);
          },
        };
      };
      const client = new RoutedToolClient({
        url: "ws://host-route/ws",
        clientId: randomUUID(),
        capabilities: {
          [CLIENT_CAPS.projectlessWorkspaces]: true,
          [CLIENT_CAPS.workspaceArchiveWarnings]: true,
        },
        transportFactory,
        reconnect: { enabled: false },
      });
      const stop = () => void client.close();
      signal?.addEventListener("abort", stop, { once: true });
      try {
        signal?.throwIfAborted();
        await client.connect().catch((error) => {
          // The action has not run; no application request could have been transmitted.
          throw new HostOperationRejectedError(routeFailure ?? error);
        });
        return await action(client);
      } finally {
        signal?.removeEventListener("abort", stop);
        lifetime.abort();
        await client.close();
      }
    },
  };
}

const remoteCreate = z
  .object({
    provider: z.string().min(1),
    title: z.string().trim().min(1).max(60),
    initialPrompt: z.string().min(1),
    files: messageFilesSchema,
    workspaceId: z.string().min(1),
    labels: AgentLabelsInputSchema.optional(),
    singletonKey: SingletonKeySchema.optional(),
    detached: z.boolean().optional(),
    subscribe: z.boolean().optional(),
    background: z.boolean().optional(),
    settings: CreateAgentSettingsInputSchema.optional(),
  })
  .strict();
const result = (structuredContent: unknown): RenToolResult => ({
  content: [],
  structuredContent,
});

export function blockedWorkspaceArchive(
  workspaceId: string,
  warnings: WorkspaceArchiveWarning[],
): RenToolResult {
  const message = [
    "Archive blocked:",
    ...warnings.map((warning) => `- ${warning.message}`),
    "Nothing was changed.",
  ].join("\n");
  return {
    isError: true,
    content: [{ type: "text", text: message }],
    structuredContent: ensureValidJson({
      workspaceId,
      blocked: true,
      warnings,
      error: message,
    }),
  };
}

async function requireRemoteAgent(client: DaemonClient, agentId: string) {
  const agent = (await client.fetchAgent(agentId))?.agent;
  if (!agent) throw new Error(`Agent ${agentId} not found`);
  return agent;
}

async function fetchRemoteAgentsDirect(
  client: DaemonClient,
  parsed: ReturnType<typeof remoteInput.listAgents>,
) {
  const filter: Record<string, unknown> = { includeArchived: parsed.includeArchived };
  if (parsed.query) filter.query = parsed.query;
  if (parsed.workspaceId) filter.workspaceId = parsed.workspaceId;
  if (parsed.cwd) filter.cwd = parsed.cwd;
  if (parsed.statuses?.length) filter.statuses = parsed.statuses;
  if (parsed.labels && Object.keys(parsed.labels).length) filter.labels = parsed.labels;
  if (parsed.includeBackground) filter.includeBackground = true;

  const response = await client.fetchAgents({
    ...(parsed.includeBackground ? { includeBackground: true } : {}),
    order: "attention",
    filter,
    page: { limit: parsed.limit },
  });
  return {
    agents: response.entries.map((entry) => toAgentMcpListItem(entry.agent)),
    totalCount: response.pageInfo.totalCount ?? response.entries.length,
    hasMore: response.pageInfo.hasMore,
  };
}

async function fetchRemoteWorkspacesDirect(
  client: DaemonClient,
  parsed: ReturnType<typeof remoteInput.listWorkspaces>,
) {
  const filter: Record<string, unknown> = {};
  if (parsed.query) filter.query = parsed.query;
  if (parsed.projectId) filter.projectId = parsed.projectId;
  if (parsed.cwd) filter.cwd = parsed.cwd;
  if (parsed.includeBackground) filter.includeBackground = true;

  const response = await client.fetchWorkspaces({
    ...(parsed.includeBackground ? { includeBackground: true } : {}),
    filter,
    page: { limit: parsed.limit },
  });
  return {
    workspaces: response.entries.map(toWorkspaceMcpListItem),
    totalCount: response.pageInfo.totalCount ?? response.entries.length,
    hasMore: response.pageInfo.hasMore,
  };
}

export function createHostResolver(input: {
  serverId: string;
  local: HostOperations;
  renHome?: string;
  hosts: () => ToolHosts;
  callerAgentId?: string;
  /** The destination can't see the caller, so its background and mode defaults resolve before routing. */
  caller: () => (BackgroundCaller & { provider: string; currentModeId: string | null }) | null;
  isCallerWorkspaceBackground?: () => Promise<boolean>;
  callerPolicy: Pick<AgentCallerPolicy, "assertMutableLabels">;
}) {
  return {
    directory: () => input.hosts().directory(),
    async use<T>(
      serverId: string | undefined,
      action: (host: HostOperations) => Promise<T>,
    ): Promise<T> {
      const destination = serverId ?? input.serverId;
      if (destination === input.serverId) return action(input.local);
      return input.hosts().use(destination, async (client) =>
        action({
          async createAgent(args) {
            const parsed = remoteCreate.parse(args);
            const { provider, model } = resolveRequiredProviderModel(parsed.provider);
            input.callerPolicy.assertMutableLabels(parsed.labels);
            const caller = input.caller();
            // Same-provider children inherit the caller's mode, as they would on the same host.
            const modeId =
              parsed.settings?.modeId ??
              (caller?.provider === provider ? (caller.currentModeId ?? undefined) : undefined);
            const systemPrompt = normalizeSystemPrompt(parsed.settings?.systemPrompt);
            const workspace = await client.findWorkspace(parsed.workspaceId);
            if (!workspace) throw new Error(`Workspace ${parsed.workspaceId} not found`);
            const detached = parsed.detached === true;
            const labels = {
              ...parsed.labels,
              ...(input.callerAgentId && !detached
                ? parentAddressLabels({ agentId: input.callerAgentId, serverId: input.serverId })
                : {}),
            };
            if (parsed.singletonKey && parsed.files?.length) {
              throw new RenToolInputError(
                "singletonKey cannot be combined with files; send attachments via send_agent_prompt instead",
              );
            }
            if (
              parsed.singletonKey &&
              client.getLastServerInfoMessage()?.features?.renSingletonAgents !== true
            ) {
              throw new Error("Update the host to use singletonKey.");
            }
            const background = inheritAgentBackground(parsed.background, caller);
            if (
              parsed.files?.length &&
              background &&
              !client.getLastServerInfoMessage()?.features?.backgroundAgents
            ) {
              throw new Error("Update the host to use background agents.");
            }
            const files = await readMessageFiles(parsed.files, input);
            const attachments = await storeMessageFiles(files, { client });
            const createInput = {
              config: {
                provider,
                model,
                cwd: workspace.workspaceDirectory,
                title: parsed.title,
                modeId,
                thinkingOptionId: parsed.settings?.thinkingOptionId,
                providerOptions: parsed.settings?.features,
                ...(systemPrompt ? { systemPrompt } : {}),
              },
              workspaceId: parsed.workspaceId,
              // Older hosts reject any background with a workspaceId, so a visible create omits it.
              ...(background ? { background: true } : {}),
              ...(parsed.singletonKey ? { singletonKey: parsed.singletonKey } : {}),
              ...(attachments ? { attachments } : {}),
              labels,
              initialPrompt: parsed.initialPrompt,
            };
            const { agent: snapshot, reused } = parsed.singletonKey
              ? await client.createAgentResult(createInput)
              : { agent: await client.createAgent(createInput), reused: undefined };
            return result({
              agentId: snapshot.id,
              type: snapshot.provider,
              status: snapshot.status,
              cwd: snapshot.cwd,
              workspaceId: snapshot.workspaceId,
              currentModeId: snapshot.currentModeId,
              availableModes: snapshot.availableModes,
              detached,
              ...(reused !== undefined ? { reused } : {}),
            });
          },
          async sendPrompt(raw, context) {
            const args = remoteInput.sendPrompt(raw);
            const requestedId = args.agentId;
            const agent = (
              await client.fetchAgent(requestedId).catch((error) => {
                // Snapshot preflight precedes sendMessage, so failure is definitely unsent.
                throw new HostOperationRejectedError(error);
              })
            )?.agent;
            if (!agent)
              throw new HostOperationRejectedError(new Error(`Agent ${requestedId} not found`));
            const agentId = agent.id;
            const sendOptions = {
              sourceAgentId: input.callerAgentId,
              sourceAgentServerId: input.callerAgentId ? input.serverId : undefined,
              activeTurnBehavior: args.activeTurnBehavior,
            };
            let attachments;
            if (args.files?.length) {
              try {
                client.preflightAgentMessage(sendOptions);
                const files = await readMessageFiles(args.files, input);
                attachments = await storeMessageFiles(files, { client });
              } catch (error) {
                if (error instanceof RenToolInputError) throw error;
                throw new HostOperationRejectedError(error);
              }
            }
            // Human sends retain the established mode RPC on older connected hosts.
            // Agent sends apply their requested mode when the recipient dispatches the batch.
            if (!input.callerAgentId && args.sessionMode !== undefined) {
              await client.setAgentMode(agentId, args.sessionMode);
            }
            const receipt = await client
              .sendMessage(agentId, args.prompt, {
                ...(attachments ? { attachments } : {}),
                sessionMode: input.callerAgentId ? args.sessionMode : undefined,
                ...sendOptions,
              })
              .catch((error) => {
                if (isAmbiguousPromptFailure(error)) throw error;
                throw new HostOperationRejectedError(error);
              });
            const remoteCaller = input.callerAgentId ? context.remoteCaller : undefined;
            const subscribed = remoteCaller?.isSubscribed(agentId) ?? false;
            const subscriptionGuidance =
              remoteCaller && subscribed
                ? `You are subscribed to this agent and will be notified when it settles, errors, needs input, or closes while active. ${describeSubscribedUpdates(remoteCaller.canSteer)}`
                : "You are not subscribed to this agent and will not be notified automatically. Call subscribe_agent if you want lifecycle updates.";
            // COMPAT(agentActiveTurnBehaviors): added in v0.17.2, remove after
            // 2027-05-22 once connected-host floor >= v0.17.2. Older hosts return no guidance.
            const queuedGuidance = input.callerAgentId
              ? `${receipt.guidance ?? "Queued for delivery after the current turn ends."} ${subscriptionGuidance}`
              : TOP_LEVEL_QUEUED_PROMPT_GUIDANCE;
            const dispatchedGuidance = input.callerAgentId
              ? `${receipt.guidance ?? "Dispatch acknowledged."} ${subscriptionGuidance}`
              : (receipt.guidance ??
                "Dispatch acknowledged. Observe completion using get_agent_status/get_agent_activity or SDK/RPC subscriptions and wait APIs.");
            const status =
              receipt.disposition === "turn_started" || receipt.disposition === "steered"
                ? "running"
                : agent.status;
            return result({
              success: true,
              ...receipt,
              status,
              subscribed,
              guidance: receipt.deliveryStatus === "queued" ? queuedGuidance : dispatchedGuidance,
            });
          },
          async archiveAgent(args) {
            const agent = await requireRemoteAgent(client, remoteInput.agent(args).agentId);
            await client.archiveAgent(agent.id);
            return result({ success: true });
          },
          async cancelAgent(args) {
            const agent = await requireRemoteAgent(client, remoteInput.agent(args).agentId);
            await client.cancelAgent(agent.id);
            return result({ success: true });
          },
          async getStatus(args) {
            const agent = await requireRemoteAgent(client, remoteInput.agent(args).agentId);
            return result({ status: agent.status, snapshot: agent });
          },
          async getActivity(args) {
            const { agentId, ...range } = remoteInput.getActivity(args);
            const agent = await requireRemoteAgent(client, agentId);
            const summary = await fetchRemoteAgentActivity(client, agent.id, range);
            return result({
              agentId: agent.id,
              ...summary,
              currentModeId: agent.currentModeId,
            });
          },
          async listAgents(args) {
            const parsed = remoteInput.listAgents(args);

            return result(await fetchRemoteAgentsDirect(client, parsed));
          },
          async listProfiles() {
            const { config, profileUsage } = await client.getDaemonConfig(undefined, {
              includeProfileUsage: true,
            });
            return result(projectProfiles(config.agentProfiles ?? [], profileUsage));
          },
          async listProviders() {
            const { entries } = await client.getProvidersSnapshot({ waitFor: "all" });
            return result({ providers: entries.map(toProviderSummary) });
          },
          async listModels(args) {
            const { provider } = remoteInput.listModels(args);
            const { models, error } = await client.listProviderModels(provider);
            if (error || !models) {
              throw new RenToolInputError(error ?? `No models returned for ${provider}`);
            }
            return result({ provider, models });
          },
          async inspectProvider(args) {
            const parsed = remoteInput.inspectProvider(args);
            const output = await inspectProvider(
              { ...parsed, cwd: parsed.cwd?.trim() || "~" },
              async (provider, cwd) => {
                const { entries } = await client.getProvidersSnapshot({ cwd, waitFor: { provider } });
                return entries.find((entry) => entry.provider === provider);
              },
              async (draft) => {
                const { controls, options, error } = await client.listProviderControls(draft);
                if (error || !controls) {
                  throw new RenToolInputError(error ?? `No controls returned for ${draft.provider}`);
                }
                return { controls, options };
              },
            );
            return result(output);
          },
          async listWorkspaces(args) {
            const parsed = remoteInput.listWorkspaces(args);

            return result(await fetchRemoteWorkspacesDirect(client, parsed));
          },
          async inspectWorkspace(args) {
            const { workspaceId } = remoteInput.inspectWorkspace(args);
            const workspace = await client.fetchWorkspace(workspaceId);
            if (!workspace) {
              throw new RenToolInputError(`Workspace ${workspaceId} not found`);
            }
            return result(toWorkspaceMcpInspectPayload(workspace));
          },
          async createWorkspace(raw) {
            const args = remoteInput.createWorkspace(raw);
            const source = buildRemoteWorkspaceSource(args);
            const background = inheritWorkspaceBackground(args.background, input.caller());
            const callerWorkspaceBackground =
              args.reuseExisting === true && !background
                ? Boolean(await input.isCallerWorkspaceBackground?.())
                : false;
            if (
              args.reuseExisting === true &&
              (args.title ||
                args.metadata !== undefined ||
                background ||
                callerWorkspaceBackground)
            ) {
              throw new RenToolInputError(
                "reuseExisting cannot be combined with title, metadata, or background",
              );
            }
            const response = await client.createWorkspace({
              source,
              title: args.title,
              ...(args.metadata !== undefined
                ? { metadata: applyRecordPatch<JsonValue>({}, args.metadata) }
                : {}),
              background,
            });
            if (response.error || !response.workspace)
              throw new Error(response.error ?? "Workspace creation failed");
            return result({
              ...workspaceSummary(response.workspace),
              ...(args.reuseExisting !== undefined && response.reused !== undefined
                ? { reused: response.reused }
                : {}),
            });
          },
          async archiveWorkspace(args) {
            const { workspaceId, force } = remoteInput.archiveWorkspace(args);
            if (!force && !client.getLastServerInfoMessage()?.features?.workspaceArchiveWarnings) {
              throw new Error("Update the host to support workspace archive warnings");
            }
            const payload = await client.archiveWorkspace(workspaceId, undefined, { force });
            if (payload.warnings?.length) {
              return blockedWorkspaceArchive(workspaceId, payload.warnings);
            }
            if (payload.error || payload.archivedAt === null) {
              throw new Error(payload.error ?? `Workspace ${workspaceId} was not archived`);
            }
            return result({
              workspaceId,
              removedDirectory: payload.removedDirectory ?? false,
              ...(payload.directoryLeftBehind
                ? { directoryLeftBehind: payload.directoryLeftBehind }
                : {}),
            });
          },
          async updateWorkspace(args) {
            const { workspaceId, title, metadata } = remoteInput.updateWorkspace(args);
            if (title === undefined && metadata === undefined) {
              throw new RenToolInputError(
                "Specify at least one field to update: title or metadata",
              );
            }
            // Apply metadata first so a host without entityMetadata fails before touching title.
            if (metadata !== undefined) {
              await client.setWorkspaceMetadata(workspaceId, metadata);
            }
            if (title !== undefined) {
              await client.setWorkspaceTitle(workspaceId, title);
            }
            const updated = await client.findWorkspace(workspaceId);
            if (!updated) throw new RenToolInputError(`Workspace ${workspaceId} not found`);
            return result(workspaceSummary(updated));
          },
        }),
      );
    },
  };
}
function buildRemoteWorkspaceSource(args: ReturnType<typeof remoteInput.createWorkspace>) {
  const { isolation, path } = args;
  if (isolation === "managed") {
    if (args.reuseExisting !== undefined) {
      throw new RenToolInputError("reuseExisting requires isolation local");
    }
    if (args.path !== undefined) {
      throw new RenToolInputError("path cannot be set when isolation is managed");
    }
    if (args.projectId !== undefined) {
      throw new RenToolInputError("projectId cannot be set when isolation is managed");
    }
    if (
      args.mode !== undefined ||
      args.worktreeSlug !== undefined ||
      args.branchName !== undefined ||
      args.baseBranch !== undefined ||
      args.branch !== undefined ||
      args.prNumber !== undefined ||
      args.forge !== undefined
    ) {
      throw new RenToolInputError("Worktree options require isolation worktree");
    }
    return { kind: "managed_directory" as const };
  }
  if (!path) throw new RenToolInputError("path is required when targeting a remote host");
  if (isolation === "local") {
    return {
      kind: "directory" as const,
      path,
      projectId: args.projectId,
      ...(args.reuseExisting !== undefined ? { reuseExisting: args.reuseExisting } : {}),
    };
  }
  if (args.reuseExisting !== undefined) {
    throw new RenToolInputError("reuseExisting requires isolation local");
  }
  if (args.mode === "branch-off" && args.prNumber !== undefined) {
    // As on the local host: branching off a pull request is the app's, not this tool's.
    throw new Error("branch, prNumber, and forge require a checkout mode");
  }
  return {
    kind: "worktree" as const,
    cwd: path,
    projectId: args.projectId,
    // A pull request with no mode is checked out, as it was before a pull request could be branched off.
    action:
      args.mode === "branch-off" || (args.mode === undefined && args.prNumber === undefined)
        ? ("branch-off" as const)
        : ("checkout" as const),
    baseBranch: args.baseBranch,
    branchName: args.branchName,
    refName: args.branch,
    githubPrNumber: args.prNumber,
    worktreeSlug: args.worktreeSlug,
  };
}

function workspaceSummary(workspace: FetchWorkspacesEntry) {
  return {
    workspaceId: workspace.id,
    projectId: workspace.projectId,
    cwd: workspace.workspaceDirectory,
    isolation: resolveWorkspaceIsolation(workspace),
    kind: workspace.workspaceKind === "checkout" ? "local_checkout" : workspace.workspaceKind,
    title: workspace.title,
    background: workspace.background,
    metadata: workspace.metadata ?? {},
  };
}

/** Shares routed status observation with daemon services independently of MCP execution. */
export function createHostObservationResolver(input: {
  serverId: string;
  local: HostObservation;
  hosts(): ToolHosts;
}) {
  return {
    async use<T>(
      serverId: string | undefined,
      action: (host: HostObservation) => Promise<T>,
      signal?: AbortSignal,
    ): Promise<T> {
      if (!serverId || serverId === input.serverId) return action(input.local);
      const hosts = input.hosts();
      async function classify(error: unknown): Promise<HostObservationError> {
        // This is the origin's authoritative registration directory, not a destination RPC error.
        const row = (await hosts.directory()).hosts.find((host) => host.serverId === serverId);
        if (!row) return new HostObservationError("removed", error);
        if (row.status === "connecting") return new HostObservationError("connecting", error);
        return new HostObservationError("unreachable", error);
      }
      async function fail(error: unknown): Promise<never> {
        throw await classify(error);
      }
      try {
        return await hosts.use(
          serverId,
          (client) => {
            const remote = remoteObservation(client);
            return action({
              observe(agentId, handler, lifetime, onError) {
                async function report(error: unknown): Promise<void> {
                  try {
                    onError(await classify(error));
                  } catch (failure) {
                    onError(failure);
                  }
                }
                return remote.observe(agentId, handler, lifetime, report).catch(fail);
              },
            });
          },
          signal,
        );
      } catch (error) {
        if (error instanceof HostObservationError) throw error;
        return fail(error);
      }
    },
  };
}
