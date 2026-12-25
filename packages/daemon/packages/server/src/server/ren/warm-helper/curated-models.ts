import type { RenProviderSnapshotResult } from "@ren/client";

const CURATED_FAST_MODELS: readonly string[] = [
  "claude-haiku-5-5",
  "claude-haiku-4-5",
  "gpt-5.4-mini",
  "gpt-5.4-nano",
  "gpt-5.3-codex-spark",
  "gpt-5-mini",
  "gpt-5-nano",
  "gemini-4-hydrogen",
  "gemini-3-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "devstral-small",
  "mistral-small",
  "minimax-m3",
  "nemotron-3-super",
];

const PRIMARY_HARNESSES: readonly string[] = [
  "claude",
  "codex",
  "antigravity",
  "gemini",
  "gemini-cli",
  "mistral-vibe",
  "opencode",
  "copilot",
  "pi",
  "cursor",
];

export type ProviderSnapshotEntry = RenProviderSnapshotResult["entries"][number];
export type ProviderModelEntry = NonNullable<ProviderSnapshotEntry["models"]>[number];
export type ModelMatch = { entry: ProviderSnapshotEntry; model: ProviderModelEntry };

function curatedRank(modelId: string): number {
  const normalized = modelId
    .trim()
    .toLowerCase()
    .replace(/^[^/]+\//, "")
    .replace(/-\d{8}$/, "");
  return CURATED_FAST_MODELS.indexOf(normalized);
}

function harnessRank(provider: string): number {
  const index = PRIMARY_HARNESSES.indexOf(provider);
  return index === -1 ? PRIMARY_HARNESSES.length : index;
}

export function selectableModels(entries: readonly ProviderSnapshotEntry[]): ModelMatch[] {
  return entries.flatMap((entry) =>
    (entry.models ?? [])
      .filter((model) => model.isSelectable !== false)
      .map((model) => ({ entry, model })),
  );
}

export function findCuratedModels(snapshot: RenProviderSnapshotResult): ModelMatch[] {
  return selectableModels(snapshot.entries.filter((entry) => entry.enabled))
    .map((match) => ({ match, rank: curatedRank(match.model.id) }))
    .filter(({ rank }) => rank !== -1)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        harnessRank(a.match.entry.provider) - harnessRank(b.match.entry.provider),
    )
    .map(({ match }) => match);
}

export function findCuratedFallbacks(snapshot: RenProviderSnapshotResult): ModelMatch[] {
  const isPrimary = ({ entry }: ModelMatch) => PRIMARY_HARNESSES.includes(entry.provider);
  const harnesses = new Set<string>();
  const lead: ModelMatch[] = [];
  const rest: ModelMatch[] = [];
  for (const match of findCuratedModels(snapshot)) {
    const { provider } = match.entry;
    const rank = curatedRank(match.model.id);
    const behindPrimary =
      !isPrimary(match) &&
      rest.some((held) => isPrimary(held) && curatedRank(held.model.id) === rank);
    (harnesses.has(provider) || behindPrimary ? rest : lead).push(match);
    harnesses.add(provider);
  }
  return [...lead, ...rest];
}
