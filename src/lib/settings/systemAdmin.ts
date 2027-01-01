import { partitionCollapsibleList } from "../collapsibleList";
import type { HostFact } from "../daemon/hostsAdmin";
import {
  formatTargetDisplayText,
  resolveTargetDisplay,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import type { AdminClient, RenDaemonClient } from "../daemon/daemon";
import type { DaemonConfig } from "../daemon/hostConfigStore";
import { i18n, t } from "../i18n/runtime";
import { formatBuildTooltip } from "../platform/appUpdateState";
import type { ServerMode } from "../platform/devServer";
import { callEdgeRoute, type EdgeFetcher } from "../platform/edgeClient";
import { formatBytes } from "../composer/queue";
import { arePromptPredictionsOn } from "./promptPredictions";

export type { DaemonConfig };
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

export type ThreadTitles = ThreadTitlesDraft & Pick<DaemonConfig["ren"]["threadTitles"], "enabled">;

type Visuals = DaemonConfig["ren"]["visuals"];
type MainCheckoutAutoUpdate = DaemonConfig["ren"]["mainCheckoutAutoUpdate"];

export interface PromptPredictions extends Pick<
  DaemonConfig["ren"]["promptPredictions"],
  "enabled"
> {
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

type Dictation = Pick<NonNullable<DaemonConfig["features"]>["dictation"], "enabled">;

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
  if (!shown.length) return { shown: models, other: [] };
  const { visible, collapsed } = partitionCollapsibleList(shown, models.filter(isOther));
  return { shown: visible, other: collapsed };
}

export interface PinnedSpeechModelsState {
  shownIds: readonly string[];
  otherIds: readonly string[];
  shown: readonly SpeechModel[];
  other: readonly SpeechModel[];
}

export function reconcilePinnedSpeechModels(
  prev: PinnedSpeechModelsState | undefined,
  models: readonly SpeechModel[],
): PinnedSpeechModelsState {
  if (models.length === 0) {
    return { shownIds: [], otherIds: [], shown: [], other: [] };
  }
  if (!prev || (prev.shownIds.length === 0 && prev.otherIds.length === 0)) {
    const initial = splitSpeechModels(models);
    return {
      shownIds: initial.shown.map((model) => model.id),
      otherIds: initial.other.map((model) => model.id),
      shown: initial.shown,
      other: initial.other,
    };
  }

  const byId = new Map<string, SpeechModel>();
  for (const model of models) {
    if (!byId.has(model.id)) byId.set(model.id, model);
  }

  const shownIds: string[] = [];
  const otherIds: string[] = [];
  const seen = new Set<string>();

  for (const id of prev.shownIds) {
    if (byId.has(id) && !seen.has(id)) {
      shownIds.push(id);
      seen.add(id);
    }
  }
  for (const id of prev.otherIds) {
    if (byId.has(id) && !seen.has(id)) {
      otherIds.push(id);
      seen.add(id);
    }
  }

  if (shownIds.length === 0) {
    const fallback = splitSpeechModels(models);
    return {
      shownIds: fallback.shown.map((model) => model.id),
      otherIds: fallback.other.map((model) => model.id),
      shown: fallback.shown,
      other: fallback.other,
    };
  }

  for (const model of models) {
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    if (otherIds.length > 0 && model.status === "not_installed" && !model.inUse) {
      otherIds.push(model.id);
    } else {
      shownIds.push(model.id);
    }
  }

  const pick = (ids: readonly string[]) =>
    ids.map((id) => byId.get(id)).filter((model): model is SpeechModel => model !== undefined);

  const { visible, collapsed } = partitionCollapsibleList(shownIds, otherIds);
  return {
    shownIds: visible,
    otherIds: collapsed,
    shown: pick(visible),
    other: pick(collapsed),
  };
}

export function describeSpeechModel(model: SpeechModel): { text: string; danger: boolean } {
  const size = formatBytes(model.downloadSizeBytes) ?? "";
  switch (model.status) {
    case "installed":
      return {
        text: model.inUse ? t("settings.dictation.modelInUse", { size }) : size,
        danger: false,
      };
    case "downloading": {
      const total = model.totalBytes || model.downloadSizeBytes;
      const percent = total > 0 ? Math.floor(((model.receivedBytes ?? 0) / total) * 100) : 0;
      return {
        text: t("settings.dictation.modelDownloading", { size, percent: Math.min(100, percent) }),
        danger: false,
      };
    }
    case "extracting":
      return { text: t("settings.dictation.modelUnpacking", { size }), danger: false };
    case "failed":
      return { text: model.error?.trim() || t("settings.dictation.downloadFailed"), danger: true };
    default:
      return { text: size, danger: false };
  }
}

export interface ServerSummary {
  hostname: string | null;
  version: string | null;
  build: string | null;
  builtAt: string;
  listen: readonly string[];
  clients: number | null;
}

export function readServerSummary(
  info: ServerInfo | null,
  status: DaemonStatus | null,
  clients: ReadonlyArray<Pick<ConnectedClient, "socketCount">> | null,
): ServerSummary {
  const stamp = status?.renBuild ? status : info;
  const extra = (status?.extraListeners ?? []).filter((listener) => listener.state === "listening");
  return {
    hostname: info?.hostname || null,
    version: status?.version ?? info?.version ?? null,
    build: stamp?.renBuild || null,
    builtAt: stamp?.renBuiltAt ?? "",
    listen: [status?.listen ?? "", ...extra.map((listener) => listener.address)].filter(Boolean),
    clients: clients?.filter((client) => client.socketCount > 0).length ?? null,
  };
}

const SERVER_MODE_KEYS: Record<
  ServerMode,
  | "settings.hosts.primaryStatus.service"
  | "settings.hosts.primaryStatus.terminal"
  | "settings.hosts.primaryStatus.dev"
> = {
  service: "settings.hosts.primaryStatus.service",
  terminal: "settings.hosts.primaryStatus.terminal",
  dev: "settings.hosts.primaryStatus.dev",
};

export function describePrimaryHost(
  connected: boolean,
  mode: ServerMode | null,
  serverHost: string,
  clients: number | null,
): string {
  if (!connected) return t("errors.common.notConnected");
  const server = mode
    ? t(SERVER_MODE_KEYS[mode], { host: serverHost })
    : t("settings.hosts.primaryStatus.running", { host: serverHost });
  return clients === null
    ? server
    : t("settings.hosts.primaryStatus.withClients", { server, count: clients });
}

const SHORT_BUILD_CHARS = 8;

export function describeServerBuild(
  summary: ServerSummary | null,
): { text: string; tooltip?: ReturnType<typeof formatBuildTooltip> } | null {
  const parts = [
    summary?.version && `v${summary.version}`,
    summary?.build?.slice(0, SHORT_BUILD_CHARS),
  ].filter((part): part is string => Boolean(part));
  if (!summary || parts.length === 0) return null;
  return {
    text: i18n().format.list(parts, { type: "unit", style: "short" }),
    ...(summary.build && { tooltip: formatBuildTooltip(summary.build, summary.builtAt) }),
  };
}

export function serverFacts(summary: ServerSummary | null): HostFact[] {
  if (!summary) return [];
  const facts: HostFact[] = [];
  const version = summary.version ? `v${summary.version}` : summary.build;
  if (version) {
    facts.push({
      id: "version",
      label: t("settings.hosts.fact.version"),
      value: version,
      mono: true,
      ...(summary.version &&
        summary.build && { detail: `(${summary.build.slice(0, SHORT_BUILD_CHARS)})` }),
      ...(summary.build && { tooltip: formatBuildTooltip(summary.build, summary.builtAt) }),
    });
  }
  if (summary.listen.length > 0)
    facts.push({
      id: "listen",
      label: t("settings.hosts.fact.listen"),
      value: i18n().format.list(summary.listen, { type: "unit", style: "short" }),
      mono: true,
    });
  if (summary.clients !== null)
    facts.push({
      id: "clients",
      label: t("settings.hosts.fact.clients"),
      value: t("settings.hosts.fact.clientsConnected", { count: summary.clients }),
    });
  return facts;
}

export function diagnosticsFileName(now: Date): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, "-");
  return `ren-diagnostics-${stamp}.txt`;
}

const toPick = (entry: DaemonConfig["metadataGeneration"]["providers"][number]): ModelPick => ({
  provider: entry.provider,
  ...(entry.model ? { model: entry.model } : {}),
  ...(entry.thinkingOptionId ? { thinkingOptionId: entry.thinkingOptionId } : {}),
});

export function readThreadTitles(config: DaemonConfig): ThreadTitles {
  const [primary = null, fallback = null, ...rest] =
    config.metadataGeneration.providers.map(toPick);
  return {
    enabled: config.ren.threadTitles.enabled,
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
  return { enabled: config.ren.visuals.enabled };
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
    .find((entry) => entry.harnessId === next.provider)
    ?.models.find((model) => model.id === next.model)
    ?.reasoningOptions.some((option) => option.id === previous.thinkingOptionId);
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
    a.rest.every((pick, index) => samePick(pick, b.rest[index] ?? null))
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
  if (!pick) return t("settings.threadTitles.autoModel");
  const display = resolveTargetDisplay({ harnessId: pick.provider, modelId: pick.model, catalog });
  if (!display.modelLabel)
    return t("settings.threadTitles.harnessDefault", { harness: display.harnessLabel });
  return formatTargetDisplayText({ ...display, accountTag: null }, { harness: "always" });
}

export function summarizeThreadTitles(
  titles: ThreadTitles,
  catalog: readonly HarnessCatalogEntry[],
): string {
  const model = describeTitleModel(titles.primary, catalog);
  return titles.instructions.trim()
    ? t("settings.threadTitles.summaryCustom", { model })
    : t("settings.threadTitles.summaryDefault", { model });
}

const acceptRestart = () => ({ ok: true as const, mode: "service" as const });

export async function requestLocalServiceRestart(
  fetcher?: EdgeFetcher,
): Promise<"restarted" | "unsupported"> {
  const res = await callEdgeRoute("localRestart", {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    fetcher,
    parse: acceptRestart,
  });
  if (res.ok) return "restarted";
  if (res.kind === "network") throw res.error;
  if (res.kind === "http") {
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      return "unsupported";
    }
    throw new Error(res.errorMessage ?? `HTTP ${res.status}`);
  }
  return "restarted";
}

export async function restartLocalService(
  store: { restart: (run?: () => Promise<void>) => Promise<boolean> },
  fetcher?: EdgeFetcher,
): Promise<boolean> {
  const state = { fallback: false };
  const ok = await store.restart(async () => {
    if ((await requestLocalServiceRestart(fetcher)) === "unsupported") {
      state.fallback = true;
    }
  });
  return state.fallback ? store.restart() : ok;
}
