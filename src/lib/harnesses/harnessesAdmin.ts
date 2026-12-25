import { safeHttpUrl } from "./acpHarnesses";
import { compareHarnesses } from "./harnesses";
import { formatHarnessLabel } from "./models";
import type { AdminClient, RenDaemonClient } from "../daemon/daemon";

type HarnessEntry = Awaited<
  ReturnType<RenDaemonClient["providers"]["snapshot"]>
>["entries"][number];
type HarnessInstallation = NonNullable<
  Awaited<ReturnType<AdminClient["inspectProviderInstallation"]>>["installation"]
>;
type HarnessUpdateCheck = NonNullable<
  Awaited<ReturnType<AdminClient["checkProviderUpdates"]>>["updateCheck"]
>;

export interface Harness {
  provider: string;
  label: string;
  status: HarnessEntry["status"];
  authStatus?: HarnessEntry["authStatus"];
  enabled: boolean;
  error: string | null;
  modelCount: number;
  description?: string;
  docsUrl?: string;
  iconSvg?: string;
}

export interface HarnessDetail {
  installation: HarnessInstallation | null;
  updateCheck: HarnessUpdateCheck | null;
}

export interface Fact {
  label: string;
  value: string;
  detail?: string;
  tooltip?: string;
  mono?: boolean;
  danger?: boolean;
}

type HarnessPlacement = "list" | "not_installed" | "unavailable";
type HarnessTone = "muted" | "notable" | "danger";

export function normalizeHarnesses(
  entries: readonly HarnessEntry[],
  previous: readonly Harness[],
): Harness[] {
  const known = new Map(previous.map((harness) => [harness.provider, harness]));
  return entries
    .map((entry) => {
      const prev = known.get(entry.provider);
      const checking = entry.status === "loading" && prev !== undefined;
      const authStatus = checking ? prev.authStatus : entry.authStatus;
      return {
        provider: entry.provider,
        label: formatHarnessLabel(entry.provider, entry.label),
        status: checking ? prev.status : entry.status,
        ...(authStatus ? { authStatus } : {}),
        enabled: entry.enabled,
        error: (checking ? prev.error : entry.error?.trim()) || null,
        modelCount: entry.models?.length ?? (checking ? prev.modelCount : 0),
        ...(entry.description?.trim() ? { description: entry.description.trim() } : {}),
        ...(entry.docsUrl?.trim() ? { docsUrl: entry.docsUrl.trim() } : {}),
        ...(entry.iconSvg ? { iconSvg: entry.iconSvg } : {}),
      };
    })
    .slice()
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
): string | null {
  return (
    harnesses
      .filter((harness) => isActiveHarness(harness) && failures.has(harness.provider))
      .map((harness) => `Couldn't check ${harness.label}. ${failures.get(harness.provider)}`)
      .join("\n") || null
  );
}

function installedVersion(detail: HarnessDetail | undefined): string | null {
  const inspection = detail?.installation?.inspection;
  return (inspection?.status === "installed" && inspection.version?.trim()) || null;
}

function describeStatus(harness: Harness, detail: HarnessDetail | undefined): string | null {
  if (!harness.enabled) return null;
  if (harness.status === "ready") return "Ready";
  if (harness.status === "loading") return "Checking…";
  if (harness.status === "error") return "Not working";
  return detail?.installation?.inspection?.status === "not_installed"
    ? "Not installed"
    : "Unavailable";
}

function count(total: number, noun: string): string {
  return `${total} ${noun}${total === 1 ? "" : "s"}`;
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
): { text: string | null; tone: HarnessTone } {
  if (!isActiveHarness(harness)) return { text: describeStatus(harness, detail), tone: "muted" };
  if (harness.status === "error") return { text: harness.error ?? "Not working", tone: "danger" };
  if (updating) return { text: "Updating…", tone: "notable" };
  if (canUpdateHarness(detail)) {
    const next = nextHarnessVersion(detail);
    return { text: next ? `${next} available` : "Update available", tone: "notable" };
  }
  if (harness.status === "loading") return { text: "Checking…", tone: "muted" };
  const version = installedVersion(detail);
  const models = harness.modelCount > 0 ? count(harness.modelCount, "model") : null;
  const accounts = accountCount > 1 ? count(accountCount, "account") : null;
  return { text: [version, models, accounts].filter(Boolean).join(", ") || "Ready", tone: "muted" };
}

export function describeHarnessVersion(detail: HarnessDetail | undefined): {
  current: string;
  next: string | null;
  note: string | null;
} {
  if (detail?.installation?.inspection?.status === "not_installed") {
    return { current: "Not installed", next: null, note: null };
  }
  const current = installedVersion(detail) ?? "Unknown";
  const status = detail?.updateCheck?.status;
  const next = nextHarnessVersion(detail);
  return {
    current,
    next,
    note:
      status === "current"
        ? "Up to date"
        : status === "available" && !next
          ? "Update available"
          : null,
  };
}

export function describeHarnessModels(harness: Harness): string | null {
  return harness.modelCount > 0 ? `${harness.modelCount} available` : null;
}

export function describeHarnessProblems(
  harness: Harness,
  detail: HarnessDetail | undefined,
): string[] {
  const problems: string[] = [];
  if (harness.status === "error") {
    problems.push(
      harness.error
        ? `${harness.label} isn't working. ${harness.error}`
        : `${harness.label} isn't working.`,
    );
  }
  const check = detail?.updateCheck;
  if (check?.status === "error") problems.push(`Couldn't check for updates. ${check.message}`);
  return problems;
}
