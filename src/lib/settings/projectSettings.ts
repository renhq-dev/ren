import type { RenProject } from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import {
  buildParentHarnessByAccountId,
  hostDisabledBaseHarnesses,
  resolveAccountTag,
} from "../harnesses/accountRegistry";
import { groupCatalogByParent, type AlternateAccount } from "../harnesses/harnessAccounts";
import {
  formatBaseHarnessLabel,
  formatHarnessLabel,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import { shortDisplayPath } from "../locations/locationCatalog";
import type { Profile } from "../harnesses/profiles";
import type { SelectGroup, SelectOption } from "../interaction/select";
import type { ProjectDefault } from "@ren/protocol/ren/sidebar";

type WriteInput = Parameters<DaemonClient["writeProjectConfig"]>[0];
export type ProjectConfig = WriteInput["config"];
export type ProjectConfigRevision = NonNullable<WriteInput["expectedRevision"]>;
type ReadResult = Awaited<ReturnType<DaemonClient["readProjectConfig"]>>;
type ProjectConfigError = Extract<ReadResult, { ok: false }>["error"];

type SetupKind = "string" | "array" | "missing";

export interface ProjectConfigSnapshot {
  config: ProjectConfig | null;
  revision: ProjectConfigRevision | null;
}

export type ProjectConfigResult =
  | ({ ok: true } & ProjectConfigSnapshot)
  | { ok: false; error: ProjectConfigError };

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
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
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
  return kind === "array" || steps.length > 1 ? steps : steps[0];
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
      return "This project is no longer on the host.";
    case "invalid_project_config":
      return "ren.json in this project isn't valid, so ren can't change it. Fix it in the repository first.";
    case "stale_project_config":
      return "ren.json changed on the host. Save again to apply your edit to the new version.";
    case "write_failed":
      return "Couldn't write ren.json.";
    default:
      return error satisfies never;
  }
}

export function describeRemoval(input: { threads: number; isGit: boolean }): string {
  const { threads, isGit } = input;
  const effects = [
    ...(threads > 0 ? [`archives its ${threads === 1 ? "1 thread" : `${threads} threads`}`] : []),
    ...(isGit ? ["deletes the worktrees ren manages for it"] : []),
    "stops its terminals",
  ];
  const list =
    effects.length < 3
      ? effects.join(" and ")
      : `${effects.slice(0, -1).join(", ")}, and ${effects.at(-1)}`;
  const kept = isGit ? "Its main checkout stays on disk." : "Its directory stays on disk.";
  return `Removing it ${list}. ${kept}`;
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
  kind: "global" | "profile" | "harness";
  harnessId?: string;
  model?: string | null;
  accountLabel?: string;
}

export function encodeProjectDefault(value: ProjectDefault | null | undefined): string {
  if (!value) return "";
  return value.kind === "profile" ? `profile:${value.profileId}` : `harness:${value.provider}`;
}

export function decodeProjectDefault(raw: string): ProjectDefault | null {
  if (raw.startsWith("profile:")) {
    const profileId = raw.slice(8).trim();
    return profileId ? { kind: "profile", profileId } : null;
  }
  if (raw.startsWith("harness:")) {
    const harnessId = raw.slice(8).trim();
    return harnessId ? { kind: "harness", provider: harnessId } : null;
  }
  return null;
}

export function buildProjectDefaultOptions(input: {
  harnesses: readonly HarnessCatalogEntry[];
  profiles: readonly Profile[];
  accounts: readonly AlternateAccount[];
  current: ProjectDefault | null | undefined;
}): { options: ProjectDefaultOption[]; groups: SelectGroup[] | undefined } {
  const parentHarnessByAccountId = buildParentHarnessByAccountId(input.accounts);
  const grouped = groupCatalogByParent(input.harnesses, parentHarnessByAccountId, input.accounts);
  const hasProfiles = input.profiles.length > 0;
  const options: ProjectDefaultOption[] = [{ value: "", label: "Last used", kind: "global" }];

  for (const profile of input.profiles) {
    options.push({
      value: `profile:${profile.id}`,
      label: profile.name,
      group: "profiles",
      kind: "profile",
      harnessId: profile.provider,
      model: profile.model,
    });
  }

  for (const parent of grouped) {
    const multiple = parent.accounts.length > 1;
    for (const account of parent.accounts) {
      const tagged = multiple || !account.isDefault;
      options.push({
        value: `harness:${account.harnessId}`,
        label: parent.label,
        ...(tagged ? { accountLabel: account.label, keywords: account.label } : {}),
        ...(hasProfiles ? { group: "harnesses" } : {}),
        kind: "harness",
        harnessId: account.harnessId,
      });
    }
  }

  const currentVal = encodeProjectDefault(input.current);
  if (currentVal && !options.some((opt) => opt.value === currentVal) && input.current) {
    if (input.current.kind === "profile") {
      options.push({
        value: currentVal,
        label: "Removed profile",
        ...(hasProfiles ? { group: "profiles" } : {}),
        kind: "profile",
      });
    } else {
      const harnessId = input.current.provider;
      const accountLabel = resolveAccountTag(
        harnessId,
        input.accounts,
        hostDisabledBaseHarnesses(input.harnesses, input.accounts),
      );
      options.push({
        value: currentVal,
        label: accountLabel
          ? formatBaseHarnessLabel(harnessId, undefined, parentHarnessByAccountId)
          : formatHarnessLabel(harnessId, undefined, parentHarnessByAccountId),
        ...(accountLabel ? { accountLabel, keywords: accountLabel } : {}),
        ...(hasProfiles ? { group: "harnesses" } : {}),
        kind: "harness",
        harnessId,
      });
    }
  }

  const groups: SelectGroup[] | undefined = hasProfiles
    ? [
        { id: "profiles", label: "Profiles" },
        { id: "harnesses", label: "Harnesses" },
      ]
    : undefined;

  return { options, groups };
}
