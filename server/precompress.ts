import zlib from "node:zlib";
import { BUNDLE_MANIFEST_FILE } from "../src/lib/platform/bundleManifest.ts";

export const PRECOMPRESS_EXT_RE = /\.(?:js|mjs|css|html|svg|json|webmanifest)$/i;
export const PRECOMPRESS_MIN_BYTES = 1024;
export const PRECOMPRESS_GZIP_LEVEL = 9;

const PRECOMPRESS_EXCLUDED_FILES = new Set(["index.html", BUNDLE_MANIFEST_FILE]);
const PRECOMPRESSED_SIDECAR_RE = /\.(?:br|gz)$/i;

export function createPrecompressBrotliOptions(sizeHint: number): zlib.BrotliOptions {
  return {
    params: {
      [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
      [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: sizeHint,
    },
  };
}

export function normalizeDistRelPath(relPath: string): string {
  return relPath.replaceAll("\\", "/").replace(/^\/+/, "");
}

export function isPrecompressibleAsset(relPath: string): boolean {
  const normalized = normalizeDistRelPath(relPath);
  if (!normalized || PRECOMPRESS_EXCLUDED_FILES.has(normalized)) return false;
  return PRECOMPRESS_EXT_RE.test(normalized);
}

export function isPrecompressedSidecarPath(pathname: string): boolean {
  return PRECOMPRESSED_SIDECAR_RE.test(pathname);
}
