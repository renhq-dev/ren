declare const __REN_VERSION__: string;
declare const __REN_BUNDLE_MANIFEST__: import("./lib/platform/bundleManifest").BundleManifest;

declare module "solid-js/dist/dev.js" {
  export * from "solid-js";
}

declare module "jsdom";
