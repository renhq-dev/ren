declare const __REN_VERSION__: string;
declare const __REN_BUNDLE_MANIFEST__: import("./lib/platform/bundleManifest").BundleManifest;
declare const __REN_WHATS_NEW__: import("./lib/platform/changelog").CurrentReleaseNotes | null;

declare module "solid-js/dist/dev.js" {
  export * from "solid-js";
}

declare module "jsdom";
