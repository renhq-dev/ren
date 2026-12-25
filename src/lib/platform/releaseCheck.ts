import { isRecord } from "../records.ts";

export const RELEASE_CHECK_URL = "/api/release-check";
export const UPDATE_COMMAND = "ren update";

export interface ReleaseCheck {
  latestVersion: string | null;
  checkedAt: number | null;
  disabled?: true;
  notPublished?: true;
  error?: string;
}

const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function versionParts(version: string): number[] | null {
  return RELEASE_VERSION.exec(version)?.slice(1).map(Number) ?? null;
}

export function readReleaseVersion(value: unknown): string | null {
  return typeof value === "string" && RELEASE_VERSION.test(value) ? value : null;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const next = versionParts(candidate);
  const base = versionParts(current);
  if (!next || !base) return false;
  for (let i = 0; i < next.length; i++) {
    const a = next.at(i);
    const b = base.at(i);
    if (a === undefined || b === undefined) return false;
    if (a !== b) return a > b;
  }
  return false;
}

export function parseReleaseCheck(value: unknown): ReleaseCheck | null {
  if (!isRecord(value)) return null;
  const latestVersion = readReleaseVersion(value.latestVersion);
  if (value.latestVersion !== null && latestVersion === null) return null;
  const { checkedAt } = value;
  if (checkedAt !== null && (typeof checkedAt !== "number" || !Number.isFinite(checkedAt)))
    return null;
  return {
    latestVersion,
    checkedAt,
    ...(value.disabled === true && { disabled: true }),
    ...(value.notPublished === true && { notPublished: true }),
    ...(typeof value.error === "string" && { error: value.error }),
  };
}
