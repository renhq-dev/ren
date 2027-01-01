import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CliError, SERVICE_LABEL, type Layout } from "./layout.ts";
import { runUpdate } from "./update.ts";

const uid = process.getuid?.() ?? 0;

const STUBS: Record<string, string> = {
  npm: `#!/bin/sh
printf 'npm %s\\n' "$*" >> "$STUB_DIR/calls.log"
case "$1" in
  root) printf '%s\\n' "$STUB_GLOBAL_ROOT" ;;
  view) cat "$STUB_DIR/latest" ;;
  install)
    if [ -f "$STUB_DIR/eacces" ]; then
      echo "npm error code EACCES" >&2
      exit 243
    fi
    [ -f "$STUB_DIR/install-noop" ] || printf '{"name":"renhq","version":"%s"}' "$(cat "$STUB_DIR/latest")" > "$STUB_GLOBAL_ROOT/renhq/package.json" ;;
esac
`,
  launchctl: `#!/bin/sh
printf 'launchctl %s\\n' "$*" >> "$STUB_DIR/calls.log"
[ "$1" = kickstart ] && [ -f "$STUB_DIR/next-bundle.json" ] && cp "$STUB_DIR/next-bundle.json" "$STUB_DIR/bundle.json"
exit 0
`,
  "ren-daemon": `#!/bin/sh
printf 'ren-daemon %s\\n' "$*" >> "$STUB_DIR/calls.log"
[ "$2" = status ] && cat "$STUB_DIR/daemon.json" 2>/dev/null
exit 0
`,
  git: `#!/bin/sh
printf 'git %s\\n' "$*" >> "$STUB_DIR/calls.log"
case "$1 $2" in
  "rev-parse --abbrev-ref")
    if [ "$3" = HEAD ]; then cat "$STUB_DIR/branch"; else echo origin/main; fi ;;
  "status --porcelain") cat "$STUB_DIR/dirty" 2>/dev/null ;;
  "rev-list --count") cat "$STUB_DIR/behind" ;;
esac
exit 0
`,
  pnpm: `#!/bin/sh
printf 'pnpm %s\\n' "$*" >> "$STUB_DIR/calls.log"
`,
};

interface Run {
  code: number;
  stdout: string;
  stderr: string;
  calls: string[];
}

describe("ren update", { timeout: 15_000 }, () => {
  let root = "";
  let stub = "";
  let bin = "";
  let globalRoot = "";
  let pkgRoot = "";
  let state = "";
  let agents = "";
  let entry = "";

  beforeEach(async () => {
    root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "ren-update-")));
    stub = path.join(root, "stub");
    bin = path.join(root, "bin");
    globalRoot = path.join(root, "prefix/lib/node_modules");
    pkgRoot = path.join(globalRoot, "renhq");
    state = path.join(root, "state");
    agents = path.join(root, "agents");
    entry = path.join(pkgRoot, "bin/ren.mjs");
    await Promise.all(
      [
        stub,
        bin,
        path.join(pkgRoot, "bin"),
        path.join(pkgRoot, "dist"),
        agents,
        path.join(root, "repo"),
      ].map((dir) => fsp.mkdir(dir, { recursive: true })),
    );
    await Promise.all(
      Object.entries(STUBS).map(([name, body]) =>
        fsp.writeFile(path.join(bin, name), body, { mode: 0o755 }),
      ),
    );
    await fsp.writeFile(
      path.join(pkgRoot, "package.json"),
      JSON.stringify({ name: "renhq", version: "0.1.0" }),
    );
    await fsp.writeFile(
      path.join(pkgRoot, "dist/manifest.json"),
      JSON.stringify({ bundleId: "new-bundle" }),
    );
    await fsp.writeFile(
      entry,
      `import fs from "node:fs";\nfs.appendFileSync(process.env.STUB_DIR + "/calls.log", "entry " + process.argv.slice(2).join(" ") + "\\n");\n`,
    );
    await fsp.writeFile(path.join(stub, "latest"), "0.2.0\n");
    await fsp.writeFile(path.join(stub, "branch"), "main\n");
    await fsp.writeFile(path.join(stub, "behind"), "3\n");
    await fsp.mkdir(path.join(root, "daemon/server/dist"), { recursive: true });
    await fsp.writeFile(
      path.join(root, "daemon/package.json"),
      JSON.stringify({ version: "0.22.1" }),
    );
    await fsp.writeFile(path.join(root, "daemon/server/dist/.ren-build"), "0123456789ab");
  });

  afterEach(() => fsp.rm(root, { recursive: true, force: true }));

  const layout = (mode: Layout["mode"]): Layout => ({
    mode,
    root: mode === "package" ? pkgRoot : path.join(root, "repo"),
    entry: mode === "package" ? entry : path.join(root, "repo/server/cli.ts"),
    version: "0.1.0",
    daemon: [path.join(bin, "ren-daemon")],
    daemonManifest: path.join(root, "daemon/package.json"),
    daemonStamp: path.join(root, "daemon/server/dist/.ren-build"),
    appSource: mode === "package" ? path.join(pkgRoot, "dist") : null,
  });

  const stubFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    await fsp.appendFile(path.join(stub, "calls.log"), `fetch ${url}\n`);
    const body = await fsp.readFile(path.join(stub, "bundle.json"), "utf8").catch(() => null);
    if (body === null) throw new Error("ECONNREFUSED");
    return new Response(body, { headers: { "Content-Type": "application/json" } });
  };

  const run = async (
    args: string[],
    mode: Layout["mode"] = "package",
    overrides: Record<string, string> = {},
  ): Promise<Run> => {
    let stdout = "";
    let stderr = "";
    let code = 0;
    try {
      await runUpdate(args, {
        layout: layout(mode),
        env: {
          ...process.env,
          HOME: path.join(root, "home"),
          REN_STATE_DIR: state,
          REN_LAUNCH_AGENTS_DIR: agents,
          NPM_BIN: path.join(bin, "npm"),
          LAUNCHCTL_BIN: path.join(bin, "launchctl"),
          GIT_BIN: path.join(bin, "git"),
          PNPM_BIN: path.join(bin, "pnpm"),
          STUB_DIR: stub,
          STUB_GLOBAL_ROOT: globalRoot,
          UPDATE_RELAUNCH_SECONDS: "0",
          SERVICE_READY_SECONDS: "0",
          ...overrides,
        },
        uid,
        execPath: process.execPath,
        fetch: stubFetch,
        out: (line) => (stdout += `${line}\n`),
        err: (line) => (stderr += `${line}\n`),
      });
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      stderr += `${error.message}\n`;
      code = error.code;
    }
    const log = await fsp.readFile(path.join(stub, "calls.log"), "utf8").catch(() => "");
    await fsp.rm(path.join(stub, "calls.log"), { force: true });
    return { code, stdout, stderr, calls: log.split("\n").filter(Boolean) };
  };

  const plist = (target: string) =>
    fsp.writeFile(
      path.join(agents, `${SERVICE_LABEL}.plist`),
      `<plist><dict><key>ProgramArguments</key><array><string>/usr/bin/node</string><string>${target}</string><string>up</string></array></dict></plist>`,
    );

  it("refuses npm writes and finish when another installation owns this state", async () => {
    await fsp.mkdir(state);
    await fsp.writeFile(
      path.join(state, "owner.json"),
      JSON.stringify({ kind: "managed", root: "/Applications/ren.app" }),
    );
    for (const args of [[], ["--finish", "0.1.0"], ["--when-idle"]]) {
      const result = await run(args);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("/Applications/ren.app");
      expect(result.calls).toEqual([]);
    }
  });

  it("installs the exact latest renhq globally, then finishes with the new code", async () => {
    const { code, calls, stdout } = await run([]);
    expect(code).toBe(0);
    expect(calls).toEqual([
      "npm root -g",
      "npm view renhq version",
      "npm install --global --no-fund --no-audit renhq@0.2.0",
      "entry update --finish 0.1.0",
    ]);
    expect(stdout).toContain("installing renhq@0.2.0");
  });

  it("only reports with --check, and skips a current install unless forced", async () => {
    const check = await run(["--check"]);
    expect(check.calls).toEqual(["npm root -g", "npm view renhq version"]);
    expect(check.stdout).toBe("renhq 0.2.0 is available (installed: 0.1.0); run ren update\n");
    await fsp.writeFile(path.join(stub, "latest"), "0.1.0\n");
    const current = await run([]);
    expect(current.calls).toEqual(["npm root -g", "npm view renhq version"]);
    expect(current.stdout).toBe("renhq 0.1.0 is up to date\n");
    const forced = await run(["--force"]);
    expect(forced.calls.slice(2)).toEqual([
      "npm install --global --no-fund --no-audit renhq@0.1.0",
      "entry update --finish 0.1.0",
    ]);
  });

  it("refuses to update a renhq that npm's global prefix doesn't own", async () => {
    const { code, calls, stderr } = await run([], "package", {
      STUB_GLOBAL_ROOT: path.join(root, "elsewhere"),
    });
    expect(code).toBe(1);
    expect(calls).toEqual(["npm root -g"]);
    expect(stderr).toContain("isn't npm's global renhq");
  });

  it("explains a permission failure without suggesting sudo, and never finishes", async () => {
    await fsp.writeFile(path.join(stub, "eacces"), "");
    const { code, calls, stderr } = await run([]);
    expect(code).toBe(1);
    expect(calls.at(-1)).toBe("npm install --global --no-fund --no-audit renhq@0.2.0");
    expect(stderr).toContain("Don't use sudo");
    expect(stderr).not.toMatch(/sudo npm/);
  });

  it("fails when npm reports success but the package on disk didn't change", async () => {
    await fsp.writeFile(path.join(stub, "install-noop"), "");
    const { code, calls, stderr } = await run([]);
    expect(code).toBe(1);
    expect(calls.some((call) => call.startsWith("entry"))).toBe(false);
    expect(stderr).toContain("still holds renhq 0.1.0");
  });

  it("waits for the LaunchAgent to relaunch on the new bundle without kicking it", async () => {
    await plist(entry);
    await fsp.writeFile(path.join(stub, "bundle.json"), JSON.stringify({ bundleId: "new-bundle" }));
    const { code, calls, stdout } = await run(["--finish", "0.1.0"]);
    expect(code).toBe(0);
    expect(calls).toEqual(["fetch http://127.0.0.1:5173/api/bundle-manifest"]);
    expect(stdout).toBe(
      `update: renhq 0.1.0 → 0.1.0\nupdate: ${SERVICE_LABEL} relaunched on renhq 0.1.0\n`,
    );
  });

  it("kickstarts a LaunchAgent still serving the old bundle", async () => {
    await plist(entry);
    await fsp.writeFile(path.join(stub, "bundle.json"), JSON.stringify({ bundleId: "old-bundle" }));
    await fsp.writeFile(
      path.join(stub, "next-bundle.json"),
      JSON.stringify({ bundleId: "new-bundle" }),
    );
    const { code, calls } = await run(["--finish", "0.1.0"]);
    expect(code).toBe(0);
    expect(calls).toEqual([
      "fetch http://127.0.0.1:5173/api/bundle-manifest",
      `launchctl kickstart -k gui/${uid}/${SERVICE_LABEL}`,
      "fetch http://127.0.0.1:5173/api/bundle-manifest",
    ]);
  });

  it("upgrades a running daemon itself when no LaunchAgent runs this install", async () => {
    await plist(path.join(root, "other/bin/ren.mjs"));
    await fsp.writeFile(
      path.join(stub, "daemon.json"),
      JSON.stringify({ localDaemon: "running", daemonVersion: "0.22.1", renBuild: "ba9876543210" }),
    );
    const home = path.join(state, "daemon");
    const { code, calls, stdout } = await run(["--finish", "0.1.0"]);
    expect(code).toBe(0);
    expect(calls).toEqual([
      `ren-daemon daemon status --json --home ${home}`,
      `ren-daemon daemon stop --keep-terminals --home ${home}`,
      `ren-daemon daemon start --home ${home}`,
    ]);
    expect(stdout).toContain(
      "upgrading ren server from 0.22.1+ba9876543210 to 0.22.1+0123456789ab",
    );

    await fsp.writeFile(
      path.join(stub, "daemon.json"),
      JSON.stringify({ localDaemon: "running", daemonVersion: "0.22.1", renBuild: "0123456789ab" }),
    );
    expect((await run(["--finish", "0.1.0"])).calls).toEqual([
      `ren-daemon daemon status --json --home ${home}`,
    ]);
  });

  it("pulls, installs, deploys, and kickstarts a clean main checkout", async () => {
    await plist(path.join(root, "repo/server/cli.ts"));
    const { code, calls } = await run([], "checkout");
    expect(code).toBe(0);
    expect(calls).toEqual([
      "git rev-parse --abbrev-ref HEAD",
      "git rev-parse --abbrev-ref --symbolic-full-name @{upstream}",
      "git status --porcelain",
      "git fetch --quiet origin main",
      "git rev-list --count HEAD..origin/main",
      "git pull --ff-only",
      "pnpm install --frozen-lockfile",
      "pnpm run deploy",
      `launchctl kickstart -k gui/${uid}/${SERVICE_LABEL}`,
    ]);

    await fsp.rm(path.join(agents, `${SERVICE_LABEL}.plist`));
    const noService = await run([], "checkout");
    expect(noService.code).toBe(0);
    expect(noService.stdout).toContain(
      "update: deployed; restart pnpm run up to load the updated ren",
    );
    expect(noService.stdout).not.toContain("server and daemon");
  });

  it("refuses to deploy a checkout while the LaunchAgent runs another install", async () => {
    await plist(entry);
    const foreign = await run([], "checkout");
    expect(foreign.code).toBe(1);
    expect(foreign.stderr).toContain(`${SERVICE_LABEL} runs another ren install`);
    expect(
      foreign.calls.some(
        (call) =>
          call.startsWith("git pull") || call.startsWith("pnpm") || call.startsWith("launchctl"),
      ),
    ).toBe(false);
  });

  it("refuses a checkout off main or with local changes, and skips one already current", async () => {
    await fsp.writeFile(path.join(stub, "branch"), "feature\n");
    const branch = await run([], "checkout");
    expect(branch.code).toBe(1);
    expect(branch.stderr).toContain("must be a clean main checkout tracking origin/main");
    expect(
      branch.calls.some((call) => call.startsWith("git pull") || call.startsWith("pnpm")),
    ).toBe(false);

    await fsp.writeFile(path.join(stub, "branch"), "main\n");
    await fsp.writeFile(path.join(stub, "dirty"), " M server/cli.ts\n");
    expect((await run([], "checkout")).code).toBe(1);

    await fsp.rm(path.join(stub, "dirty"));
    await fsp.writeFile(path.join(stub, "behind"), "0\n");
    const current = await run([], "checkout");
    expect(current.code).toBe(0);
    expect(current.stdout).toBe("ren is up to date with origin/main\n");
    expect(current.calls.at(-1)).toBe("git rev-list --count HEAD..origin/main");
  });

  it("rejects unknown flags", async () => {
    const { code, stderr } = await run(["--yes"]);
    expect(code).toBe(2);
    expect(stderr).toContain("usage: ren update [--check] [--force]");
  });
});
