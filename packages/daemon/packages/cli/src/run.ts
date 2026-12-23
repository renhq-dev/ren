import { renderErrorAsync, toCommandError, defaultOutputOptions } from "./output/render-async.js";
import { createCliForArgv } from "./cli.js";

export interface RunCliOptions {
  nodeArgv?: [string, string];
}

export function createCliParseArgv(input: {
  argv: string[];
  nodeArgv?: [string, string];
}): string[] {
  const nodeArgv = input.nodeArgv ?? ["ren-daemon", "ren-daemon"];
  return [...nodeArgv, ...(input.argv.length === 0 ? ["--help"] : input.argv)];
}

// The program that started the CLI can close its end of stdout before the output
// is written, as `ren-daemon ls | head -1` or a launcher that discards output does.
// Drop the output nobody reads and let the command finish, instead of surfacing
// the failed write as an uncaught error.
function ignoreClosedStdout(error: NodeJS.ErrnoException): void {
  if (error.code !== "EPIPE") {
    throw error;
  }
}

export async function runCli(argv: string[], options: RunCliOptions = {}): Promise<number> {
  if (!process.stdout.listeners("error").includes(ignoreClosedStdout)) {
    process.stdout.on("error", ignoreClosedStdout);
  }

  const parseArgv = createCliParseArgv({ argv, nodeArgv: options.nodeArgv });
  const program = await createCliForArgv(parseArgv.slice(2));
  try {
    await program.parseAsync(parseArgv, { from: "node" });
  } catch (error) {
    process.stderr.write(
      (await renderErrorAsync(toCommandError(error), {
        ...defaultOutputOptions,
        format: argv.includes("--json") ? "json" : "table",
      })) + "\n",
    );
    return 1;
  }
  return typeof process.exitCode === "number" ? process.exitCode : 0;
}
