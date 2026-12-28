import { execFileSync } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isNode, parseProgram, walk, type AstNode } from "../src/test/ast.ts";
import { daemonArgs, FORWARDED_DAEMON_COMMANDS, forwardedDaemonEnv, main, USAGE } from "./cli.ts";
import { resolveLayout } from "./layout.ts";

const repo = path.resolve(import.meta.dirname, "..");

describe("ren CLI", () => {
  let root = "";
  let pkgRoot = "";
  let daemonRoot = "";

  beforeEach(async () => {
    root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "ren-cli-")));
    pkgRoot = path.join(root, "lib/node_modules/renhq");
    daemonRoot = path.join(pkgRoot, "node_modules/@renhq/daemon");
    await fsp.mkdir(path.join(pkgRoot, "bin"), { recursive: true });
    await fsp.mkdir(path.join(daemonRoot, "node_modules/@ren/cli"), { recursive: true });
    await fsp.mkdir(path.join(daemonRoot, "node_modules/@ren/server/dist"), { recursive: true });
    await fsp.writeFile(
      path.join(pkgRoot, "package.json"),
      JSON.stringify({ name: "renhq", version: "1.2.3" }),
    );
    await fsp.writeFile(
      path.join(daemonRoot, "package.json"),
      JSON.stringify({ name: "@renhq/daemon", version: "1.2.3" }),
    );
    await fsp.writeFile(
      path.join(daemonRoot, "node_modules/@ren/cli/package.json"),
      JSON.stringify({ version: "0.22.1" }),
    );
    await fsp.writeFile(
      path.join(daemonRoot, "node_modules/@ren/server/dist/.ren-build"),
      "0123456789ab\n2026-12-22T10:42:00.000Z\n",
    );
  });

  afterEach(() => fsp.rm(root, { recursive: true, force: true }));

  const capture = async (
    argv: string[],
    entry: string,
    env: Record<string, string | undefined> = {},
  ) => {
    let stdout = "";
    let stderr = "";
    const code = await main(argv, {
      entry,
      env: {
        ...process.env,
        REN_DAEMON_BIN: undefined,
        REN_DAEMON_HOME: undefined,
        REN_DAEMON_HOST: undefined,
        ...env,
      },
      io: { out: (line) => (stdout += `${line}\n`), err: (line) => (stderr += `${line}\n`) },
    });
    return { code, stdout, stderr };
  };

  it("loads checkout entrypoints before the daemon packages have been built", () => {
    const probe = `
      import { registerHooks } from "node:module";
      registerHooks({
        resolve(specifier, context, next) {
          if (specifier.startsWith("@ren/")) throw new Error("Unbuilt package: " + specifier);
          return next(specifier, context);
        }
      });
      await import("./server/cli.ts");
      await import("./scripts/deploy.ts");
    `;
    expect(() =>
      execFileSync(process.execPath, ["--input-type=module", "--eval", probe], {
        cwd: repo,
        stdio: "pipe",
      }),
    ).not.toThrow();
  });

  it("resolves an npm install to its bundled daemon and web build, and a checkout to its workspace", () => {
    const packaged = resolveLayout(path.join(pkgRoot, "bin/ren.mjs"), {});
    expect(packaged).toEqual({
      mode: "package",
      root: pkgRoot,
      entry: path.join(pkgRoot, "bin/ren.mjs"),
      version: "1.2.3",
      daemon: [
        process.execPath,
        "--disable-warning=DEP0040",
        path.join(daemonRoot, "bin/ren-daemon.mjs"),
      ],
      daemonManifest: path.join(daemonRoot, "node_modules/@ren/cli/package.json"),
      daemonStamp: path.join(daemonRoot, "node_modules/@ren/server/dist/.ren-build"),
      appSource: path.join(pkgRoot, "dist"),
    });
    const checkout = resolveLayout(path.join(repo, "server/cli.ts"), {
      REN_DAEMON_BIN: " /stub/ren-daemon ",
    });
    expect(checkout).toMatchObject({
      mode: "checkout",
      root: repo,
      daemon: ["/stub/ren-daemon"],
      daemonManifest: path.join(repo, "packages/daemon/packages/cli/package.json"),
      appSource: null,
    });
  });

  it("prints renhq's version beside the bundled daemon's version and build", async () => {
    const { code, stdout } = await capture(["--version"], path.join(pkgRoot, "bin/ren.mjs"));
    expect(code).toBe(0);
    expect(stdout).toBe("renhq 1.2.3 (ren server 0.22.1+0123456789ab)\n");
  });

  it("prints usage for no command, and fails with usage for an unknown one", async () => {
    expect(await capture([], path.join(pkgRoot, "bin/ren.mjs"))).toEqual({
      code: 0,
      stdout: `${USAGE}\n`,
      stderr: "",
    });
    expect(await capture(["start"], path.join(pkgRoot, "bin/ren.mjs"))).toEqual({
      code: 2,
      stdout: "",
      stderr: `${USAGE}\n`,
    });
    expect(await capture(["status"], path.join(pkgRoot, "bin/ren.mjs"))).toEqual({
      code: 2,
      stdout: "",
      stderr: `${USAGE}\n`,
    });
    expect(await capture(["reload"], path.join(pkgRoot, "bin/ren.mjs"))).toEqual({
      code: 2,
      stdout: "",
      stderr: `${USAGE}\n`,
    });
    const service = await capture(["service"], path.join(pkgRoot, "bin/ren.mjs"));
    expect([service.code, service.stderr]).toEqual([
      2,
      "usage: ren service install|uninstall|restart|status\n",
    ]);
    const restartHelp = await capture(["restart", "--help"], path.join(pkgRoot, "bin/ren.mjs"));
    expect(restartHelp.code).toBe(0);
    expect(restartHelp.stdout).toContain("usage: ren restart");
    const restartExtra = await capture(["restart", "now"], path.join(pkgRoot, "bin/ren.mjs"));
    expect([restartExtra.code, restartExtra.stderr]).toEqual([2, "usage: ren restart\n"]);
    expect(USAGE).not.toContain("server and daemon");
  });

  it("defaults daemon commands to ren's daemon home unless the caller picks a target", () => {
    expect(daemonArgs(["status", "--json"], "/s/daemon")).toEqual([
      "daemon",
      "status",
      "--json",
      "--home",
      "/s/daemon",
    ]);
    expect(
      daemonArgs(["config", "set", "daemon.listen", "127.0.0.1:6770", "--string"], "/s/daemon"),
    ).toEqual([
      "daemon",
      "config",
      "set",
      "daemon.listen",
      "127.0.0.1:6770",
      "--string",
      "--home",
      "/s/daemon",
    ]);
    expect(daemonArgs(["run", "--", "--flag"], "/h")).toEqual([
      "daemon",
      "run",
      "--home",
      "/h",
      "--",
      "--flag",
    ]);
    expect(daemonArgs(["status", "--home=/other"], "/h")).toEqual([
      "daemon",
      "status",
      "--home=/other",
    ]);
    expect(daemonArgs(["status", "--host", "box:6768"], "/h")).toEqual([
      "daemon",
      "status",
      "--host",
      "box:6768",
    ]);
    expect(daemonArgs(["stop", "--help"], "/h")).toEqual(["daemon", "stop", "--help"]);
    expect(daemonArgs([], "/h")).toEqual(["daemon"]);
    expect(daemonArgs(["--json", "status"], "/h")).toEqual([
      "daemon",
      "--json",
      "status",
      "--home",
      "/h",
    ]);
    expect(daemonArgs(["--json"], "/h")).toEqual(["daemon", "--json"]);
  });

  it("passes daemon commands through to ren-daemon with ren's state dir and its exit code", async () => {
    const stub = path.join(root, "ren-daemon");
    const log = path.join(root, "calls.log");
    await fsp.writeFile(
      stub,
      `#!/bin/sh\nprintf '%s|%s\\n' "$REN_STATE_DIR" "$*" >> "${log}"\nexit 3\n`,
      { mode: 0o755 },
    );
    const state = path.join(root, "state");
    const { code } = await capture(
      ["daemon", "status", "--json"],
      path.join(pkgRoot, "bin/ren.mjs"),
      {
        REN_DAEMON_BIN: stub,
        REN_STATE_DIR: state,
      },
    );
    expect(code).toBe(3);
    expect(await fsp.readFile(log, "utf8")).toBe(
      `${state}|daemon status --json --home ${path.join(state, "daemon")}\n`,
    );
  });

  it("omits --home injection only for ren daemon status when REN_DAEMON_HOST is set", async () => {
    const stub = path.join(root, "ren-daemon");
    const log = path.join(root, "calls.log");
    await fsp.writeFile(
      stub,
      `#!/bin/sh\nprintf '%s|%s|%s|%s\\n' "$REN_STATE_DIR" "$REN_DAEMON_HOME" "$REN_DAEMON_HOST" "$*" >> "${log}"\n`,
      { mode: 0o755 },
    );
    const state = path.join(root, "state");
    const daemonHome = path.join(state, "daemon");
    const cases = [
      {
        argv: ["daemon", "status", "--json"],
        expected: `${state}||box:6768|daemon status --json`,
      },
      {
        argv: ["daemon", "-o", "json", "status"],
        expected: `${state}||box:6768|daemon -o json status`,
      },
      {
        argv: ["daemon", "-qo", "json", "status"],
        expected: `${state}||box:6768|daemon -qo json status`,
      },
      {
        argv: ["daemon", "--json", "--", "status"],
        expected: `${state}||box:6768|daemon --json -- status`,
      },
      {
        argv: ["daemon", "config", "get"],
        expected: `${state}||box:6768|daemon config get --home ${daemonHome}`,
      },
      {
        argv: ["daemon", "stop"],
        expected: `${state}||box:6768|daemon stop --home ${daemonHome}`,
      },
      {
        argv: ["daemon", "restart"],
        expected: `${state}||box:6768|daemon restart --home ${daemonHome}`,
      },
    ];
    for (const item of cases) {
      const { code } = await capture(item.argv, path.join(pkgRoot, "bin/ren.mjs"), {
        REN_DAEMON_BIN: stub,
        REN_STATE_DIR: state,
        REN_DAEMON_HOST: "box:6768",
      });
      expect(code).toBe(0);
    }
    expect((await fsp.readFile(log, "utf8")).trimEnd().split("\n")).toEqual(
      cases.map((item) => item.expected),
    );
  });

  it("keeps forwarded daemon commands in sync with packages/daemon/packages/cli/src/cli.ts", async () => {
    const cliSource = await fsp.readFile(
      path.join(repo, "packages/daemon/packages/cli/src/cli.ts"),
      "utf8",
    );
    const program = parseProgram("cli.ts", cliSource);
    let manifestNames: string[] | null = null;
    let hasKnownCommands = false;
    walk(program, (node) => {
      if (node.type !== "VariableDeclarator" || !isNode(node.id) || node.id.type !== "Identifier")
        return;
      if (node.id.name === "KNOWN_CLI_COMMANDS") {
        hasKnownCommands = true;
        return;
      }
      if (node.id.name !== "COMMAND_MANIFEST" || !isNode(node.init)) return;
      if (node.init.type !== "ArrayExpression") return;
      const elements = node.init.elements as AstNode[];
      manifestNames = elements.map((element) => {
        if (!isNode(element) || element.type !== "ObjectExpression") {
          throw new Error("Expected ObjectExpression in COMMAND_MANIFEST");
        }
        const prop = (element.properties as AstNode[]).find(
          (entry) =>
            entry.type === "Property" &&
            isNode(entry.key) &&
            entry.key.type === "Identifier" &&
            entry.key.name === "name",
        );
        if (
          !prop ||
          !isNode(prop.value) ||
          prop.value.type !== "Literal" ||
          typeof prop.value.value !== "string"
        ) {
          throw new Error("Expected string literal name in COMMAND_MANIFEST entry");
        }
        return prop.value.value;
      });
    });

    expect(hasKnownCommands).toBe(true);
    expect(manifestNames).not.toBeNull();
    const excluded = new Set(["daemon", "start", "status", "restart", "reload"]);
    for (const name of excluded) {
      expect(manifestNames).toContain(name);
    }
    const expected = new Set((manifestNames ?? []).filter((name) => !excluded.has(name)));
    expect(FORWARDED_DAEMON_COMMANDS).toEqual(expected);
  });

  it("defaults REN_DAEMON_HOME in forwardedDaemonEnv without conflicting with REN_DAEMON_HOST", () => {
    expect(forwardedDaemonEnv({}, "/s")).toEqual({
      REN_STATE_DIR: "/s",
      REN_DAEMON_HOME: path.join("/s", "daemon"),
    });
    expect(forwardedDaemonEnv({ REN_DAEMON_HOME: "   " }, "/s")).toEqual({
      REN_STATE_DIR: "/s",
      REN_DAEMON_HOME: path.join("/s", "daemon"),
    });
    expect(forwardedDaemonEnv({ REN_DAEMON_HOME: "/custom" }, "/s")).toEqual({
      REN_STATE_DIR: "/s",
      REN_DAEMON_HOME: "/custom",
    });
    expect(forwardedDaemonEnv({ REN_DAEMON_HOST: "box:6768" }, "/s")).toEqual({
      REN_STATE_DIR: "/s",
      REN_DAEMON_HOST: "box:6768",
    });
    expect(
      forwardedDaemonEnv({ REN_DAEMON_HOME: "/custom", REN_DAEMON_HOST: "box:6768" }, "/s"),
    ).toEqual({
      REN_STATE_DIR: "/s",
      REN_DAEMON_HOME: "/custom",
      REN_DAEMON_HOST: "box:6768",
    });
  });

  it("forwards daemon CLI commands untouched with default daemon home and exit code", async () => {
    const stub = path.join(root, "ren-daemon");
    const log = path.join(root, "calls.log");
    await fsp.writeFile(
      stub,
      `#!/bin/sh\nprintf '%s|%s|%s|%s\\n' "$REN_STATE_DIR" "$REN_DAEMON_HOME" "$REN_DAEMON_HOST" "$*" >> "${log}"\nexit 4\n`,
      { mode: 0o755 },
    );
    const state = path.join(root, "state");
    const daemonHome = path.join(state, "daemon");

    const cases: {
      argv: string[];
      env?: Record<string, string | undefined>;
      expected: string;
    }[] = [
      {
        argv: ["ls", "--json"],
        expected: `${state}|${daemonHome}||ls --json`,
      },
      {
        argv: ["provider", "ls"],
        expected: `${state}|${daemonHome}||provider ls`,
      },
      {
        argv: ["plugin", "update", "--version"],
        expected: `${state}|${daemonHome}||plugin update --version`,
      },
      {
        argv: ["run", "--", "--weird-prompt"],
        expected: `${state}|${daemonHome}||run -- --weird-prompt`,
      },
      {
        argv: ["ls", "--help"],
        expected: `${state}|${daemonHome}||ls --help`,
      },
      {
        argv: ["ls", "--home", "/other"],
        expected: `${state}|${daemonHome}||ls --home /other`,
      },
      {
        argv: ["ls", "--host", "box:6768"],
        expected: `${state}|${daemonHome}||ls --host box:6768`,
      },
      {
        argv: ["workspace", "ls"],
        env: { REN_DAEMON_HOME: "/custom" },
        expected: `${state}|/custom||workspace ls`,
      },
      {
        argv: ["host", "ls", "--json"],
        env: { REN_DAEMON_HOST: "box:6768" },
        expected: `${state}||box:6768|host ls --json`,
      },
    ];

    for (const item of cases) {
      const { code } = await capture(item.argv, path.join(pkgRoot, "bin/ren.mjs"), {
        REN_DAEMON_BIN: stub,
        REN_STATE_DIR: state,
        ...item.env,
      });
      expect(code).toBe(4);
    }

    expect((await fsp.readFile(log, "utf8")).trimEnd().split("\n")).toEqual(
      cases.map((item) => item.expected),
    );
  });
});
