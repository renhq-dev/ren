import nodePath from "node:path";
import type { AgentPersistenceHandle } from "@ren/protocol/agent-types";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import {
  normalizeScopePath,
  type ProjectScopeTarget,
  type ScopedLocationTarget,
  type SessionAuthorization,
  type WorkspaceScopeTarget,
} from "../authorization/index.js";
import {
  expandTilde,
  isPathInsideRoot,
  looksLikeDefiniteWindowsPath,
  selfAndAncestors,
} from "../../utils/path.js";
import { expandUserPath, resolvePathFromBase } from "../path-utils.js";
import { compareWorkspaceAge } from "../workspace-registry.js";

export type ScheduleScopeTarget =
  | { readonly type: "agent"; readonly agentId: string }
  | { readonly type: "new-agent"; readonly cwd: string };

/** Converts a protocol/service schedule target into the scope target checked across all RPCs. */
export function toScheduleScopeTarget(
  target:
    | { readonly type: "agent" | "self"; readonly agentId: string }
    | { readonly type: "new-agent"; readonly config: { readonly cwd: string } },
): ScheduleScopeTarget {
  return target.type === "new-agent"
    ? { type: "new-agent", cwd: target.config.cwd }
    : { type: "agent", agentId: target.agentId };
}

/** Narrow lookup surface supplied by `Session` so all scope checks share one ownership rule. */
export interface SessionScopeResolver {
  readonly authorization: SessionAuthorization;
  refresh(): Promise<void>;
  getWorkspace(workspaceId: string): WorkspaceScopeTarget | undefined;
  getAgent(agentId: string): Promise<ScopedLocationTarget | undefined>;
  getAgentSync(agentId: string): ScopedLocationTarget | undefined;
  getAgentsByHandle(handle: AgentPersistenceHandle): Promise<readonly ScopedLocationTarget[]>;
  listActiveWorkspaceIdsForProject(projectId: string): Promise<readonly string[]>;
  getTerminal(terminalId: string): ScopedLocationTarget | undefined;
  getScheduleTarget(scheduleId: string): Promise<ScheduleScopeTarget | undefined>;
  allowsProjectId(projectId: string): boolean;
  allowsWorkspaceId(workspaceId: string): boolean;
  allowsWorkspace(workspace: WorkspaceScopeTarget): boolean;
  allowsArchivedWorkspace(item: { workspaceId: string; projectId: string | null }): boolean;
  allowsProject(project: ProjectScopeTarget): boolean;
  allowsRawPath(candidatePath: string): boolean;
  allowsCwdAndOptionalRelative(cwd: string, relativePath?: string): boolean;
  /**
   * Whether the session may read this one file: any file in scope, or a saved attachment.
   * Attachments live outside every workspace and record no owner. Their names cannot be guessed or
   * listed, so naming one exactly is what grants the read.
   */
  allowsFileRead(cwd: string, relativePath?: string): boolean;
  allowsAgentId(agentId: string): Promise<boolean>;
  allowsAgentIdSync(agentId: string): boolean;
  allowsTerminalId(terminalId: string): boolean;
  allowsScheduleTarget(target: ScheduleScopeTarget): Promise<boolean>;
  allowsScheduleTargetSync(target: ScheduleScopeTarget): boolean;
  allowsLocationSync(target: ScopedLocationTarget): boolean;
}

export interface SessionScopeResolverDeps {
  readonly authorization: SessionAuthorization;
  isAttachmentFile(filePath: string): boolean;
  listProjects(): Promise<readonly ProjectScopeTarget[]>;
  /** The workspaces that can grant access: the active ones and the ones the scope names. */
  listWorkspaces(): Promise<readonly WorkspaceScopeTarget[]>;
  /**
   * Workspaces saved at one of these directories, archived ones included: an archived workspace
   * still owns its directory, which can put a path out of scope. Undefined when they cannot be
   * looked up, which denies whatever depends on knowing the owner.
   */
  peekWorkspacesAtSync(directories: readonly string[]): readonly WorkspaceScopeTarget[] | undefined;
  peekWorkspaceSync?(workspaceId: string): WorkspaceScopeTarget | undefined;
  getAgent(agentId: string): Promise<ScopedLocationTarget | undefined>;
  getAgentSync(agentId: string): ScopedLocationTarget | undefined;
  getAgentsByHandle(handle: AgentPersistenceHandle): Promise<readonly ScopedLocationTarget[]>;
  listActiveWorkspaceIdsForProject(projectId: string): Promise<readonly string[]>;
  getTerminal(terminalId: string): ScopedLocationTarget | undefined;
  getScheduleTarget(scheduleId: string): Promise<ScheduleScopeTarget | undefined>;
}

function bestMatchByPath<T>(
  items: Iterable<T>,
  getPath: (item: T) => string | null | undefined,
  candidatePath: string,
): T | undefined {
  const normalizedCandidate = normalizeScopePath(candidatePath);
  let best: T | undefined;
  let bestLen = -1;
  for (const item of items) {
    const raw = getPath(item);
    if (!raw) continue;
    const normalizedRoot = normalizeScopePath(raw);
    if (isPathInsideRoot(normalizedRoot, normalizedCandidate) && normalizedRoot.length > bestLen) {
      best = item;
      bestLen = normalizedRoot.length;
    }
  }
  return best;
}

/** The directories a workspace containing `candidatePath` can be saved at. */
function enclosingSpellings(candidatePath: string): string[] {
  const spelled = expandTilde(candidatePath);
  const absolute = looksLikeDefiniteWindowsPath(spelled) ? spelled : nodePath.resolve(spelled);
  return [...new Set([absolute, normalizeScopePath(spelled)].flatMap(selfAndAncestors))];
}

/** Creates the single shared ownership resolver used by requests, watches, downloads, and delivery. */
export function createSessionScopeResolver(deps: SessionScopeResolverDeps): SessionScopeResolver {
  const projects = new Map<string, ProjectScopeTarget>();
  const workspaces = new Map<string, WorkspaceScopeTarget>();
  const refresh = async (): Promise<void> => {
    if (!deps.authorization.hasScope()) return;
    const [nextProjects, nextWorkspaces] = await Promise.all([
      deps.listProjects(),
      deps.listWorkspaces(),
    ]);
    projects.clear();
    for (const project of nextProjects) projects.set(project.id, project);
    workspaces.clear();
    for (const workspace of nextWorkspaces) workspaces.set(workspace.id, workspace);
  };
  const getProject = (projectId: string) => projects.get(projectId);
  const getProjectForPath = (candidatePath: string) =>
    bestMatchByPath(projects.values(), (project) => project.path, candidatePath);
  const getWorkspace = (workspaceId: string) =>
    workspaces.get(workspaceId) ?? deps.peekWorkspaceSync?.(workspaceId);
  /** The workspace that owns `candidatePath`: null if none does, undefined if it cannot be told. */
  const getWorkspaceForPath = (candidatePath: string) => {
    const saved = deps.peekWorkspacesAtSync(enclosingSpellings(candidatePath));
    if (!saved) return undefined;
    const age = ({ id, createdAt = "" }: WorkspaceScopeTarget) => ({ workspaceId: id, createdAt });
    const oldestFirst = [...workspaces.values(), ...saved].sort((left, right) =>
      compareWorkspaceAge(age(left), age(right)),
    );
    return bestMatchByPath(oldestFirst, (workspace) => workspace.cwd, candidatePath) ?? null;
  };
  const withProjectWorkspaces = (project: ProjectScopeTarget): ProjectScopeTarget => {
    if (!deps.authorization.hasProjectOrWorkspaceConstraint()) return project;
    let hasAllowedWorkspace = false;
    for (const ws of workspaces.values()) {
      if (ws.projectId === project.id && deps.authorization.allowsWorkspace(ws)) {
        hasAllowedWorkspace = true;
        break;
      }
    }
    return { ...project, hasAllowedWorkspace };
  };
  const allowsProject = (project: ProjectScopeTarget): boolean =>
    deps.authorization.allowsProject(withProjectWorkspaces(project));
  const allowsProjectId = (projectId: string): boolean => {
    const project = getProject(projectId);
    return project !== undefined && allowsProject(project);
  };
  const allowsWorkspace = (workspace: WorkspaceScopeTarget): boolean =>
    deps.authorization.allowsWorkspace(workspace);
  const allowsArchivedWorkspace = (item: {
    workspaceId: string;
    projectId: string | null;
  }): boolean =>
    !deps.authorization.hasScope() ||
    allowsWorkspace({
      id: item.workspaceId,
      projectId: item.projectId,
      cwd: getWorkspace(item.workspaceId)?.cwd,
    });
  const allowsWorkspaceId = (workspaceId: string): boolean => {
    const workspace = getWorkspace(workspaceId);
    return workspace !== undefined && allowsWorkspace(workspace);
  };
  const allowsOwnedPath = (
    candidatePath: string,
    owner: WorkspaceScopeTarget | null | undefined,
  ): boolean => {
    if (owner === undefined) return false;
    if (owner) return allowsWorkspace(owner);
    const project = getProjectForPath(candidatePath);
    return project !== undefined && allowsProject(project);
  };
  const allowsRawPath = (candidatePath: string): boolean => {
    if (!deps.authorization.allowsPath(candidatePath)) return false;
    if (!deps.authorization.hasProjectOrWorkspaceConstraint()) return true;
    return allowsOwnedPath(candidatePath, getWorkspaceForPath(candidatePath));
  };
  const allowsCwdAndOptionalRelative = (cwd: string, relativePath?: string): boolean => {
    if (!deps.authorization.allowsPath(cwd)) return false;
    const constrained = deps.authorization.hasProjectOrWorkspaceConstraint();
    const ownerWs = constrained ? getWorkspaceForPath(cwd) : null;
    if (constrained && !allowsOwnedPath(cwd, ownerWs)) return false;
    if (relativePath === undefined || relativePath === "") return true;
    const resolved = nodePath.resolve(expandTilde(cwd), relativePath);
    if (!deps.authorization.allowsPath(resolved)) return false;
    if (!constrained) return true;
    const targetWs = getWorkspaceForPath(resolved);
    if (targetWs === undefined) return false;
    if (targetWs) return allowsWorkspace(targetWs);
    return ownerWs
      ? !nodePath.relative(nodePath.resolve(ownerWs.cwd ?? cwd), resolved).startsWith("..")
      : allowsRawPath(resolved);
  };
  const allowsFileRead = (cwd: string, relativePath?: string): boolean =>
    allowsCwdAndOptionalRelative(cwd, relativePath) ||
    deps.isAttachmentFile(resolvePathFromBase(expandUserPath(cwd), relativePath ?? "."));
  const resolveProjectIdForCwd = (cwd: string | undefined): string | null | undefined => {
    if (!cwd) return undefined;
    const owner = getWorkspaceForPath(cwd);
    if (owner === undefined) return undefined;
    return owner?.projectId ?? getProjectForPath(cwd)?.id;
  };
  const allowsLocationSync = (target: ScopedLocationTarget): boolean =>
    deps.authorization.allowsLocation({
      ...target,
      projectId:
        target.projectId ??
        (target.workspaceId ? getWorkspace(target.workspaceId)?.projectId : undefined) ??
        resolveProjectIdForCwd(target.cwd ?? undefined),
    });
  const allowsAgentId = async (agentId: string): Promise<boolean> => {
    const agent = await deps.getAgent(agentId);
    return agent !== undefined && allowsLocationSync(agent);
  };
  const allowsAgentIdSync = (agentId: string): boolean => {
    const agent = deps.getAgentSync(agentId);
    return agent !== undefined && allowsLocationSync(agent);
  };
  const allowsTerminalId = (terminalId: string): boolean => {
    const terminal = deps.getTerminal(terminalId);
    return terminal !== undefined && allowsLocationSync(terminal);
  };
  const allowsScheduleTarget = async (target: ScheduleScopeTarget): Promise<boolean> =>
    target.type === "agent" ? allowsAgentId(target.agentId) : allowsRawPath(target.cwd);
  const allowsScheduleTargetSync = (target: ScheduleScopeTarget): boolean =>
    target.type === "agent" ? allowsAgentIdSync(target.agentId) : allowsRawPath(target.cwd);
  return {
    authorization: deps.authorization,
    refresh,
    getWorkspace,
    getAgent: deps.getAgent,
    getAgentSync: deps.getAgentSync,
    getAgentsByHandle: deps.getAgentsByHandle,
    listActiveWorkspaceIdsForProject: deps.listActiveWorkspaceIdsForProject,
    getTerminal: deps.getTerminal,
    getScheduleTarget: deps.getScheduleTarget,
    allowsProjectId,
    allowsWorkspaceId,
    allowsWorkspace,
    allowsArchivedWorkspace,
    allowsProject,
    allowsRawPath,
    allowsCwdAndOptionalRelative,
    allowsFileRead,
    allowsAgentId,
    allowsAgentIdSync,
    allowsTerminalId,
    allowsScheduleTarget,
    allowsScheduleTargetSync,
    allowsLocationSync,
  };
}

export type ScopeCheckResult =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

const ALLOW: ScopeCheckResult = { allowed: true };
const deny = (reason: string): ScopeCheckResult => ({ allowed: false, reason });

type InboundOf<T extends SessionInboundMessage["type"]> = Extract<
  SessionInboundMessage,
  { type: T }
>;
type OutboundOf<T extends SessionOutboundMessage["type"]> = Extract<
  SessionOutboundMessage,
  { type: T }
>;

async function checkAllIds(
  ids: readonly string[],
  allow: (id: string) => boolean | Promise<boolean>,
  label: string,
): Promise<ScopeCheckResult> {
  for (const id of ids) {
    if (!(await allow(id))) return deny(`${label} ${id} is outside session scope`);
  }
  return ALLOW;
}

interface TypedLocationTarget {
  projectId?: string;
  workspaceId?: string;
  agentId?: string;
  parentAgentId?: string;
  callerAgentId?: string;
  terminalId?: string;
  cwd?: string;
  repoRoot?: string;
  worktreePath?: string;
  filePath?: string;
}

async function checkTypedLocation(
  target: TypedLocationTarget,
  ctx: SessionScopeResolver,
  requireTarget = false,
): Promise<ScopeCheckResult> {
  const fields: Array<
    readonly [string | undefined, (value: string) => boolean | Promise<boolean>, string]
  > = [
    [target.projectId, (id) => ctx.allowsProjectId(id), `Project ${target.projectId}`],
    [target.workspaceId, (id) => ctx.allowsWorkspaceId(id), `Workspace ${target.workspaceId}`],
    [target.terminalId, (id) => ctx.allowsTerminalId(id), `Terminal ${target.terminalId}`],
    ...[target.agentId, target.parentAgentId, target.callerAgentId].map(
      (id) => [id, (agentId: string) => ctx.allowsAgentId(agentId), `Agent ${id}`] as const,
    ),
    ...[target.cwd, target.repoRoot, target.worktreePath].map(
      (p) => [p, (candidate: string) => ctx.allowsRawPath(candidate), `Path ${p}`] as const,
    ),
  ];
  let hasAny = false;
  for (const [value, check, label] of fields) {
    if (!value) continue;
    hasAny = true;
    if (!(await check(value))) return deny(`${label} is outside session scope`);
  }
  if (
    target.filePath &&
    nodePath.isAbsolute(target.filePath) &&
    !ctx.allowsRawPath(target.filePath)
  ) {
    return deny(`Path ${target.filePath} is outside session scope`);
  }
  return requireTarget && !hasAny ? deny("Target is outside session scope") : ALLOW;
}

async function checkScheduleMessage(
  msg: InboundOf<
    | "schedule/create"
    | "schedule/inspect"
    | "schedule/pause"
    | "schedule/resume"
    | "schedule/delete"
    | "schedule/run-once"
    | "schedule/update"
  >,
  ctx: SessionScopeResolver,
): Promise<ScopeCheckResult> {
  if (msg.type === "schedule/create") {
    return (await ctx.allowsScheduleTarget(toScheduleScopeTarget(msg.target)))
      ? ALLOW
      : deny("Schedule target is outside session scope");
  }
  const existing = await ctx.getScheduleTarget(msg.scheduleId);
  if (!existing || !(await ctx.allowsScheduleTarget(existing))) {
    return deny(`Schedule ${msg.scheduleId} is outside session scope`);
  }
  if (msg.type === "schedule/update" && msg.newAgentConfig?.cwd) {
    return ctx.allowsRawPath(msg.newAgentConfig.cwd)
      ? ALLOW
      : deny(`Path ${msg.newAgentConfig.cwd} is outside session scope`);
  }
  return ALLOW;
}

async function checkResumeAgent(
  msg: InboundOf<"resume_agent_request">,
  ctx: SessionScopeResolver,
): Promise<ScopeCheckResult> {
  if (msg.overrides?.cwd && !ctx.allowsRawPath(msg.overrides.cwd)) {
    return deny(`Path ${msg.overrides.cwd} is outside session scope`);
  }
  const matches = msg.handle ? await ctx.getAgentsByHandle(msg.handle) : [];
  if (matches.length === 0 || matches.some((agent) => !ctx.allowsLocationSync(agent))) {
    return deny("Agent persistence handle is outside session scope");
  }
  return ALLOW;
}

type InboundChecker<T extends SessionInboundMessage["type"]> =
  | "unrestricted"
  /**
   * Unrestricted, and dispatched without waiting for a scope lookup. For a request that names
   * nothing a scope covers and is followed at once by binary frames that need it registered.
   */
  | "admit_on_arrival"
  | "deny_scoped"
  | ((
      msg: InboundOf<T>,
      ctx: SessionScopeResolver,
    ) => ScopeCheckResult | Promise<ScopeCheckResult>);

const loc = (msg: TypedLocationTarget, ctx: SessionScopeResolver) =>
  checkTypedLocation(msg, ctx, false);

const checkAgentCreate = (
  msg: InboundOf<"agent.create.request">,
  ctx: SessionScopeResolver,
) =>
  checkTypedLocation(
    { workspaceId: msg.workspaceId, cwd: msg.config.cwd, callerAgentId: msg.callerAgentId },
    ctx,
    true,
  );

const isTerminalVisible = (
  terminal: { id: string; cwd?: string },
  ctx: SessionScopeResolver,
  fallbackWorkspaceId?: string,
): boolean => {
  const resolved = ctx.getTerminal(terminal.id);
  return ctx.allowsLocationSync({
    workspaceId: resolved?.workspaceId ?? fallbackWorkspaceId,
    cwd: resolved?.cwd ?? terminal.cwd,
  });
};

const fsSingle = (msg: { cwd: string; path?: string }, ctx: SessionScopeResolver) =>
  ctx.allowsCwdAndOptionalRelative(msg.cwd, msg.path)
    ? ALLOW
    : deny("Filesystem path is outside session scope");

const fileRead = (msg: { cwd: string; path?: string }, ctx: SessionScopeResolver) =>
  ctx.allowsFileRead(msg.cwd, msg.path) ? ALLOW : deny("Filesystem path is outside session scope");

/** Compile-time exhaustive, schema-typed scope check table over every `SessionInboundMessage`. */
export const INBOUND_SCOPE_CHECKERS: {
  [T in SessionInboundMessage["type"]]: InboundChecker<T>;
} = {
  "ren.reverse_host.register.request": "deny_scoped",
  "ren.reverse_host.unregister.request": "deny_scoped",
  "ren.reverse_host.frame.request": "deny_scoped",
  "ren.reverse_host.close.request": "deny_scoped",
  "hosts.set_label.request": "deny_scoped",
  "agent.timeline.prompts.request": loc,
  "path.inspect.request": (msg, ctx) =>
    ctx.allowsRawPath(msg.path) ? ALLOW : deny("Path is outside session scope"),
  "project.default_base_branch.set.request": loc,
  "access.status.get.request": "unrestricted",
  "access.policy.set.request": "unrestricted",
  "access.accounts.list.request": "unrestricted",
  "access.account.update.request": "unrestricted",
  "access.account.avatar.set.request": "unrestricted",
  "access.account.avatar.get.request": "unrestricted",
  "access.account.revoke.request": "unrestricted",
  "access.credential.revoke.request": "unrestricted",
  "access.invitation.create.request": "unrestricted",
  "access.invitation.list.request": "unrestricted",
  "access.invitation.revoke.request": "unrestricted",
  "access.account.upsert_external.request": "unrestricted",
  "access.session.evict.request": "unrestricted",
  "access.session.set_scope.request": "deny_scoped",
  "hosts.list.request": "unrestricted",
  "hosts.add.request": "unrestricted",
  "hosts.update.request": "unrestricted",
  "hosts.remove.request": "unrestricted",
  "hosts.link.open.request": "deny_scoped",
  "hosts.link.ack.request": "unrestricted",
  "hosts.route.open.request": "unrestricted",
  "hosts.route.frame.request": "unrestricted",
  "hosts.route.close.request": "unrestricted",
  "authentication.list_sources.request": "unrestricted",
  "authentication.start.request": "unrestricted",
  "authentication.observe_attempt.request": "unrestricted",
  "authentication.input.request": "unrestricted",
  "authentication.cancel.request": "unrestricted",
  "authentication.disconnect.request": "unrestricted",
  "authentication.revoke.request": "unrestricted",
  "agent.config.apply.request": loc,
  "agent.detach.request": loc,
  "agent.fork_context.request": loc,
  "agent.provider_subagents.list.request": loc,
  "agent.provider_subagents.list_running.request": "unrestricted",
  "agent.provider_subagents.list_batch.request": (msg, ctx) =>
    checkAllIds(msg.parentAgentIds, (id) => ctx.allowsAgentId(id), "Agent"),
  "agent.background_work.list.request": loc,
  "agent.background_work.stop.request": loc,
  "agent.queue.sync.request": (msg, ctx) => checkTypedLocation(msg.args, ctx, true),
  "agent.queue.withdraw.request": loc,
  "agent.queue.promote.request": loc,
  "agent.provider_subagents.timeline.get.request": loc,
  "agent.provider.switch.request": loc,
  "agent.rewind.request": loc,
  "agent.timeline.search.request": loc,
  "subscription.release.request": "unrestricted",
  "session.events.set_subscription.request": "unrestricted",
  "agent.timeline.set_subscription.request": (msg, ctx) =>
    checkAllIds(msg.agentIds, (id) => ctx.allowsAgentId(id), "Agent"),
  agent_permission_response: loc,
  archive_agent_request: loc,
  archive_workspace_request: loc,
  branch_suggestions_request: loc,
  cancel_agent_request: loc,
  capture_terminal_request: loc,
  "checkout.commits.file_diff.request": loc,
  "checkout.commits.list.request": loc,
  checkout_status_request: loc,
  clear_agent_attention: (msg, ctx) =>
    checkAllIds(
      Array.isArray(msg.agentId) ? msg.agentId : [msg.agentId],
      (id) => ctx.allowsAgentId(id),
      "Agent",
    ),
  "agent.create.request": checkAgentCreate,
  // Enforced in Session.handleCreationSubscription once the snapshot is resolved.
  "creation.subscribe.request": "unrestricted",
  create_terminal_request: (msg, ctx) =>
    checkTypedLocation(
      { workspaceId: msg.workspaceId, cwd: msg.cwd, agentId: msg.agentId },
      ctx,
      true,
    ),
  "daemon.auth.password.set.request": "unrestricted",
  "daemon.clients.list.request": "unrestricted",
  "daemon.config.reload.request": "unrestricted",
  "daemon.get_status.request": "unrestricted",
  delete_agent_request: loc,
  // The report covers the whole host and ends with the daemon log, which names other workspaces.
  "diagnostics.request": "deny_scoped",
  dictation_stream_cancel: "unrestricted",
  dictation_stream_chunk: "unrestricted",
  dictation_stream_finish: "unrestricted",
  dictation_stream_start: "unrestricted",
  directory_suggestions_request: "unrestricted",
  fetch_agent_history_request: "unrestricted",
  fetch_agent_request: loc,
  fetch_agent_timeline_request: loc,
  fetch_agents_request: "unrestricted",
  fetch_recent_provider_sessions_request: loc,
  fetch_workspace_request: loc,
  fetch_workspaces_request: "unrestricted",
  "file.upload.request": "admit_on_arrival",
  file_explorer_request: (msg, ctx) =>
    msg.mode === "file" ? fileRead(msg, ctx) : fsSingle(msg, ctx),
  get_daemon_config_request: "unrestricted",
  get_providers_snapshot_request: "unrestricted",
  "heartbeat.live.sync.request": "unrestricted",
  import_agent_request: (msg, ctx) => checkTypedLocation(msg, ctx, true),
  kill_terminal_request: loc,
  list_commands_request: (msg, ctx) =>
    msg.draftConfig ? loc(msg.draftConfig, ctx) : loc(msg, ctx),
  "provider.controls.list.request": "unrestricted",
  list_provider_models_request: "unrestricted",
  list_provider_modes_request: "unrestricted",
  list_terminals_request: loc,
  open_project_request: loc,
  ping: "unrestricted",
  "plugin.directory.install.request": "unrestricted",
  "plugin.disable.request": "unrestricted",
  "plugin.enable.request": "unrestricted",
  "plugin.list.request": "unrestricted",
  "plugin.logs.get.request": "unrestricted",
  "plugin.reload.request": "unrestricted",
  "plugin.remove.request": "unrestricted",
  "plugin.set_required.request": "unrestricted",
  "plugin.rpc.invoke.request": "unrestricted",
  "plugin.rpc.subscribe.request": "unrestricted",
  "plugin.source.install.request": "unrestricted",
  "plugin.source.update.preview.request": "unrestricted",
  "plugin.source.update.apply.request": "unrestricted",
  "project.add.request": loc,
  "project.create_directory.request": (msg, ctx) =>
    fsSingle({ cwd: msg.parentPath, path: msg.name }, ctx),
  "project.github.clone.request": (msg, ctx) =>
    ctx.allowsRawPath(msg.targetDirectory)
      ? ALLOW
      : deny("Clone target directory is outside session scope"),
  "project.list.request": "unrestricted",
  "project.remove.request": async (msg, ctx) => {
    if (!ctx.allowsProjectId(msg.projectId)) {
      return deny(`Project ${msg.projectId} is outside session scope`);
    }
    const workspaceIds = await ctx.listActiveWorkspaceIdsForProject(msg.projectId);
    return checkAllIds(workspaceIds, (id) => ctx.allowsWorkspaceId(id), "Workspace");
  },
  "project.rename.request": loc,
  "provider.installation.inspect.request": "unrestricted",
  "provider.installation.check_updates.request": "unrestricted",
  "provider.installation.update.request": "unrestricted",
  "provider.installation.update.subscribe.request": "unrestricted",
  "provider.instance.secrets.set.request": "unrestricted",
  "usage.list_reports.request": loc,
  provider_diagnostic_request: "unrestricted",
  read_project_config_request: loc,
  refresh_agent_request: loc,
  refresh_providers_snapshot_request: "unrestricted",
  restart_server_request: "unrestricted",
  resume_agent_request: checkResumeAgent,
  "schedule/create": checkScheduleMessage,
  "schedule/delete": checkScheduleMessage,
  "schedule/inspect": checkScheduleMessage,
  "schedule/list": "unrestricted",
  "schedule/pause": checkScheduleMessage,
  "schedule/resume": checkScheduleMessage,
  "schedule/run-once": checkScheduleMessage,
  "schedule/update": checkScheduleMessage,
  send_agent_message_request: loc,
  set_agent_mode_request: loc,
  set_agent_model_request: loc,
  set_agent_thinking_request: loc,
  set_daemon_config_request: "unrestricted",
  "speech.local_models.list.request": "unrestricted",
  "speech.local_models.download.request": "unrestricted",
  "speech.local_models.delete.request": "unrestricted",
  shutdown_server_request: "unrestricted",
  "diff.subscribe.request": loc,
  subscribe_terminal_request: loc,
  subscribe_terminals_request: loc,
  "terminal.rename.request": loc,
  terminal_input: loc,
  update_agent_request: loc,
  wait_for_finish_request: loc,
  "workspace.create.request": async (msg, ctx) => {
    if (msg.callerAgentId && !(await ctx.allowsAgentId(msg.callerAgentId))) {
      return deny(`Agent ${msg.callerAgentId} is outside session scope`);
    }
    const scope = ctx.authorization.getScope();
    if (scope?.workspaceIds && (!msg.workspaceId || !scope.workspaceIds.includes(msg.workspaceId))) {
      return deny("New workspace is outside session scope");
    }
    if (msg.source.kind === "worktree" && scope?.pathPrefixes !== undefined) {
      return deny("New worktrees require a project scope");
    }
    if (msg.source.kind === "managed_directory") {
      return deny("Managed directory workspace creation is not allowed under a scoped session");
    }
    return checkTypedLocation(
      {
        projectId: msg.source.projectId,
        cwd: msg.source.kind === "directory" ? msg.source.path : msg.source.cwd,
      },
      ctx,
      true,
    );
  },
  "workspace.github.search_repositories.request": "unrestricted",
  "agent.metadata.update.request": loc,
  "workspace.metadata.update.request": loc,
  "workspace.base_branch.set.request": loc,
  "workspace.recovery.inspect.request": loc,
  "workspace.archive.inspect.request": (msg, ctx) =>
    checkAllIds(msg.workspaceIds, (id) => ctx.allowsWorkspaceId(id), "Workspace"),
  "workspace.archive.list.request": "unrestricted",
  "workspace.recovery.restore.request": loc,
  "workspace.title.set.request": loc,
  "workspace.setup.subscribe.request": loc,
  "workspace.setup.run.request": loc,
  write_project_config_request: loc,
};

/** Whether a message must wait for a scope check before it is dispatched. */
export function needsScopeCheck(msg: SessionInboundMessage): boolean {
  return INBOUND_SCOPE_CHECKERS[msg.type] !== "admit_on_arrival";
}

/** Checks an inbound message against its schema-typed policy in {@link INBOUND_SCOPE_CHECKERS}. */
export async function checkInboundScope(
  msg: SessionInboundMessage,
  ctx: SessionScopeResolver,
): Promise<ScopeCheckResult> {
  if (!ctx.authorization.hasScope()) return ALLOW;
  const checker = INBOUND_SCOPE_CHECKERS[msg.type] as
    | "unrestricted"
    | "admit_on_arrival"
    | "deny_scoped"
    | ((
        m: SessionInboundMessage,
        c: SessionScopeResolver,
      ) => ScopeCheckResult | Promise<ScopeCheckResult>);
  if (typeof checker === "string") {
    return checker === "deny_scoped"
      ? deny("Operation is not allowed under a scoped session")
      : ALLOW;
  }
  return checker(msg, ctx);
}

/** Checks whether a `CreationSnapshot` (workspace or agent) falls inside session scope. */
export function allowsCreationSnapshot(
  snapshot: OutboundOf<"creation.subscribe.response">["payload"]["snapshot"],
  ctx: SessionScopeResolver,
): boolean {
  if (!ctx.authorization.hasScope()) return true;
  if (!snapshot) return false;
  if (snapshot.workspace) {
    return ctx.allowsWorkspace({
      id: snapshot.workspace.id,
      projectId: snapshot.workspace.projectId,
      cwd: snapshot.workspace.workspaceDirectory,
    });
  }
  if (snapshot.agent) {
    return ctx.allowsLocationSync({
      workspaceId: snapshot.agent.workspaceId,
      cwd: snapshot.agent.cwd,
    });
  }
  if (snapshot.workspaceId) return ctx.allowsWorkspaceId(snapshot.workspaceId);
  if (snapshot.agentId) return ctx.allowsAgentIdSync(snapshot.agentId);
  return false;
}

type OutboundFilter<T extends SessionOutboundMessage["type"]> = (
  msg: OutboundOf<T>,
  ctx: SessionScopeResolver,
) => SessionOutboundMessage | null;

const filterByAgentId = (
  msg: { payload: { agentId: string } },
  ctx: SessionScopeResolver,
): SessionOutboundMessage | null =>
  ctx.allowsAgentIdSync(msg.payload.agentId) ? (msg as SessionOutboundMessage) : null;

const filterAgentList = <
  T extends OutboundOf<"fetch_agents_response"> | OutboundOf<"fetch_agent_history_response">,
>(
  msg: T,
  ctx: SessionScopeResolver,
): T => ({
  ...msg,
  payload: {
    ...msg.payload,
    entries: msg.payload.entries.filter((entry) =>
      ctx.allowsLocationSync({ workspaceId: entry.agent.workspaceId, cwd: entry.agent.cwd }),
    ),
  },
});

type OutboundScopePolicy<T extends SessionOutboundMessage["type"]> =
  | "unrestricted"
  | "handled_elsewhere"
  | OutboundFilter<T>;

const OUTBOUND_FILTERS: {
  [T in SessionOutboundMessage["type"]]: OutboundScopePolicy<T>;
} = {
  "access.account.avatar.get.response": "unrestricted",
  "access.account.avatar.set.response": "unrestricted",
  "access.account.revoke.response": "unrestricted",
  "access.account.update.response": "unrestricted",
  "access.account.upsert_external.response": "unrestricted",
  "access.accounts.changed": "unrestricted",
  "access.accounts.list.response": "unrestricted",
  "access.credential.revoke.response": "unrestricted",
  "access.invitation.create.response": "unrestricted",
  "access.invitation.list.response": "unrestricted",
  "access.invitation.revoke.response": "unrestricted",
  "access.policy.set.response": "unrestricted",
  "access.session.evict.response": "unrestricted",
  "access.session.set_scope.response": "unrestricted",
  "ren.reverse_host.register.response": () => null,
  "ren.reverse_host.unregister.response": () => null,
  "ren.reverse_host.open": () => null,
  "ren.reverse_host.frame": () => null,
  "ren.reverse_host.close": () => null,
  "hosts.set_label.response": "unrestricted",
  "agent.timeline.prompts.response": "unrestricted",
  "path.inspect.response": (msg, ctx) => ctx.allowsRawPath(msg.payload.path) ? msg : null,
  "project.default_base_branch.set.response": (msg, ctx) =>
    ctx.allowsProjectId(msg.payload.projectId) ? msg : null,
  "access.status.get.response": "unrestricted",
  "agent.background_work.list.response": "unrestricted",
  "agent.background_work.stop.response": "unrestricted",
  "agent.background_work.update": filterByAgentId,
  "agent.config.apply.response": "unrestricted",
  "agent.create.response": "unrestricted",
  "agent.create.update": (msg, ctx) => (allowsCreationSnapshot(msg.payload, ctx) ? msg : null),
  "agent.detach.response": "unrestricted",
  "agent.fork_context.response": "unrestricted",
  "agent.metadata.update.response": "unrestricted",
  "agent.provider.switch.response": "unrestricted",
  "agent.provider_subagents.list.response": "unrestricted",
  "agent.provider_subagents.list_running.response": (msg, ctx) => ({
    ...msg,
    payload: {
      ...msg.payload,
      running: msg.payload.running.filter((entry) => ctx.allowsAgentIdSync(entry.parentAgentId)),
    },
  }),
  "agent.provider_subagents.list_batch.response": (msg, ctx) => ({
    ...msg,
    payload: {
      ...msg.payload,
      byParent: msg.payload.byParent.filter((entry) => ctx.allowsAgentIdSync(entry.parentAgentId)),
    },
  }),
  "agent.provider_subagents.timeline.get.response": "unrestricted",
  "agent.provider_subagents.update": (msg, ctx) => {
    const parentAgentId =
      msg.payload.kind === "upsert"
        ? msg.payload.subagent.parentAgentId
        : msg.payload.parentAgentId;
    return ctx.allowsAgentIdSync(parentAgentId) ? msg : null;
  },
  "agent.queue.promote.response": "unrestricted",
  "agent.queue.sync.response": "handled_elsewhere",
  "agent.queue.update": "handled_elsewhere",
  "agent.queue.withdraw.response": "unrestricted",
  "agent.rewind.response": "unrestricted",
  "agent.timeline.replacement": filterByAgentId,
  "agent.timeline.rewind": filterByAgentId,
  "agent.timeline.search.response": "unrestricted",
  "agent.timeline.set_subscription.response": "unrestricted",
  agent_archived: filterByAgentId,
  agent_deleted: filterByAgentId,
  agent_permission_request: filterByAgentId,
  agent_permission_resolved: filterByAgentId,
  agent_stream: filterByAgentId,
  agent_update: (msg, ctx) => {
    const allowed =
      msg.payload.kind === "upsert"
        ? ctx.allowsLocationSync({
            workspaceId: msg.payload.agent.workspaceId,
            cwd: msg.payload.agent.cwd,
          })
        : ctx.allowsAgentIdSync(msg.payload.agentId);
    return allowed ? msg : null;
  },
  archive_workspace_response: "unrestricted",
  "authentication.attempt.update": "unrestricted",
  "authentication.cancel.response": "unrestricted",
  "authentication.disconnect.response": "unrestricted",
  "authentication.input.response": "unrestricted",
  "authentication.list_sources.response": "unrestricted",
  "authentication.observe_attempt.response": "unrestricted",
  "authentication.revoke.response": "unrestricted",
  "authentication.sources.update": "unrestricted",
  "authentication.start.response": "unrestricted",
  branch_suggestions_response: "unrestricted",
  cancel_agent_response: "unrestricted",
  capture_terminal_response: "unrestricted",
  "checkout.commits.file_diff.response": "unrestricted",
  "checkout.commits.list.response": "unrestricted",
  checkout_status_response: "unrestricted",
  clear_agent_attention_response: "unrestricted",
  create_terminal_response: "unrestricted",
  "creation.subscribe.response": (msg, ctx) =>
    msg.payload.snapshot === null || allowsCreationSnapshot(msg.payload.snapshot, ctx)
      ? msg
      : { ...msg, payload: { ...msg.payload, snapshot: null } },
  "daemon.auth.password.set.response": "unrestricted",
  "daemon.clients.list.response": "unrestricted",
  "daemon.config.reload.response": "unrestricted",
  "daemon.get_status.response": "unrestricted",
  "diagnostics.response": "unrestricted",
  dictation_stream_ack: "unrestricted",
  dictation_stream_error: "unrestricted",
  dictation_stream_final: "unrestricted",
  dictation_stream_finish_accepted: "unrestricted",
  dictation_stream_partial: "unrestricted",
  "diff.subscribe.response": "unrestricted",
  directory_suggestions_response: "handled_elsewhere",
  fetch_agent_history_response: filterAgentList,
  fetch_agent_response: "unrestricted",
  fetch_agent_timeline_response: "unrestricted",
  fetch_agents_response: filterAgentList,
  fetch_recent_provider_sessions_response: (msg, ctx) => ({
    ...msg,
    payload: {
      ...msg.payload,
      entries: msg.payload.entries.filter((entry) => ctx.allowsRawPath(entry.cwd)),
    },
  }),
  fetch_workspace_response: "unrestricted",
  fetch_workspaces_response: (msg, ctx) => ({
    ...msg,
    payload: {
      ...msg.payload,
      entries: msg.payload.entries.filter((workspace) =>
        ctx.allowsWorkspace({
          id: workspace.id,
          projectId: workspace.projectId,
          cwd: workspace.workspaceDirectory,
        }),
      ),
      emptyProjects: msg.payload.emptyProjects.filter((project) =>
        ctx.allowsProject({ id: project.projectId, path: project.projectRootPath }),
      ),
    },
  }),
  "file.upload.response": "unrestricted",
  file_explorer_response: "unrestricted",
  get_daemon_config_response: "unrestricted",
  get_providers_snapshot_response: "unrestricted",
  "hosts.add.response": "unrestricted",
  "hosts.changed": "unrestricted",
  "hosts.link.open.response": "unrestricted",
  "hosts.list.response": "unrestricted",
  "hosts.remove.response": "unrestricted",
  "hosts.route.closed": "unrestricted",
  "hosts.route.frame": "unrestricted",
  "hosts.route.open.response": "unrestricted",
  "hosts.update.response": "unrestricted",
  "heartbeat.live.sync.response": "handled_elsewhere",
  "heartbeat.live.update": "handled_elsewhere",
  kill_terminal_response: "unrestricted",
  list_commands_response: "unrestricted",
  list_provider_models_response: "unrestricted",
  list_provider_modes_response: "unrestricted",
  list_terminals_response: (msg, ctx) => ({
    ...msg,
    payload: {
      ...msg.payload,
      terminals: msg.payload.terminals.filter((terminal) => isTerminalVisible(terminal, ctx)),
    },
  }),
  open_project_response: "unrestricted",
  "plugin.directory.install.response": "unrestricted",
  "plugin.disable.response": "unrestricted",
  "plugin.enable.response": "unrestricted",
  "plugin.list.response": "unrestricted",
  "plugin.logs.get.response": "unrestricted",
  "plugin.notification": "unrestricted",
  "plugin.reload.response": "unrestricted",
  "plugin.remove.response": "unrestricted",
  "plugin.rpc.closed": "unrestricted",
  "plugin.rpc.event": "unrestricted",
  "plugin.rpc.invoke.response": "unrestricted",
  "plugin.rpc.subscribe.response": "unrestricted",
  "plugin.set_required.response": "unrestricted",
  "plugin.source.install.response": "unrestricted",
  "plugin.source.update.apply.response": "unrestricted",
  "plugin.source.update.preview.response": "unrestricted",
  pong: "unrestricted",
  "project.add.response": "unrestricted",
  "project.create_directory.response": "unrestricted",
  "project.github.clone.response": "unrestricted",
  "project.list.response": (msg, ctx) => ({
    ...msg,
    payload: {
      ...msg.payload,
      projects: msg.payload.projects.filter((project) =>
        ctx.allowsProject({ id: project.projectId, path: project.projectRootPath }),
      ),
    },
  }),
  "project.remove.response": "unrestricted",
  "project.rename.response": "unrestricted",
  "project.update": (msg, ctx) => {
    const allowed =
      msg.payload.kind === "upsert"
        ? ctx.allowsProject({
            id: msg.payload.project.projectId,
            path: msg.payload.project.projectRootPath,
          })
        : ctx.allowsProjectId(msg.payload.projectId);
    return allowed ? msg : null;
  },
  "provider.controls.list.response": "unrestricted",
  "provider.installation.check_updates.response": "unrestricted",
  "provider.installation.inspect.response": "unrestricted",
  "provider.installation.update.cleared": "unrestricted",
  "provider.installation.update.progress": "unrestricted",
  "provider.installation.update.response": "unrestricted",
  "provider.installation.update.subscribe.response": "unrestricted",
  "provider.instance.secrets.set.response": "unrestricted",
  provider_diagnostic_response: "unrestricted",
  providers_snapshot_update: "unrestricted",
  read_project_config_response: "unrestricted",
  refresh_providers_snapshot_response: "unrestricted",
  rpc_error: "unrestricted",
  "schedule/create/response": "unrestricted",
  "schedule/delete/response": "unrestricted",
  "schedule/inspect/response": "unrestricted",
  "schedule/list/response": (msg, ctx) => ({
    ...msg,
    payload: {
      ...msg.payload,
      schedules: msg.payload.schedules.filter((schedule) =>
        ctx.allowsScheduleTargetSync(toScheduleScopeTarget(schedule.target)),
      ),
    },
  }),
  "schedule/pause/response": "unrestricted",
  "schedule/resume/response": "unrestricted",
  "schedule/run-once/response": "unrestricted",
  "schedule/update/response": "unrestricted",
  send_agent_message_response: "unrestricted",
  "session.events.set_subscription.response": "unrestricted",
  set_agent_mode_response: "unrestricted",
  set_agent_model_response: "unrestricted",
  set_agent_thinking_response: "unrestricted",
  set_daemon_config_response: "unrestricted",
  "speech.local_models.delete.response": "unrestricted",
  "speech.local_models.download.response": "unrestricted",
  "speech.local_models.list.response": "unrestricted",
  status: "unrestricted",
  subscribe_terminal_response: "unrestricted",
  "subscription.release.response": "unrestricted",
  "terminal.rename.response": "unrestricted",
  terminal_stream_exit: "handled_elsewhere",
  terminals_changed: (msg, ctx) => {
    const workspaceId = msg.payload.workspaceId;
    if (workspaceId && !ctx.allowsWorkspaceId(workspaceId)) return null;
    return {
      ...msg,
      payload: {
        ...msg.payload,
        terminals: msg.payload.terminals.filter((terminal) =>
          isTerminalVisible(terminal, ctx, workspaceId),
        ),
      },
    };
  },
  update_agent_response: "unrestricted",
  "usage.list_reports.response": "unrestricted",
  "usage.list_reports.update": "unrestricted",
  wait_for_finish_response: "unrestricted",
  "workspace.archive.inspect.response": "unrestricted",
  "workspace.archive.list.response": (msg, ctx) => ({
    ...msg,
    payload: {
      ...msg.payload,
      workspaces: msg.payload.workspaces.filter((ws) => ctx.allowsArchivedWorkspace(ws)),
    },
  }),
  "workspace.base_branch.set.response": "unrestricted",
  "workspace.create.response": "unrestricted",
  "workspace.create.update": (msg, ctx) => (allowsCreationSnapshot(msg.payload, ctx) ? msg : null),
  "workspace.github.search_repositories.response": "unrestricted",
  "workspace.metadata.update.response": "unrestricted",
  "workspace.recovery.inspect.response": "unrestricted",
  "workspace.recovery.restore.response": "unrestricted",
  "workspace.setup.run.response": "unrestricted",
  "workspace.setup.subscribe.response": "unrestricted",
  "workspace.title.set.response": "unrestricted",
  workspace_setup_progress: (msg, ctx) =>
    ctx.allowsWorkspaceId(msg.payload.workspaceId) ? msg : null,
  workspace_update: (msg, ctx) => {
    const allowed =
      msg.payload.kind === "upsert"
        ? ctx.allowsWorkspace({
            id: msg.payload.workspace.id,
            projectId: msg.payload.workspace.projectId,
            cwd: msg.payload.workspace.workspaceDirectory,
          })
        : ctx.allowsWorkspaceId(msg.payload.id);
    return allowed ? msg : null;
  },
  write_project_config_response: "unrestricted",
};

/**
 * Projects or drops an outbound message in one place before delivery using typed payload shapes.
 * `directory_suggestions_response` filters relative/absolute entries against `searchRoot` inside
 * `handleDirectorySuggestionsRequest`; sync streams project per-item in `handleSyncRequest`.
 */
export function filterOutboundScope(
  msg: SessionOutboundMessage,
  ctx: SessionScopeResolver,
): SessionOutboundMessage | null {
  if (!ctx.authorization.hasScope()) return msg;
  const handler = OUTBOUND_FILTERS[msg.type] as
    | "unrestricted"
    | "handled_elsewhere"
    | ((m: SessionOutboundMessage, c: SessionScopeResolver) => SessionOutboundMessage | null);
  return typeof handler === "string" ? msg : handler(msg, ctx);
}
