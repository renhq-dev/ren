import path from "node:path";
import {
  getRelativePathInsideRoot,
  isPathInsideRoot,
  normalizePathForIdentity,
} from "../utils/path.js";
import { resolveRenWorktreesBaseRoot } from "../utils/worktree.js";
import { expandUserPath, resolvePathFromBase } from "./path-utils.js";

export const DAEMON_STATE_ACCESS_MESSAGE = "Access to ren daemon state is not allowed";

/**
 * Directories under `$REN_DAEMON_HOME` that hold user content clients read back:
 * pasted uploads, provider image outputs, agent-written plans that users open from chat links, and ren-managed
 * projectless workspace directories.
 * The managed worktrees root is added separately because it is configurable.
 */
const USER_CONTENT_DIRECTORIES = [
  "uploads",
  "paseo-attachments",
  "plans",
  "visuals",
  "workspaces",
];

/**
 * Top-level secret directories under `$REN_DAEMON_HOME` refused for every client,
 * including owners (e.g. terminal-worker holds per-worker secrets and sockets).
 */
const SECRET_TOP_LEVEL_DIRECTORIES = new Set(["terminal-worker"]);

/**
 * Top-level secret files under `$REN_DAEMON_HOME` refused for every client,
 * including owners. Stripping one optional leading dot and matching `<prefix>`
 * or `<prefix>.` covers atomic temporary files (`.hosts.json.<pid>.<id>`).
 * `hosts-` covers `connected-hosts`'s `.hosts-<id>.tmp` writer.
 */
const SECRET_TOP_LEVEL_PREFIXES = [
  "daemon-keypair.json",
  "client-keypair.json",
  "hosts.json",
];

function isBlanketBannedSecret(relativeToHome: string): boolean {
  const firstSegment = relativeToHome.split(/[\\/]/)[0]?.toLowerCase() ?? "";
  if (!firstSegment) return false;
  if (SECRET_TOP_LEVEL_DIRECTORIES.has(firstSegment)) return true;
  const normalized = firstSegment.startsWith(".") ? firstSegment.slice(1) : firstSegment;
  if (normalized.startsWith("hosts-")) return true;
  return SECRET_TOP_LEVEL_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}.`),
  );
}

export interface DaemonStateGuardOptions {
  renHome: string;
  /** The configured worktrees root, absolute or relative to `renHome`. */
  worktreesRoot?: string;
  /**
   * Whether the caller has owner-level daemon authority (`daemon.manage` and
   * `access.manage`). Evaluated per check so live permission updates apply
   * immediately. Defaults to false (fail-closed).
   */
  canAccessDaemonState?: () => boolean;
}

/**
 * Protects daemon state and secrets under `$REN_DAEMON_HOME` from client file
 * operations.
 *
 * - Secret files and directories (credentials, keys, host links, terminal
 *   worker secrets) are refused for every client, including owners.
 * - Non-secret daemon files (such as `config.json`, `daemon.log`, and plugins)
 *   stay accessible to owners (`canAccessDaemonState() === true`) and are
 *   refused for scoped principals, except for the managed worktrees root and
 *   user-content directories.
 * - Paths are compared after `..` and symlinks resolve, so a link from a
 *   workspace into `$REN_DAEMON_HOME` follows the same rule.
 */
export class DaemonStateGuard {
  private readonly renHome: string;
  private readonly readableRoots: string[];
  private readonly canAccessDaemonState: () => boolean;

  constructor(options: DaemonStateGuardOptions) {
    this.renHome = path.resolve(options.renHome);
    this.readableRoots = [
      resolveRenWorktreesBaseRoot({
        renHome: this.renHome,
        worktreesRoot: options.worktreesRoot,
      }),
      ...USER_CONTENT_DIRECTORIES.map((name) => path.join(this.renHome, name)),
    ];
    this.canAccessDaemonState = options.canAccessDaemonState ?? (() => false);
  }

  /** Whether `relativePath` under the client's `cwd` is refused by this guard. */
  reachesDaemonState(input: { cwd: string; relativePath?: string }): boolean {
    return this.isDaemonState(
      resolvePathFromBase(expandUserPath(input.cwd), input.relativePath ?? "."),
    );
  }

  private isDaemonState(requested: string): boolean {
    // Directories can be created after the daemon starts, so resolve them per check.
    const home = normalizePathForIdentity(this.renHome);
    const target = normalizePathForIdentity(requested);
    const relative = getRelativePathInsideRoot(home, target);
    if (relative === null) return false;
    if (isBlanketBannedSecret(relative)) return true;
    if (this.canAccessDaemonState()) return false;
    return !this.readableRoots.some((readableRoot) => {
      const root = normalizePathForIdentity(readableRoot);
      // A worktrees root set to the home itself, or above it, opens nothing.
      return !isPathInsideRoot(root, home) && isPathInsideRoot(root, target);
    });
  }
}
