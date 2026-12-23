import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve as resolvePath } from "node:path";

// Where the ren CLI lives, for the PATH entry every terminal gets. Kept
// apart from terminal.ts so the daemon can resolve it without loading node-pty.

const require = createRequire(import.meta.url);
const REN_CLI_BIN_ENTRY = "@ren/cli/bin/ren-daemon";

export function resolveRenCliBinDir(): string | null {
  const cliExecutable = resolveRenCliExecutablePath();
  return cliExecutable ? dirname(cliExecutable) : null;
}

export function resolveRenCliExecutablePath(): string | null {
  const configuredCli = process.env.REN_DAEMON_CLI?.trim();
  if (configuredCli) {
    return resolvePath(configuredCli);
  }

  const cliEntrypoint = resolveRenCliBinEntrypoint();
  if (!cliEntrypoint) {
    return null;
  }

  const npmBinDir = findNpmBinDir(dirname(cliEntrypoint));
  if (npmBinDir) {
    const shim = resolveRenCliShim(npmBinDir);
    if (shim) {
      return shim;
    }
  }

  return cliEntrypoint;
}

function resolveRenCliBinEntrypoint(): string | null {
  try {
    return require.resolve(REN_CLI_BIN_ENTRY);
  } catch {
    return null;
  }
}

function findNpmBinDir(startPath: string): string | null {
  let current = startPath;
  while (true) {
    const candidate = join(current, "node_modules", ".bin");
    if (hasRenCliShim(candidate)) {
      return candidate;
    }

    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function hasRenCliShim(binDir: string): boolean {
  return resolveRenCliShim(binDir) !== null;
}

function resolveRenCliShim(binDir: string): string | null {
  for (const name of renCliShimNames()) {
    const candidate = join(binDir, name);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function renCliShimNames(): string[] {
  return process.platform === "win32" ? ["ren-daemon.cmd", "ren-daemon.exe", "ren-daemon"] : ["ren-daemon"];
}
