import { describe, expect, it } from "vitest";
import {
  DEFAULT_SUITES,
  SUITES,
  selectSuites,
  suiteBatches,
  suiteVitestArgs,
} from "./test-daemon.mjs";

describe("test-daemon suite selection", () => {
  it("defaults to fast core suites including plugins and includes all suites with --all", () => {
    expect(DEFAULT_SUITES).toContain("plugins");
    expect(selectSuites([]).suites.map(({ name }) => name)).toEqual(DEFAULT_SUITES);
    expect(selectSuites(["--all"]).suites.map(({ name }) => name)).toEqual(
      SUITES.map(({ name }) => name),
    );
  });

  it("selects explicit suites, strips @ren/ prefixes, handles --help, and rejects bad arguments", () => {
    expect(selectSuites(["@ren/server", "providers"]).suites.map(({ name }) => name)).toEqual([
      "server",
      "providers",
    ]);
    expect(selectSuites(["--help"])).toEqual({ help: true, suites: [], shard: null });
    expect(() => selectSuites(["--all", "server"])).toThrow(/cannot be combined/);
    expect(() => selectSuites(["bogus"])).toThrow(/unknown suite/);
  });

  it("pairs core suites and keeps suites sharing the server directory separate", () => {
    const batches: (typeof SUITES)[] = suiteBatches(selectSuites(["--all"]).suites);
    expect(batches.map((batch) => batch.map(({ name }) => name))).toEqual([
      ["protocol", "client"],
      ["plugin", "plugins"],
      ["cli"],
      ["server"],
      ["providers"],
      ["e2e"],
    ]);
  });

  it.each(["1/3", "2/3", "3/3"])("retains e2e worker concurrency on shard %s", (shard) => {
    const selected = selectSuites(["e2e", "--shard", shard]);
    expect(selected.suites.map(({ name }) => name)).toEqual(["e2e"]);
    expect(suiteVitestArgs(selected.suites[0], selected.shard)).toEqual([
      "--fileParallelism",
      "--maxWorkers=4",
      ".e2e.test.ts",
      `--shard=${shard}`,
    ]);
  });

  it("validates --shard", () => {
    expect(selectSuites(["e2e", "--shard=2/2"]).shard).toBe("2/2");
    expect(() => selectSuites(["--shard", "1/2"])).toThrow(/single suite/);
    expect(() => selectSuites(["e2e", "--shard", "3/2"])).toThrow(/invalid --shard/);
    expect(() => selectSuites(["e2e", "--shard", "0/2"])).toThrow(/invalid --shard/);
  });

  it("excludes agent providers and e2e from server while targeting agent providers in providers", () => {
    const server = SUITES.find(({ name }) => name === "server");
    const providers = SUITES.find(({ name }) => name === "providers");
    expect(server?.args).toContain("src/server/agent/providers/**");
    expect(server?.args).toContain("**/*.e2e.test.ts");
    expect(providers?.args).toContain("src/server/agent/providers");
    expect(providers?.args).toContain("**/*.e2e.test.ts");
  });

  it("shards server and providers together in one Vitest invocation without e2e", () => {
    const { suites, shard } = selectSuites(["providers", "@ren/server", "--shard=2/3"]);
    expect(suites).toHaveLength(1);
    expect(suites[0]?.dir).toBe("packages/server");
    expect(suiteVitestArgs(suites[0], shard)).toEqual([
      "--fileParallelism",
      "--exclude",
      "**/*.e2e.test.ts",
      "--shard=2/3",
    ]);
    expect(() => selectSuites(["server", "providers", "e2e", "--shard=2/3"])).toThrow(
      /single suite/,
    );
  });
});
