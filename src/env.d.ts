import type { BundleManifest } from "./lib/platform/bundleManifest";
import type { CurrentReleaseNotes } from "./lib/platform/changelog";

declare global {
  const __REN_VERSION__: string;
  const __REN_BUNDLE_MANIFEST__: BundleManifest;
  const __REN_WHATS_NEW__: CurrentReleaseNotes | null;
}
