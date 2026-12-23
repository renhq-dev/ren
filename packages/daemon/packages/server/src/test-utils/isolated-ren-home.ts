import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll } from "vitest";

export function isolateRenHome(): void {
  let previousHome: string | undefined;
  let home: string | undefined;

  beforeAll(async () => {
    previousHome = process.env.REN_DAEMON_HOME;
    home = await mkdtemp(path.join(tmpdir(), "ren-test-home-"));
    process.env.REN_DAEMON_HOME = home;
  });

  afterAll(async () => {
    if (previousHome === undefined) {
      delete process.env.REN_DAEMON_HOME;
    } else {
      process.env.REN_DAEMON_HOME = previousHome;
    }
    if (home) {
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}
