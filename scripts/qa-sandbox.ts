import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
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

async function run(): Promise<void> {
  const { json, ...options } = parseSandboxArgs(process.argv.slice(2));
  const sandbox = await startSandbox(options);

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await sandbox.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  if (json) {
    console.log(JSON.stringify(sandbox.manifest));
  } else {
    console.log(JSON.stringify(sandbox.manifest, null, 2));
    console.error(
      `qa-sandbox (${options.preset}) ready at ${sandbox.manifest.url} — press Ctrl+C to stop`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  run().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
