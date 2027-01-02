import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { checkDaemonRenTypes, partitionTscOutput } from "./check-daemon-ren-types.mjs";

function makeFakeTsc(body: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "ren-fake-tsc-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "tsc");
  writeFileSync(bin, `#!/bin/sh\n${body}\n`, "utf8");
  chmodSync(bin, 0o755);
  return bin;
}

describe("scripts/check-daemon-ren-types.mjs", () => {
  it("partitions ren/, upstream Paseo, global, and unexpected tsc lines cleanly", () => {
    const sample = [
      "packages/daemon/packages/server/src/server/bootstrap.ts(10,5): error TS2379: Upstream error.",
      "  Types of property 'x' are incompatible.",
      "packages/daemon/packages/client/src/daemon-client-core.ts(1,1): error TS2379: Upstream.",
      "packages/daemon/plugins/claude-usage-source/server/usage.ts(4,1): error TS2379: Upstream plugin.",
      "packages/daemon/packages/protocol/src/ren/sidebar.ts(12,3): error TS2322: Ren error.",
      "  Type 'undefined' is not assignable to type 'string'.",
      "packages/daemon/packages/client/src/ren/requests.ts(1,1): error TS2322: Ren client error.",
      "packages/daemon/packages/server/src/server/ren/pr-watch/service.ts(1,1): error TS2322: Ren server error.",
      "packages/daemon/plugins/claude-usage-source/server/expired-identity.ren.test.ts(73,29): error TS2345: Ren plugin test error.",
      "packages/daemon/tsconfig.ren.json(19,35): error TS5024: Compiler option 'noUncheckedIndexedAccess' requires a value of type boolean.",
      "error TS5058: The specified path does not exist.",
      "Unexpected crash banner",
    ].join("\n");

    const partitioned = partitionTscOutput(sample);
    expect(partitioned.skippedUpstream).toEqual([
      "packages/daemon/packages/server/src/server/bootstrap.ts(10,5): error TS2379: Upstream error.",
      "  Types of property 'x' are incompatible.",
      "packages/daemon/packages/client/src/daemon-client-core.ts(1,1): error TS2379: Upstream.",
      "packages/daemon/plugins/claude-usage-source/server/usage.ts(4,1): error TS2379: Upstream plugin.",
    ]);
    expect(partitioned.renDiagnostics).toEqual([
      "packages/daemon/packages/protocol/src/ren/sidebar.ts(12,3): error TS2322: Ren error.",
      "  Type 'undefined' is not assignable to type 'string'.",
      "packages/daemon/packages/client/src/ren/requests.ts(1,1): error TS2322: Ren client error.",
      "packages/daemon/packages/server/src/server/ren/pr-watch/service.ts(1,1): error TS2322: Ren server error.",
      "packages/daemon/plugins/claude-usage-source/server/expired-identity.ren.test.ts(73,29): error TS2345: Ren plugin test error.",
      "packages/daemon/tsconfig.ren.json(19,35): error TS5024: Compiler option 'noUncheckedIndexedAccess' requires a value of type boolean.",
      "error TS5058: The specified path does not exist.",
    ]);
    expect(partitioned.otherLines).toEqual(["Unexpected crash banner"]);
  });

  it("passes when tsc reports only upstream Paseo diagnostics and fails on ren/ or silent errors", () => {
    const upstreamOnly = makeFakeTsc(
      `printf '%s\n' "packages/daemon/packages/client/src/daemon-client-core.ts(12,3): error TS2379: Upstream." && exit 2`,
    );
    expect(checkDaemonRenTypes({ tscBin: upstreamOnly })).toEqual({ ok: true, output: "" });

    const withRenError = makeFakeTsc(
      `printf '%s\n' "packages/daemon/packages/server/src/server/ren/tools.ts(5,2): error TS2322: Bad." && exit 2`,
    );
    const renFail = checkDaemonRenTypes({ tscBin: withRenError });
    expect(renFail.ok).toBe(false);
    expect(renFail.output).toContain("tools.ts(5,2): error TS2322: Bad.");

    const withTestError = makeFakeTsc(
      `printf '%s\n' "packages/daemon/packages/client/src/daemon-client.ren.test.ts(3,7): error TS2532: Object is possibly 'undefined'." && exit 2`,
    );
    const testFail = checkDaemonRenTypes({ tscBin: withTestError });
    expect(testFail.ok).toBe(false);
    expect(testFail.output).toContain("daemon-client.ren.test.ts(3,7): error TS2532");

    const withConfigError = makeFakeTsc(
      `printf '%s\n' "packages/daemon/tsconfig.ren.json(19,35): error TS5024: Bad option." && exit 2`,
    );
    const configFail = checkDaemonRenTypes({ tscBin: withConfigError });
    expect(configFail.ok).toBe(false);
    expect(configFail.output).toContain("tsconfig.ren.json(19,35): error TS5024");

    const silentCrash = makeFakeTsc("exit 1");
    const crashFail = checkDaemonRenTypes({ tscBin: silentCrash });
    expect(crashFail.ok).toBe(false);
    expect(crashFail.output).toContain("without diagnostics");
  });
});
