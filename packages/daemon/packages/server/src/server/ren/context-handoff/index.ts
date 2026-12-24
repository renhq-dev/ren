export {
  isRenderableActivityItem,
  summarizeAgentActivityRange,
  type ActivityRangeRow,
  type ActivityRangeSummary,
  type SummarizeActivityRangeOptions,
} from "./activity-range.js";
export {
  buildCompactionPrompt,
  compactHandoffWithTargetModel,
  DEFAULT_COMPACTION_TIMEOUT_MS,
  MAX_COMPACTED_BRIEF_CHARS,
  resolveCompactionThinkingOption,
  type CompactHandoffRunnerInput,
} from "./compact-handoff.js";
export {
  COMMAND_OUTPUT_TAIL_CHARS,
  curateHandoffSource,
  estimateTextTokens,
  MAX_COMPACTION_INPUT_CHARS,
  VERBATIM_HANDOFF_TOKEN_THRESHOLD,
  wrapHandoffContext,
  type CuratedHandoffSource,
} from "./curate-source.js";
export {
  formatInlineHandoffAttachment,
  isSlashCommandPrompt,
  quoteSlashCommands,
  type TextAgentAttachment,
} from "./escape-inline.js";
export {
  applyInlineHandoffToPrompt,
  prepareProviderSwitchHandoff,
  type HandoffDeliveryMode,
  type PreparedProviderSwitchHandoff,
  type PrepareProviderSwitchHandoffInput,
} from "./prepare-handoff.js";
