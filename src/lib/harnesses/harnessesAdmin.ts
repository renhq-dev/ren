import { safeHttpUrl } from "./acpHarnesses";
import { compareHarnesses } from "./harnesses";
import { formatHarnessLabel } from "./models";
import type { AdminClient, RenDaemonClient } from "../daemon/daemon";
import type { HostFact } from "../daemon/hostsAdmin";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";

type HarnessEntry = Awaited<
  ReturnType<RenDaemonClient["harnesses"]["snapshot"]>
>["entries"][number];
type HarnessInstallation = NonNullable<
  Awaited<ReturnType<AdminClient["inspectProviderInstallation"]>>["installation"]
>;
type HarnessUpdateCheck = NonNullable<
  Awaited<ReturnType<AdminClient["checkProviderUpdates"]>>["updateCheck"]
>;

export interface Harness extends Pick<
  HarnessEntry,
  "status" | "authStatus" | "enabled" | "description" | "docsUrl" | "iconSvg" | "signInCommand"
> {
  harnessId: string;
  label: string;
  error: string | null;
  modelCount: number;
}

export interface HarnessDetail {
  installation: HarnessInstallation | null;
  updateCheck: HarnessUpdateCheck | null;
}

export type Fact = Omit<HostFact, "id">;

type HarnessPlacement = "list" | "not_installed" | "unavailable";
type HarnessTone = "muted" | "notable" | "danger";

export function normalizeHarnesses(
  entries: readonly HarnessEntry[],
  previous: readonly Harness[],
): Harness[] {
  const known = new Map(previous.map((harness) => [harness.harnessId, harness]));
  return entries
    .map((entry) => {
      const prev = known.get(entry.provider);
      const checking =
        entry.status === "loading" && prev !== undefined && prev.enabled === entry.enabled;
      const authStatus = checking ? prev.authStatus : entry.authStatus;
      return {
        harnessId: entry.provider,
        label: formatHarnessLabel(entry.provider, entry.label),
        status: checking ? prev.status : entry.status,
        ...(authStatus ? { authStatus } : {}),
        enabled: entry.enabled,
        error: (checking ? prev.error : entry.error?.trim()) || null,
        modelCount: entry.models?.length ?? (checking ? prev.modelCount : 0),
        ...(entry.description?.trim() ? { description: entry.description.trim() } : {}),
        ...(entry.docsUrl?.trim() ? { docsUrl: entry.docsUrl.trim() } : {}),
        ...(entry.signInCommand ? { signInCommand: entry.signInCommand } : {}),
        ...(entry.iconSvg ? { iconSvg: entry.iconSvg } : {}),
      };
    })
    .sort(compareHarnesses);
}

export function sameHarness(a: Harness, b: Harness): boolean {
  return (
    a.label === b.label &&
    a.status === b.status &&
    a.authStatus === b.authStatus &&
    a.enabled === b.enabled &&
    a.error === b.error &&
    a.modelCount === b.modelCount &&
    a.description === b.description &&
    a.docsUrl === b.docsUrl &&
    a.signInCommand === b.signInCommand &&
    a.iconSvg === b.iconSvg
  );
}

export function isActiveHarness(harness: Harness): boolean {
  return harness.enabled && harness.status !== "unavailable";
}

export function needsHarnessTurnedOn(listed: readonly Harness[]): boolean {
  return listed.some((harness) => !harness.enabled) && !listed.some(isActiveHarness);
}

export function placeHarness(
  harness: Harness,
  detail: HarnessDetail | undefined,
): HarnessPlacement {
  if (harness.enabled && harness.status !== "unavailable") return "list";
  const inspection = detail?.installation?.inspection?.status;
  if (inspection === "not_installed") return "not_installed";
  return harness.enabled && inspection !== "installed" ? "unavailable" : "list";
}

export function reconcilePinnedHarnesses(
  prevIds: readonly string[],
  allHarnesses: readonly Harness[],
  rawListed: readonly Harness[],
): readonly string[] {
  const allById = new Map(allHarnesses.map((harness) => [harness.harnessId, harness]));
  const nextIds: string[] = [];
  const seen = new Set<string>();
  for (const id of prevIds) {
    if (allById.has(id) && !seen.has(id)) {
      nextIds.push(id);
      seen.add(id);
    }
  }
  for (const harness of rawListed) {
    if (!seen.has(harness.harnessId)) {
      nextIds.push(harness.harnessId);
      seen.add(harness.harnessId);
    }
  }
  return nextIds;
}

export function harnessInstallUrl(
  harness: Harness,
  detail: HarnessDetail | undefined,
): string | null {
  return safeHttpUrl(detail?.installation?.installUrl) ?? safeHttpUrl(harness.docsUrl);
}

export function canToggleHarness(harness: Harness): boolean {
  return !harness.enabled || harness.status !== "unavailable";
}

export function canUpdateHarness(detail: HarnessDetail | undefined): boolean {
  return detail?.installation?.canUpdate === true && detail.updateCheck?.status === "available";
}

export function describeFailedChecks(
  harnesses: readonly Harness[],
  failures: ReadonlyMap<string, string>,
  translator: Translator = i18n(),
): string | null {
  return (
    harnesses
      .filter((harness) => isActiveHarness(harness) && failures.has(harness.harnessId))
      .map((harness) =>
        translator.t("locations.harnesses.error.checkFailed", {
          label: harness.label,
          detail: failures.get(harness.harnessId) ?? "",
        }),
      )
      .join("\n") || null
  );
}

function installedVersion(detail: HarnessDetail | undefined): string | null {
  const inspection = detail?.installation?.inspection;
  return (inspection?.status === "installed" && inspection.version?.trim()) || null;
}

function describeStatus(
  harness: Harness,
  detail: HarnessDetail | undefined,
  translator: Translator,
): string | null {
  if (!harness.enabled) return null;
  if (harness.status === "ready") return translator.t("locations.harnesses.status.ready");
  if (harness.status === "loading") return translator.t("locations.harnesses.status.checking");
  if (harness.status === "error") return translator.t("locations.harnesses.status.notWorking");
  return detail?.installation?.inspection?.status === "not_installed"
    ? translator.t("locations.harnesses.status.notInstalled")
    : translator.t("locations.harnesses.status.unavailable");
}

function nextHarnessVersion(detail: HarnessDetail | undefined): string | null {
  const check = detail?.updateCheck;
  if (check?.status !== "available") return null;
  const versions = check.versions?.map((version) => version.trim()).filter(Boolean) ?? [];
  return versions.length === 1 ? (versions[0] ?? null) : null;
}

export function describeHarness(
  harness: Harness,
  detail: HarnessDetail | undefined,
  updating = false,
  accountCount = 1,
  translator: Translator = i18n(),
): { text: string | null; tone: HarnessTone } {
  if (!isActiveHarness(harness)) {
    return { text: describeStatus(harness, detail, translator), tone: "muted" };
  }
  if (harness.status === "error") {
    return {
      text: harness.error ?? translator.t("locations.harnesses.status.notWorking"),
      tone: "danger",
    };
  }
  if (updating)
    return { text: translator.t("locations.harnesses.status.updating"), tone: "notable" };
  if (canUpdateHarness(detail)) {
    const next = nextHarnessVersion(detail);
    return {
      text: next
        ? translator.t("locations.harnesses.status.versionAvailable", { version: next })
        : translator.t("locations.harnesses.status.updateAvailable"),
      tone: "notable",
    };
  }
  if (harness.status === "loading") {
    return { text: translator.t("locations.harnesses.status.checking"), tone: "muted" };
  }
  const version = installedVersion(detail);
  const models =
    harness.modelCount > 0
      ? translator.t("locations.harnesses.modelCount", { count: harness.modelCount })
      : null;
  const accounts =
    accountCount > 1
      ? translator.t("locations.harnesses.accountCount", { count: accountCount })
      : null;
  return {
    text:
      [version, models, accounts].filter(Boolean).join(", ") ||
      translator.t("locations.harnesses.status.ready"),
    tone: "muted",
  };
}

export function describeHarnessVersion(
  detail: HarnessDetail | undefined,
  translator: Translator = i18n(),
): {
  current: string;
  next: string | null;
  note: string | null;
} {
  if (detail?.installation?.inspection?.status === "not_installed") {
    return {
      current: translator.t("locations.harnesses.status.notInstalled"),
      next: null,
      note: null,
    };
  }
  const current = installedVersion(detail) ?? translator.t("locations.harnesses.status.unknown");
  const status = detail?.updateCheck?.status;
  const next = nextHarnessVersion(detail);
  return {
    current,
    next,
    note:
      status === "current"
        ? translator.t("locations.harnesses.status.upToDate")
        : status === "available" && !next
          ? translator.t("locations.harnesses.status.updateAvailable")
          : null,
  };
}

export function describeHarnessModels(
  harness: Harness,
  translator: Translator = i18n(),
): string | null {
  return harness.modelCount > 0
    ? translator.t("locations.harnesses.modelsAvailable", { count: harness.modelCount })
    : null;
}

export function describeHarnessProblems(
  harness: Harness,
  detail: HarnessDetail | undefined,
  translator: Translator = i18n(),
): string[] {
  const problems: string[] = [];
  if (harness.status === "error") {
    problems.push(
      harness.error
        ? translator.t("locations.harnesses.error.notWorkingDetail", {
            label: harness.label,
            detail: harness.error,
          })
        : translator.t("locations.harnesses.error.notWorking", { label: harness.label }),
    );
  }
  const check = detail?.updateCheck;
  if (check?.status === "error") {
    problems.push(
      translator.t("locations.harnesses.error.checkUpdatesFailed", { detail: check.message }),
    );
  }
  return problems;
}
