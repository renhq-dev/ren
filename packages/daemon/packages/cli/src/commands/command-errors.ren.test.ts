import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listAgents } from "./agent/ls.js";
import { runArchiveCommand } from "./workspace/archive.js";
import { runCreateCommand } from "./workspace/create.js";
import { runRenameCommand } from "./workspace/rename.js";
import { runSetupCommand } from "./workspace/setup.js";

const daemonTarget = { kind: "endpoint" as const, host: "127.0.0.1:1" };
const command = new Command();
let home: string;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "ren-cli-errors-"));
  vi.stubEnv("REN_DAEMON_HOME", home);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("command errors", () => {
  it.each([
    ["create", () => runCreateCommand({ daemonTarget }, command)],
    ["setup", () => runSetupCommand("ws-1", { daemonTarget }, command)],
    ["rename", () => runRenameCommand("ws-1", "Title", { daemonTarget }, command)],
    ["archive", () => runArchiveCommand("ws-1", { daemonTarget }, command)],
  ])("workspace %s says why the daemon can't be reached", async (_name, run) => {
    const error = await run().then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toMatchObject({ code: expect.any(String), message: expect.any(String) });
    expect(JSON.stringify(error)).toContain("127.0.0.1:1");
    expect(JSON.stringify(error)).not.toContain("[object Object]");
  });

  it("ls reports an empty --thinking as an invalid option", async () => {
    const client = { fetchAgents: vi.fn(), close: vi.fn(async () => undefined) };
    await expect(
      listAgents({ daemonTarget, thinking: " " }, async () => client as never),
    ).rejects.toMatchObject({ code: "INVALID_THINKING_OPTION" });
    expect(client.close).toHaveBeenCalled();
  });
});
