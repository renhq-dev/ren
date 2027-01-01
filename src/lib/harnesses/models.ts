import { partitionCollapsibleList } from "../collapsibleList";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import {
  buildParentHarnessByAccountId,
  deriveAccountLabelFromId,
  registeredAccountLabels,
  registeredParentHarnessByAccountId,
  resolveAccountTag,
  type RegisteredAlternateAccount,
} from "./accountRegistry";

export type ModelBrand =
  | "gemini"
  | "claude"
  | "openai"
  | "grok"
  | "deepseek"
  | "qwen"
  | "meta"
  | "mistral"
  | "kimi"
  | "zai"
  | "generic";

export type HarnessBrand =
  | "claude-code"
  | "codex"
  | "antigravity"
  | "copilot"
  | "opencode"
  | "pi"
  | "omp"
  | "grok-build"
  | "deepseek"
  | "gemini-cli"
  | "muse"
  | "cursor"
  | "amp"
  | "devin"
  | "droid"
  | "cline"
  | "mistral-vibe"
  | "qwen-code"
  | "kimi-code"
  | "fx"
  | "generic";

export interface ReasoningOption {
  id: string;
  label: string;
}

export interface PermissionOption {
  id: string;
  label: string;
  description?: string | null;
  icon?: string | null;
  permissionTier?: string | null;
}

export interface ModelOption {
  id: string;
  label: string;
  description?: string | null;
  isDefault?: boolean;
  legacy?: boolean;
  reasoningOptions: ReasoningOption[];
  defaultReasoningId?: string | null;
}

export interface HarnessCatalogEntry {
  harnessId: string;
  label: string;
  parentHarnessId?: string | null;
  accountLabel?: string | null;
  defaultPermissionId?: string | null;
  models: ModelOption[];
  permissions: PermissionOption[];
}

export function resolveParentHarness(
  harnessId?: string | null,
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): string | null {
  const clean = (harnessId ?? "").trim().toLowerCase();
  if (!clean) return null;
  const parent = (parentHarnessByAccountId ?? registeredParentHarnessByAccountId()).get(clean);
  if (!parent) return null;
  const normalized = parent.trim().toLowerCase();
  return normalized && normalized !== clean && normalized !== "acp" ? normalized : null;
}

export function formatAccountLabel(
  harnessId: string,
  configLabel?: string | null,
  parentHarnessId?: string | null,
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
  translator: Translator = i18n(),
): string {
  const clean = harnessId.trim().toLowerCase();
  const parent =
    parentHarnessId?.trim().toLowerCase() ?? resolveParentHarness(clean, parentHarnessByAccountId);
  if (!parent || parent === clean) return translator.t("locations.harnesses.account.default");
  const explicit =
    configLabel?.trim() ||
    (parentHarnessByAccountId === undefined ? registeredAccountLabels().get(clean) : "") ||
    "";
  if (explicit) return explicit;
  return deriveAccountLabelFromId(clean, parent) || harnessId;
}

export interface HarnessSelection {
  harnessId: string;
  modelId: string | null;
  reasoningId: string | null;
  permissionId: string | null;
  harnessOptions?: Record<string, unknown> | null;
  carriesOptions?: boolean;
  looserThan?: string;
}

interface HarnessInfo {
  label: string;
  brand: HarnessBrand;
  modelBrand?: ModelBrand;
}

const HARNESSES: Partial<Record<string, HarnessInfo>> = {
  antigravity: { label: "Antigravity", brand: "antigravity", modelBrand: "gemini" },
  claude: { label: "Claude Code", brand: "claude-code", modelBrand: "claude" },
  codex: { label: "Codex", brand: "codex", modelBrand: "openai" },
  copilot: { label: "Copilot", brand: "copilot" },
  opencode: { label: "OpenCode", brand: "opencode" },
  pi: { label: "Pi", brand: "pi" },
  omp: { label: "Oh My Pi", brand: "omp" },
  muse: { label: "Muse Code", brand: "muse", modelBrand: "meta" },
  grok: { label: "Grok Build", brand: "grok-build", modelBrand: "grok" },
  codewhale: { label: "DeepSeek", brand: "deepseek", modelBrand: "deepseek" },
  gemini: { label: "Gemini CLI", brand: "gemini-cli", modelBrand: "gemini" },
  cursor: { label: "Cursor", brand: "cursor" },
  "amp-acp": { label: "Amp", brand: "amp" },
  devin: { label: "Devin", brand: "devin" },
  "factory-droid": { label: "Factory Droid", brand: "droid" },
  cline: { label: "Cline", brand: "cline" },
  "mistral-vibe": { label: "Mistral Vibe", brand: "mistral-vibe", modelBrand: "mistral" },
  "qwen-code": { label: "Qwen Code", brand: "qwen-code", modelBrand: "qwen" },
  kimi: { label: "Kimi Code", brand: "kimi-code", modelBrand: "kimi" },
  fx: { label: "fx", brand: "fx" },
};

function harnessInfo(
  harnessId: string | null | undefined,
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): HarnessInfo | undefined {
  const clean = (harnessId ?? "").trim().toLowerCase();
  return HARNESSES[clean] ?? HARNESSES[resolveParentHarness(clean, parentHarnessByAccountId) ?? ""];
}

export function formatHarnessLabel(
  harnessId: string,
  fallback?: string | null,
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
  translator: Translator = i18n(),
): string {
  const clean = harnessId.trim().toLowerCase();
  if (HARNESSES[clean]) return HARNESSES[clean].label;
  const parent = resolveParentHarness(clean, parentHarnessByAccountId);
  if (parent) {
    const parentLabel = formatHarnessLabel(parent, undefined, undefined, translator);
    const account = (
      fallback?.trim() ||
      (parentHarnessByAccountId === undefined ? registeredAccountLabels().get(clean) : "") ||
      deriveAccountLabelFromId(clean, parent)
    ).trim();
    if (!account || account.toLowerCase() === parentLabel.toLowerCase()) return parentLabel;
    if (account.toLowerCase().startsWith(parentLabel.toLowerCase())) return account;
    return translator.t("format.harnessSwitch.withTag", { label: parentLabel, tag: account });
  }
  if (fallback?.trim()) return fallback.trim();
  return harnessId
    ? harnessId.charAt(0).toUpperCase() + harnessId.slice(1)
    : translator.t("locations.harnesses.fallbackName");
}

export function formatBaseHarnessLabel(
  harnessId: string,
  fallback?: string | null,
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): string {
  const clean = harnessId.trim().toLowerCase();
  const parent = resolveParentHarness(clean, parentHarnessByAccountId);
  if (parent) return formatHarnessLabel(parent);
  return formatHarnessLabel(harnessId, fallback, parentHarnessByAccountId);
}

export function formatReasoningLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function resolveHarnessEntry(
  catalog: readonly HarnessCatalogEntry[],
  harnessId: string | null,
  fallback: HarnessCatalogEntry | null,
): HarnessCatalogEntry | null {
  return (
    catalog.find((entry) => entry.harnessId === harnessId) ??
    (fallback?.harnessId === harnessId ? fallback : null)
  );
}

function mapPermissionsForHarnessSwitch(
  prevPermission: PermissionOption | null,
  targetPermissions: readonly PermissionOption[],
  targetDefaultPermissionId?: string | null,
): string | null {
  if (targetPermissions.length === 0) return null;
  if (prevPermission) {
    if (prevPermission.permissionTier) {
      const byTier = targetPermissions.find(
        (m) => m.permissionTier === prevPermission.permissionTier,
      );
      if (byTier) return byTier.id;
    }
    const byId = targetPermissions.find((m) => m.id === prevPermission.id);
    if (byId) return byId.id;
  }
  if (
    targetDefaultPermissionId &&
    targetPermissions.some((m) => m.id === targetDefaultPermissionId)
  ) {
    return targetDefaultPermissionId;
  }
  return targetPermissions[0]?.id ?? null;
}

const PERMISSION_TIERS = ["planning", "safe", "moderate", "dangerous"];

export function permissionRank(permission: PermissionOption | null): number | null {
  const rank = PERMISSION_TIERS.indexOf(permission?.permissionTier ?? "");
  return rank === -1 ? null : rank;
}

export function strictestRank(permissions: readonly (PermissionOption | null)[]): number | null {
  const ranks = permissions.map(permissionRank);
  return ranks.length && ranks.every((rank) => rank !== null) ? Math.min(...ranks) : null;
}

export function selectPermissionsWithin(
  permissions: readonly PermissionOption[],
  limit: number,
  defaultPermissionId?: string | null,
): string | null {
  const ranks = permissions.map(permissionRank);
  const allowed = ranks.reduce<number>(
    (best, rank) => (rank !== null && rank <= limit ? Math.max(best, rank) : best),
    -1,
  );
  if (allowed >= 0) return permissions[ranks.indexOf(allowed)]?.id ?? null;
  const lowest = strictestRank(permissions);
  if (lowest === null) return null;
  const offered = permissions.filter((_, i) => ranks[i] === lowest);
  return (offered.find((m) => m.id === defaultPermissionId) ?? offered[0])?.id ?? null;
}

export function mergeLivePermissions(
  live: readonly Pick<PermissionOption, "id" | "label" | "description" | "icon">[],
  catalogPermissions: readonly PermissionOption[],
): readonly PermissionOption[] {
  if (live.length === 0) return catalogPermissions;
  const byId = new Map(catalogPermissions.map((m) => [m.id, m]));
  return live.map((m) => ({
    id: m.id,
    label: m.label,
    description: m.description ?? null,
    icon: m.icon ?? byId.get(m.id)?.icon ?? null,
    permissionTier: byId.get(m.id)?.permissionTier ?? null,
  }));
}

export function pickDefaultModel(models: readonly ModelOption[]): ModelOption | null {
  return models.find((m) => m.isDefault) ?? models.find((m) => !m.legacy) ?? models.at(0) ?? null;
}

export function resolveModelReasoningOption(
  model: ModelOption | null,
  preferredId?: string | null,
): string | null {
  if (!model) return null;
  if (preferredId && model.reasoningOptions.some((t) => t.id === preferredId)) {
    return preferredId;
  }
  return model.defaultReasoningId ?? model.reasoningOptions.at(0)?.id ?? null;
}

export function resolveHarnessSwitchTarget(input: {
  entry: HarnessCatalogEntry;
  modelId: string;
  savedPref?:
    | {
        thinkingOptionId?: string | null | undefined;
        modeId?: string | null | undefined;
      }
    | null
    | undefined;
  prevPermission?: PermissionOption | null | undefined;
}): HarnessSelection {
  const { entry, modelId, savedPref, prevPermission } = input;
  const model = entry.models.find((m) => m.id === modelId) ?? null;
  const reasoningId = resolveModelReasoningOption(model, savedPref?.thinkingOptionId);
  const permissionId = prevPermission
    ? mapPermissionsForHarnessSwitch(prevPermission, entry.permissions, entry.defaultPermissionId)
    : savedPref?.modeId && entry.permissions.some((m) => m.id === savedPref.modeId)
      ? savedPref.modeId
      : mapPermissionsForHarnessSwitch(null, entry.permissions, entry.defaultPermissionId);
  return {
    harnessId: entry.harnessId,
    modelId: model?.id ?? modelId,
    reasoningId,
    permissionId,
  };
}

export function resolveHarnessBrand(
  harnessId?: string | null,
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): HarnessBrand {
  return harnessInfo(harnessId, parentHarnessByAccountId)?.brand ?? "generic";
}

const MODEL_FAMILIES: readonly (readonly [RegExp, ModelBrand])[] = [
  [/claude|opus|sonnet|haiku|fable/, "claude"],
  [/deepseek/, "deepseek"],
  [/gemini|neon|carbon|hydrogen|helium|argon/, "gemini"],
  [/gpt|codex|astra|(?:^|-)o[134](?:\b|-)/, "openai"],
  [/grok/, "grok"],
  [/qwen|qwq/, "qwen"],
  [/(?:^|[^o])llama/, "meta"],
  [/mistral|devstral|codestral|mixtral|pixtral|ministral/, "mistral"],
  [/kimi|moonshot/, "kimi"],
  [/glm|zhipu/, "zai"],
];

const MODEL_PROVIDER_PREFIXES: Partial<Record<string, ModelBrand>> = {
  anthropic: "claude",
  google: "gemini",
  openai: "openai",
  xai: "grok",
  "x-ai": "grok",
  deepseek: "deepseek",
  qwen: "qwen",
  "meta-llama": "meta",
  meta: "meta",
  mistralai: "mistral",
  mistral: "mistral",
  moonshot: "kimi",
  moonshotai: "kimi",
  zhipu: "zai",
  zai: "zai",
  "z-ai": "zai",
};

export function resolveHarnessModelBrand(
  harnessId?: string | null,
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): ModelBrand {
  return harnessInfo(harnessId, parentHarnessByAccountId)?.modelBrand ?? "generic";
}

export function resolveModelBrand(
  modelId?: string | null,
  harnessId?: string | null,
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): ModelBrand {
  const m = (modelId ?? "").trim().toLowerCase();
  if (m) {
    const segments = m.split("/");
    const name = segments.pop() ?? m;
    const family = MODEL_FAMILIES.find(([pattern]) => pattern.test(name));
    if (family) return family[1];
    for (const segment of segments) {
      const brand = MODEL_PROVIDER_PREFIXES[segment];
      if (brand) return brand;
    }
  }

  return resolveHarnessModelBrand(harnessId, parentHarnessByAccountId);
}

export function brandInitial(label?: string | null): string {
  const match = (label ?? "").match(/[\p{L}\p{N}]/u);
  return match ? match[0].toLocaleUpperCase() : "?";
}

export function modelIconLabel(
  modelId?: string | null,
  harnessId?: string | null,
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): string {
  const model = (modelId ?? "").trim();
  if (model) return model.split("/").filter(Boolean).pop() ?? model;
  return harnessId ? formatHarnessLabel(harnessId, undefined, parentHarnessByAccountId) : "";
}

export function resolveModelIconLabel(
  catalog: readonly HarnessCatalogEntry[],
  harnessId: string | null | undefined,
  modelId: string | null | undefined,
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): string {
  const entry = harnessId
    ? (catalog.find((candidate) => candidate.harnessId === harnessId) ??
      catalog.find(
        (candidate) =>
          candidate.harnessId === resolveParentHarness(harnessId, parentHarnessByAccountId),
      ))
    : null;
  if (modelId) {
    const exact = entry?.models.find((model) => model.id === modelId)?.label;
    if (exact) return exact;
    const base = /^(.*)-(?:xhigh|high|medium|low|minimal)$/.exec(modelId)?.[1];
    if (base) {
      const byBase = entry?.models.find((model) => model.id === base)?.label;
      if (byBase) return byBase;
    }
    return modelIconLabel(modelId);
  }
  return entry?.label ?? modelIconLabel(null, harnessId, parentHarnessByAccountId);
}

function countBrandHarnesses(
  catalog: readonly HarnessCatalogEntry[],
  brand: ModelBrand,
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): number {
  const parents = new Set<string>();
  for (const entry of catalog) {
    const clean = entry.harnessId.trim().toLowerCase();
    const parent =
      entry.parentHarnessId?.trim().toLowerCase() ||
      resolveParentHarness(clean, parentHarnessByAccountId) ||
      clean;
    if (resolveHarnessModelBrand(parent, parentHarnessByAccountId) === brand) parents.add(parent);
  }
  return parents.size;
}

export function shouldShowHarnessPrefix(
  modelId: string | null | undefined,
  harnessId: string | null | undefined,
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
  catalog?: readonly HarnessCatalogEntry[],
): boolean {
  if (!harnessId || !modelId) return false;
  const modelBrand = resolveModelBrand(modelId, harnessId, parentHarnessByAccountId);
  const catalogParent = catalog?.find((entry) => entry.harnessId === harnessId)?.parentHarnessId;
  const harnessBrand = resolveHarnessModelBrand(
    catalogParent || harnessId,
    parentHarnessByAccountId,
  );
  if (harnessBrand !== modelBrand) return true;
  if (!catalog || modelBrand === "generic") return false;
  return countBrandHarnesses(catalog, modelBrand, parentHarnessByAccountId) > 1;
}

interface TargetDisplayInput {
  harnessId: string;
  modelId?: string | null | undefined;
  catalog: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly RegisteredAlternateAccount[] | undefined;
  parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
  disabledBaseHarnesses?: ReadonlySet<string> | readonly string[] | undefined;
}

export interface TargetDisplay {
  harnessLabel: string;
  modelLabel: string | null;
  modelBrand: ModelBrand;
  harnessBrand: HarnessBrand;
  modelIconLabel: string;
  accountTag: string | null;
  ambiguousHarness: boolean;
}

export function resolveTargetDisplay(input: TargetDisplayInput): TargetDisplay {
  const { harnessId, catalog } = input;
  const modelId = input.modelId?.trim() || null;
  const parentHarnessByAccountId =
    input.parentHarnessByAccountId ??
    (input.alternateAccounts ? buildParentHarnessByAccountId(input.alternateAccounts) : undefined);
  const entry = catalog.find((candidate) => candidate.harnessId === harnessId);
  const parent =
    resolveParentHarness(harnessId, parentHarnessByAccountId) ??
    entry?.parentHarnessId?.trim().toLowerCase();
  const harnessLabel = parent
    ? formatHarnessLabel(parent)
    : (entry?.label ?? formatHarnessLabel(harnessId, undefined, parentHarnessByAccountId));
  const labelHarnessId = !entry && modelId && parent ? parent : harnessId;
  const modelIconText = resolveModelIconLabel(
    catalog,
    labelHarnessId,
    modelId,
    parentHarnessByAccountId,
  );
  return {
    harnessLabel,
    modelLabel: modelId ? modelIconText : null,
    modelBrand: resolveModelBrand(modelId, harnessId, parentHarnessByAccountId),
    harnessBrand: resolveHarnessBrand(harnessId, parentHarnessByAccountId),
    modelIconLabel: modelIconText,
    accountTag: resolveAccountTag(harnessId, input.alternateAccounts, input.disabledBaseHarnesses),
    ambiguousHarness: shouldShowHarnessPrefix(
      modelId,
      harnessId,
      parentHarnessByAccountId,
      catalog,
    ),
  };
}

export function formatTargetDisplayText(
  display: TargetDisplay,
  options?: { harness?: "always" | "ambiguous"; translator?: Translator },
): string {
  const active = options?.translator ?? i18n();
  const showHarness = options?.harness === "always" || display.ambiguousHarness;
  const base = display.modelLabel
    ? showHarness
      ? `${display.harnessLabel} / ${display.modelLabel}`
      : display.modelLabel
    : display.harnessLabel;
  return display.accountTag
    ? active.t("format.harnessSwitch.withTag", { label: base, tag: display.accountTag })
    : base;
}

export function splitLegacyModels(
  models: readonly ModelOption[],
  activeModelId?: string | null,
): { primary: readonly ModelOption[]; legacy: readonly ModelOption[] } {
  const primary: ModelOption[] = [];
  const legacy: ModelOption[] = [];
  for (const m of models) {
    if (m.legacy && m.id !== activeModelId) {
      legacy.push(m);
    } else {
      primary.push(m);
    }
  }
  const { visible, collapsed } = partitionCollapsibleList(primary, legacy);
  return { primary: visible, legacy: collapsed };
}

const REASONING_GAUGE_MIN_ANGLE = -105;
const REASONING_GAUGE_MAX_ANGLE = 105;
const REASONING_GAUGE_DEFAULT_ANGLE = 45;

export function resolveReasoningGaugeAngle(
  reasoningId: string | null,
  options: readonly ReasoningOption[],
): number {
  if (!reasoningId || options.length < 2) return REASONING_GAUGE_DEFAULT_ANGLE;
  const idx = options.findIndex((opt) => opt.id === reasoningId);
  if (idx === -1) return REASONING_GAUGE_DEFAULT_ANGLE;
  return (
    REASONING_GAUGE_MIN_ANGLE +
    (idx / (options.length - 1)) * (REASONING_GAUGE_MAX_ANGLE - REASONING_GAUGE_MIN_ANGLE)
  );
}
