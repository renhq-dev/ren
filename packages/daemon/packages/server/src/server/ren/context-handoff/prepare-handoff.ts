import { existsSync } from "node:fs";
import type {
  AgentClient,
  AgentPromptInput,
  AgentProvider,
  AgentSession,
  AgentSessionConfig,
  ProviderSwitchContextSummary,
} from "../../agent/agent-sdk-types.js";
import { prependHandoffAttachment } from "../../agent/provider-switch/handoff-context.js";
import { withTimeout } from "../../../utils/promise-timeout.js";
import { materializeHandoffBundle, type HandoffBundleRef } from "./bundle-files.js";
import {
  curateHandoffSource,
  scopedHandoffRows,
  type HandoffRows,
  VERBATIM_HANDOFF_TOKEN_THRESHOLD,
  wrapHandoffContext,
  type HandoffHeaderInput,
  type TimelineRevision,
} from "./curate-source.js";
import {
  chatHistoryAttachment,
  classifySlashPrompt,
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

const DEFAULT_HANDOFF_BUDGET_CHARS = 100_000;
const COMMAND_DISCOVERY_TIMEOUT_MS = 1_200;

interface PreparedHandoffBase {
  readonly summary: ProviderSwitchContextSummary;
  readonly workspaceGrounded: boolean;
  readonly cacheHit?: boolean;
}

interface InlineHandoff extends PreparedHandoffBase {
  readonly delivery: "inline";
  readonly text: string;
  readonly attachment: TextAgentAttachment;
  readonly bundle?: HandoffBundleRef;
}

type PreparedProviderSwitchHandoff =
  | InlineHandoff
  | (PreparedHandoffBase & {
      readonly delivery: "deferred" | "none";
      readonly text: null;
      readonly attachment: null;
      readonly bundle?: undefined;
    });

export interface HandoffOptions {
  readonly agentId: string;
  readonly agentTitle?: string | null;
  readonly cwd?: string | null;
  readonly captureWorkspace?: boolean;
  readonly handoffsDir?: string;
  readonly budgetChars?: number;
  readonly verbatimTokenThreshold?: number;
  readonly onWarn?: (obj: Record<string, unknown>, message: string) => void;
}

interface PrepareProviderSwitchHandoffInput extends HandoffOptions {
  readonly rows: HandoffRows;
  readonly hasOlder: boolean;
  readonly fromProvider: AgentProvider;
  readonly toProvider: AgentProvider;
  readonly epoch?: string | null;
  readonly nextPrompt?: AgentPromptInput;
  readonly knownCommands?: ReadonlySet<string>;
  readonly receiverHasRetrievalTools?: boolean;
  readonly maxSeq?: number;
  readonly contextWindowMaxTokens?: number;
}

interface HandoffCacheKeyInput {
  readonly agentId: string;
  readonly revision: TimelineRevision | null;
  readonly boundarySeq: number;
  readonly toProvider: AgentProvider;
  readonly toModel: string | null;
  readonly workspaceFingerprint?: string;
  readonly receiverHasRetrievalTools?: boolean;
}

interface CacheEntry {
  readonly value: InlineHandoff;
  readonly createdAtMs: number;
}

const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const DEFAULT_CACHE_MAX_ENTRIES = 64;

export class HandoffDeliveryCache {
  private readonly entries = new Map<string, CacheEntry>();

  private readonly maxEntries: number;
  private readonly ttlMs: number;

  constructor(maxEntries = DEFAULT_CACHE_MAX_ENTRIES, ttlMs = DEFAULT_CACHE_TTL_MS) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
  }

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

  get(input: HandoffCacheKeyInput): InlineHandoff | null {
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

  set(input: HandoffCacheKeyInput, value: InlineHandoff): void {
    const key = this.serializeKey(input);
    this.entries.delete(key);
    this.entries.set(key, { value, createdAtMs: Date.now() });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  invalidateAgent(agentId: string, keepRevision?: TimelineRevision | null): void {
    const prefix = `[${JSON.stringify(agentId)},`;
    const keep =
      keepRevision === undefined ? null : prefix + JSON.stringify(keepRevision ?? "") + ",";
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix) && !(keep && key.startsWith(keep))) this.entries.delete(key);
    }
  }
}

export async function pendingSegmentCommands(rows: HandoffRows, segmentStart: number) {
  const ambiguous = new Set<string>();
  for await (const row of rows) {
    if (row.seqStart <= segmentStart) break;
    if (row.item.type !== "user_message" || (row.rejected && row.providerMessageId === undefined))
      continue;
    const prompt = classifySlashPrompt(row.item.text);
    if (prompt.kind === "ordinary") return null;
    if (prompt.kind === "ambiguous") ambiguous.add(prompt.token);
  }
  return ambiguous;
}

export async function resolveKnownCommands(input: {
  readonly targetClient?: AgentClient;
  readonly targetSession?: AgentSession;
  readonly targetConfig: AgentSessionConfig;
}): Promise<ReadonlySet<string> | undefined> {
  const collected = new Set<string>();
  const discover = async (load: () => Promise<readonly { name: string }[]> | undefined) => {
    try {
      const pending = load();
      if (!pending) return;
      for (const entry of await withTimeout(
        pending,
        COMMAND_DISCOVERY_TIMEOUT_MS,
        "Command discovery timed out",
      )) {
        const name = entry.name.trim();
        if (!name) continue;
        const command = name.startsWith("/") ? name : `/${name}`;
        collected.add(command);
        collected.add(command.toLowerCase());
      }
    } catch {
      void 0;
    }
  };
  await discover(() => input.targetClient?.listCommands?.(input.targetConfig));
  await discover(() => input.targetSession?.listCommands?.());
  return collected.size ? collected : undefined;
}

function switchBudget({ budgetChars, contextWindowMaxTokens }: PrepareProviderSwitchHandoffInput) {
  if (budgetChars && budgetChars > 0 && Number.isFinite(budgetChars))
    return Math.floor(budgetChars);
  if (
    contextWindowMaxTokens &&
    contextWindowMaxTokens > 0 &&
    Number.isFinite(contextWindowMaxTokens)
  ) {
    return Math.max(
      12_000,
      Math.min(DEFAULT_HANDOFF_BUDGET_CHARS, Math.floor(contextWindowMaxTokens * 0.6)),
    );
  }
  return DEFAULT_HANDOFF_BUDGET_CHARS;
}

export async function prepareHistory(
  input: HandoffOptions &
    HandoffHeaderInput & {
      readonly rows: HandoffRows;
      readonly workspace: WorkspaceGrounding | null;
    },
) {
  const budgetChars = input.budgetChars ?? DEFAULT_HANDOFF_BUDGET_CHARS;
  const source = { ...input, budgetChars, prescoped: true };
  const curated = await curateHandoffSource(source);
  const verbatim =
    !curated.sourceTruncated &&
    curated.estimatedTokens <= (input.verbatimTokenThreshold ?? VERBATIM_HANDOFF_TOKEN_THRESHOLD);
  const materialize = async () =>
    input.handoffsDir
      ? materializeHandoffBundle({ ...source, handoffsDir: input.handoffsDir })
      : null;
  const masked = async () => {
    const bundle = await materialize();
    const rendered = await renderUniformHandoff({ ...source, bundle });
    return { ...rendered, ...(bundle ? { bundle } : {}) };
  };
  return { curated, verbatim, materialize, masked, budgetChars };
}

export async function prepareProviderSwitchHandoff(
  input: PrepareProviderSwitchHandoffInput,
  lookup?: { cache: HandoffDeliveryCache; key: HandoffCacheKeyInput },
): Promise<PreparedProviderSwitchHandoff> {
  const budgetChars = switchBudget(input);
  const empty = (
    delivery: "deferred" | "none",
    workspaceGrounded: boolean,
  ): PreparedProviderSwitchHandoff => ({
    delivery,
    workspaceGrounded,
    text: null,
    attachment: null,
    summary: { includedItems: 0, truncated: false, charCount: 0, budgetChars, mode: "verbatim" },
  });
  if (
    input.nextPrompt !== undefined &&
    isSlashCommandPrompt(input.nextPrompt, input.knownCommands)
  ) {
    return empty("deferred", false);
  }

  const workspace =
    input.captureWorkspace && input.cwd
      ? await captureWorkspaceGrounding({ cwd: input.cwd })
      : undefined;
  const includeRetrievalHint = input.receiverHasRetrievalTools !== false;
  const cachedDelivery = lookup && {
    cache: lookup.cache,
    key: {
      ...lookup.key,
      workspaceFingerprint:
        lookup.key.workspaceFingerprint ??
        (workspace === undefined ? "" : computeWorkspaceFingerprint(workspace)),
      receiverHasRetrievalTools: lookup.key.receiverHasRetrievalTools ?? includeRetrievalHint,
    },
  };
  if (cachedDelivery) {
    const { cache, key } = cachedDelivery;
    cache.invalidateAgent(key.agentId, key.revision);
    const cached = cache.get(key);
    if (
      cached &&
      (cached.bundle
        ? existsSync(cached.bundle.dir)
        : !(input.handoffsDir && cached.summary.mode === "masked"))
    ) {
      return { ...cached, cacheHit: true };
    }
  }

  const workspaceGrounded = isWorkspaceGrounded(workspace);
  const history = await prepareHistory({
    ...input,
    surface: "provider_switch",
    rows: scopedHandoffRows(input.rows, input.maxSeq),
    workspace: workspace ?? null,
    includeRetrievalHint,
    budgetChars,
  });
  const { curated } = history;
  if (!input.hasOlder && !curated.hasContent) return empty("none", workspaceGrounded);

  const inline = (
    text: string,
    attachmentText: string,
    summary: Omit<ProviderSwitchContextSummary, "budgetChars" | "charCount">,
    bundle?: HandoffBundleRef,
  ): InlineHandoff => {
    const prepared: InlineHandoff = {
      delivery: "inline",
      text,
      attachment: chatHistoryAttachment(attachmentText),
      workspaceGrounded,
      summary: { ...summary, charCount: attachmentText.length, budgetChars },
      ...(bundle ? { bundle } : {}),
    };
    cachedDelivery?.cache.set(cachedDelivery.key, prepared);
    return prepared;
  };
  if (!input.hasOlder && history.verbatim) {
    const section = workspace && renderWorkspaceGroundingSection(workspace);
    const text = wrapHandoffContext({
      ...input,
      body: section ? `${section}\n\n${curated.text}` : curated.text,
    });
    const attachmentText = quoteSlashCommands(text);
    if (attachmentText.length <= budgetChars)
      return inline(text, attachmentText, {
        mode: "verbatim",
        includedItems: curated.itemCount,
        truncated: false,
      });
  }
  const rendered = await history.masked();
  const omittedReasons = [...rendered.omittedReasons];
  if (input.hasOlder) omittedReasons.push("tail_window_limit");
  return inline(
    rendered.text,
    rendered.attachmentText,
    {
      mode: "masked",
      includedItems: rendered.itemCount,
      truncated: rendered.truncated || input.hasOlder,
      ...(omittedReasons.length ? { omittedReasons } : {}),
    },
    rendered.bundle,
  );
}

export function prepareCachedProviderSwitchHandoff(
  cache: HandoffDeliveryCache,
  key: HandoffCacheKeyInput,
  input: PrepareProviderSwitchHandoffInput,
) {
  return prepareProviderSwitchHandoff(input, { cache, key });
}

export function applyInlineHandoffToPrompt(input: {
  readonly handoff: PreparedProviderSwitchHandoff;
  readonly prompt: AgentPromptInput;
  readonly knownCommands?: ReadonlySet<string>;
}): {
  readonly handoffPrompt: AgentPromptInput;
  readonly delivery: PreparedProviderSwitchHandoff["delivery"];
  readonly summary: ProviderSwitchContextSummary;
} {
  const { handoff, prompt, knownCommands } = input;
  const delivery = isSlashCommandPrompt(prompt, knownCommands) ? "deferred" : handoff.delivery;
  return {
    handoffPrompt:
      delivery === "inline" && handoff.attachment
        ? prependHandoffAttachment(prompt, handoff.attachment)
        : prompt,
    delivery,
    summary: handoff.summary,
  };
}
