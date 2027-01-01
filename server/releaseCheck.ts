import { hostRelease } from "./hostRuntime.ts";
import fsp from "node:fs/promises";
import { parseReleaseCheck, type ReleaseCheck } from "../src/lib/platform/releaseCheck.ts";
import { isRecord } from "../packages/daemon/packages/protocol/src/ren/records.ts";
import { writeJsonAtomic } from "./httpUtils.ts";

export const RELEASE_URL = "https://registry.npmjs.org/renhq/latest";
export const RELEASE_TTL_MS = 4 * 60 * 60 * 1000;
const RELEASE_TIMEOUT_MS = 5000;

type SavedRelease = ReleaseCheck & { checkedAt: number };

interface ReleaseCheckerOptions {
  cacheFile: string;
  disabled: boolean;
  managed?: boolean;
  fetch?: typeof fetch;
  now?: () => number;
}

export function isReleaseCheckDisabled(env: Readonly<Record<string, string | undefined>>): boolean {
  return ["1", "true"].includes(env.REN_NO_UPDATE_CHECK?.trim().toLowerCase() ?? "");
}

export function createReleaseChecker(options: ReleaseCheckerOptions) {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  let saved: SavedRelease | null = null;
  let inFlight: Promise<SavedRelease> | null = null;

  const readSaved = async (): Promise<SavedRelease | null> => {
    if (saved) return saved;
    try {
      const file = parseReleaseCheck(JSON.parse(await fsp.readFile(options.cacheFile, "utf8")));
      if (file?.checkedAt != null) saved ??= { ...file, checkedAt: file.checkedAt };
    } catch {
      return saved;
    }
    return saved;
  };

  const isFresh = (release: SavedRelease): boolean => {
    const age = now() - release.checkedAt;
    return age >= 0 && age < RELEASE_TTL_MS;
  };

  const requestLatest = async (): Promise<SavedRelease> => {
    if (options.managed) {
      const release = await hostRelease(undefined, fetcher);
      return {
        latestVersion: release.version,
        terminalWorker: release.terminalWorker,
        checkedAt: now(),
      };
    }
    const res = await fetcher(RELEASE_URL, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(RELEASE_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`npm answered ${res.status}`);
    }
    const body: unknown = await res.json();
    const release = isRecord(body)
      ? parseReleaseCheck({
          latestVersion: body.version,
          terminalWorker: body.terminalWorker,
          checkedAt: now(),
        })
      : null;
    if (!release?.latestVersion || release.checkedAt === null)
      throw new Error("npm sent an invalid version");
    return { ...release, checkedAt: release.checkedAt };
  };

  const refresh = (): Promise<SavedRelease> => {
    inFlight ??= (async () => {
      try {
        const release = await requestLatest();
        saved = release;
        try {
          await writeJsonAtomic(options.cacheFile, release);
        } catch {
          return release;
        }
        return release;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };

  return async (force: boolean): Promise<ReleaseCheck> => {
    if (options.disabled) return { latestVersion: null, checkedAt: null, disabled: true };
    const known = await readSaved();
    if (known && !force && isFresh(known)) return known;
    try {
      return await refresh();
    } catch (err) {
      if (known && !force) return known;
      const error = err instanceof Error ? err.message : String(err);
      return { latestVersion: null, checkedAt: null, ...known, error };
    }
  };
}
