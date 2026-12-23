import { describe, expect, it } from "vitest";
import { DEFAULT_SUITES, SUITES, selectSuites } from "./test-daemon.mjs";

describe("test-daemon suite selection", () => {
  it("defaults to fast core suites and includes all suites with --all", () => {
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
    expect(selectSuites(["--help"])).toEqual({ help: true, suites: [] });
    expect(() => selectSuites(["--all", "server"])).toThrow(/cannot be combined/);
    expect(() => selectSuites(["bogus"])).toThrow(/unknown suite/);
  });

  it("excludes agent providers and e2e from server while targeting agent providers in providers", () => {
    const server = SUITES.find(({ name }) => name === "server");
    const providers = SUITES.find(({ name }) => name === "providers");
    expect(server?.args).toContain("src/server/agent/providers/**");
    expect(server?.args).toContain("**/*.e2e.test.ts");
    expect(providers?.args).toContain("src/server/agent/providers");
    expect(providers?.args).toContain("**/*.e2e.test.ts");
  });
});
