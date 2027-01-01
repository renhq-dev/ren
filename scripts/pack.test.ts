import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import {
  appManifest,
  BUNDLED_THIRD_PARTY,
  daemonManifest,
  daemonPackage,
  ESBUILT_THIRD_PARTY,
  esbuildPackage,
  parsePackArgs,
  planDependencies,
  rewriteReadmeForNpm,
  stageDaemon,
  vendoredManifest,
  vendorPackage,
} from "./pack.mjs";

const CLAUDE_SDK = "@anthropic-ai/claude-agent-sdk";
const CLAUDE_SDK_SOURCE = path.resolve(
  import.meta.dirname,
  "../packages/daemon/packages/server/node_modules",
  CLAUDE_SDK,
);
const OPENCODE = "@opencode/client";
const OPENCODE_SOURCE = path.resolve(
  import.meta.dirname,
  "../packages/daemon/packages/server/node_modules",
  OPENCODE,
);
const OPENCODE_DROPPED = ["effect", "@opencode/schema", "@opencode/protocol"];

const listFiles = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((file) =>
    statSync(path.join(dir, file)).isFile(),
  );

describe("scripts/pack.mjs", () => {
  it("hoists third-party dependencies, drops internal ones, and nests a conflicting pin", () => {
    const plan = planDependencies(
      [
        {
          name: "@ren/cli",
          dependencies: { "@ren/server": "0.22.1", zod: "4.6.7", commander: "12.1.0" },
        },
        {
          name: "@ren/server",
          dependencies: {
            "@agentclientprotocol/sdk": "0.17.1",
            "@opencode-ai/sdk": "1.14.46",
            zod: "4.6.7",
          },
        },
        {
          name: "@ren/plugin",
          dependencies: { "@agentclientprotocol/sdk": "1.4.0" },
        },
      ],
      [{ name: "@opencode-ai/sdk", dependencies: { "cross-spawn": "7.0.6" } }],
    );
    expect(plan.dependencies).toEqual({
      "@agentclientprotocol/sdk": "0.17.1",
      "cross-spawn": "7.0.6",
      zod: "4.6.7",
    });
    expect(Object.keys(plan.dependencies)).toEqual(Object.keys(plan.dependencies).slice().sort());
    expect(plan.nested).toEqual([
      { owner: "@ren/plugin", name: "@agentclientprotocol/sdk", version: "1.4.0" },
    ]);
    expect(
      planDependencies([{ name: "@ren/server", dependencies: { commander: "12.1.0" } }])
        .dependencies,
    ).toEqual({ commander: "12.1.0" });
  });

  it("refuses a vendored package whose pin conflicts with the daemon's", () => {
    expect(() =>
      planDependencies(
        [{ name: "@ren/server", dependencies: { "cross-spawn": "7.0.5" } }],
        [{ name: "@opencode-ai/sdk", dependencies: { "cross-spawn": "7.0.6" } }],
      ),
    ).toThrow("@opencode-ai/sdk needs cross-spawn@7.0.6, but the daemon already pins 7.0.5");
  });

  it("strips install-time fields from vendored manifests so npm never resolves their peers", () => {
    const manifest = {
      name: "@ren/plugin",
      version: "0.22.1",
      private: true,
      type: "module",
      exports: { ".": "./dist/index.js" },
      scripts: { build: "tsc" },
      dependencies: { "@agentclientprotocol/sdk": "1.4.0" },
      devDependencies: { vitest: "4" },
      peerDependencies: { "@ren/client": "0.22.1", zod: "4.6.7" },
      peerDependenciesMeta: { zod: { optional: true } },
      publishConfig: { access: "public" },
    };
    expect(vendoredManifest(manifest)).toEqual({
      name: "@ren/plugin",
      version: "0.22.1",
      type: "module",
      exports: { ".": "./dist/index.js" },
    });
    expect(
      vendoredManifest(manifest, [
        { owner: "@ren/plugin", name: "@agentclientprotocol/sdk", version: "1.4.0" },
      ]).dependencies,
    ).toEqual({
      "@agentclientprotocol/sdk": "1.4.0",
    });
    expect(
      vendoredManifest(
        {
          name: "@ren/server",
          files: ["dist/server", "!dist/**/*.map"],
          exports: {
            ".": { types: "./dist/server/index.d.ts", default: "./dist/server/index.js" },
          },
        },
        [],
        ["dist/.ren-build"],
      ),
    ).toMatchObject({
      files: ["dist/server", "!dist/**/*.map", "dist/.ren-build"],
      exports: { ".": { default: "./dist/server/index.js" } },
    });
  });

  it("publishes @renhq/daemon with its bundle and renhq pinned to the same version", () => {
    const daemon = daemonManifest({
      version: "1.2.3",
      dependencies: { zod: "4.6.7" },
      bundled: { "@ren/server": "0.22.1", "@ren/cli": "0.22.1" },
    });
    expect(daemon).toMatchObject({
      name: "@renhq/daemon",
      version: "1.2.3",
      license: "Apache-2.0",
      homepage: "https://renhq.dev",
      engines: { node: ">=22.18.0" },
      repository: {
        type: "git",
        url: "https://github.com/renhq-dev/ren.git",
        directory: "packages/daemon",
      },
      bin: { "ren-daemon": "bin/ren-daemon.mjs" },
      dependencies: { "@ren/cli": "0.22.1", "@ren/server": "0.22.1", zod: "4.6.7" },
      bundleDependencies: ["@ren/cli", "@ren/server"],
    });
    const app = appManifest({ version: "1.2.3" });
    expect(app).toMatchObject({
      name: "renhq",
      bin: { ren: "bin/ren.mjs" },
      files: ["bin", "dist", "NOTICE"],
      engines: { node: ">=22.18.0" },
      repository: { type: "git", url: "https://github.com/renhq-dev/ren.git" },
      dependencies: { "@renhq/daemon": "1.2.3" },
    });
  });

  it("bundles the Claude Agent SDK's JavaScript without its platform binaries or peers", () => {
    expect(BUNDLED_THIRD_PARTY).toContain(CLAUDE_SDK);
    const target = mkdtempSync(path.join(os.tmpdir(), "ren-pack-test-"));
    try {
      const source = vendorPackage(CLAUDE_SDK_SOURCE, target);
      expect(
        Object.keys(source.optionalDependencies ?? {}).some((name) =>
          name.startsWith(`${CLAUDE_SDK}-`),
        ),
      ).toBe(true);

      const vendored = JSON.parse(readFileSync(path.join(target, "package.json"), "utf8"));
      expect(vendored).toMatchObject({
        name: CLAUDE_SDK,
        version: source.version,
        exports: { ".": { default: "./sdk.mjs" } },
      });
      expect(vendored).not.toHaveProperty("optionalDependencies");
      expect(vendored).not.toHaveProperty("peerDependencies");
      expect(vendored).not.toHaveProperty("dependencies");
      expect(existsSync(path.join(target, "LICENSE.md"))).toBe(true);
      expect(existsSync(path.join(target, "README.md"))).toBe(true);

      const files = listFiles(target);
      expect(readFileSync(path.join(target, "sdk.mjs"))).toEqual(
        readFileSync(path.join(CLAUDE_SDK_SOURCE, "sdk.mjs")),
      );
      expect(
        files.filter((file) => file.includes("node_modules") || /(^|\/)claude(\.exe)?$/.test(file)),
      ).toEqual([]);
      expect(
        files.reduce((total, file) => total + statSync(path.join(target, file)).size, 0),
      ).toBeLessThan(20 * 1024 * 1024);

      const plan = planDependencies(
        [{ name: "@ren/server", dependencies: { [CLAUDE_SDK]: source.version, zod: "4.6.7" } }],
        [source],
      );
      expect(plan.dependencies).toEqual({ zod: "4.6.7" });
      const daemon = daemonManifest({
        version: "1.2.3",
        dependencies: plan.dependencies,
        bundled: { [CLAUDE_SDK]: source.version },
      });
      expect(daemon.bundleDependencies).toEqual([CLAUDE_SDK]);
      expect(
        Object.keys(daemon.dependencies).filter((name) => name.startsWith(`${CLAUDE_SDK}-`)),
      ).toEqual([]);
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  });

  it("stages the daemon with intact runtime exports and no imports of omitted files or CLI dependencies", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "ren-pack-test-"));
    try {
      await stageDaemon(root, "1.2.3");
      const modules = path.join(root, "node_modules");
      const files = listFiles(modules);
      const acp = "@ren/plugin/node_modules/@agentclientprotocol/sdk";
      const runtime = ["@ren/server", CLAUDE_SDK, "@opencode-ai/sdk"];
      const readPackage = (name: string) =>
        JSON.parse(readFileSync(path.join(modules, name, "package.json"), "utf8"));
      for (const name of runtime) {
        expect(readPackage(name)).not.toHaveProperty("types");
        expect(
          files.filter((file) => file.startsWith(name + "/") && file.endsWith(".d.ts")),
        ).toEqual([]);
      }
      for (const name of [...runtime, acp]) {
        const manifest = readPackage(name);
        expect(manifest.exports["."]).toBeDefined();
        for (const entry of Object.values(manifest.exports)) {
          const targets =
            typeof entry === "string" ? [entry] : Object.values(entry as Record<string, string>);
          expect(targets.length).toBeGreaterThan(0);
          for (const target of targets) expect(files).toContain(path.join(name, target));
        }
      }
      expect(files).toContain(`${acp}/LICENSE`);
      expect(files).toContain(`${acp}/dist/acp.d.ts`);
      expect(
        files.filter(
          (file) => file.startsWith(acp + "/dist/") && /\.map$|\.test\.|\/examples\//.test(file),
        ),
      ).toEqual([]);
      expect(
        files.filter(
          (file) =>
            file.startsWith("@ren/server/dist/") &&
            /\/test-(utils|fixtures)\/|\/timeline\/testing\.js|\/pr-watch\/testkit\.js|-fixture-test\.js|\/test-(rewind-|server-manager)|replay-memory\.fixture\.js/.test(
              file,
            ),
        ),
      ).toEqual([]);
      expect(files).not.toContain(`${CLAUDE_SDK}/browser-sdk.js`);
      expect(files).not.toContain(`${CLAUDE_SDK}/bridge.mjs`);
      const dependencies = JSON.parse(
        readFileSync(path.join(root, "package.json"), "utf8"),
      ).dependencies;
      expect(Object.keys(dependencies).filter((name) => name.startsWith("@xterm/"))).toEqual([]);
      const bundled = ["@clack/prompts", "chalk", "commander", "mime-types"];
      for (const name of bundled) expect(dependencies).not.toHaveProperty(name);
      const { metafile } = await build({
        absWorkingDir: modules,
        entryPoints: files.filter((file) => /\.[cm]?js$/.test(file)),
        platform: "node",
        format: "esm",
        bundle: true,
        external: ["*"],
        metafile: true,
        write: false,
        outdir: "out",
      });
      const broken: string[] = [];
      for (const [file, input] of Object.entries(metafile.inputs)) {
        for (const { path: specifier } of input.imports) {
          if (
            (specifier.startsWith(".") &&
              !existsSync(path.resolve(modules, path.dirname(file), specifier))) ||
            (file.startsWith("@ren/cli/") &&
              bundled.some((name) => specifier === name || specifier.startsWith(name + "/"))) ||
            /^@anthropic-ai\/claude-agent-sdk\/(browser|bridge|sdk-tools)/.test(specifier)
          )
            broken.push(`${file} imports ${specifier}`);
        }
      }
      expect(broken).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("bundles @opencode/client's Promise entrypoints without Effect, its schema, or its protocol", async () => {
    expect(ESBUILT_THIRD_PARTY[OPENCODE]).toEqual([".", "./service"]);
    const root = mkdtempSync(path.join(os.tmpdir(), "ren-pack-test-"));
    try {
      const source = JSON.parse(readFileSync(path.join(OPENCODE_SOURCE, "package.json"), "utf8"));
      expect(Object.keys(source.dependencies)).toEqual(
        expect.arrayContaining(["@opencode/schema", "@opencode/protocol"]),
      );
      const target = path.join(root, "node_modules", OPENCODE);
      const bundled = await esbuildPackage(OPENCODE_SOURCE, target, ESBUILT_THIRD_PARTY[OPENCODE]);
      expect(bundled).toEqual({
        name: OPENCODE,
        version: source.version,
        type: "module",
        license: "MIT",
        exports: { ".": "./dist/index.js", "./service": "./dist/service.js" },
      });
      expect(JSON.parse(readFileSync(path.join(target, "package.json"), "utf8"))).toEqual(bundled);

      const files = listFiles(target);
      expect(
        files.filter((file) => file !== "package.json" && !/^dist\/[\w-]+\.js$/.test(file)),
      ).toEqual([]);
      expect(
        files.reduce((total, file) => total + statSync(path.join(target, file)).size, 0),
      ).toBeLessThan(256 * 1024);

      const resolve = createRequire(path.join(root, "probe.js")).resolve;
      const client = await import(pathToFileURL(resolve(OPENCODE)).href);
      const service = await import(pathToFileURL(resolve(`${OPENCODE}/service`)).href);
      expect(Object.keys(client.OpenCode.make({ baseUrl: "http://127.0.0.1:1" }))).toContain(
        "session",
      );
      expect(new client.ClientError({ _tag: "SessionNotFoundError" })).toMatchObject({
        name: "ClientError",
      });
      expect(client.isSessionNotFoundError({ _tag: "SessionNotFoundError" })).toBe(true);
      expect(client.isSessionNotFoundError({ _tag: "ConflictError" })).toBe(false);
      expect(Object.keys(service.Service)).toEqual(
        expect.arrayContaining(["discover", "ensure", "stop", "headers"]),
      );

      const { manifest: daemon } = daemonPackage({
        version: "1.2.3",
        manifests: [
          {
            name: "@ren/server",
            version: "0.22.2",
            dependencies: { [OPENCODE]: source.version, zod: "4.6.7" },
          },
        ],
        vendored: [bundled],
      });
      expect(daemon.bundleDependencies).toEqual([OPENCODE, "@ren/server"]);
      expect(daemon.dependencies).toEqual({
        [OPENCODE]: source.version,
        "@ren/server": "0.22.2",
        zod: "4.6.7",
      });
      expect(OPENCODE_DROPPED.filter((name) => name in daemon.dependencies)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses to bundle a package whose entrypoints reach into its dependencies", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "ren-pack-test-"));
    try {
      const write = (file: string, contents: string) => {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        writeFileSync(path.join(root, file), contents);
      };
      write(
        "node_modules/leaky/package.json",
        JSON.stringify({
          name: "leaky",
          version: "1.0.0",
          exports: { ".": { import: "./index.js" } },
        }),
      );
      write("node_modules/leaky/index.js", 'export { value } from "dep";\n');
      write(
        "node_modules/dep/package.json",
        JSON.stringify({ name: "dep", version: "1.0.0", main: "index.js" }),
      );
      write("node_modules/dep/index.js", "export const value = 1;\n");
      await expect(
        esbuildPackage(path.join(root, "node_modules/leaky"), path.join(root, "out"), ["."]),
      ).rejects.toThrow("pack: leaky bundles code from outside itself: ../dep/index.js");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("has a workaround entry for every repackaged dependency", () => {
    const log = readFileSync(
      path.join(import.meta.dirname, "../docs/UPSTREAM_WORKAROUNDS.md"),
      "utf8",
    );
    const repackaged = [...BUNDLED_THIRD_PARTY, ...Object.keys(ESBUILT_THIRD_PARTY)];
    expect(repackaged.filter((name) => !log.includes(`- **Symptom:** \`${name}\``))).toEqual([]);
  });

  it("parses --out and --dist and rejects anything else", () => {
    expect(parsePackArgs(["--out", "rel", "--dist", "web"])).toMatchObject({
      out: path.resolve("rel"),
      dist: path.resolve("web"),
    });
    expect(() => parsePackArgs(["--tag", "next"])).toThrow("usage: node scripts/pack.mjs");
    expect(() => parsePackArgs(["--out"])).toThrow("usage: node scripts/pack.mjs");
  });

  it("rewrites relative README images and links for npm while keeping absolute and anchor targets", () => {
    const input = [
      '<img src="src-tauri/icons/128x128@2x.png" alt="ren" />',
      '<img src="https://renhq.dev/og.png" alt="og" />',
      '<a href="README.ja.md">日本語</a> · <a href="#quick-start">Quick start</a> · <a href="https://renhq.dev">renhq.dev</a>',
      "See [docs/SETUP.md](docs/SETUP.md) and [Quick start](#quick-start) and [site](https://renhq.dev).",
    ].join("\n");
    expect(rewriteReadmeForNpm(input)).toBe(
      [
        '<img src="https://raw.githubusercontent.com/renhq-dev/ren/main/src-tauri/icons/128x128@2x.png" alt="ren" />',
        '<img src="https://renhq.dev/og.png" alt="og" />',
        '<a href="https://github.com/renhq-dev/ren/blob/main/README.ja.md">日本語</a> · <a href="#quick-start">Quick start</a> · <a href="https://renhq.dev">renhq.dev</a>',
        "See [docs/SETUP.md](https://github.com/renhq-dev/ren/blob/main/docs/SETUP.md) and [Quick start](#quick-start) and [site](https://renhq.dev).",
      ].join("\n"),
    );
  });
});
