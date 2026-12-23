import { stat } from "node:fs/promises";
import { readPluginManifest } from "./manifest.js";
import { assertPluginCompatibility } from "@ren/protocol/plugin-requirements";
import { realpathSync } from "node:fs";
import path from "node:path";
import { loadEsbuild, SERVER_HOST_MODULES } from "./compiler-esbuild.js";

function wrapCommonJsBundle(code: string): string {
  return `(function(require) {\nconst module = { exports: {} };\nconst exports = module.exports;\n${code}\nreturn module.exports;\n})`;
}

export async function compilePlugin(entryPath: string): Promise<string> {
  const { build } = loadEsbuild();
  const pluginDirectory = realpathSync.native(path.dirname(entryPath));
  const result = await build({
    // Keep esbuild's resolver independent of the daemon's launch directory.
    absWorkingDir: pluginDirectory,
    entryPoints: [realpathSync.native(entryPath)],
    bundle: true,
    format: "cjs",
    jsx: "automatic",
    // `import icon from "./icon.svg"` yields the markup for an inline `{ svg }` icon.
    loader: { ".svg": "text" },
    platform: "node",
    target: "node20",
    external: SERVER_HOST_MODULES,
    logLevel: "silent",
    treeShaking: true,
    write: false,
  });
  const output = result.outputFiles[0]?.text;
  if (!output) throw new Error("Plugin server compilation produced no output");
  return wrapCommonJsBundle(output);
}

const CLIENT_ENTRY_FILENAMES = ["index.client.ts", "index.client.tsx"] as const;
const SERVER_ENTRY_FILENAMES = ["index.server.ts", "index.server.tsx"] as const;

async function findEntry(directory: string, filenames: readonly string[]): Promise<string | null> {
  for (const filename of filenames) {
    const filePath = path.join(directory, filename);
    const info = await stat(filePath).catch(() => null);
    if (info?.isFile()) return filePath;
  }
  return null;
}

async function resolveServerEntry(directory: string): Promise<string> {
  const server = await findEntry(directory, SERVER_ENTRY_FILENAMES);
  if (server) return server;
  if (await findEntry(directory, CLIENT_ENTRY_FILENAMES)) {
    throw new Error(
      `This plugin only has a client entry. ren runs server-only plugins and does not render plugin UI: expected ${SERVER_ENTRY_FILENAMES.join(" or ")} in ${directory}`,
    );
  }
  const legacyEntry = await findEntry(directory, ["index.ts", "index.tsx"]);
  if (legacyEntry) {
    throw new Error(
      "This plugin was made for an older version of ren and cannot run on ren v0.8. Ask its author to update it. Plugin authors can follow the migration guide: https://paseo.sh/docs/plugins/migration",
    );
  }
  throw new Error(
    `Plugin entry point is missing: expected ${SERVER_ENTRY_FILENAMES.join(" or ")} in ${directory}`,
  );
}

export async function compileDirectoryPlugin(
  directory: string,
  version: string,
  builtinId?: string,
) {
  const manifest = await readPluginManifest(directory);
  if (builtinId !== undefined && manifest.id !== builtinId) {
    throw new Error(`Built-in plugin ${builtinId} has manifest ID ${manifest.id}`);
  }
  assertPluginCompatibility({ ...manifest, version });
  return { serverBundle: await compilePlugin(await resolveServerEntry(directory)), manifest };
}
