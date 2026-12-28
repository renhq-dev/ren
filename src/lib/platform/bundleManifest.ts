import { isRecord } from "../../../packages/daemon/packages/protocol/src/ren/records.ts";

const MIN_NATIVE_API = 1;

export const BUNDLE_MANIFEST_FILE = "manifest.json";

export interface BundleManifest {
  bundleId: string;
  builtAt: string;
  minNativeApi: number;
  appVersion: string;
}

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

export function parseBundleManifest(value: unknown): BundleManifest | null {
  if (!isRecord(value)) return null;
  const { bundleId, builtAt, minNativeApi, appVersion } = value;
  if (!isText(bundleId) || !isText(builtAt) || !isText(appVersion)) return null;
  if (typeof minNativeApi !== "number" || !Number.isInteger(minNativeApi) || minNativeApi < 1)
    return null;
  return { bundleId, builtAt, minNativeApi, appVersion };
}

export function createBundleManifest(input: {
  revision: string | null;
  appVersion: string;
  now: Date;
  nonce: string;
}): BundleManifest {
  const stamp = input.now.getTime().toString(36);
  return {
    bundleId: `${input.revision || "local"}-${stamp}${input.nonce}`,
    builtAt: input.now.toISOString(),
    minNativeApi: MIN_NATIVE_API,
    appVersion: input.appVersion,
  };
}
