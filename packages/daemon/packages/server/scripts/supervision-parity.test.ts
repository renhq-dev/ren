import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

describe("supervision parity", () => {
  test("supervisor worker implementation is not server/index", () => {
    const daemonRunner = readFileSync(
      new URL("./supervisor-entrypoint.ts", import.meta.url),
      "utf8",
    );

    expect(daemonRunner).toContain("daemon-worker");
    expect(daemonRunner).not.toContain("server/server/index.js");
    expect(daemonRunner).not.toContain("src/server/index.ts");
  });
});
