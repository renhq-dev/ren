import { existsSync } from "node:fs";
import type {
  AgentClient,
  AgentPromptInput,
  AgentProvider,
  AgentSession,
  AgentSessionConfig,
  ProviderSwitchContextSummary,
} from "../../agent/agent-sdk-types.js";
import type { ProjectedTimelineRow } from "../../agent/timeline-projection.js";
import { prependHandoffAttachment } from "../../agent/provider-switch/handoff-context.js";
import { withTimeout } from "../../../utils/promise-timeout.js";
import {
  materializeHandoffBundle,
  scopeTimelineRowsForCutoff,
  type HandoffBundleRef,
  type HandoffSurface,
} from "./bundle-files.js";
import {
  curateHandoffSource,
  headTailTruncateText,
  sliceSafeHead,
  VERBATIM_HANDOFF_TOKEN_THRESHOLD,
  wrapHandoffContext,
  type TimelineRevision,
} from "./curate-source.js";
import {
  isSlashCommandPrompt,
  quoteSlashCommands,
  type TextAgentAttachment,
} from "./escape-inline.js";
import { renderUniformHandoff } from "./render-uniform.js";
import {
  captureWorkspaceGrounding,
  computeWorkspaceFingerprint,
  isWorkspaceGrounded,
  renderWorkspaceGroundingSection,
  type WorkspaceGrounding,
} from "./workspace-grounding.js";

export const DEFAULT_HANDOFF_BUDGET_CHARS = 100_000;
export const DEFAULT_SWITCH_HANDOFF_BUDGET_CHARS = DEFAULT_HANDOFF_BUDGET_CHARS;
export const MIN_SWITCH_HANDOFF_BUDGET_CHARS = 12_000;
export const MAX_SWITCH_HANDOFF_BUDGET_CHARS = DEFAULT_HANDOFF_BUDGET_CHARS;
export const COMMAND_DISCOVERY_TIMEOUT_MS = 1_200;

export type HandoffDeliveryMode = "inline" | "deferred" | "none";

interface PreparedHandoffBase {
  readonly summary: ProviderSwitchContextSummary;
  readonly workspaceGrounded: boolean;
  readonly cacheHit?: boolean;
}

export type PreparedProviderSwitchHandoff =
  | (PreparedHandoffBase & {
      readonly delivery: "inline";
      readonly text: string;
      readonly attachment: TextAgentAttachment;
      readonly bundle?: HandoffBundleRef;
    })
  | (PreparedHandoffBase & {
      readonly delivery: "deferred";
      readonly text: null;
      readonly attachment: null;
      readonly bundle?: undefined;
    })
  | (PreparedHandoffBase & {
      readonly delivery: "none";
      readonly text: null;
      readonly attachment: null;
      readonly bundle?: undefined;
    });

export interface PrepareProviderSwitchHandoffInput {
  readonly agentId: string;
  readonly rows: readonly ProjectedTimelineRow[];
  readonly hasOlder: boolean;
  readonly fromProvider: AgentProvider;
  readonly toProvider: AgentProvider;
  readonly surface?: HandoffSurface;
  readonly epoch?: TimelineRevision | string | null;
  readonly agentTitle?: string | null;
  readonly cwd?: string | null;
  readonly nextPrompt: AgentPromptInput;
  readonly knownCommands?: ReadonlySet<string>;
  readonly deferOnSlashCommand?: boolean;
  readonly receiverHasRetrievalTools?: boolean;
  readonly workspace?: WorkspaceGrounding | null;
  readonly captureWorkspace?: boolean;
  readonly handoffsDir?: string;
  readonly maxSeq?: number;
  readonly budgetChars?: number;
  readonly contextWindowMaxTokens?: number;
  readonly verbatimTokenThreshold?: number;
  readonly onWarn?: (obj: Record<string, unknown>, message: string) => void;
}

export interface HandoffCacheKeyInput {
  readonly agentId: string;
  readonly revision: TimelineRevision | null;
  readonly boundarySeq: number;
  readonly toProvider: AgentProvider;
  readonly toModel: string | null;
  readonly workspaceFingerprint?: string;
  readonly receiverHasRetrievalTools?: boolean;
}

interface CacheEntry {
  readonly value: PreparedProviderSwitchHandoff;
  readonly createdAtMs: number;
}

const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const DEFAULT_CACHE_MAX_ENTRIES = 64;

export class HandoffDeliveryCache {
  private readonly entries = new Map<string, CacheEntry>();

  constructor(
    private readonly maxEntries = DEFAULT_CACHE_MAX_ENTRIES,
    private readonly ttlMs = DEFAULT_CACHE_TTL_MS,
  ) {}

  private serializeKey(input: HandoffCacheKeyInput): string {
    return JSON.stringify([
      input.agentId,
      input.revision ?? "",
      input.boundarySeq,
      input.toProvider,
      input.toModel ?? "",
      input.workspaceFingerprint ?? "",
      input.receiverHasRetrievalTools !== false,
    ]);
  }

  get(input: HandoffCacheKeyInput): PreparedProviderSwitchHandoff | null {
    const key = this.serializeKey(input);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (Date.now() - entry.createdAtMs > this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(input: HandoffCacheKeyInput, value: PreparedProviderSwitchHandoff): void {
    const key = this.serializeKey(input);
    this.entries.delete(key);
    this.entries.set(key, { value, createdAtMs: Date.now() });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  invalidateAgent(agentId: string): void {
    const prefix = `[${JSON.stringify(agentId)},`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  invalidateStaleRevisions(agentId: string, currentRevision: TimelineRevision | null): void {
    const agentPrefix = `[${JSON.stringify(agentId)},`;
    const currentPrefix = `[${JSON.stringify(agentId)},${JSON.stringify(currentRevision ?? "")},`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(agentPrefix) && !key.startsWith(currentPrefix)) {
        this.entries.delete(key);
      }
    }
  }
}

export async function resolveKnownCommands(input: {
  readonly targetClient?: AgentClient;
  readonly targetSession?: AgentSession;
  readonly targetConfig: AgentSessionConfig;
  readonly timeoutMs?: number;
}): Promise<ReadonlySet<string> | undefined> {
  const timeoutMs = input.timeoutMs ?? COMMAND_DISCOVERY_TIMEOUT_MS;
  const collected = new Set<string>();
  const addCommands = (list: ReadonlyArray<{ readonly name: string }> | null | undefined) => {
    if (!list) return;
    for (const entry of list) {
      const trimmed = entry.name.trim();
      if (!trimmed) continue;
      const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
      collected.add(withSlash);
      collected.add(withSlash.toLowerCase());
    }
  };

  let attempted = false;
  if (input.targetClient?.listCommands) {
    attempted = true;
    try {
      const list = await withTimeout(
        input.targetClient.listCommands(input.targetConfig),
        timeoutMs,
        "Client command discovery timed out",
      );
      addCommands(list);
    } catch {
      void 0;
    }
  }
  if (input.targetSession?.listCommands) {
    attempted = true;
    try {
      const list = await withTimeout(
        input.targetSession.listCommands(),
        timeoutMs,
        "Session command discovery timed out",
      );
      addCommands(list);
    } catch {
      void 0;
    }
  }
  return attempted && collected.size > 0 ? collected : undefined;
}

function resolveSwitchBudgetChars(input: {
  readonly explicitBudgetChars?: number;
  readonly contextWindowMaxTokens?: number;
}): number {
  if (
    typeof input.explicitBudgetChars === "number" &&
    Number.isFinite(input.explicitBudgetChars) &&
    input.explicitBudgetChars > 0
  ) {
    return Math.floor(input.explicitBudgetChars);
  }
  if (
    typeof input.contextWindowMaxTokens === "number" &&
    Number.isFinite(input.contextWindowMaxTokens) &&
    input.contextWindowMaxTokens > 0
  ) {
    const scaled = Math.floor(input.contextWindowMaxTokens * 0.6);
    return Math.max(
      MIN_SWITCH_HANDOFF_BUDGET_CHARS,
      Math.min(MAX_SWITCH_HANDOFF_BUDGET_CHARS, scaled),
    );
  }
  return DEFAULT_SWITCH_HANDOFF_BUDGET_CHARS;
}

function clampVerbatimEnvelope(input: {
  readonly body: string;
  readonly budgetChars: number;
  readonly agentId: string;
  readonly fromProvider: AgentProvider;
  readonly toProvider: AgentProvider;
  readonly agentTitle?: string | null;
  readonly cwd?: string | null;
  readonly epoch?: string | null;
  readonly maxSeq?: number | null;
  readonly firstSeq?: number | null;
  readonly lastSeq?: number | null;
  readonly includeRetrievalHint: boolean;
  readonly bundle: HandoffBundleRef | null;
}): { readonly text: string; readonly attachmentText: string; readonly budgetTruncated: boolean } {
  const wrap = (body: string) =>
    wrapHandoffContext({
      body,
      agentId: input.agentId,
      fromProvider: input.fromProvider,
      toProvider: input.toProvider,
      mode: "verbatim",
      ...(input.agentTitle !== undefined ? { agentTitle: input.agentTitle } : {}),
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      ...(input.epoch !== undefined ? { epoch: input.epoch } : {}),
      ...(input.maxSeq !== undefined ? { maxSeq: input.maxSeq } : {}),
      ...(input.firstSeq !== undefined ? { firstSeq: input.firstSeq } : {}),
      ...(input.lastSeq !== undefined ? { lastSeq: input.lastSeq } : {}),
      includeRetrievalHint: input.includeRetrievalHint,
      bundle: input.bundle,
    });

  const initial = wrap(input.body);
  const initialEscaped = quoteSlashCommands(initial);
  if (initialEscaped.length <= input.budgetChars) {
    return { text: initial, attachmentText: initialEscaped, budgetTruncated: false };
  }

  const overhead = quoteSlashCommands(wrap("")).length;
  let trimmedBody = headTailTruncateText(
    input.body,
    Math.max(0, input.budgetChars - overhead),
  ).text;
  let wrapped = wrap(trimmedBody);
  let escaped = quoteSlashCommands(wrapped);
  while (escaped.length > input.budgetChars && trimmedBody.length > 0) {
    const excess = escaped.length - input.budgetChars;
    const nextLimit = Math.max(0, trimmedBody.length - excess);
    trimmedBody = headTailTruncateText(trimmedBody, nextLimit).text;
    wrapped = wrap(trimmedBody);
    escaped = quoteSlashCommands(wrapped);
    if (nextLimit === 0) break;
  }
  if (escaped.length > input.budgetChars) {
    escaped = sliceSafeHead(escaped, input.budgetChars);
  }
  return { text: wrapped, attachmentText: escaped, budgetTruncated: true };
}

export async function prepareProviderSwitchHandoff(
  input: PrepareProviderSwitchHandoffInput,
): Promise<PreparedProviderSwitchHandoff> {
  const surface = input.surface ?? "provider_switch";
  const budgetChars = resolveSwitchBudgetChars({
    ...(input.budgetChars !== undefined ? { explicitBudgetChars: input.budgetChars } : {}),
    ...(input.contextWindowMaxTokens !== undefined
      ? { contextWindowMaxTokens: input.contextWindowMaxTokens }
      : {}),
  });
  const threshold = input.verbatimTokenThreshold ?? VERBATIM_HANDOFF_TOKEN_THRESHOLD;
  const includeRetrievalHint = input.receiverHasRetrievalTools !== false;

  if (
    input.deferOnSlashCommand !== false &&
    isSlashCommandPrompt(input.nextPrompt, input.knownCommands)
  ) {
    return {
      text: null,
      attachment: null,
      delivery: "deferred",
      workspaceGrounded: false,
      summary: {
        includedItems: 0,
        truncated: false,
        charCount: 0,
        budgetChars,
        mode: "verbatim",
      },
    };
  }

  const maxSeq = input.maxSeq ?? null;
  const scopedRows = scopeTimelineRowsForCutoff(input.rows, { maxSeq });

  let workspace: WorkspaceGrounding | null = null;
  if (input.workspace !== undefined) {
    workspace = input.workspace;
  } else if (input.captureWorkspace === true && input.cwd) {
    workspace = await captureWorkspaceGrounding({ cwd: input.cwd });
  }
  const workspaceGrounded = isWorkspaceGrounded(workspace);

  const curated = curateHandoffSource({ rows: scopedRows });
  if (curated.itemCount === 0 && !input.hasOlder) {
    return {
      text: null,
      attachment: null,
      delivery: "none",
      workspaceGrounded,
      summary: {
        includedItems: 0,
        truncated: false,
        charCount: 0,
        budgetChars,
        mode: "verbatim",
      },
    };
  }

  const materializeBundle = (): HandoffBundleRef | null => {
    if (!input.handoffsDir || scopedRows.length === 0) return null;
    return materializeHandoffBundle({
      handoffsDir: input.handoffsDir,
      agentId: input.agentId,
      surface,
      rows: scopedRows,
      epoch: input.epoch ?? null,
      maxSeq,
      agentTitle: input.agentTitle ?? null,
      cwd: input.cwd ?? null,
      ...(input.onWarn !== undefined ? { onWarn: input.onWarn } : {}),
    });
  };

  if (
    curated.itemCount > 0 &&
    !input.hasOlder &&
    !curated.truncatedForInput &&
    !curated.sourceTruncated &&
    curated.estimatedTokens <= threshold
  ) {
    const wsBlock = workspace ? renderWorkspaceGroundingSection(workspace) : null;
    const verbatimBody = wsBlock ? `${wsBlock}\n\n${curated.text}` : curated.text;
    const probe = clampVerbatimEnvelope({
      body: verbatimBody,
      budgetChars,
      agentId: input.agentId,
      fromProvider: input.fromProvider,
      toProvider: input.toProvider,
      ...(input.agentTitle !== undefined ? { agentTitle: input.agentTitle } : {}),
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      ...(input.epoch !== undefined ? { epoch: input.epoch } : {}),
      maxSeq,
      firstSeq: curated.firstSeq,
      lastSeq: curated.lastSeq,
      includeRetrievalHint: false,
      bundle: null,
    });
    if (!probe.budgetTruncated) {
      const attachment: TextAgentAttachment = {
        type: "text",
        mimeType: "text/plain",
        contextKind: "chat_history",
        title: "Chat history",
        text: probe.attachmentText,
      };
      return {
        text: probe.text,
        attachment,
        delivery: "inline",
        workspaceGrounded,
        summary: {
          includedItems: curated.itemCount,
          truncated: false,
          charCount: attachment.text.length,
          budgetChars,
          mode: "verbatim",
        },
      };
    }
  }

  const bundle = materializeBundle();
  const rendered = renderUniformHandoff({
    agentId: input.agentId,
    surface,
    rows: scopedRows,
    fromProvider: input.fromProvider,
    toProvider: input.toProvider,
    agentTitle: input.agentTitle ?? null,
    cwd: input.cwd ?? null,
    epoch: input.epoch ?? null,
    maxSeq,
    workspace,
    bundle,
    budgetChars,
    includeRetrievalHint,
  });

  const omittedReasons = new Set<string>(rendered.omittedReasons);
  if (input.hasOlder) omittedReasons.add("tail_window_limit");
  const attachment: TextAgentAttachment = {
    type: "text",
    mimeType: "text/plain",
    contextKind: "chat_history",
    title: "Chat history",
    text: rendered.attachmentText,
  };
  return {
    text: rendered.text,
    attachment,
    delivery: "inline",
    workspaceGrounded,
    summary: {
      includedItems: rendered.itemCount,
      truncated: rendered.truncated || input.hasOlder,
      charCount: attachment.text.length,
      budgetChars,
      mode: "masked",
      ...(omittedReasons.size > 0 ? { omittedReasons: [...omittedReasons] } : {}),
    },
    ...(bundle ? { bundle } : {}),
  };
}

export async function prepareCachedProviderSwitchHandoff(
  cache: HandoffDeliveryCache,
  cacheKey: HandoffCacheKeyInput,
  input: PrepareProviderSwitchHandoffInput,
): Promise<PreparedProviderSwitchHandoff> {
  if (
    input.deferOnSlashCommand !== false &&
    isSlashCommandPrompt(input.nextPrompt, input.knownCommands)
  ) {
    return prepareProviderSwitchHandoff(input);
  }
  let resolvedWorkspace = input.workspace;
  if (resolvedWorkspace === undefined && input.captureWorkspace === true && input.cwd) {
    resolvedWorkspace = await captureWorkspaceGrounding({ cwd: input.cwd });
  }
  const workspaceFingerprint =
    cacheKey.workspaceFingerprint ??
    (resolvedWorkspace !== undefined ? computeWorkspaceFingerprint(resolvedWorkspace) : undefined);
  const effectiveKey: HandoffCacheKeyInput = {
    ...cacheKey,
    ...(workspaceFingerprint !== undefined ? { workspaceFingerprint } : {}),
    receiverHasRetrievalTools:
      cacheKey.receiverHasRetrievalTools ?? input.receiverHasRetrievalTools !== false,
  };
  cache.invalidateStaleRevisions(effectiveKey.agentId, effectiveKey.revision);
  const cached = cache.get(effectiveKey);
  const cachedBundleValid =
    !cached ||
    (cached.delivery === "inline" && cached.bundle
      ? existsSync(cached.bundle.dir)
      : !(input.handoffsDir && cached.summary.mode === "masked"));
  if (cached && cachedBundleValid) {
    return { ...cached, cacheHit: true };
  }
  const prepared = await prepareProviderSwitchHandoff(
    resolvedWorkspace !== undefined ? { ...input, workspace: resolvedWorkspace } : input,
  );
  if (prepared.delivery === "inline") {
    cache.set(effectiveKey, prepared);
  }
  return prepared;
}

export function applyInlineHandoffToPrompt(input: {
  readonly handoff: PreparedProviderSwitchHandoff;
  readonly prompt: AgentPromptInput;
  readonly knownCommands?: ReadonlySet<string>;
}): {
  readonly handoffPrompt: AgentPromptInput;
  readonly delivery: HandoffDeliveryMode;
  readonly summary: ProviderSwitchContextSummary;
} {
  const { handoff, prompt, knownCommands } = input;
  if (isSlashCommandPrompt(prompt, knownCommands)) {
    return {
      handoffPrompt: prompt,
      delivery: "deferred",
      summary: handoff.summary,
    };
  }
  if (handoff.delivery !== "inline") {
    return {
      handoffPrompt: prompt,
      delivery: handoff.delivery,
      summary: handoff.summary,
    };
  }
  return {
    handoffPrompt: prependHandoffAttachment(prompt, handoff.attachment),
    delivery: "inline",
    summary: handoff.summary,
  };
}
