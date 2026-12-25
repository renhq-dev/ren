import type { RenAgent, RenAgentQueueItem } from "@ren/client";
import type { RegisteredAlternateAccount } from "../harnesses/accountRegistry";
import { resolveHarnessIdentity } from "../harnesses/harnessAccounts";
import { optionsAreLive, parseHarnessOptions, verifiedOptions } from "../harnesses/options";
import type { LiveSettings } from "./liveSettings";
import {
  formatHarnessLabel,
  mergeLivePermissions,
  permissionRank,
  resolveModelReasoningOption,
  resolveParentHarness,
  selectPermissionsWithin,
  strictestRank,
  type PermissionOption,
  type HarnessCatalogEntry,
  type HarnessSelection,
} from "../harnesses/models";
import { resolveProfileApplication, type Profile } from "../harnesses/profiles";

export type SendState = "idle" | "ordinary" | "switch";

export interface TransferPlan {
  target: HarnessSelection;
  issue: "model" | "noPermissions" | "permissions" | null;
  sameHarness: boolean;
  switchQueued: boolean;
  delivery: "send" | "queue";
}

type HomeThread = Pick<
  RenAgent,
  "provider" | "model" | "thinkingOptionId" | "currentModeId" | "availableModes"
>;

type LiveThread = Pick<
  RenAgent,
  "provider" | "model" | "thinkingOptionId" | "currentModeId" | "options" | "controls"
>;

export interface PickContext {
  thread: HomeThread;
  pending: LiveSettings;
  pendingHarnessSwitch: HarnessSelection | null;
  queuedSwitch: NonNullable<RenAgentQueueItem["providerSwitch"]> | null;
  sending: SendState;
  entries: readonly HarnessCatalogEntry[];
}

export type PickAction =
  | { kind: "live"; settings: LiveSettings }
  | { kind: "switch"; target: HarnessSelection }
  | { kind: "reject"; error: string };

interface PermissionSource {
  harness: string;
  permission: PermissionOption | null;
}

export function offeredPermissions(
  harnessId: string | null,
  entry: HarnessCatalogEntry | null,
  thread: (Pick<RenAgent, "provider"> & { availableModes?: RenAgent["availableModes"] }) | null,
): readonly PermissionOption[] {
  const permissions = entry?.modes ?? [];
  return thread?.provider === harnessId
    ? mergeLivePermissions(thread.availableModes ?? [], permissions)
    : permissions;
}

function isSwitchPending({ sending, queuedSwitch }: PickContext): boolean {
  return sending === "switch" || queuedSwitch !== null;
}

function findEntry(context: PickContext, harnessId: string): HarnessCatalogEntry | null {
  return context.entries.find((entry) => entry.provider === harnessId) ?? null;
}

function readPermission(
  context: PickContext,
  harnessId: string,
  permissionId: string | null | undefined,
): PermissionSource {
  const permissions = offeredPermissions(harnessId, findEntry(context, harnessId), context.thread);
  return { harness: harnessId, permission: permissions.find((m) => m.id === permissionId) ?? null };
}

function readHome(context: PickContext): PermissionSource {
  const { thread, pending } = context;
  return readPermission(context, thread.provider, pending.permissionId ?? thread.currentModeId);
}

function readLimits(context: PickContext): PermissionSource[] {
  const { pendingHarnessSwitch, queuedSwitch } = context;
  if (pendingHarnessSwitch)
    return [
      readPermission(context, pendingHarnessSwitch.provider, pendingHarnessSwitch.permissionId),
    ];
  const home = readHome(context);
  return queuedSwitch
    ? [home, readPermission(context, queuedSwitch.provider, queuedSwitch.modeId)]
    : [home];
}

function restoreHomePermission(context: PickContext): string | null {
  const { harness, permission } = readHome(context);
  if (!permission) return null;
  const limits = readLimits(context).filter(
    (limit) => limit.harness !== harness || limit.permission?.id !== permission.id,
  );
  if (limits.length === 0) return permission.id;
  const rank = permissionRank(permission);
  const limit = strictestRank(limits.map((source) => source.permission));
  if (rank === null || limit === null) return null;
  const offered = offeredPermissions(harness, findEntry(context, harness), context.thread);
  return rank <= limit || rank === strictestRank(offered) ? permission.id : null;
}

function translatePermission(context: PickContext, entry: HarnessCatalogEntry): string | null {
  const limit = strictestRank(readLimits(context).map((source) => source.permission));
  return limit === null ? null : selectPermissionsWithin(entry.modes, limit, entry.defaultModeId);
}

function carryPermission(context: PickContext, harnessId: string): string | null {
  const { thread, pendingHarnessSwitch } = context;
  if (pendingHarnessSwitch?.provider === harnessId) return pendingHarnessSwitch.permissionId;
  if (harnessId === thread.provider) return restoreHomePermission(context);
  const entry = findEntry(context, harnessId);
  return entry && translatePermission(context, entry);
}

function readLooserThan(context: PickContext, harnessId: string): { looserThan?: string } {
  const { thread, pendingHarnessSwitch } = context;
  if (pendingHarnessSwitch?.provider === harnessId) {
    return pendingHarnessSwitch.looserThan ? { looserThan: pendingHarnessSwitch.looserThan } : {};
  }
  const limits = readLimits(context);
  const limit = strictestRank(limits.map((source) => source.permission));
  const lowest = strictestRank(
    offeredPermissions(harnessId, findEntry(context, harnessId), thread),
  );
  const strictest = limits.find((source) => permissionRank(source.permission) === limit);
  if (limit === null || lowest === null || lowest <= limit || !strictest?.permission) return {};
  return {
    looserThan: `${strictest.permission.label} in ${formatHarnessLabel(strictest.harness)}`,
  };
}

function appliesLive(context: PickContext, harnessId: string): boolean {
  return (
    harnessId === context.thread.provider &&
    context.pendingHarnessSwitch?.provider !== harnessId &&
    !isSwitchPending(context)
  );
}

export function resolveModelPick(
  context: PickContext,
  pick: { harness: string; modelId: string; savedReasoningId?: string | null },
): PickAction | null {
  const { thread, pending, pendingHarnessSwitch } = context;
  const { harness: harnessId, modelId } = pick;
  const entry = findEntry(context, harnessId);
  const model = entry?.models.find((m) => m.id === modelId) ?? null;

  if (pendingHarnessSwitch?.provider === harnessId) {
    if (pendingHarnessSwitch.modelId === modelId) return null;
    return {
      kind: "switch",
      target: {
        ...pendingHarnessSwitch,
        carriesOptions: Boolean(pendingHarnessSwitch.providerOptions),
        modelId,
        thinkingOptionId: resolveModelReasoningOption(model, pendingHarnessSwitch.thinkingOptionId),
      },
    };
  }

  if (appliesLive(context, harnessId)) {
    return {
      kind: "live",
      settings: modelId === (pending.modelId ?? thread.model) ? {} : { modelId },
    };
  }

  if (!entry) return null;
  const targetParent =
    entry.parentProvider?.trim().toLowerCase() ||
    resolveParentHarness(harnessId) ||
    harnessId.trim().toLowerCase();
  const sourceEntry = findEntry(context, thread.provider);
  const sourceParent =
    sourceEntry?.parentProvider?.trim().toLowerCase() ||
    resolveParentHarness(thread.provider) ||
    thread.provider.trim().toLowerCase();
  const sameParent = targetParent === sourceParent;
  const reasoningId =
    harnessId === thread.provider
      ? (pending.reasoningId ?? thread.thinkingOptionId)
      : sameParent
        ? (pending.reasoningId ?? thread.thinkingOptionId ?? pick.savedReasoningId)
        : pick.savedReasoningId;
  return {
    kind: "switch",
    target: {
      provider: harnessId,
      modelId,
      thinkingOptionId: resolveModelReasoningOption(model, reasoningId),
      permissionId: carryPermission(context, harnessId),
      ...readLooserThan(context, harnessId),
    },
  };
}

export function resolveProfilePick(context: PickContext, profile: Profile): PickAction {
  const {
    provider: harnessId,
    modelId,
    thinkingOptionId: reasoningId,
    options,
  } = resolveProfileApplication(profile, context.entries);

  if (appliesLive(context, harnessId)) {
    if (profile.modeId && !readPermission(context, harnessId, profile.modeId).permission) {
      return {
        kind: "reject",
        error: `${formatHarnessLabel(harnessId)} no longer offers the permissions saved in ${profile.name}. Edit the profile to choose others.`,
      };
    }
    const settings: LiveSettings = {
      ...(modelId ? { modelId } : {}),
      ...(profile.modeId ? { permissionId: profile.modeId } : {}),
      ...(reasoningId !== null ? { reasoningId } : {}),
      ...(options ? { options } : {}),
    };
    return {
      kind: "live",
      settings,
    };
  }

  return {
    kind: "switch",
    target: {
      provider: harnessId,
      modelId,
      thinkingOptionId: reasoningId,
      permissionId: profile.modeId ?? carryPermission(context, harnessId),
      providerOptions: options,
      ...readLooserThan(context, harnessId),
    },
  };
}

export function describeLooserPermissions(target: HarnessSelection | null): string | null {
  if (!target?.looserThan) return null;
  return `${formatHarnessLabel(target.provider)} has nothing as strict as ${target.looserThan}`;
}

export function planHarnessSwitch(input: {
  pendingHarnessSwitch: HarnessSelection;
  entry: HarnessCatalogEntry | null;
  permissions: readonly PermissionOption[];
  currentHarness: string;
  running: boolean;
  switchQueued: boolean;
}): TransferPlan {
  const { pendingHarnessSwitch, entry, permissions: offered, switchQueued } = input;
  const model = entry?.models.find((m) => m.id === pendingHarnessSwitch.modelId) ?? null;
  const permissionId = offered.find((m) => m.id === pendingHarnessSwitch.permissionId)?.id ?? null;
  const sameHarness = pendingHarnessSwitch.provider === input.currentHarness;
  return {
    target: {
      ...pendingHarnessSwitch,
      thinkingOptionId: resolveModelReasoningOption(model, pendingHarnessSwitch.thinkingOptionId),
      permissionId,
    },
    issue: !model
      ? "model"
      : offered.length === 0
        ? "noPermissions"
        : permissionId === null
          ? "permissions"
          : null,
    sameHarness,
    switchQueued,
    delivery: input.running || sameHarness || switchQueued ? "queue" : "send",
  };
}

export function describePlanProblem(plan: TransferPlan): string | null {
  const harness = formatHarnessLabel(plan.target.provider);
  if (plan.issue === "model") {
    return `${harness} is currently unavailable. Choose another harness.`;
  }
  if (plan.issue === "noPermissions") {
    return `${harness} doesn't list its permissions, so this thread can't switch to it.`;
  }
  return plan.issue === "permissions" ? `Choose permissions for ${harness} before sending.` : null;
}

export function buildSwitchPayload(target: HarnessSelection) {
  const options = verifiedOptions(target);
  return {
    provider: target.provider,
    model: target.modelId,
    modeId: target.permissionId,
    thinkingOptionId: target.thinkingOptionId,
    ...(options ? { providerOptions: options } : {}),
  };
}

export function isTransferSettled(input: {
  pendingHarnessSwitch: HarnessSelection;
  plan: TransferPlan;
  thread: LiveThread;
  sending: SendState;
}): boolean {
  const { pendingHarnessSwitch, plan, thread, sending } = input;
  return (
    sending !== "switch" &&
    !plan.switchQueued &&
    plan.target.permissionId !== null &&
    pendingHarnessSwitch.permissionId === thread.currentModeId &&
    pendingHarnessSwitch.provider === thread.provider &&
    (pendingHarnessSwitch.modelId ?? thread.model) === thread.model &&
    (pendingHarnessSwitch.thinkingOptionId ?? thread.thinkingOptionId) ===
      thread.thinkingOptionId &&
    optionsAreLive(
      thread.options,
      pendingHarnessSwitch.providerOptions,
      parseHarnessOptions(thread.controls),
    )
  );
}

export function describeSendButton(state: {
  draft: boolean;
  running: boolean;
  plan: TransferPlan | null;
  blocked?: string | null;
}): { label: string; title?: string } {
  const { draft, running, plan } = state;
  if (draft && state.blocked) return { label: state.blocked, title: state.blocked };
  if (!plan) {
    if (draft) return { label: "Start thread" };
    return { label: running ? "Send now" : "Send message" };
  }
  const harness = formatHarnessLabel(plan.target.provider);
  if (plan.issue === "permissions") {
    const label = `Choose permissions for ${harness} before sending`;
    return { label, title: label };
  }
  if (plan.issue === "noPermissions") {
    const label = `${harness} doesn't list its permissions`;
    return { label, title: label };
  }
  if (plan.delivery === "send") {
    const label = `Switch to ${harness} and send`;
    return { label, title: label };
  }
  if (!running && !plan.switchQueued) {
    const label = "Apply updated settings and send";
    return { label, title: label };
  }
  const label = `Queue switch to ${harness}`;
  return { label, title: `${label} for after ${running ? "current turn" : "queued messages"}` };
}

export interface TransferBarView {
  tone: "accent" | "warn";
  label: string;
  executing: boolean;
  choose: boolean;
}

export function formatTransferTarget(
  harnessId: string,
  currentHarnessId: string,
  accounts?: readonly RegisteredAlternateAccount[],
  catalog?: readonly HarnessCatalogEntry[],
): string {
  const target = resolveHarnessIdentity(harnessId, catalog, accounts);
  const current = resolveHarnessIdentity(currentHarnessId, catalog, accounts);
  const sameParent = target.parentId === current.parentId;
  return target.accountTag && (sameParent || target.isAlternate)
    ? `${target.baseLabel} (${target.accountTag})`
    : target.baseLabel;
}

export function describeTransferBar(input: {
  plan: TransferPlan;
  target: string;
  executing: boolean;
  running: boolean;
}): TransferBarView {
  const { plan, target, executing, running } = input;
  const view = (tone: TransferBarView["tone"], label: string, choose = false): TransferBarView => ({
    tone,
    label,
    executing,
    choose,
  });
  if (executing) {
    return view(
      "accent",
      plan.sameHarness ? "Applying updated settings…" : `Switching to ${target}…`,
    );
  }
  if (plan.issue === "permissions") return view("warn", `${target} needs permissions`, true);
  if (plan.issue === "model") return view("warn", `${target} is unavailable`);
  if (plan.issue === "noPermissions") return view("warn", `${target} has no permissions`);
  const queued = running || plan.switchQueued;
  if (plan.sameHarness) {
    return view(
      "accent",
      queued ? "Queued settings update" : "Applying updated settings on next message",
    );
  }
  return view(
    "accent",
    queued || plan.delivery === "queue"
      ? `Queued switch to ${target}`
      : `Switching to ${target} on next message`,
  );
}
