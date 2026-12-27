import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { AgentManager } from "../../agent/agent-manager.js";
import { createTestAgentClient } from "../../test-utils/fake-agent-client.js";

const draft = { provider: "codex", model: "test", cwd: tmpdir() };
const commands = [{ name: "review", description: "Review", argumentHint: "" }];

function setup() {
  const client = createTestAgentClient(draft.provider);
  const create = client.createSession.bind(client);
  const list = vi.fn(async () => commands);
  const close = vi.fn(async () => {});
  const open = vi.spyOn(client, "createSession").mockImplementation(async (config) => {
    const session = await create(config);
    session.listCommands = list;
    session.close = close;
    return session;
  });
  const manager = new AgentManager({ clients: { codex: client }, logger: createTestLogger() });
  return { manager, list, close, open };
}

afterEach(() => vi.restoreAllMocks());

it("caches nonempty commands by directory across models for one minute", async () => {
  const { manager, list } = setup();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  list.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("unavailable"));
  await expect(manager.listDraftCommands(draft)).resolves.toEqual([]);
  await expect(manager.listDraftCommands(draft)).rejects.toThrow("unavailable");
  await expect(manager.listDraftCommands(draft)).resolves.toEqual(commands);
  clock.mockReturnValue(now + 59_999);
  await expect(manager.listDraftCommands({ ...draft, model: "another" })).resolves.toEqual(
    commands,
  );
  expect(list).toHaveBeenCalledTimes(3);
  await manager.listDraftCommands({ ...draft, cwd: process.cwd() });
  expect(list).toHaveBeenCalledTimes(4);
  clock.mockReturnValue(now + 60_000);
  await manager.listDraftCommands(draft);
  expect(list).toHaveBeenCalledTimes(5);
});

it("shares a nonpersistent probe with controls and drains close only at shutdown", async () => {
  const { manager, close, open, list } = setup();
  const release = Promise.withResolvers<void>();
  const result = Promise.withResolvers<typeof commands>();
  list.mockReturnValueOnce(result.promise);
  close.mockReturnValueOnce(release.promise);
  const lookup = manager.listDraftCommands(draft);
  await manager.listDraftControls(draft);
  expect(close).not.toHaveBeenCalled();
  result.resolve(commands);
  await expect(lookup).resolves.toEqual(commands);
  expect(open).toHaveBeenCalledExactlyOnceWith(draft, undefined, { persistSession: false });
  expect(list).toHaveBeenCalledExactlyOnceWith({ forDraft: true });
  expect(close).toHaveBeenCalledTimes(1);
  const drained = vi.fn();
  const shutdown = manager.flushForShutdown().then(drained);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(drained).not.toHaveBeenCalled();
  release.resolve();
  await shutdown;
  expect(drained).toHaveBeenCalledOnce();
});

it("warms commands from controls and keeps controls usable when discovery fails", async () => {
  const { manager, list, open } = setup();
  list.mockRejectedValueOnce(new Error("unavailable"));
  await manager.listDraftControls(draft);
  await manager.flushForShutdown();
  await manager.listDraftControls(draft);
  await manager.flushForShutdown();
  await expect(manager.listDraftCommands(draft)).resolves.toEqual(commands);
  expect(open).toHaveBeenCalledTimes(2);
  expect(list).toHaveBeenCalledTimes(2);
});

it("reads an idle session snapshot without calling its interactive command method", async () => {
  const { manager, open, list } = setup();
  const live = await manager.createAgent(draft, undefined, { workspaceId: undefined });
  const snapshot = vi.fn(() => commands);
  live.session!.draftCommands = snapshot;
  try {
    await expect(manager.listDraftCommands(draft)).resolves.toEqual(commands);
    expect(snapshot).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
    expect(list).not.toHaveBeenCalled();
  } finally {
    await manager.closeAgent(live.id);
  }
});
