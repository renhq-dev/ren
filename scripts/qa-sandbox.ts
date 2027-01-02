import { once } from "node:events";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { runQaCli } from "./qa-cli.ts";
import { cliArgs, readSandboxOptions, SANDBOX_OPTIONS } from "./sandbox/args.ts";
import { assertAllowedSandboxPort, startSandbox } from "./sandbox/runner.ts";
import type { StartSandboxOptions } from "./sandbox/types.ts";

export function parseSandboxArgs(argv: readonly string[]): StartSandboxOptions & { json: boolean } {
  const { values } = parseArgs({
    args: cliArgs(argv),
    options: {
      ...SANDBOX_OPTIONS,
      host: { type: "string", default: "127.0.0.1" },
      port: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const port = values.port === undefined ? undefined : Number(values.port);
  if (port !== undefined) assertAllowedSandboxPort(port);
  const { preset = "default", ...sandbox } = readSandboxOptions(values);
  return {
    ...sandbox,
    preset,
    host: values.host,
    ...(port !== undefined ? { port } : {}),
    json: values.json,
  };
}

async function run(signal: AbortSignal): Promise<void> {
  const { json, ...options } = parseSandboxArgs(process.argv.slice(2));
  const sandbox = await startSandbox(
    {
      ...options,
      ...(process.env.REN_SANDBOX_MAX_LIFETIME_MS === undefined ? { maxLifetimeMs: null } : {}),
    },
    signal,
  );

  try {
    signal.throwIfAborted();
    if (json) {
      console.log(JSON.stringify(sandbox.manifest));
    } else {
      console.log(JSON.stringify(sandbox.manifest, null, 2));
      console.error(
        `qa-sandbox (${options.preset}) ready at ${sandbox.manifest.url} — press Ctrl+C to stop`,
      );
    }
    await once(signal, "abort");
  } finally {
    await sandbox.close();
  }
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runQaCli(run);
}
