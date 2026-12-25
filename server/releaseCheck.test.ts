import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createReleaseChecker,
  isReleaseCheckDisabled,
  RELEASE_TTL_MS,
  RELEASE_URL,
  UNPUBLISHED_TTL_MS,
} from "./releaseCheck.ts";

const START = 1_800_000_000_000;
const published = (version: unknown) => async () =>
  new Response(JSON.stringify({ name: "renhq", version }));
const status = (code: number) => async () => new Response("{}", { status: code });
const offline = async () => {
  throw new Error("fetch failed");
};

let dir: string;
let cacheFile: string;
let clock: number;
let answer: () => Promise<Response>;
const npm = vi.fn<typeof fetch>(() => answer());

beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-release-check-"));
  cacheFile = path.join(dir, "release-check.json");
  clock = START;
  answer = published("0.2.0");
  npm.mockClear();
});
afterEach(() => fsp.rm(dir, { recursive: true, force: true }));

const checker = (disabled = false) =>
  createReleaseChecker({ cacheFile, disabled, fetch: npm, now: () => clock });

describe("release checker", () => {
  it("asks npm every 4 hours, across restarts, unless the check is forced", async () => {
    expect(RELEASE_TTL_MS).toBe(4 * 60 * 60 * 1000);
    const check = checker();
    const [first, joined] = await Promise.all([check(false), check(false)]);
    expect([first, joined]).toEqual([
      { latestVersion: "0.2.0", checkedAt: START },
      { latestVersion: "0.2.0", checkedAt: START },
    ]);
    expect(npm).toHaveBeenCalledTimes(1);
    expect(npm.mock.calls[0]?.[0]).toBe(RELEASE_URL);

    answer = published("0.3.0");
    clock += RELEASE_TTL_MS - 1;
    expect(await checker()(false)).toEqual({ latestVersion: "0.2.0", checkedAt: START });
    expect(npm).toHaveBeenCalledTimes(1);

    expect(await check(true)).toEqual({ latestVersion: "0.3.0", checkedAt: clock });
    expect(JSON.parse(await fsp.readFile(cacheFile, "utf8"))).toEqual({
      latestVersion: "0.3.0",
      checkedAt: clock,
    });
    clock += RELEASE_TTL_MS;
    await check(false);
    expect(npm).toHaveBeenCalledTimes(3);
  });

  it("never asks npm when it is turned off", async () => {
    await checker()(false);
    npm.mockClear();
    const off = { latestVersion: null, checkedAt: null, disabled: true };
    expect([await checker(true)(false), await checker(true)(true)]).toEqual([off, off]);
    expect(npm).not.toHaveBeenCalled();
    expect(
      ["1", "true", " TRUE ", "0", "", undefined].map((value) =>
        isReleaseCheckDisabled({ REN_NO_UPDATE_CHECK: value }),
      ),
    ).toEqual([true, true, true, false, false, false]);
  });

  it("treats a missing package as not published, and asks again sooner", async () => {
    answer = status(404);
    const check = checker();
    expect(await check(false)).toEqual({
      latestVersion: null,
      checkedAt: START,
      notPublished: true,
    });
    answer = published("0.1.0");
    clock += UNPUBLISHED_TTL_MS - 1;
    expect(await checker()(false)).toMatchObject({ notPublished: true });
    clock += 1;
    expect(await check(false)).toEqual({ latestVersion: "0.1.0", checkedAt: clock });
  });

  it("keeps the last answer through failures, and reports the failure only to a forced check", async () => {
    answer = offline;
    const check = checker();
    const nothing = { latestVersion: null, checkedAt: null, error: "fetch failed" };
    expect([await check(false), await check(true)]).toEqual([nothing, nothing]);

    answer = published("0.2.0");
    await check(false);
    clock += RELEASE_TTL_MS;
    answer = status(503);
    expect(await check(false)).toEqual({ latestVersion: "0.2.0", checkedAt: START });
    expect(await check(true)).toEqual({
      latestVersion: "0.2.0",
      checkedAt: START,
      error: "npm answered 503",
    });
  });

  it("rejects versions that aren't a plain release, and ignores a damaged cache file", async () => {
    await fsp.writeFile(cacheFile, "{ nope");
    for (const version of ["1.2", "1.2.3-beta.1", "v1.2.3", "01.2.3", 3, undefined]) {
      answer = published(version);
      expect(await checker()(false)).toMatchObject({
        latestVersion: null,
        error: "npm sent an invalid version",
      });
    }
    await fsp.writeFile(cacheFile, JSON.stringify({ latestVersion: "<b>", checkedAt: START }));
    answer = published("0.2.0");
    expect(await checker()(false)).toMatchObject({ latestVersion: "0.2.0" });
  });
});
