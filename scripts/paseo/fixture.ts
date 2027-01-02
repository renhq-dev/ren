import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isRecord } from "@ren/protocol/ren/records";
import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";
import { renamePath, renameText } from "./rename.mjs";

const SCRIPT = path.resolve(import.meta.dirname, "../paseo.mjs");
const ATTRIBUTES = path.resolve(import.meta.dirname, "../../.gitattributes");
export const DAEMON = "packages/daemon/";
export const LOG = `${DAEMON}paseo-decisions.txt`;
export const LOADING = "packages/server/src/agent-loading.ts";
export const SESSION = "packages/server/src/session.ts";
export const GIT = "packages/server/src/git.ts";
export const RELAY = "packages/server/src/relay.ts";
export const MANIFEST = "packages/server/package.json";
const ENV = {
  ...process.env,
  PATH: `${execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim()}${path.delimiter}${process.env["PATH"]}`,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@localhost",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@localhost",
};

type Files = Record<string, string | null>;

export const body = (...names: string[]) =>
  names.map((name) => `export function ${name}() {\n  return "${name}";\n}\n`).join("\n");
export const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
export const manifest = (name: string, version: string, dependencies: Record<string, string>) =>
  json({ name, version, dependencies });
export const patch = (root: string, wait: string) =>
  `diff --git a/${root}lib/conpty.js b/${root}lib/conpty.js\n--- a/${root}lib/conpty.js\n+++ b/${root}lib/conpty.js\n@@ -1 +1 @@\n-wait(1);\n+wait(${wait});\n`;

export const PASEO = {
  "package.json": manifest("paseo", "1.0.0", {}),
  [MANIFEST]: manifest("@getpaseo/server", "1.0.0", { alpha: "1.0.0", omega: "1.0.0" }),
  [LOADING]: body("loadAgent", "loadAgentCommands"),
  [SESSION]: `import { loadAgent } from "./agent-loading.js";\n\nexport const session = loadAgent;\n`,
  [GIT]: body("status", "fetch", "push"),
  [RELAY]: body("relay"),
  "packages/server/src/hub/index.ts": body("hub"),
  "packages/server/src/hub/run.ts": body("run"),
  "packages/server/src/paseo-home.ts": `export const home = process.env.PASEO_HOME;\n`,
  "packages/app/index.ts": body("app"),
  "patches/node-pty+1.0.0.patch": patch("node_modules/node-pty/", "5000"),
} satisfies Files;

export const FIX = "fix(server): fetch every branch (#1)";
export const FIXED = PASEO[GIT].replace('return "fetch"', 'return "fetch --all"');

export function usePaseo() {
  let template = "";
  let root = "";
  let paseo = "";
  let ren = "";

  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: "pipe" }).trim();
  const write = (cwd: string, files: Files) => {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(cwd, name);
      if (text === null) rmSync(file);
      else {
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, text);
      }
    }
  };
  const save = (cwd: string, title: string, files: Files = {}) => {
    write(cwd, files);
    git(cwd, "add", "-A");
    git(cwd, "commit", "-qm", title);
    return git(cwd, "rev-parse", "HEAD");
  };
  const upstream = (title: string, files: Files) => save(paseo, title, files);
  const exits = (expected: number, args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: ren,
      env: ENV,
      encoding: "utf8",
    });
    if (status !== expected)
      throw new Error(
        `paseo ${args.join(" ")} exited with ${status}, not ${expected}:\n${stdout}${stderr}`,
      );
    return stdout + stderr;
  };
  const ok = (...args: string[]) => exits(0, args);
  const fails = (...args: string[]) => exits(1, args);
  const read = (name: string) => readFileSync(path.join(ren, DAEMON, name), "utf8");
  const log = () =>
    read(LOG.slice(DAEMON.length))
      .split("\n")
      .filter(Boolean)
      .map((row) => row.split("\t"));
  const decisions = () => Object.fromEntries(log().map(([sha, decision]) => [sha, decision]));
  const state = (): Record<string, unknown> => {
    const parsed: unknown = JSON.parse(read("paseo.json"));
    if (!isRecord(parsed)) throw new Error("Expected paseo.json object");
    return parsed;
  };
  const release = (tag: string) => git(paseo, "tag", tag);
  const waiting = (output: string) => output.split("Decided:")[0];

  const open = (directory: string) => {
    root = directory;
    [paseo, ren] = [path.join(root, "paseo"), path.join(root, "ren")];
  };
  beforeAll(() => {
    template = mkdtempSync(path.join(tmpdir(), "ren-paseo-template-"));
    open(template);
    for (const cwd of [paseo, ren]) git(root, "init", "-q", "-b", "main", cwd);
    const start = upstream("Start", PASEO);
    release("v1.0.0");
    const copied = Object.entries(PASEO).filter(
      ([name]) => /^(packages\/server|patches)\//.test(name) && !/relay|hub/.test(name),
    );
    save(ren, "Start", {
      ".gitattributes": readFileSync(ATTRIBUTES, "utf8"),
      [LOG]: "",
      [`${DAEMON}paseo.json`]: json({
        repository: "../paseo",
        tag: "v1.0.0",
        commit: start,
        since: { tag: "v1.0.0", commit: start },
        copied: ["packages/server/", "patches/node-pty@*"],
        removed: ["packages/app/", "packages/server/src/hub/", RELAY],
      }),
      ...Object.fromEntries(
        copied.map(([name, text]) => [DAEMON + renamePath(name), renameText(name, text)]),
      ),
    });
  });
  beforeEach(() => {
    open(mkdtempSync(path.join(tmpdir(), "ren-paseo-")));
    cpSync(template, root, { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  afterAll(() => rmSync(template, { recursive: true, force: true }));

  return {
    commit: (title: string, files: Files = {}) => save(ren, title, files),
    decisions,
    edit: (files: Files) => write(ren, files),
    fails,
    log,
    ok,
    paseo: (...args: string[]) => git(paseo, ...args),
    read,
    release,
    ren: (...args: string[]) => git(ren, ...args),
    state,
    upstream,
    waiting,
  };
}
