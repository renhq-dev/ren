import type {
  AgentClient,
  AgentPromptInput,
  AgentProvider,
  AgentSessionConfig,
  ProviderSwitchContextSummary,
} from "../../agent/agent-sdk-types.js";
import type { ProjectedTimelineRow } from "../../agent/timeline-projection.js";
import {
  buildProviderSwitchHandoff,
  MAX_HANDOFF_CONTEXT_CHARS,
  prependHandoffAttachment,
  renderProviderPromptText,
} from "../../agent/provider-switch/handoff-context.js";
import { compactHandoffWithTargetModel } from "./compact-handoff.js";
import {
  curateHandoffSource,
  VERBATIM_HANDOFF_TOKEN_THRESHOLD,
  wrapHandoffContext,
} from "./curate-source.js";
import {
  formatInlineHandoffAttachment,
  isSlashCommandPrompt,
  type TextAgentAttachment,
} from "./escape-inline.js";

export type HandoffDeliveryMode = "inline" | "none";

export interface PreparedProviderSwitchHandoff {
  readonly text: string | null;
  readonly attachment: TextAgentAttachment | null;
  readonly summary: ProviderSwitchContextSummary;
}

export interface PrepareProviderSwitchHandoffInput {
  readonly agentId: string;
  readonly rows: readonly ProjectedTimelineRow[];
  readonly hasOlder: boolean;
  readonly fromProvider: AgentProvider;
  readonly toProvider: AgentProvider;
  readonly baseProvider?: string;
  readonly agentTitle?: string | null;
  readonly cwd?: string | null;
  readonly nextPrompt: AgentPromptInput;
  readonly targetClient: AgentClient;
  readonly targetConfig: AgentSessionConfig;
  readonly launchEnv?: Record<string, string>;
  readonly availableThinkingOptions?: ReadonlyArray<{ readonly id: string }>;
  readonly verbatimTokenThreshold?: number;
  readonly compactionTimeoutMs?: number;
  readonly compactionTeardownTimeoutMs?: number;
  readonly onWarn?: (obj: Record<string, unknown>, message: string) => void;
}

export async function prepareProviderSwitchHandoff(
  input: PrepareProviderSwitchHandoffInput,
): Promise<PreparedProviderSwitchHandoff> {
  const threshold = input.verbatimTokenThreshold ?? VERBATIM_HANDOFF_TOKEN_THRESHOLD;
  const curated = curateHandoffSource({ rows: input.rows });

  if (curated.itemCount === 0 && !input.hasOlder) {
    return {
      text: null,
      attachment: null,
      summary: {
        includedItems: 0,
        truncated: false,
        charCount: 0,
        budgetChars: MAX_HANDOFF_CONTEXT_CHARS,
        mode: "verbatim",
      },
    };
  }

  if (
    curated.itemCount > 0 &&
    !input.hasOlder &&
    !curated.truncatedForInput &&
    curated.estimatedTokens <= threshold
  ) {
    const text = wrapHandoffContext({
      body: curated.text,
      agentId: input.agentId,
      fromProvider: input.fromProvider,
      toProvider: input.toProvider,
      mode: "verbatim",
      ...(input.agentTitle !== undefined ? { agentTitle: input.agentTitle } : {}),
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      firstSeq: curated.firstSeq,
      lastSeq: curated.lastSeq,
    });
    return {
      text,
      attachment: formatInlineHandoffAttachment(text),
      summary: {
        includedItems: curated.itemCount,
        truncated: false,
        charCount: text.length,
        budgetChars: MAX_HANDOFF_CONTEXT_CHARS,
        mode: "verbatim",
      },
    };
  }

  if (curated.itemCount > 0) {
    const nextGoal = renderProviderPromptText(input.nextPrompt);
    const compactedBody = await compactHandoffWithTargetModel({
      targetClient: input.targetClient,
      targetConfig: input.targetConfig,
      ...(input.baseProvider !== undefined ? { baseProvider: input.baseProvider } : {}),
      ...(input.launchEnv !== undefined ? { launchEnv: input.launchEnv } : {}),
      ...(input.availableThinkingOptions !== undefined
        ? { availableThinkingOptions: input.availableThinkingOptions }
        : {}),
      transcript: curated.text,
      nextGoal,
      fromProvider: input.fromProvider,
      toProvider: input.toProvider,
      ...(input.agentTitle !== undefined ? { agentTitle: input.agentTitle } : {}),
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      omittedBeforeSeq: curated.omittedBeforeSeq,
      ...(input.compactionTimeoutMs !== undefined ? { timeoutMs: input.compactionTimeoutMs } : {}),
      ...(input.compactionTeardownTimeoutMs !== undefined
        ? { teardownTimeoutMs: input.compactionTeardownTimeoutMs }
        : {}),
      ...(input.onWarn !== undefined ? { onWarn: input.onWarn } : {}),
    });

    if (compactedBody) {
      const text = wrapHandoffContext({
        body: compactedBody,
        agentId: input.agentId,
        fromProvider: input.fromProvider,
        toProvider: input.toProvider,
        mode: "compacted",
        ...(input.agentTitle !== undefined ? { agentTitle: input.agentTitle } : {}),
        ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
        firstSeq: curated.firstSeq,
        lastSeq: curated.lastSeq,
      });
      return {
        text,
        attachment: formatInlineHandoffAttachment(text),
        summary: {
          includedItems: curated.itemCount,
          truncated: curated.truncatedForInput || input.hasOlder,
          charCount: text.length,
          budgetChars: MAX_HANDOFF_CONTEXT_CHARS,
          mode: "compacted",
        },
      };
    }
  }

  const fallback = buildProviderSwitchHandoff({
    rows: input.rows,
    hasOlder: input.hasOlder,
    fromProvider: input.fromProvider,
    toProvider: input.toProvider,
    ...(input.agentTitle !== undefined ? { agentTitle: input.agentTitle } : {}),
    ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
  });
  const fallbackText = fallback.attachment?.text ?? null;
  return {
    text: fallbackText,
    attachment: fallbackText ? formatInlineHandoffAttachment(fallbackText) : null,
    summary: {
      ...fallback.summary,
      mode: "fallback",
    },
  };
}

export function applyInlineHandoffToPrompt(input: {
  readonly handoff: PreparedProviderSwitchHandoff;
  readonly prompt: AgentPromptInput;
}): {
  readonly handoffPrompt: AgentPromptInput;
  readonly delivery: HandoffDeliveryMode;
  readonly summary: ProviderSwitchContextSummary;
} {
  const { handoff, prompt } = input;
  if (!handoff.text || isSlashCommandPrompt(prompt)) {
    return {
      handoffPrompt: prompt,
      delivery: "none",
      summary: handoff.summary,
    };
  }

  return {
    handoffPrompt: prependHandoffAttachment(prompt, handoff.attachment),
    delivery: "inline",
    summary: handoff.summary,
  };
}
