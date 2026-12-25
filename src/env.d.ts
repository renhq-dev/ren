import type { BundleManifest } from "./lib/platform/bundleManifest";
import type { ReleaseMetadata } from "./lib/platform/changelog";

declare global {
  const __REN_VERSION__: string;
  const __REN_BUNDLE_MANIFEST__: BundleManifest;
  const __REN_WHATS_NEW_META__: ReleaseMetadata | null;
}
