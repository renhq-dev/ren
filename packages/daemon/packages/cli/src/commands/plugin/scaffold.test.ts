import { exec, execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPluginCommand } from "./index.js";
import { scaffoldPluginDirectory } from "./scaffold.js";

const directories: string[] = [];
const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);
const tscPath = createRequire(import.meta.url).resolve("typescript/bin/tsc");

const pluginSdkDirectory = fileURLToPath(new URL("../../../../plugin", import.meta.url));

interface PackedArtifact {
  files: { path: string }[];
}

async function typecheckPlugin(directory: string): Promise<void> {
  const configPath = path.join(directory, "tsconfig.json");
  try {
    await execFileAsync(process.execPath, [tscPath, "--noEmit", "-p", configPath], {
      cwd: directory,
    });
  } catch (error) {
    const failure = error as { stderr?: string; stdout?: string };
    throw new Error(`${failure.stdout ?? ""}${failure.stderr ?? ""}`, { cause: error });
  }
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("plugin scaffold", () => {
  it("creates an author overview beside the manifest", async () => {
    const parent = await mkdtemp(path.join(tmpdir(), "ren-plugin-scaffold-"));
    directories.push(parent);
    const directory = path.join(parent, "hello-plugin");
    await scaffoldPluginDirectory(directory);

    const overview = await readFile(path.join(directory, "OVERVIEW.md"), "utf8");
    const comments = overview.match(/<!--[\s\S]*?-->/g) ?? [];
    expect(comments).toHaveLength(1);
    expect(overview.replace(/<!--[\s\S]*?-->/g, "").trim()).toBe("");
    expect(overview).toContain("required to list");
    expect(overview).toContain("README");
    expect(overview).toContain("choosing a plugin in ren");
    expect(overview).toContain("Length follows complexity");
    expect(overview).toContain("1. Describe what your plugin is and does");
    expect(overview).toContain("2. Explain how it works only when it is not obvious");
    expect(overview).toContain("3. Explain setup when needed");
    expect(overview).toContain("4. Explain capabilities and settings");
    expect(overview).toContain("permissions");
    expect(overview).toContain("known limits");
    expect(overview).not.toContain("This plugin entry was imported");
    const packageJson = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8"));
    expect(packageJson.files).toContain("OVERVIEW.md");
    expect(await readdir(directory)).toContain("ren-plugin.json");
  });

  it("includes the author overview and its translations in the packed npm artifact", async () => {
    const parent = await mkdtemp(path.join(tmpdir(), "ren-plugin-scaffold-"));
    directories.push(parent);
    const directory = path.join(parent, "packed-plugin");
    await scaffoldPluginDirectory(directory);
    await writeFile(path.join(directory, "OVERVIEW.zh-CN.md"), "插件概览\n");

    const { stdout } = await execAsync("npm pack --dry-run --ignore-scripts --json", {
      cwd: directory,
    });
    // npm 11 and earlier print an array of packed packages, npm 12 an object keyed by package name.
    const packed = JSON.parse(stdout) as PackedArtifact[] | Record<string, PackedArtifact>;
    const [artifact] = Object.values(packed);
    expect(artifact.files.map((file) => file.path)).toEqual(
      expect.arrayContaining(["OVERVIEW.md", "OVERVIEW.zh-CN.md", "ren-plugin.json"]),
    );
  });

  it("typechecks an RPC that uses the ren API", async () => {
    const parent = await mkdtemp(path.join(process.cwd(), ".plugin-scaffold-"));
    directories.push(parent);
    const directory = path.join(parent, "ren-api-plugin");
    await scaffoldPluginDirectory(directory);
    await mkdir(path.join(directory, "shared"));
    await Promise.all([
      writeFile(
        path.join(directory, "shared", "inspect.ts"),
        `import { defineRpc } from "@ren/plugin";
import { z } from "zod";

export const inspect = defineRpc({
  name: "inspect",
  input: z.object({}),
  output: z.object({ configured: z.boolean() }),
});
`,
      ),
      writeFile(
        path.join(directory, "server", "inspect.ts"),
        `import type { PluginHandlerContext } from "@ren/plugin/server";
import type { RpcInput } from "@ren/plugin";
import { inspect } from "../shared/inspect";

export async function inspectConfig(
  _input: RpcInput<typeof inspect>,
  { ren }: PluginHandlerContext,
) {
  return { configured: Boolean((await ren.config.get()).config) };
}
`,
      ),
      writeFile(
        path.join(directory, "index.server.ts"),
        `import type { PluginServerContext } from "@ren/plugin/server";
import { inspectConfig } from "./server/inspect";
import { inspect } from "./shared/inspect";

export default function contribute(server: PluginServerContext) {
  server.handle(inspect, inspectConfig);
  return () => {};
}
`,
      ),
    ]);

    await expect(typecheckPlugin(directory)).resolves.toBeUndefined();
  }, 20_000);

  it("refuses to write into a non-empty directory", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "ren-plugin-scaffold-"));
    directories.push(directory);
    await writeFile(path.join(directory, "notes.txt"), "keep me");

    await expect(scaffoldPluginDirectory(directory, { id: "hello-plugin" })).rejects.toThrow(
      "Plugin directory must be empty",
    );
    expect(await readFile(path.join(directory, "notes.txt"), "utf8")).toBe("keep me");
  });

  it("creates a server project that typechecks standalone", { timeout: 60_000 }, async () => {
    const parent = await mkdtemp(path.join(process.cwd(), ".plugin-scaffold-"));
    directories.push(parent);
    const directory = path.join(parent, "server-plugin");

    await scaffoldPluginDirectory(directory);

    const entries = await readdir(directory);
    expect(entries.sort()).toEqual([
      ".gitignore",
      "OVERVIEW.md",
      "index.server.ts",
      "package.json",
      "ren-plugin.json",
      "server",
      "tsconfig.json",
    ]);

    const config = JSON.parse(await readFile(path.join(directory, "tsconfig.json"), "utf8")) as {
      compilerOptions: { lib: string[]; types: string[]; jsx?: string };
      include: string[];
    };
    expect(config.compilerOptions.lib).toEqual(["ES2023"]);
    expect(config.compilerOptions.types).toEqual(["node"]);
    expect(config.compilerOptions.jsx).toBeUndefined();
    expect(config.include).toEqual(["**/*.ts"]);

    const cliPackageJson = JSON.parse(
      await readFile(new URL("../../../package.json", import.meta.url), "utf8"),
    ) as { version: string };
    expect(
      JSON.parse(await readFile(path.join(directory, "ren-plugin.json"), "utf8")),
    ).toMatchObject({
      id: "server-plugin",
      requirements: { ren: `>=${cliPackageJson.version}` },
    });
    expect(JSON.parse(await readFile(path.join(directory, "package.json"), "utf8"))).toEqual({
      name: "server-plugin",
      private: true,
      version: "0.0.0",
      files: [
        "ren-plugin.json",
        "OVERVIEW.md",
        "OVERVIEW.*.md",
        "index.server.ts",
        "server/",
        "shared/",
      ],
      scripts: { typecheck: "tsc --noEmit" },
      devDependencies: {
        "@ren/plugin": `file:${pluginSdkDirectory}`,
        "@types/node": "^20.9.0",
        typescript: "^5.9.3",
        zod: "^4.4.3",
      },
    });
    expect(await readFile(path.join(directory, ".gitignore"), "utf8")).toBe("node_modules/\n");

    await expect(typecheckPlugin(directory)).resolves.toBeUndefined();

    await writeFile(
      path.join(directory, "server", "node-builtins.ts"),
      `import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export async function hashFile(filePath: string) {
  return createHash("sha256").update(await readFile(filePath)).digest("hex");
}
`,
    );
    await expect(typecheckPlugin(directory)).resolves.toBeUndefined();
  });

  it("accepts a custom ID on ren-daemon plugin init", async () => {
    const parent = await mkdtemp(path.join(tmpdir(), "ren-plugin-scaffold-"));
    directories.push(parent);
    const directory = path.join(parent, "cli-server-plugin");
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await createPluginCommand().parseAsync(
        ["init", directory, "--id", "custom-server-plugin", "--json"],
        { from: "user" },
      );
    } finally {
      stdout.mockRestore();
    }

    const manifest = JSON.parse(
      await readFile(path.join(directory, "ren-plugin.json"), "utf8"),
    ) as { id: string };
    expect(manifest.id).toBe("custom-server-plugin");
  });
});
