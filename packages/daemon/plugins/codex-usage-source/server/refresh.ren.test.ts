import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UsageScope } from "@ren/plugin/server/usage";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createCodexKeyringLogins } from "./keyring-login.js";
import { discover, fetchUsage, type CodexLookup } from "./usage.js";
import { inputSchema } from "../shared/input.js";

const FAKE_CODEX_REFRESH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const scenario = JSON.parse(fs.readFileSync(path.join(__dirname, "scenario.json"), "utf8"));
const logPath = path.join(__dirname, "starts.log");
const record = (entry) => fs.appendFileSync(logPath, JSON.stringify(entry) + "\\n");
record({ kind: "start", pid: process.pid, args: process.argv.slice(2), home: process.env.CODEX_HOME });
if (scenario.hang) setInterval(() => {}, 1000);
else
  require("node:readline")
    .createInterface({ input: process.stdin })
    .on("line", (line) => {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) return;
      if (method === "account/read") {
        record({ kind: "account/read", params, home: process.env.CODEX_HOME });
        const finish = () => {
          if (scenario.writeAuth) {
            fs.writeFileSync(path.join(process.env.CODEX_HOME, "auth.json"), JSON.stringify(scenario.writeAuth));
          }
          const answer = scenario.answer ?? {
            result: { account: { type: "chatgpt", email: "user@example.com", planType: "pro" } },
          };
          process.stdout.write(JSON.stringify({ id, ...answer }) + "\\n");
        };
        if (scenario.delayMs) setTimeout(finish, scenario.delayMs);
        else finish();
        return;
      }
      process.stdout.write(JSON.stringify({ id, result: {} }) + "\\n");
    });
`;

const USAGE_OK_PAYLOAD = {
  plan_type: "pro",
  rate_limit: {
    primary_window: { used_percent: 0, limit_window_seconds: 604800, reset_at: 1799366658 },
    secondary_window: null,
  },
  credits: { balance: "0" },
};

let root: string;
let codexHome: string;
let authPath: string;
let codex: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "usage-codex-refresh-"));
  codexHome = join(root, "codex-home");
  await mkdir(codexHome, { recursive: true });
  authPath = join(codexHome, "auth.json");
  codex = await installCodex(root, {});
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function installCodex(folder: string, scenario: object): Promise<string> {
  await mkdir(folder, { recursive: true });
  const script = join(folder, "codex");
  await writeFile(script, FAKE_CODEX_REFRESH);
  await chmod(script, 0o755);
  await writeScenario(scenario, folder);
  if (process.platform !== "win32") return script;
  await writeFile(`${script}.cmd`, '@node "%~dp0codex" %*\r\n');
  return `${script}.cmd`;
}

function writeScenario(scenario: object, folder = root) {
  return writeFile(join(folder, "scenario.json"), JSON.stringify(scenario));
}

function writeAuthFile(token: string, accountId = "acct-1", targetPath = authPath) {
  return writeFile(
    targetPath,
    JSON.stringify({
      auth_mode: "chatgpt",
      tokens: { access_token: token, account_id: accountId },
    }),
  );
}

async function events(
  folder = root,
): Promise<Array<{ kind: string; args?: string[]; home?: string; params?: unknown }>> {
  const log = await readFile(join(folder, "starts.log"), "utf8").catch((error: unknown) => {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return "";
    }
    throw error;
  });
  return log
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function sessionScope({
  command = codex,
  offline,
}: { command?: string; offline?: boolean } = {}): UsageScope {
  return {
    kind: "session",
    provider: "codex",
    env: { CODEX_HOME: codexHome, HOME: root },
    launch: {
      command,
      args: [],
      env: { CODEX_HOME: codexHome, HOME: root, PATH: process.env.PATH ?? "" },
    },
    offline,
  };
}

function lookup(options: { deadline?: () => AbortSignal } = {}): CodexLookup {
  return { keyring: createCodexKeyringLogins(options), env: { CODEX_HOME: codexHome }, home: root };
}

function bearerHeader(init?: RequestInit): string | null {
  const headers = init?.headers;
  if (!headers) return null;
  if (headers instanceof Headers) return headers.get("Authorization");
  if (Array.isArray(headers)) {
    return headers.find(([key]) => key.toLowerCase() === "authorization")?.[1] ?? null;
  }
  const record = headers as Record<string, string>;
  return record["Authorization"] ?? record["authorization"] ?? null;
}

it("refreshes auth.json through codex app-server on 401 and retries usage once", async () => {
  await writeAuthFile("stale-token");
  await writeScenario({
    writeAuth: {
      auth_mode: "chatgpt",
      tokens: { access_token: "fresh-token", account_id: "acct-1" },
    },
  });
  const codexLookup = lookup();
  const [account] = await discover(sessionScope(), codexLookup);
  const input = inputSchema.parse(account.input);
  const seenAuth: Array<string | null> = [];

  const report = await fetchUsage(
    input,
    async (_url, init) => {
      const auth = bearerHeader(init);
      seenAuth.push(auth);
      if (auth === "Bearer stale-token") return new Response(null, { status: 401 });
      if (auth === "Bearer fresh-token") return Response.json(USAGE_OK_PAYLOAD);
      return new Response(null, { status: 500 });
    },
    codexLookup,
  );

  expect(report).toMatchObject({
    status: "available",
    planLabel: "pro",
    windows: [{ id: "weekly", usedPct: 0, remainingPct: 100 }],
  });
  expect(seenAuth).toEqual(["Bearer stale-token", "Bearer fresh-token"]);
  expect(await events()).toMatchObject([
    { kind: "start", args: ["app-server"], home: codexHome },
    { kind: "account/read", params: { refreshToken: true }, home: codexHome },
  ]);
});

it("still retries when account/read errors after writing refreshed auth.json", async () => {
  await writeAuthFile("stale-token");
  await writeScenario({
    writeAuth: {
      auth_mode: "chatgpt",
      tokens: { access_token: "fresh-after-error", account_id: "acct-1" },
    },
    answer: { error: { message: "account changed during workspace routing discovery" } },
  });
  const codexLookup = lookup();
  const [account] = await discover(sessionScope(), codexLookup);

  const report = await fetchUsage(
    inputSchema.parse(account.input),
    async (_url, init) =>
      bearerHeader(init) === "Bearer fresh-after-error"
        ? Response.json(USAGE_OK_PAYLOAD)
        : new Response(null, { status: 401 }),
    codexLookup,
  );

  expect(report).toMatchObject({ status: "available", planLabel: "pro" });
});

it("reuses an auth.json already refreshed on disk without spawning codex", async () => {
  await writeAuthFile("stale-token");
  const codexLookup = lookup();
  const [account] = await discover(sessionScope(), codexLookup);

  const report = await fetchUsage(
    inputSchema.parse(account.input),
    async (_url, init) => {
      if (bearerHeader(init) === "Bearer stale-token") {
        await writeAuthFile("disk-refreshed-token");
        return new Response(null, { status: 401 });
      }
      return Response.json(USAGE_OK_PAYLOAD);
    },
    codexLookup,
  );

  expect(report).toMatchObject({ status: "available", planLabel: "pro" });
  expect(await events()).toEqual([]);
});

it("keeps an explicit launch over a subsequent global discovery without a launch", async () => {
  await writeAuthFile("stale-token");
  await writeScenario({
    writeAuth: {
      auth_mode: "chatgpt",
      tokens: { access_token: "explicit-fresh", account_id: "acct-1" },
    },
  });
  const codexLookup = lookup();
  const [account] = await discover(sessionScope(), codexLookup);
  await discover({ kind: "global" }, codexLookup);

  const report = await fetchUsage(
    inputSchema.parse(account.input),
    async (_url, init) =>
      bearerHeader(init) === "Bearer explicit-fresh"
        ? Response.json(USAGE_OK_PAYLOAD)
        : new Response(null, { status: 401 }),
    codexLookup,
  );

  expect(report).toMatchObject({ status: "available" });
  expect((await events()).filter((item) => item.kind === "start")).toHaveLength(1);
});

it("coalesces concurrent 401 refreshes for the same auth.json into one app-server run", async () => {
  await writeAuthFile("stale-token");
  await writeScenario({
    delayMs: 150,
    writeAuth: {
      auth_mode: "chatgpt",
      tokens: { access_token: "shared-fresh", account_id: "acct-1" },
    },
  });
  const codexLookup = lookup();
  const [account] = await discover(sessionScope(), codexLookup);
  const input = inputSchema.parse(account.input);
  const api: typeof fetch = async (_url, init) =>
    bearerHeader(init) === "Bearer shared-fresh"
      ? Response.json(USAGE_OK_PAYLOAD)
      : new Response(null, { status: 401 });

  const [first, second] = await Promise.all([
    fetchUsage(input, api, codexLookup),
    fetchUsage(input, api, codexLookup),
  ]);

  expect(first).toMatchObject({ status: "available" });
  expect(second).toMatchObject({ status: "available" });
  expect((await events()).filter((item) => item.kind === "start")).toHaveLength(1);
});

it("does not spawn codex on 403 or for non-codex stores", async () => {
  await writeAuthFile("stale-token");
  const codexLookup = lookup();
  const [account] = await discover(sessionScope(), codexLookup);
  const input = inputSchema.parse(account.input);

  expect(
    await fetchUsage(input, async () => new Response(null, { status: 403 }), codexLookup),
  ).toEqual({
    status: "unavailable",
    problem: { kind: "rejected", status: 403, refreshedBy: "codex" },
  });

  const piDir = join(root, ".pi", "agent");
  await mkdir(piDir, { recursive: true });
  const piAuth = join(piDir, "auth.json");
  await writeFile(
    piAuth,
    JSON.stringify({ "openai-codex": { type: "oauth", access: "pi-token", accountId: "acct-pi" } }),
  );
  expect(
    await fetchUsage(
      { route: { store: "pi", path: piAuth } },
      async () => new Response(null, { status: 401 }),
      codexLookup,
    ),
  ).toEqual({
    status: "unavailable",
    problem: { kind: "rejected", status: 401, refreshedBy: "pi" },
  });
  expect(await events()).toEqual([]);
});

it("returns unavailable 401 without looping when refresh leaves token unchanged, fails, or still 401s", async () => {
  await writeAuthFile("stale-token");
  const codexLookup = lookup();
  const [account] = await discover(sessionScope(), codexLookup);
  const input = inputSchema.parse(account.input);
  let calls = 0;

  expect(
    await fetchUsage(
      input,
      async () => {
        calls += 1;
        return new Response(null, { status: 401 });
      },
      codexLookup,
    ),
  ).toEqual({
    status: "unavailable",
    problem: { kind: "rejected", status: 401, refreshedBy: "codex" },
  });
  expect(calls).toBe(1);

  await writeScenario({
    writeAuth: {
      auth_mode: "chatgpt",
      tokens: { access_token: "still-rejected", account_id: "acct-1" },
    },
  });
  calls = 0;
  expect(
    await fetchUsage(
      input,
      async () => {
        calls += 1;
        return new Response(null, { status: 401 });
      },
      codexLookup,
    ),
  ).toEqual({
    status: "unavailable",
    problem: { kind: "rejected", status: 401, refreshedBy: "codex" },
  });
  expect(calls).toBe(2);

  await writeAuthFile("missing-binary-token");
  const missingLookup = lookup();
  const [missingAccount] = await discover(
    sessionScope({ command: join(root, "missing", "codex") }),
    missingLookup,
  );
  expect(
    await fetchUsage(
      inputSchema.parse(missingAccount.input),
      async () => new Response(null, { status: 401 }),
      missingLookup,
    ),
  ).toEqual({
    status: "unavailable",
    problem: { kind: "rejected", status: 401, refreshedBy: "codex" },
  });
});

it("falls back to unavailable 401 when refresh times out", async () => {
  await writeAuthFile("stale-token");
  await writeScenario({ hang: true });
  const deadline = new AbortController();
  const codexLookup = lookup({ deadline: () => deadline.signal });
  const [account] = await discover(sessionScope(), codexLookup);

  const pending = fetchUsage(
    inputSchema.parse(account.input),
    async () => new Response(null, { status: 401 }),
    codexLookup,
  );
  await expect.poll(async () => (await events()).length, { timeout: 10_000 }).toBe(1);
  deadline.abort();

  expect(await pending).toEqual({
    status: "unavailable",
    problem: { kind: "rejected", status: 401, refreshedBy: "codex" },
  });
});

it("rejects refreshed credentials belonging to a different ChatGPT account", async () => {
  await writeAuthFile("stale-token", "acct-1");
  await writeScenario({
    writeAuth: {
      auth_mode: "chatgpt",
      tokens: { access_token: "other-account-token", account_id: "acct-2" },
    },
  });
  const codexLookup = lookup();
  const [account] = await discover(sessionScope(), codexLookup);

  await expect(
    fetchUsage(
      inputSchema.parse(account.input),
      async () => new Response(null, { status: 401 }),
      codexLookup,
    ),
  ).rejects.toThrow("another account");
});

it("offline discovery with auth.json never spawns codex", async () => {
  await writeAuthFile("stale-token");
  const accounts = await discover(sessionScope({ offline: true }), lookup());
  expect(accounts).toHaveLength(1);
  expect(await events()).toEqual([]);
});

it("skips app-server refresh and returns 401 when the shared fetch budget is nearly spent", async () => {
  await writeAuthFile("stale-token");
  await writeScenario({
    writeAuth: {
      auth_mode: "chatgpt",
      tokens: { access_token: "never-reached", account_id: "acct-1" },
    },
  });
  let clock = 1_000;
  const codexLookup: CodexLookup = {
    ...lookup(),
    now: () => clock,
  };
  const [account] = await discover(sessionScope(), codexLookup);

  const report = await fetchUsage(
    inputSchema.parse(account.input),
    async () => {
      clock += 14_500;
      return new Response(null, { status: 401 });
    },
    codexLookup,
  );

  expect(report).toEqual({
    status: "unavailable",
    problem: { kind: "rejected", status: 401, refreshedBy: "codex" },
  });
  expect(await events()).toEqual([]);
});

it("aborts a hung refresh inside the shared fetch budget and returns the original 401", async () => {
  await writeAuthFile("stale-token");
  await writeScenario({ hang: true });
  let clock = 1_000;
  const codexLookup: CodexLookup = {
    ...lookup(),
    now: () => clock,
  };
  const [account] = await discover(sessionScope(), codexLookup);

  const started = Date.now();
  const report = await fetchUsage(
    inputSchema.parse(account.input),
    async () => {
      clock += 13_850;
      return new Response(null, { status: 401 });
    },
    codexLookup,
  );

  expect(report).toEqual({
    status: "unavailable",
    problem: { kind: "rejected", status: 401, refreshedBy: "codex" },
  });
  expect(Date.now() - started).toBeLessThan(5_000);
});

it("returns the original 401 when the retry times out against the remaining fetch budget", async () => {
  await writeAuthFile("stale-token");
  await writeScenario({
    writeAuth: {
      auth_mode: "chatgpt",
      tokens: { access_token: "slow-retry-token", account_id: "acct-1" },
    },
  });
  let clock = 1_000;
  const baseKeyring = createCodexKeyringLogins();
  const codexLookup: CodexLookup = {
    keyring: {
      find: baseKeyring.find.bind(baseKeyring),
      read: baseKeyring.read.bind(baseKeyring),
      rememberAuthLaunch: baseKeyring.rememberAuthLaunch?.bind(baseKeyring),
      refreshAuth: async (targetPath, signal) => {
        const result = (await baseKeyring.refreshAuth?.(targetPath, signal)) ?? false;
        clock += 3_850;
        return result;
      },
    },
    env: { CODEX_HOME: codexHome },
    home: root,
    now: () => clock,
  };
  const [account] = await discover(sessionScope(), codexLookup);

  const started = Date.now();
  const report = await fetchUsage(
    inputSchema.parse(account.input),
    async (_url, init) => {
      if (bearerHeader(init) === "Bearer stale-token") {
        clock += 13_000;
        return new Response(null, { status: 401 });
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () =>
            reject(
              init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"),
            ),
          { once: true },
        );
      });
    },
    codexLookup,
  );

  expect(report).toEqual({
    status: "unavailable",
    problem: { kind: "rejected", status: 401, refreshedBy: "codex" },
  });
  expect(Date.now() - started).toBeLessThan(3_000);
});

it("returns the original 401 when the retry body read stalls past the remaining fetch budget", async () => {
  await writeAuthFile("stale-token");
  await writeScenario({
    writeAuth: {
      auth_mode: "chatgpt",
      tokens: { access_token: "stalled-body-token", account_id: "acct-1" },
    },
  });
  let clock = 1_000;
  const baseKeyring = createCodexKeyringLogins();
  const codexLookup: CodexLookup = {
    keyring: {
      find: baseKeyring.find.bind(baseKeyring),
      read: baseKeyring.read.bind(baseKeyring),
      rememberAuthLaunch: baseKeyring.rememberAuthLaunch?.bind(baseKeyring),
      refreshAuth: async (targetPath, signal) => {
        const result = (await baseKeyring.refreshAuth?.(targetPath, signal)) ?? false;
        clock += 3_850;
        return result;
      },
    },
    env: { CODEX_HOME: codexHome },
    home: root,
    now: () => clock,
  };
  const [account] = await discover(sessionScope(), codexLookup);

  const started = Date.now();
  const report = await fetchUsage(
    inputSchema.parse(account.input),
    async (_url, init) => {
      if (bearerHeader(init) === "Bearer stale-token") {
        clock += 13_000;
        return new Response(null, { status: 401 });
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"plan_type":'));
          init?.signal?.addEventListener(
            "abort",
            () => controller.error(init.signal?.reason ?? new Error("aborted")),
            { once: true },
          );
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
    codexLookup,
  );

  expect(report).toEqual({
    status: "unavailable",
    problem: { kind: "rejected", status: 401, refreshedBy: "codex" },
  });
  expect(Date.now() - started).toBeLessThan(3_000);
});
