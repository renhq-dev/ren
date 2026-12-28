import type { RenProject } from "@ren/client";
import type { ProjectConfig, ProjectConfigError, ProjectConfigSnapshot } from "../daemon/projects";
import { hostDisabledBaseHarnesses, resolveAccountTag } from "../harnesses/accountRegistry";
import type { AlternateAccount } from "../harnesses/harnessAccounts";
import type { HarnessCatalogEntry } from "../harnesses/models";
import { shortDisplayPath } from "../locations/locationCatalog";
import type { Profile } from "../harnesses/profiles";
import type { SelectOption } from "../interaction/select";
import { t } from "../i18n/runtime";
import type { ProjectDefault } from "@ren/protocol/ren/sidebar";

export type { ProjectConfig, ProjectConfigSnapshot };

type SetupKind = "string" | "array" | "missing";

export interface SetupCommand {
  text: string;
  kind: SetupKind;
  editable: boolean;
}

export interface ProjectRow {
  projectId: string;
  name: string;
  customName: string | null;
  rootPath: string;
  path: string;
  isGit: boolean;
  defaultBaseBranch: string;
}

export function toProjectRows(projects: readonly RenProject[]): ProjectRow[] {
  return projects
    .map((project) => ({
      projectId: project.projectId,
      name: project.projectDisplayName,
      customName: project.projectCustomName?.trim() || null,
      rootPath: project.projectRootPath,
      path: shortDisplayPath(project.projectRootPath),
      isGit: project.projectKind === "git",
      defaultBaseBranch: project.projectDefaultBaseBranch ?? "",
    }))
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
        a.projectId.localeCompare(b.projectId),
    );
}

export function readSetupCommand(config: ProjectConfig | null): SetupCommand {
  const setup = config?.worktree?.setup;
  if (typeof setup === "string") return { text: setup, kind: "string", editable: true };
  if (Array.isArray(setup)) {
    return {
      text: setup.join("\n"),
      kind: "array",
      editable: setup.every((step) => !step.includes("\n")),
    };
  }
  return { text: "", kind: "missing", editable: true };
}

function setupValue(text: string, kind: SetupKind): string | string[] | null {
  if (!text.trim()) return null;
  if (kind === "string") return text;
  const steps = text
    .split("\n")
    .map((step) => step.trim())
    .filter(Boolean);
  return kind === "array" || steps.length > 1 ? steps : (steps[0] ?? null);
}

export function rebaseSetupCommand(
  draft: string,
  saved: SetupCommand | null,
  remote: SetupCommand,
): { draft: string; saved: SetupCommand } {
  if (saved === null || sameSetupCommand(draft, saved))
    return { draft: remote.text, saved: remote };
  return { draft, saved: { ...saved, editable: true } };
}

export function writeSetupCommand(
  config: ProjectConfig | null,
  text: string,
  kind: SetupKind,
): ProjectConfig {
  const value = setupValue(text, kind);
  const worktree = { ...config?.worktree };
  if (value === null) delete worktree.setup;
  else worktree.setup = value;
  const next: ProjectConfig = { ...config };
  if (Object.keys(worktree).length === 0) delete next.worktree;
  else next.worktree = worktree;
  return next;
}

export function sameSetupCommand(text: string, saved: SetupCommand): boolean {
  if (!saved.editable) return true;
  return (
    JSON.stringify(setupValue(text, saved.kind)) ===
    JSON.stringify(setupValue(saved.text, saved.kind))
  );
}

export function nextCustomName(row: Pick<ProjectRow, "name" | "customName">, raw: string) {
  const name = raw.trim();
  if (name === (row.customName ?? row.name)) return undefined;
  return name || null;
}

export function describeConfigError(error: ProjectConfigError): string {
  switch (error.code) {
    case "project_not_found":
      return t("settings.projects.configError.notFound");
    case "invalid_project_config":
      return t("settings.projects.configError.invalid");
    case "stale_project_config":
      return t("settings.projects.configError.stale");
    case "write_failed":
      return t("settings.projects.configError.writeFailed");
    default:
      return error satisfies never;
  }
}

export function describeRemoval(input: { threads: number; isGit: boolean }): string {
  const { threads, isGit } = input;
  if (isGit) {
    return threads > 0
      ? t("settings.projects.removeWarning.gitWithThreads", { count: threads })
      : t("settings.projects.removeWarning.git");
  }
  return threads > 0
    ? t("settings.projects.removeWarning.dirWithThreads", { count: threads })
    : t("settings.projects.removeWarning.dir");
}

export function guardAddProject(
  reason: "escape" | "close",
  flow: { busy: () => boolean; back: () => void },
): boolean {
  if (flow.busy()) return true;
  if (reason !== "escape") return false;
  flow.back();
  return true;
}

export interface ProjectDefaultOption extends SelectOption {
  profile?: Profile;
  accountLabel?: string | null;
}

export function buildProjectDefaultOptions(input: {
  harnesses: readonly HarnessCatalogEntry[];
  profiles: readonly Profile[];
  accounts: readonly AlternateAccount[];
  current: ProjectDefault | null;
}): ProjectDefaultOption[] {
  const disabled = hostDisabledBaseHarnesses(input.harnesses, input.accounts);
  const options: ProjectDefaultOption[] = [
    { value: "", label: t("settings.projects.default.lastUsed") },
  ];
  for (const profile of input.profiles) {
    const accountLabel = resolveAccountTag(profile.provider, input.accounts, disabled);
    options.push({
      value: profile.id,
      label: profile.name,
      profile,
      accountLabel,
      ...(accountLabel ? { keywords: accountLabel } : {}),
    });
  }
  const current = input.current?.profileId;
  if (current && !options.some((option) => option.value === current)) {
    options.push({ value: current, label: t("settings.projects.default.removedProfile") });
  }
  return options;
}
