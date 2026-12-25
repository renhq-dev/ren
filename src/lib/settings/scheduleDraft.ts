import type { RenProject } from "@ren/client";
import {
  pickDefaultModel,
  resolveParentHarness,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import { matchProfile, resolveProfileApplication, type Profile } from "../harnesses/profiles";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { formatHomePath, normalizePosixPath } from "../links";
import { optionsKey } from "./profileEditor";
import { isValidTimeZone, normalizeCronExpression, validateCronExpression } from "./scheduleCron";
import type { Schedule, ScheduleCreateInput, ScheduleUpdateInput } from "./schedules";

const DEFAULT_SCHEDULE_EXPRESSION = "0 9 * * 1-5";

export interface ScheduleProject {
  label: string;
  path: string;
  isGit: boolean | null;
}

const trimSlash = (path: string) => normalizePosixPath(path);

export function listScheduleProjects(
  projects: readonly Pick<
    RenProject,
    "projectId" | "projectDisplayName" | "projectCustomName" | "projectRootPath" | "projectKind"
  >[],
): ScheduleProject[] {
  const listed = new Map<string, ScheduleProject>();
  for (const project of projects) {
    const path = trimSlash(project.projectRootPath);
    if (!path || listed.has(path)) continue;
    const label =
      project.projectCustomName?.trim() ||
      project.projectDisplayName.trim() ||
      path.split("/").pop() ||
      project.projectId;
    listed.set(path, { label, path, isGit: project.projectKind === "git" });
  }
  return [...listed.values()];
}

export function includeScheduleProject(
  projects: readonly ScheduleProject[],
  current: string,
): readonly ScheduleProject[] {
  const own = trimSlash(current);
  if (!own || projects.some((project) => project.path === own)) return projects;
  return [{ label: formatHomePath(own), path: own, isGit: null }, ...projects];
}

export function canUseWorktree(projects: readonly ScheduleProject[], cwd: string): boolean {
  return projects.find((project) => project.path === trimSlash(cwd))?.isGit !== false;
}

export function pickScheduleProject(
  draft: ScheduleDraft,
  cwd: string,
  projects: readonly ScheduleProject[],
): ScheduleDraft {
  return { ...draft, cwd, usesWorktree: draft.usesWorktree && canUseWorktree(projects, cwd) };
}

export interface ScheduleDraft {
  name: string;
  prompt: string;
  cwd: string;
  usesWorktree: boolean;
  provider: string;
  model: string;
  thinkingOptionId: string;
  permissionId: string;
  options: Record<string, unknown> | null;
  systemPrompt: string;
  expression: string;
  timeZone: string;
}

export type ScheduleDraftField = "prompt" | "cwd" | "provider" | "expression" | "timeZone";

export function draftFromSchedule(schedule: Schedule, fallbackTimeZone: string): ScheduleDraft {
  const { cadence } = schedule;
  return {
    name: schedule.name,
    prompt: schedule.prompt,
    cwd: trimSlash(schedule.cwd),
    usesWorktree: schedule.usesWorktree,
    provider: schedule.provider,
    model: schedule.model ?? "",
    thinkingOptionId: schedule.thinkingOptionId ?? "",
    permissionId: schedule.modeId ?? "",
    options: schedule.options,
    systemPrompt: schedule.systemPrompt,
    expression: cadence.type === "cron" ? cadence.expression : "",
    timeZone: cadence.type === "cron" ? (cadence.timezone ?? "UTC") : fallbackTimeZone,
  };
}

export function pickScheduleHarness(
  draft: ScheduleDraft,
  harnessId: string,
  catalog?: readonly HarnessCatalogEntry[],
): ScheduleDraft {
  if (draft.provider === harnessId) return draft;
  const prevParent = resolveParentHarness(draft.provider) ?? draft.provider.trim().toLowerCase();
  const nextParent = resolveParentHarness(harnessId) ?? harnessId.trim().toLowerCase();
  if (prevParent && prevParent === nextParent) {
    const entry = catalog?.find((item) => item.provider === harnessId) ?? null;
    const keptModel =
      !draft.model || !entry || entry.models.some((m) => m.id === draft.model) ? draft.model : "";
    const resolvedModel = keptModel
      ? (entry?.models.find((m) => m.id === keptModel) ?? null)
      : pickDefaultModel(entry?.models ?? []);
    const keptReasoning =
      !draft.thinkingOptionId ||
      !entry ||
      (resolvedModel?.thinkingOptions.some((t) => t.id === draft.thinkingOptionId) ?? false)
        ? draft.thinkingOptionId
        : "";
    const keptPermissions =
      !draft.permissionId || !entry || entry.modes.some((m) => m.id === draft.permissionId)
        ? draft.permissionId
        : "";
    return {
      ...draft,
      provider: harnessId,
      model: keptModel,
      thinkingOptionId: keptReasoning,
      permissionId: keptPermissions,
    };
  }
  return {
    ...draft,
    provider: harnessId,
    model: "",
    thinkingOptionId: "",
    permissionId: "",
    options: null,
    systemPrompt: "",
  };
}

export function pickScheduleModel(
  draft: ScheduleDraft,
  model: string,
  catalog: readonly HarnessCatalogEntry[],
): ScheduleDraft {
  if (draft.model === model) return draft;
  const models = catalog.find((entry) => entry.provider === draft.provider)?.models ?? [];
  const option = model ? models.find((m) => m.id === model) : pickDefaultModel(models);
  const keeps = option?.thinkingOptions.some((t) => t.id === draft.thinkingOptionId) ?? false;
  return { ...draft, model, thinkingOptionId: keeps ? draft.thinkingOptionId : "" };
}

export function pickScheduleProfile(
  draft: ScheduleDraft,
  profile: Profile,
  catalog: readonly HarnessCatalogEntry[],
): ScheduleDraft {
  const applied = resolveProfileApplication(profile, catalog);
  return {
    ...draft,
    provider: applied.provider,
    model: applied.modelId ?? "",
    thinkingOptionId: applied.thinkingOptionId ?? "",
    permissionId: applied.permissionId ?? "",
    options: applied.options,
    systemPrompt: applied.systemPrompt ?? "",
  };
}

export function matchScheduleProfile(
  draft: ScheduleDraft,
  profiles: readonly Profile[],
): Profile | null {
  return matchProfile(profiles, {
    provider: draft.provider || null,
    modelId: draft.model || null,
    thinkingOptionId: draft.thinkingOptionId || null,
    permissionId: draft.permissionId || null,
    options: draft.options ?? {},
    checkSystemPrompt: true,
    systemPrompt: draft.systemPrompt,
  });
}

export function newScheduleDraft(options: {
  cwd: string;
  timeZone: string;
  profiles: readonly Profile[];
  catalog: readonly HarnessCatalogEntry[];
}): ScheduleDraft {
  const draft: ScheduleDraft = {
    name: "",
    prompt: "",
    cwd: trimSlash(options.cwd),
    usesWorktree: false,
    provider: options.catalog[0]?.provider ?? "",
    model: "",
    thinkingOptionId: "",
    permissionId: "",
    options: null,
    systemPrompt: "",
    expression: DEFAULT_SCHEDULE_EXPRESSION,
    timeZone: options.timeZone,
  };
  const profile = options.profiles.at(0);
  return profile ? pickScheduleProfile(draft, profile, options.catalog) : draft;
}

const comparable = (draft: ScheduleDraft) => ({
  ...draft,
  name: draft.name.trim(),
  prompt: draft.prompt.trim(),
  cwd: trimSlash(draft.cwd),
  expression: normalizeCronExpression(draft.expression),
  options: optionsKey(draft.options),
  systemPrompt: draft.systemPrompt.trim(),
});

function isScheduleCadenceUnchanged(initial: ScheduleDraft, draft: ScheduleDraft): boolean {
  return (
    initial.timeZone === draft.timeZone &&
    normalizeCronExpression(initial.expression) === normalizeCronExpression(draft.expression)
  );
}

export function validateScheduleDraft(
  draft: ScheduleDraft,
  initial?: ScheduleDraft,
  translator: Translator = i18n(),
): Partial<Record<ScheduleDraftField, string>> {
  const errors: Partial<Record<ScheduleDraftField, string>> = {};
  if (!draft.prompt.trim()) errors.prompt = translator.t("schedules.validation.enterPrompt");
  if (!draft.cwd.trim()) errors.cwd = translator.t("schedules.validation.chooseProject");
  if (!draft.provider) errors.provider = translator.t("schedules.validation.chooseHarness");
  if (initial && isScheduleCadenceUnchanged(initial, draft)) return errors;
  const cron = validateCronExpression(draft.expression, translator);
  if (cron) errors.expression = cron;
  if (!isValidTimeZone(draft.timeZone))
    errors.timeZone = translator.t("schedules.validation.chooseTimeZone");
  return errors;
}

export function isScheduleDraftDirty(initial: ScheduleDraft, draft: ScheduleDraft): boolean {
  const [a, b] = [comparable(initial), comparable(draft)];
  const diff: Record<keyof ScheduleDraft, boolean> = {
    name: a.name !== b.name,
    prompt: a.prompt !== b.prompt,
    cwd: a.cwd !== b.cwd,
    usesWorktree: a.usesWorktree !== b.usesWorktree,
    provider: a.provider !== b.provider,
    model: a.model !== b.model,
    thinkingOptionId: a.thinkingOptionId !== b.thinkingOptionId,
    permissionId: a.permissionId !== b.permissionId,
    options: a.options !== b.options,
    systemPrompt: a.systemPrompt !== b.systemPrompt,
    expression: a.expression !== b.expression,
    timeZone: a.timeZone !== b.timeZone,
  };
  return Object.values(diff).some(Boolean);
}

export function buildScheduleCreate(draft: ScheduleDraft): ScheduleCreateInput {
  const {
    provider: harnessId,
    model,
    thinkingOptionId: reasoningId,
    permissionId,
    options,
  } = draft;
  const systemPrompt = draft.systemPrompt.trim();
  return {
    name: draft.name.trim() || null,
    prompt: draft.prompt.trim(),
    cadence: {
      type: "cron",
      expression: normalizeCronExpression(draft.expression),
      timezone: draft.timeZone,
    },
    target: {
      type: "new-agent",
      config: {
        provider: harnessId,
        cwd: trimSlash(draft.cwd),
        isolation: draft.usesWorktree ? "worktree" : "local",
        ...(model ? { model } : {}),
        ...(reasoningId ? { thinkingOptionId: reasoningId } : {}),
        ...(permissionId ? { modeId: permissionId } : {}),
        ...(options && Object.keys(options).length > 0 ? { providerOptions: options } : {}),
        ...(systemPrompt ? { systemPrompt } : {}),
      },
    },
  };
}

export function buildScheduleUpdate(
  id: string,
  initial: ScheduleDraft,
  draft: ScheduleDraft,
): ScheduleUpdateInput | null {
  const [before, after] = [comparable(initial), comparable(draft)];
  const input: ScheduleUpdateInput = { id };
  if (after.name !== before.name) input.name = after.name || null;
  if (after.prompt !== before.prompt) input.prompt = after.prompt;
  if (after.expression !== before.expression || after.timeZone !== before.timeZone) {
    input.cadence = { type: "cron", expression: after.expression, timezone: after.timeZone };
  }
  const config: NonNullable<ScheduleUpdateInput["newAgentConfig"]> = {};
  const switched = after.provider !== before.provider;
  if (switched) config.provider = after.provider;
  for (const key of ["model", "thinkingOptionId"] as const) {
    if (switched || after[key] !== before[key]) config[key] = after[key] || null;
  }
  if (switched || after.permissionId !== before.permissionId)
    config.modeId = after.permissionId || null;
  if (switched || after.options !== before.options) config.providerOptions = draft.options;
  if (switched || after.systemPrompt !== before.systemPrompt) {
    config.systemPrompt = after.systemPrompt || null;
  }
  if (after.cwd !== before.cwd) config.cwd = after.cwd;
  if (after.usesWorktree !== before.usesWorktree) {
    config.isolation = after.usesWorktree ? "worktree" : "local";
  }
  if (Object.keys(config).length > 0) input.newAgentConfig = config;
  return Object.keys(input).length > 1 ? input : null;
}
