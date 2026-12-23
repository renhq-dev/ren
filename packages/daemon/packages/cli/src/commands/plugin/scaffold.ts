import { mkdir, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { PluginIdSchema } from "@ren/protocol/messages";
import { resolveCliVersion } from "../../version.js";

const OVERVIEW = `<!--
OVERVIEW.md is required to list your plugin in the registry. Keep it beside
ren-plugin.json in your repository at the pinned commit and in your npm package.
Replace this comment with useful facts before publishing.

This overview is for people choosing a plugin in ren. README assumes a GitHub
audience and includes technical details, installation instructions, and badges.
Long, AI-generated READMEs leave people reading past that material to understand
what the plugin does.

Write these parts in order, including only what helps someone decide to install:

1. Describe what your plugin is and does in plain terms first.
2. Explain how it works only when it is not obvious.
3. Explain setup when needed: settings, accounts, tokens, providers, tools, or
   other plugins. Include applicable daemon version and operating system
   requirements. Setup guidance is allowed; installation instructions are not.
4. Explain capabilities and settings worth understanding, what each option does,
   what the plugin reads or sends and where, permissions, and known limits.

Length follows complexity. Choose headings only
when they help. Use sentence case and plain factual language, with no em dashes.
Omit installation commands, badges, changelog, contributing or license sections,
marketing, and unsupported claims. Avoid implementation filler such as empty
cleanup functions or lists of absent features.

To translate the overview, add a whole copy beside this file named for the
language, such as OVERVIEW.zh-CN.md. Readers in that language see it instead.
-->
`;

const GITIGNORE = "node_modules/\n";

const TSCONFIG = {
  compilerOptions: {
    target: "ES2020",
    module: "ESNext",
    moduleResolution: "Bundler",
    lib: ["ES2023"],
    types: ["node"],
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
  },
  include: ["**/*.ts"],
};

function resolvePluginSdkDirectory(): string {
  const serverEntry = createRequire(import.meta.url).resolve("@ren/server");
  const sdkEntry = createRequire(serverEntry).resolve("@ren/plugin");
  return path.dirname(path.dirname(sdkEntry));
}

function createPackageJson(id: string) {
  return {
    name: id,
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
      "@ren/plugin": `file:${resolvePluginSdkDirectory()}`,
      "@types/node": "^20.9.0",
      typescript: "^5.9.3",
      zod: "^4.4.3",
    },
  };
}

const SERVER_ENTRY = `import type { PluginServerContext } from "@ren/plugin/server";
import { createGreeting } from "./server/greeting";

export default function contribute(server: PluginServerContext) {
  server.addHook("agent.create.after", async ({ agent }) => {
    console.log(createGreeting(agent.id));
  });
  return () => {};
}
`;

const SERVER_GREETING = `export function createGreeting(name: string) {
  return "Hello, " + name + "!";
}
`;

export interface PluginScaffold {
  id: string;
  directory: string;
}

export interface ScaffoldPluginOptions {
  id?: string;
}

export async function scaffoldPluginDirectory(
  targetDirectory: string,
  options: ScaffoldPluginOptions = {},
): Promise<PluginScaffold> {
  const directory = path.resolve(targetDirectory);
  const id = PluginIdSchema.parse(options.id ?? path.basename(directory));
  await mkdir(directory, { recursive: true });
  const existing = await readdir(directory);
  if (existing.length > 0) {
    throw new Error(`Plugin directory must be empty: ${directory}`);
  }

  const version = resolveCliVersion();
  const packageJson = createPackageJson(id);
  const files = new Map<string, string>([
    [
      "ren-plugin.json",
      `${JSON.stringify(
        {
          id,
          $comment: 'Add "name": "My plugin" to set a display name.',
          requirements: { ren: `>=${version}` },
        },
        null,
        2,
      )}\n`,
    ],
    ["OVERVIEW.md", OVERVIEW],
    ["package.json", `${JSON.stringify(packageJson, null, 2)}\n`],
    ["tsconfig.json", `${JSON.stringify(TSCONFIG, null, 2)}\n`],
    [".gitignore", GITIGNORE],
    ["index.server.ts", SERVER_ENTRY],
    ["server/greeting.ts", SERVER_GREETING],
  ]);
  await mkdir(path.join(directory, "server"));
  await Promise.all(
    [...files].map(([filename, contents]) =>
      writeFile(path.join(directory, filename), contents, { flag: "wx" }),
    ),
  );
  return { id, directory };
}
