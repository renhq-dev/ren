import { basename, dirname, join } from "node:path";
import { z } from "zod";
import {
  hashAccountKey,
  isWrapperLaunch,
  unavailable,
  type UsageAccount,
  type UsageDiscoveryResult,
  type UsageScope,
  toneFromUsedPct,
  windowFromUsedPct,
  type UsageReport,
} from "@ren/plugin/server/usage";
import type { Input } from "../shared/input.js";
import { NO_SUBSCRIPTION, readConsoleGo } from "./console.js";
import {
  inspectLoginStore,
  inspectLogins,
  installedOpenCode,
  loginStore,
  readLogins,
  type GoCredential,
  type OpenCodeInstall,
} from "./opencode.js";

const windowSchema = z.object({
  status: z.enum(["ok", "rate-limited"]),
  percent: z.number().finite(),
  resetsAt: z.iso.datetime(),
});
const responseSchema = z.object({
  usage: z.object({ rolling: windowSchema, weekly: windowSchema, monthly: windowSchema }),
});

const MAX_CACHED_LAUNCHES = 256;
const launches = new Map<string, OpenCodeInstall>();

export async function discover(install = installedOpenCode()): Promise<UsageAccount[]> {
  const store = await loginStore(install);
  const logins = await readLogins(install, store);
  if (!logins.opencode && !logins.go) return [];
  // One OpenCode data directory holds one Go login, whichever store it lives in. Usage settings
  // are saved per account, so a login OpenCode 2 imports keeps the identity it had in auth.json.
  return [{ key: hashAccountKey(install.authFile), input: { store } }];
}

export async function discoverWithStatus(
  install = installedOpenCode(),
): Promise<UsageDiscoveryResult> {
  try {
    const { store, versionFailed } = await inspectLoginStore(install);
    const { logins, fileReadError } = await inspectLogins(install, store);
    if (logins.opencode || logins.go) {
      return { accounts: [{ key: hashAccountKey(install.authFile), input: { store } }] };
    }
    if (versionFailed) {
      return {
        accounts: [],
        unresolved: [
          {
            provider: "opencode",
            tier: "attention",
            reason: "cli_error",
            title: "Couldn't check OpenCode login",
            shortReason: "Couldn't check login",
            detail:
              "OpenCode couldn't list its saved logins. Check your OpenCode installation and sign-in.",
          },
        ],
      };
    }
    if (fileReadError) {
      return {
        accounts: [],
        unresolved: [
          {
            provider: "opencode",
            tier: "attention",
            reason: "auth_read_error",
            title: "Couldn't read OpenCode login",
            shortReason: "Couldn't read login",
            detail: "OpenCode's saved logins couldn't be read. Sign in again to restore quota.",
          },
        ],
      };
    }
    return {
      accounts: [],
      unresolved: [
        {
          provider: "opencode",
          tier: "not_reporting",
          reason: "no_go_login",
          title: "No OpenCode Go login",
          shortReason: "No OpenCode Go login",
          detail: "OpenCode reports quota only for an OpenCode Go login.",
        },
      ],
    };
  } catch {
    return {
      accounts: [],
      preservePrevious: true,
      unresolved: [
        {
          provider: "opencode",
          tier: "attention",
          reason: "cli_error",
          title: "Couldn't check OpenCode login",
          shortReason: "Couldn't check login",
          detail:
            "OpenCode couldn't list its saved logins. Check your OpenCode installation and sign-in.",
        },
      ],
    };
  }
}

export async function discoverGlobal(
  scope: Extract<UsageScope, { kind: "global" }>,
  install?: OpenCodeInstall,
): Promise<UsageAccount[]> {
  const target =
    install ??
    (scope.launch
      ? installedOpenCode(withFallbackPath(scope.launch.env), scope.launch)
      : installedOpenCode());
  const accounts = await discover(target);
  if (!accounts.length || install || !scope.launch) return accounts;
  return withScopedAccounts(accounts, target);
}

export async function discoverGlobalWithStatus(
  scope: Extract<UsageScope, { kind: "global" }>,
  install?: OpenCodeInstall,
): Promise<UsageDiscoveryResult> {
  const target =
    install ??
    (scope.launch
      ? installedOpenCode(withFallbackPath(scope.launch.env), scope.launch)
      : installedOpenCode());
  const result = await discoverWithStatus(target);
  if (!result.accounts.length || install || !scope.launch) return result;
  return { ...result, accounts: withScopedAccounts(result.accounts, target) };
}

export async function discoverSession(
  scope: Extract<UsageScope, { kind: "session" }>,
  install?: OpenCodeInstall,
): Promise<UsageAccount[]> {
  if (scope.provider !== "opencode") return [];
  if (scope.model !== undefined && !scope.model.startsWith("opencode-go/")) return [];
  const target = install ?? installedOpenCode(withFallbackPath(scope.env, scope.launch), scope.launch);
  const accounts = await discover(target);
  if (!accounts.length || install) return accounts;
  return withScopedAccounts(accounts, target);
}

export async function discoverSessionWithStatus(
  scope: Extract<UsageScope, { kind: "session" }>,
  install?: OpenCodeInstall,
): Promise<UsageDiscoveryResult> {
  if (scope.provider !== "opencode") return { accounts: [] };
  if (scope.model !== undefined && !scope.model.startsWith("opencode-go/")) return { accounts: [] };
  const target = install ?? installedOpenCode(withFallbackPath(scope.env, scope.launch), scope.launch);
  const result = await discoverWithStatus(target);
  if (scope.offline) return { accounts: !result.accounts.length || install ? result.accounts : withScopedAccounts(result.accounts, target) };
  if (!result.accounts.length || install) return result;
  return { ...result, accounts: withScopedAccounts(result.accounts, target) };
}

export async function fetchUsage(
  input: Input,
  fetchApi: typeof fetch = fetch,
  install?: OpenCodeInstall,
): Promise<UsageReport> {
  const target = install ?? installFromInput(input);
  const logins = await readLogins(target, input.store);
  const only = logins.opencode ?? logins.go;
  if (!only) throw new Error("OpenCode Go login no longer exists");
  if (logins.opencode && logins.go) return readEitherLogin(logins.opencode, logins.go, fetchApi);
  return readCredential(only, fetchApi, { workspaceKey: only === logins.opencode });
}

function withFallbackPath(
  env: NodeJS.ProcessEnv,
  launch?: UsageScope["launch"],
): NodeJS.ProcessEnv {
  const hasPath = env.PATH !== undefined || launch?.env.PATH !== undefined;
  if (hasPath || process.env.PATH === undefined) return env;
  return { PATH: process.env.PATH, ...env };
}

function withScopedAccounts(accounts: UsageAccount[], target: OpenCodeInstall): UsageAccount[] {
  const scoped: UsageAccount[] = [];
  for (const account of accounts) {
    const base = account.input as Input;
    scoped.push({
      key: scopedAccountKey(target, base.store),
      ...(account.label ? { label: account.label } : {}),
      input: buildInput(base.store, target),
    });
  }
  return scoped;
}

const ENV_ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
const ENV_LOCATOR_KEYS = new Set(["HOME", "XDG_DATA_HOME", "OPENCODE_DB", "OPENCODE_CONFIG_DIR"]);

function unwrapEnvCommand(
  command: string,
  args: readonly string[],
): { command: string; args: readonly string[]; locators: Record<string, string> } {
  if (!/^env(?:\.exe)?$/i.test(basename(command.replaceAll("\\", "/")))) {
    return { command, args, locators: {} };
  }
  const locators: Record<string, string> = {};
  let optionsEnded = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!optionsEnded) {
      if (arg === "--") {
        optionsEnded = true;
        continue;
      }
      if (arg === "-u" || arg === "--unset" || arg === "-C" || arg === "--chdir") {
        i += 1;
        continue;
      }
      if (arg.startsWith("-") && arg !== "-") {
        continue;
      }
    }
    const assignment = ENV_ASSIGNMENT.exec(arg);
    if (assignment) {
      const [, name, value] = assignment;
      if (name && ENV_LOCATOR_KEYS.has(name) && value !== undefined) {
        locators[name] = value;
      }
      continue;
    }
    return { command: arg, args: args.slice(i + 1), locators };
  }
  return { command, args, locators };
}

function scopedAccountKey(target: OpenCodeInstall, store: Input["store"]): string {
  if (store === "file") {
    return hashAccountKey(target.authFile);
  }
  const unwrapped = unwrapEnvCommand(target.command, target.args);
  const env =
    Object.keys(unwrapped.locators).length > 0
      ? { ...target.env, ...unwrapped.locators }
      : target.env;
  const authFile =
    unwrapped.locators.XDG_DATA_HOME || unwrapped.locators.HOME
      ? join(
          env.XDG_DATA_HOME || join(env.HOME || "", ".local", "share"),
          "opencode",
          "auth.json",
        )
      : target.authFile;
  const database =
    env.OPENCODE_DB && env.OPENCODE_DB !== process.env.OPENCODE_DB ? env.OPENCODE_DB : undefined;
  const configDir =
    env.OPENCODE_CONFIG_DIR && env.OPENCODE_CONFIG_DIR !== process.env.OPENCODE_CONFIG_DIR
      ? env.OPENCODE_CONFIG_DIR
      : undefined;
  const customCommand =
    unwrapped.args.length > 0 ||
    isWrapperLaunch({
      launch: { command: unwrapped.command, args: [...unwrapped.args] },
      expectedBinary: "opencode",
    })
      ? [unwrapped.command, unwrapped.args]
      : undefined;
  if (!database && !configDir && !customCommand) {
    return hashAccountKey(authFile);
  }
  return hashAccountKey(
    JSON.stringify([authFile, database ?? null, configDir ?? null, customCommand ?? null]),
  );
}

function canonicalInstallKey(install: OpenCodeInstall): string {
  const sortedEnv = Object.entries(install.env)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({
    command: install.command,
    args: install.args,
    authFile: install.authFile,
    env: sortedEnv,
  });
}

function rememberLaunch(install: OpenCodeInstall): string {
  const locator = hashAccountKey(canonicalInstallKey(install));
  launches.delete(locator);
  launches.set(locator, {
    command: install.command,
    args: [...install.args],
    env: { ...install.env },
    authFile: install.authFile,
  });
  while (launches.size > MAX_CACHED_LAUNCHES) {
    const oldestKey = launches.keys().next().value;
    if (oldestKey === undefined) break;
    launches.delete(oldestKey);
  }
  return locator;
}

function sameEnv(a: NodeJS.ProcessEnv, b: NodeJS.ProcessEnv): boolean {
  const keysA = Object.keys(a).filter((key) => a[key] !== undefined);
  const keysB = Object.keys(b).filter((key) => b[key] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function buildInput(store: Input["store"], target: OpenCodeInstall): Input {
  const defaultInstall = installedOpenCode();
  if (store === "credentials") {
    const isDefault =
      target.command === defaultInstall.command &&
      target.args.length === 0 &&
      target.authFile === defaultInstall.authFile &&
      sameEnv(target.env, defaultInstall.env);
    return isDefault ? { store } : { store, launch: rememberLaunch(target) };
  }
  const dataHome =
    target.authFile !== defaultInstall.authFile ? dirname(dirname(target.authFile)) : undefined;
  const database =
    target.env.OPENCODE_DB && target.env.OPENCODE_DB !== process.env.OPENCODE_DB
      ? target.env.OPENCODE_DB
      : undefined;
  const input: Input = { store };
  if (dataHome) input.dataHome = dataHome;
  if (database) input.database = database;
  return input;
}

function installFromInput(input: Input): OpenCodeInstall {
  if (input.launch) {
    const cached = launches.get(input.launch);
    if (!cached) throw new Error("OpenCode launch no longer exists");
    launches.delete(input.launch);
    launches.set(input.launch, cached);
    return cached;
  }
  return installedOpenCode(envWithInput(process.env, input));
}

function envWithInput(env: NodeJS.ProcessEnv, input: Input): NodeJS.ProcessEnv {
  if (!input.dataHome && !input.database) return env;
  return {
    ...env,
    ...(input.dataHome ? { XDG_DATA_HOME: input.dataHome } : {}),
    ...(input.database ? { OPENCODE_DB: input.database } : {}),
  };
}

/**
 * OpenCode serves Go with the `opencode` credential whenever that Console workspace has Go, so
 * the card follows it. The `opencode-go` key serves Go when the Console refuses that credential.
 * A temporary failure keeps OpenCode on the `opencode` credential, so it throws instead.
 */
async function readEitherLogin(
  opencode: GoCredential,
  go: GoCredential,
  fetchApi: typeof fetch,
): Promise<UsageReport> {
  if (opencode.type === "console") {
    const signIn = await readSignIn(opencode, fetchApi);
    if (signIn.status !== "unavailable") return signIn;
    const fallback = await readCredential(go, fetchApi);
    // A connected Console account explains a rejected fallback key better than the key does.
    return isRejected(fallback) ? signIn : fallback;
  }
  const primary = await readCredential(opencode, fetchApi, { workspaceKey: true });
  return primary.status === "unavailable" ? readCredential(go, fetchApi) : primary;
}

function readCredential(
  credential: GoCredential,
  fetchApi: typeof fetch,
  options: { workspaceKey?: boolean } = {},
): Promise<UsageReport> {
  return credential.type === "console"
    ? readSignIn(credential, fetchApi)
    : readKey(credential.key, fetchApi, options);
}

async function readSignIn(
  signIn: Extract<GoCredential, { type: "console" }>,
  fetchApi: typeof fetch,
): Promise<UsageReport> {
  // OpenCode refreshes the sign-in itself; reading never competes with it.
  if (signIn.expires > 0 && signIn.expires <= Date.now())
    return unavailable({
      kind: "expired",
      expiresAt: new Date(signIn.expires).toISOString(),
      refreshedBy: "opencode",
    });
  return readConsoleGo({ token: signIn.access, orgID: signIn.orgID }, fetchApi);
}

/**
 * A key reads the Console meters first, since the usage API floors each percent. Any Console
 * failure falls through to the usage API, which decides what the key's errors mean. The Console
 * gets a short budget so the usage API still answers within the daemon's 20 second refresh.
 */
async function readKey(
  key: string,
  fetchApi: typeof fetch,
  { workspaceKey = false }: { workspaceKey?: boolean } = {},
): Promise<UsageReport> {
  const fromConsole = await readConsoleGo({ token: key }, fetchApi, 3_000).catch(() => null);
  if (fromConsole?.status === "available") return fromConsole;
  const response = await fetchApi("https://opencode.ai/zen/go/v1/usage", {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  // The usage API accepts any key of a Console workspace and refuses one without Go.
  if (response.status === 403 && workspaceKey) return NO_SUBSCRIPTION;
  if (response.status === 401 || response.status === 403)
    return unavailable({ kind: "rejected", status: response.status, refreshedBy: "opencode" });
  if (!response.ok) throw new Error(`OpenCode Go usage API returned ${response.status}`);
  const data = responseSchema.parse(await response.json());
  const windows = (
    [
      // The rolling window's length is not reported, so its percent stands without a name.
      ["rolling", "Rolling", "", data.usage.rolling],
      ["weekly", "Weekly", "wk", data.usage.weekly],
      ["monthly", "Monthly", "mo", data.usage.monthly],
    ] as const
  ).map(([id, label, shortLabel, value]) =>
    windowFromUsedPct({
      id,
      label,
      shortLabel,
      utilizationPct: value.percent,
      resetsAt: value.resetsAt,
      tone: toneFromUsedPct(value.percent),
    }),
  );
  return { status: "available", planLabel: "Go", windows };
}

function isRejected(report: UsageReport): boolean {
  return report.status === "unavailable" && report.problem.kind === "rejected";
}
