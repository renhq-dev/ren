import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { execCommand } from "@ren/plugin/server";
import type { UsageScope } from "@ren/plugin/server/usage";
import type { Input } from "../shared/input.js";

/** The OpenCode installed for the daemon's user. */
export interface OpenCodeInstall {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** Where OpenCode 1 keeps its logins. */
  authFile: string;
}

/** A credential OpenCode can serve Go with. Anything else on the integration is ignored. */
export type GoCredential =
  | { type: "key"; key: string }
  | { type: "console"; access: string; expires: number; orgID: string };

/** The selected credential on each integration that can carry OpenCode Go. */
export interface Logins {
  /** OpenCode binds Go to this integration when the Console workspace has Go. */
  opencode: GoCredential | null;
  go: GoCredential | null;
}

const CONSOLE_SERVER = "https://opencode.ai/console";
const ORGANIZATION_ID = /^(?:org|wrk)_[A-Za-z0-9]+$/;
const VERSION = /^(?:opencode\s+)?v?(\d+)\./i;

const fileSchema = z.object({
  "opencode-go": z.object({ type: z.literal("api"), key: z.string().min(1) }).optional(),
});
const exportSchema = z.array(
  z.object({ integrationID: z.string(), active: z.boolean().nullish(), value: z.unknown() }),
);
/** The error of a process that Node stopped at its timeout. */
const stoppedSchema = z.object({ killed: z.literal(true) });
const metadataSchema = z
  .object({ server: z.string().optional(), orgID: z.string().optional() })
  .optional();
const credentialSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("key"), key: z.string().min(1), metadata: metadataSchema }),
  z.object({
    type: z.literal("oauth"),
    access: z.string().min(1),
    expires: z.number(),
    metadata: metadataSchema,
  }),
]);

export function installedOpenCode(
  env: NodeJS.ProcessEnv = process.env,
  launch?: UsageScope["launch"],
): OpenCodeInstall {
  const resolvedEnv = launch ? { ...env, ...launch.env } : env;
  const dataHome =
    resolvedEnv.XDG_DATA_HOME || join(resolvedEnv.HOME || homedir(), ".local", "share");
  return {
    command: launch?.command ?? "opencode",
    args: launch ? [...launch.args] : [],
    env: resolvedEnv,
    authFile: join(dataHome, "opencode", "auth.json"),
  };
}

/**
 * Where the installed OpenCode keeps its logins. OpenCode 2 keeps them behind its own credential
 * listing, and `readLogins` adds the auth.json Go key to it. OpenCode 1 keeps them in auth.json
 * only, even though its database has a credential table too.
 */
export async function inspectLoginStore(
  install: OpenCodeInstall,
): Promise<{ store: Input["store"]; versionFailed: boolean }> {
  let version: string;
  try {
    const { stdout } = await run(install, ["--version"], { timeout: 5_000 });
    version = stdout.trim();
  } catch (error) {
    // A check that was cut off does not show which store OpenCode uses.
    if (stoppedSchema.safeParse(error).success)
      throw new Error("OpenCode did not report its version in time.", { cause: error });
    const details = processErrorDetails(error);
    if (details.code !== "ENOENT") {
      console.warn(
        { command: install.command, code: details.code, signal: details.signal },
        "OpenCode version check failed; falling back to auth.json",
      );
      return { store: "file", versionFailed: true };
    }
    // The daemon treats a missing or failing OpenCode as OpenCode 1 too.
    return { store: "file", versionFailed: false };
  }
  return {
    store: Number(VERSION.exec(version)?.[1] ?? 1) >= 2 ? "credentials" : "file",
    versionFailed: false,
  };
}

export async function loginStore(install: OpenCodeInstall): Promise<Input["store"]> {
  return (await inspectLoginStore(install)).store;
}

/**
 * Re-reads the store. OpenCode 2 imports auth.json only once, so a Go key saved there later is in
 * no other place: the file's key stands in when OpenCode 2 has no `opencode-go` login. A stale key
 * in the file never replaces a login OpenCode 2 has. A failed OpenCode 2 read throws, because it
 * does not show which logins OpenCode 2 has.
 */
export async function inspectLogins(
  install: OpenCodeInstall,
  store: Input["store"],
): Promise<{ logins: Logins; fileReadError: boolean }> {
  if (store === "file") {
    const file = await inspectFileLogin(install.authFile);
    return { logins: { opencode: null, go: file.credential }, fileReadError: file.readError };
  }
  const credentials = await exportCredentials(install);
  const selected = (integrationID: string) => {
    const entry =
      credentials.find((item) => item.integrationID === integrationID && item.active === true) ??
      credentials.find((item) => item.integrationID === integrationID && item.active == null);
    return entry ? goCredential(integrationID, entry.value) : null;
  };
  const goFromExport = selected("opencode-go");
  const file = goFromExport ? { credential: null, readError: false } : await inspectFileLogin(install.authFile);
  return {
    logins: {
      opencode: selected("opencode"),
      go: goFromExport ?? file.credential,
    },
    fileReadError: file.readError,
  };
}

export async function readLogins(install: OpenCodeInstall, store: Input["store"]): Promise<Logins> {
  return (await inspectLogins(install, store)).logins;
}

/** Runs OpenCode for plain output. OpenCode 2 colors it when the environment forces colors. */
function run(
  install: OpenCodeInstall,
  args: string[],
  options: { timeout: number; maxBuffer?: number },
) {
  return execCommand(install.command, [...install.args, ...args], {
    ...options,
    env: { ...install.env, NO_COLOR: "1" },
  });
}

async function inspectFileLogin(
  path: string,
): Promise<{ credential: GoCredential | null; readError: boolean }> {
  try {
    const auth = fileSchema.parse(JSON.parse(await readFile(path, "utf8")));
    const key = auth["opencode-go"]?.key;
    return { credential: key ? { type: "key", key } : null, readError: false };
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT") return { credential: null, readError: false };
    return { credential: null, readError: true };
  }
}

async function exportCredentials(install: OpenCodeInstall) {
  try {
    // Without --standalone the command starts OpenCode's background service and leaves it running.
    const { stdout } = await run(install, ["auth", "export", "--standalone"], {
      timeout: 10_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    return exportSchema.parse(JSON.parse(stdout));
  } catch (error) {
    console.warn(
      { command: install.command, ...exportErrorDetails(error) },
      "OpenCode credential export failed",
    );
    // The command's output holds every secret, so its error is not passed on.
    throw new Error("OpenCode could not list its logins. OpenCode 2.0.20 or newer is required.");
  }
}

function processErrorDetails(error: unknown): {
  code: number | string | null;
  signal: string | null;
  timedOut: boolean;
} {
  if (!error || typeof error !== "object") {
    return { code: null, signal: null, timedOut: false };
  }
  const candidate = error as { code?: unknown; signal?: unknown; killed?: unknown };
  const code =
    typeof candidate.code === "number" || typeof candidate.code === "string"
      ? candidate.code
      : null;
  const signal = typeof candidate.signal === "string" ? candidate.signal : null;
  const timedOut = candidate.killed === true;
  return { code, signal, timedOut };
}

function exportErrorDetails(error: unknown) {
  if (error instanceof z.ZodError) return { reason: "invalid_schema" as const };
  if (error instanceof SyntaxError) return { reason: "invalid_json" as const };
  return { reason: "command_failed" as const, ...processErrorDetails(error) };
}

function goCredential(integrationID: string, value: unknown): GoCredential | null {
  const parsed = credentialSchema.safeParse(value);
  if (!parsed.success) return null;
  const { data } = parsed;
  // A credential for another Console never goes to opencode.ai.
  if (consoleServer(data.metadata?.server) !== CONSOLE_SERVER) return null;
  if (data.type === "key") return { type: "key", key: data.key };
  const orgID = data.metadata?.orgID;
  if (integrationID !== "opencode" || !orgID || !ORGANIZATION_ID.test(orgID)) return null;
  return { type: "console", access: data.access, expires: data.expires, orgID };
}

// OpenCode defaults a missing server to the Console and maps the retired host onto it.
function consoleServer(server: string | undefined): string {
  return (server ?? CONSOLE_SERVER).replace(
    /^https:\/\/console\.opencode\.ai(?=\/|$)/,
    CONSOLE_SERVER,
  );
}
