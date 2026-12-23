import { execFile, fork, type ForkOptions } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import {
  PluginCompiler,
  compilePlugin,
  compileDirectoryPlugin,
} from "./compiler.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) =>
        rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
      ),
  );
});

async function createSplitPlugin(): Promise<{ directory: string; server: string }> {
  // Keep the platform's original spelling (including Windows short names) in symlink
  // targets. Only diagnostic expectations use canonical paths.
  const directory = await mkdtemp(path.join(tmpdir(), "ren-plugin-compiler-"));
  temporaryDirectories.push(directory);
  await Promise.all([
    mkdir(path.join(directory, "client")),
    mkdir(path.join(directory, "server")),
    mkdir(path.join(directory, "shared")),
  ]);
  const server = path.join(directory, "index.server.ts");
  await Promise.all([
    writeFile(
      path.join(directory, "shared", "labels.ts"),
      `export const label = "Server contribution";`,
    ),
    writeFile(
      path.join(directory, "client", "surface.tsx"),
      `import { Text } from "react-native";
import { label } from "../shared/labels";
export function Surface() { return <Text>{label}</Text>; }`,
    ),
    writeFile(
      path.join(directory, "server", "handler.ts"),
      `import { label } from "../shared/labels";
export function handler() { return { label }; }`,
    ),
    writeFile(
      server,
      `import { handler } from "./server/handler";
export default function contribute(server) {
  server.handle({ name: "probe" }, handler);
  return () => undefined;
}`,
    ),
  ]);
  return { directory, server };
}

describe("plugin runtime entries", () => {
  it("builds the same server bundle from unrelated launch directories", async () => {
    const { directory, server } = await createSplitPlugin();
    const launchDirectory = path.join(directory, "unrelated", "cli");
    await mkdir(launchDirectory, { recursive: true });

    const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
    const compiler = new URL("./compiler.ts", import.meta.url).href;
    const script = `
      const { compilePlugin } = await import(${JSON.stringify(compiler)});
      process.stdout.write(await compilePlugin(process.argv[1]));
    `;
    const args = ["--import", tsx, "--input-type=module", "--eval", script, server];
    const run = promisify(execFile);
    const [fromPlugin, fromUnrelated] = await Promise.all([
      run(process.execPath, args, { cwd: directory }),
      run(process.execPath, args, { cwd: launchDirectory }),
    ]);

    expect(fromPlugin.stdout).toContain("Server contribution");
    expect(fromUnrelated.stdout).toBe(fromPlugin.stdout);
  }, 15_000);

  it("still requires local dependencies for protocol runtime imports", async () => {
    const entries = await createSplitPlugin();
    await writeFile(
      entries.server,
      'import { TOOL_CALL_ICON_NAMES } from "@ren/protocol/agent-types"; export default () => TOOL_CALL_ICON_NAMES;',
    );

    await expect(compilePlugin(entries.server)).rejects.toThrow(
      'Could not resolve "@ren/protocol/agent-types"',
    );
  });

  it.each(["main", "module"])(
    "builds a dependency that declares only %s",
    async (field) => {
      const entries = await createSplitPlugin();
      const dependency = path.join(entries.directory, "node_modules/legacy-entry");
      await mkdir(dependency, { recursive: true });
      await writeFile(
        path.join(dependency, "package.json"),
        JSON.stringify({ name: "legacy-entry", [field]: "lib/entry.js" }),
      );
      await mkdir(path.join(dependency, "lib"));
      await writeFile(
        path.join(dependency, "lib/entry.js"),
        'exports.label = "legacy entry contribution";',
      );
      await writeFile(
        path.join(entries.directory, "shared/labels.ts"),
        'import { label } from "legacy-entry"; export { label };',
      );

      await expect(compilePlugin(entries.server)).resolves.toContain("legacy entry contribution");
    },
  );

  it("imports an SVG file from a runtime directory as its markup", async () => {
    const entries = await createSplitPlugin();
    const svg = '<svg viewBox="0 0 24 24"><path d="M4 4h16v16H4z" /></svg>';
    await writeFile(path.join(entries.directory, "server", "icon.svg"), svg);
    await writeFile(entries.server, 'export { default } from "./server/icon.svg";');
    const bundle = await compilePlugin(entries.server);
    expect(new Function(`return ${bundle}`)()(() => undefined).default).toBe(svg);
  });
});

it("preserves esbuild diagnostics across the compiler boundary", async () => {
  const { server } = await createSplitPlugin();
  await writeFile(server, "export default function contribute( {");
  const error = await compilePlugin(server).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({
    name: "Error",
    message: expect.stringContaining("Expected identifier but found end of file"),
    errors: [
      expect.objectContaining({
        text: "Expected identifier but found end of file",
        location: expect.objectContaining({
          line: 1,
          lineText: "export default function contribute( {",
        }),
      }),
    ],
    warnings: [],
  });
  // A failed task does not poison the next build.
  await writeFile(server, 'export default () => "recovered";');
  await expect(compilePlugin(server)).resolves.toContain("recovered");
});

it("preserves manifest validation errors across the compiler boundary", async () => {
  const { directory } = await createSplitPlugin();
  await writeFile(path.join(directory, "ren-plugin.json"), JSON.stringify({ id: 42 }));
  const error = await compileDirectoryPlugin(directory, "0.13.2").catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(ZodError);
  expect(error).toMatchObject({
    name: "ZodError",
    issues: [expect.objectContaining({ path: ["id"], code: "invalid_type" })],
  });
  await writeFile(path.join(directory, "ren-plugin.json"), "{");
  await expect(compileDirectoryPlugin(directory, "0.13.2")).rejects.toBeInstanceOf(SyntaxError);
});

it("runs the server entry of a dual plugin without reading its client entry", async () => {
  const { directory } = await createSplitPlugin();
  await writeFile(path.join(directory, "ren-plugin.json"), JSON.stringify({ id: "dual" }));
  for (const name of ["index.client.ts", "index.client.tsx"]) {
    await writeFile(path.join(directory, name), 'import "missing-ui-kit"; export default <;');
  }
  const { manifest, serverBundle } = await compileDirectoryPlugin(directory, "0.7.0");
  expect(manifest.id).toBe("dual");
  expect(serverBundle).toContain("Server contribution");
});

it.each(["index.client.ts", "index.client.tsx"])(
  "refuses a plugin whose only entry is %s",
  async (name) => {
    const { directory, server } = await createSplitPlugin();
    await rm(server);
    await writeFile(path.join(directory, "ren-plugin.json"), JSON.stringify({ id: "ui-only" }));
    await writeFile(path.join(directory, name), "export default () => () => {};");
    await expect(compileDirectoryPlugin(directory, "0.7.0")).rejects.toThrow(
      "ren runs server-only plugins and does not render plugin UI",
    );
  },
);

it("preserves filesystem error metadata for a missing entry", async () => {
  const { server } = await createSplitPlugin();
  await rm(server);
  await expect(compilePlugin(server)).rejects.toMatchObject({
    code: "ENOENT",
    errno: expect.any(Number),
    syscall: "realpath",
    path: server,
  });
});

it("forks the compiler worker with windowsHide enabled", async () => {
  const entries = await createSplitPlugin();
  const observedOptions: Array<ForkOptions | undefined> = [];
  const isolatedCompiler = new PluginCompiler((modulePath, args, options) => {
    observedOptions.push(options);
    return fork(modulePath, args, options);
  });

  const bundle = await isolatedCompiler.run({ kind: "entry", entryPath: entries.server });

  expect(bundle).toContain("Server contribution");
  expect(observedOptions).toEqual([
    expect.objectContaining({
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      windowsHide: true,
    }),
  ]);
});
