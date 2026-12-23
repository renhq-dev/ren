import type { Fact } from "../harnesses/harnessesAdmin";
import {
  formatTargetDisplayText,
  resolveTargetDisplay,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import type { AdminClient, RenDaemonClient } from "../daemon/daemon";
import { formatBuildTooltip } from "../platform/appUpdates";
import type { ServerMode } from "../platform/devServer";
import { formatBytes } from "../composer/queue";
import { arePromptPredictionsOn } from "./promptPredictions";

export type DaemonConfig = Awaited<ReturnType<RenDaemonClient["config"]["get"]>>["config"];
type DaemonStatus = Awaited<ReturnType<AdminClient["getDaemonStatus"]>>;
type ConnectedClient = Awaited<ReturnType<AdminClient["listConnectedClients"]>>["sessions"][number];
type ServerInfo = NonNullable<ReturnType<AdminClient["getLastServerInfoMessage"]>>;
export type SpeechModel = Awaited<ReturnType<AdminClient["listLocalSpeechModels"]>>[number];
type MetadataPatch = NonNullable<
  Parameters<RenDaemonClient["config"]["patch"]>[0]["metadataGeneration"]
>;

export type ModelPick = {
  provider: string;
  model?: string;
  thinkingOptionId?: string;
};

export interface ThreadTitles {
  enabled: boolean;
  primary: ModelPick | null;
  fallback: ModelPick | null;
  rest: ModelPick[];
  instructions: string;
}

export interface Visuals {
  enabled: boolean;
}

export interface MainCheckoutAutoUpdate {
  enabled: boolean;
}

export interface PromptPredictions {
  enabled: boolean;
  model: ModelPick | null;
}

export interface ThreadTitlesDraft {
  primary: ModelPick | null;
  fallback: ModelPick | null;
  rest: ModelPick[];
  instructions: string;
}

export type TitleModels = Pick<ThreadTitlesDraft, "primary" | "fallback" | "rest">;

export interface ThreadTitlesEdit {
  models: TitleModels | null;
  instructions: string | null;
}

export const NO_TITLES_EDIT: ThreadTitlesEdit = { models: null, instructions: null };

interface ModelChoice {
  key: string;
  harness: string;
  model: string;
  label: string;
}

export interface Dictation {
  enabled: boolean;
}

export function readDictation(config: DaemonConfig): Dictation | null {
  const dictation = config.features?.dictation;
  return dictation ? { enabled: dictation.enabled } : null;
}

export function isInstalling(model: SpeechModel): boolean {
  return model.status === "downloading" || model.status === "extracting";
}

export function splitSpeechModels(models: readonly SpeechModel[]): {
  shown: readonly SpeechModel[];
  other: readonly SpeechModel[];
} {
  const isOther = (model: SpeechModel) => model.status === "not_installed" && !model.inUse;
  const shown = models.filter((model) => !isOther(model));
  return shown.length > 0 ? { shown, other: models.filter(isOther) } : { shown: models, other: [] };
}

export function describeSpeechModel(model: SpeechModel): { text: string; danger: boolean } {
  const size = formatBytes(model.downloadSizeBytes) ?? "";
  switch (model.status) {
    case "installed":
      return { text: model.inUse ? `${size}, in use` : size, danger: false };
    case "downloading": {
      const total = model.totalBytes || model.downloadSizeBytes;
      const percent = total > 0 ? Math.floor(((model.receivedBytes ?? 0) / total) * 100) : 0;
      return { text: `${size}, ${Math.min(100, percent)}% downloaded`, danger: false };
    }
    case "extracting":
      return { text: `${size}, unpacking`, danger: false };
    case "failed":
      return { text: model.error?.trim() || "Download failed", danger: true };
    default:
      return { text: size, danger: false };
  }
}

export interface DaemonSummary {
  hostname: string | null;
  version: string | null;
  build: string | null;
  builtAt: string;
  listen: readonly string[];
  clients: number | null;
}

export function readDaemonSummary(
  info: ServerInfo | null,
  status: DaemonStatus | null,
  clients: ReadonlyArray<Pick<ConnectedClient, "socketCount">> | null,
): DaemonSummary {
  const stamp = status?.renBuild ? status : info;
  const extra = (status?.extraListeners ?? []).filter((listener) => listener.state === "listening");
  return {
    hostname: info?.hostname || null,
    version: status?.version ?? info?.version ?? null,
    build: stamp?.renBuild || null,
    builtAt: stamp?.renBuiltAt ?? "",
    listen: [status?.listen, ...extra.map((listener) => listener.address)].filter(
      (address) => !!address,
    ) as string[],
    clients: clients?.filter((client) => client.socketCount > 0).length ?? null,
  };
}

const SERVER_MODE_LABELS: Record<ServerMode, string> = {
  service: "Background service",
  terminal: "Running in terminal",
  dev: "Dev server",
};

export function describePrimaryHost(
  connected: boolean,
  mode: ServerMode | null,
  serverHost: string,
  clients: number | null,
): string {
  if (!connected) return "Not connected";
  const server = `${mode ? SERVER_MODE_LABELS[mode] : "Running"} on ${serverHost}`;
  return clients === null
    ? server
    : `${server}, ${clients}\u00a0${clients === 1 ? "client" : "clients"}`;
}

const SHORT_BUILD_CHARS = 8;

export function describeDaemon(
  summary: DaemonSummary | null,
): { text: string; tooltip?: string } | null {
  const parts = [
    summary?.version && `v${summary.version}`,
    summary?.build?.slice(0, SHORT_BUILD_CHARS),
  ].filter(Boolean);
  if (!summary || parts.length === 0) return null;
  return {
    text: `Daemon ${parts.join(", ")}`,
    ...(summary.build && { tooltip: formatBuildTooltip(summary.build, summary.builtAt) }),
  };
}

export function daemonFacts(summary: DaemonSummary | null): Fact[] {
  if (!summary) return [];
  const facts: Fact[] = [];
  const version = summary.version ? `v${summary.version}` : summary.build;
  if (version) {
    facts.push({
      label: "Daemon",
      value: version,
      mono: true,
      ...(summary.version &&
        summary.build && { detail: `(${summary.build.slice(0, SHORT_BUILD_CHARS)})` }),
      ...(summary.build && { tooltip: formatBuildTooltip(summary.build, summary.builtAt) }),
    });
  }
  if (summary.listen.length > 0)
    facts.push({ label: "Listen", value: summary.listen.join(", "), mono: true });
  if (summary.clients !== null)
    facts.push({ label: "Clients", value: `${summary.clients} connected` });
  return facts;
}

export function diagnosticsFileName(now: Date): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, "-");
  return `ren-diagnostics-${stamp}.txt`;
}

const toPick = (entry: {
  provider: string;
  model?: string;
  thinkingOptionId?: string;
}): ModelPick => ({
  provider: entry.provider,
  ...(entry.model ? { model: entry.model } : {}),
  ...(entry.thinkingOptionId ? { thinkingOptionId: entry.thinkingOptionId } : {}),
});

export function readThreadTitles(config: DaemonConfig): ThreadTitles {
  const [primary = null, fallback = null, ...rest] = (
    config.metadataGeneration?.providers ?? []
  ).map(toPick);
  return {
    enabled: config.ren.threadTitles.enabled === true,
    primary,
    fallback,
    rest,
    instructions: config.ren.threadTitles.instructions ?? "",
  };
}

function parseModelPickString(value: string | null | undefined): ModelPick | null {
  if (!value) return null;
  const trimmed = value.trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0 || slash === trimmed.length - 1) return null;
  return { provider: trimmed.slice(0, slash), model: trimmed.slice(slash + 1) };
}

export function formatModelPickString(pick: ModelPick | null): string | null {
  if (!pick?.provider || !pick.model) return null;
  return `${pick.provider}/${pick.model}`;
}

export function readPromptPredictions(config: DaemonConfig): PromptPredictions {
  return {
    enabled: arePromptPredictionsOn(config),
    model: parseModelPickString(config.ren.promptPredictions.model),
  };
}

export function summarizePromptPredictions(
  predictions: PromptPredictions,
  catalog: readonly HarnessCatalogEntry[],
): string {
  return describeTitleModel(predictions.model, catalog);
}

export function readVisuals(config: DaemonConfig): Visuals {
  return { enabled: config.ren.visuals.enabled === true };
}

export function readMainCheckoutAutoUpdate(config: DaemonConfig): MainCheckoutAutoUpdate {
  return { enabled: config.ren.mainCheckoutAutoUpdate.enabled };
}

export function titlesDraft(titles: ThreadTitles): ThreadTitlesDraft {
  return {
    primary: titles.primary,
    fallback: titles.fallback,
    rest: titles.rest,
    instructions: titles.instructions,
  };
}

function modelKey(pick: Pick<ModelPick, "provider" | "model"> | null): string {
  return pick ? JSON.stringify([pick.provider, pick.model ?? ""]) : "";
}

export function applyTitlesEdit(titles: ThreadTitles, edit: ThreadTitlesEdit): ThreadTitlesDraft {
  return {
    ...titlesDraft(titles),
    ...edit.models,
    instructions: edit.instructions ?? titles.instructions,
  };
}

export function titleModels(draft: TitleModels): TitleModels {
  return { primary: draft.primary, fallback: draft.fallback, rest: draft.rest };
}

export function samePick(a: ModelPick | null, b: ModelPick | null): boolean {
  return modelKey(a) === modelKey(b) && (a?.thinkingOptionId ?? "") === (b?.thinkingOptionId ?? "");
}

export function pickModel(
  previous: ModelPick | null,
  choice: Pick<ModelChoice, "harness" | "model">,
  catalog: readonly HarnessCatalogEntry[],
  saved: ReadonlyArray<ModelPick | null> = [],
): ModelPick {
  const next = toPick({ provider: choice.harness, model: choice.model || undefined });
  const known = [previous, ...saved].find((pick) => pick && modelKey(pick) === modelKey(next));
  if (known) return known;
  if (!previous?.thinkingOptionId) return next;
  const offered = catalog
    .find((entry) => entry.provider === next.provider)
    ?.models.find((model) => model.id === next.model)
    ?.thinkingOptions.some((option) => option.id === previous.thinkingOptionId);
  return offered ? { ...next, thinkingOptionId: previous.thinkingOptionId } : next;
}

export function pickForSlot(
  titles: ThreadTitles,
  draft: ThreadTitlesDraft,
  slot: "primary" | "fallback",
  choice: Pick<ModelChoice, "harness" | "model">,
  catalog: readonly HarnessCatalogEntry[],
): ModelPick {
  const saved = [titles[slot], titles.primary, titles.fallback, ...titles.rest];
  return pickModel(draft[slot], choice, catalog, saved);
}

export function assignModel(
  draft: ThreadTitlesDraft,
  slot: "primary" | "fallback",
  pick: ModelPick | null,
): ThreadTitlesDraft {
  if (slot === "fallback") {
    if (!pick) return { ...draft, fallback: null, rest: [] };
    return samePick(pick, draft.primary) ? draft : { ...draft, fallback: pick };
  }
  if (!pick) return { ...draft, primary: null, fallback: null, rest: [] };
  if (!samePick(draft.fallback, pick)) return { ...draft, primary: pick };
  const [fallback = null, ...rest] = draft.rest.filter((entry) => !samePick(entry, pick));
  return { ...draft, primary: pick, fallback, rest };
}

export function threadTitlesPatch(draft: TitleModels): MetadataPatch {
  const providers = draft.primary
    ? [draft.primary, ...(draft.fallback ? [draft.fallback, ...draft.rest] : [])]
    : [];
  return { providers };
}

function sameTitleModels(a: TitleModels, b: TitleModels): boolean {
  return (
    samePick(a.primary, b.primary) &&
    samePick(a.fallback, b.fallback) &&
    a.rest.length === b.rest.length &&
    a.rest.every((pick, index) => samePick(pick, b.rest[index]))
  );
}

export function titlesChanges(
  saved: ThreadTitles,
  edit: ThreadTitlesEdit,
): { models: MetadataPatch | null; instructions: string | null } {
  const instructions = edit.instructions?.trim() ?? null;
  return {
    models:
      edit.models && !sameTitleModels(edit.models, saved) ? threadTitlesPatch(edit.models) : null,
    instructions: instructions !== saved.instructions.trim() ? instructions : null,
  };
}

export function hasTitlesChanges(saved: ThreadTitles, edit: ThreadTitlesEdit): boolean {
  const changes = titlesChanges(saved, edit);
  return changes.models !== null || changes.instructions !== null;
}

function describeTitleModel(
  pick: ModelPick | null,
  catalog: readonly HarnessCatalogEntry[],
): string {
  if (!pick) return "Auto model";
  const display = resolveTargetDisplay({ harnessId: pick.provider, modelId: pick.model, catalog });
  if (!display.modelLabel) return `${display.harnessLabel} default`;
  return formatTargetDisplayText({ ...display, accountTag: null }, { harness: "always" });
}

export function summarizeThreadTitles(
  titles: ThreadTitles,
  catalog: readonly HarnessCatalogEntry[],
): string {
  const style = titles.instructions.trim() ? "Custom style" : "Default style";
  return `${style}, ${describeTitleModel(titles.primary, catalog)}`;
}
