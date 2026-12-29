import { mkdir, readdir, symlink, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { sniffRasterMimeType } from "../agent/image-dimensions.js";
import { createRenToolCatalog, type RenToolHostDependencies } from "../agent/tools/ren-tools.js";
import { MAX_UPLOADED_IMAGE_BYTES } from "../file-upload/index.js";
import { readMessageFiles, storeMessageFiles } from "./message-files.js";
import { tempDir } from "./test-utils/testkit.js";

it("requires a complete GIF87a or GIF89a signature", () => {
  for (const header of ["GIF87a", "GIF89a..."]) {
    expect(sniffRasterMimeType(Buffer.from(header))).toBe("image/gif");
  }
  for (const header of ["GIF8", "GIF89", "GIF88a", "GIF89b"]) {
    expect(sniffRasterMimeType(Buffer.from(header))).toBeNull();
  }
});

it("refuses symlinks and daemon state through canonical parent paths while allowing uploads", async () => {
  const dir = await tempDir();
  const renHome = join(dir, "daemon");
  const alias = join(dir, "alias");
  const uploads = join(renHome, "uploads");
  await mkdir(uploads, { recursive: true });
  await symlink(renHome, alias, "dir");
  const caller = { callerAgentId: "agent", renHome };
  const file = join(uploads, "file.txt");
  await writeFile(file, "ok");
  await symlink(file, join(dir, "link"));
  await expect(readMessageFiles([join(dir, "link")], caller)).rejects.toThrow("regular file");
  for (const name of ["hosts.json", "voice.json", "credentials.json", "auth.db", "private.key"]) {
    await writeFile(join(renHome, name), "private");
    await expect(readMessageFiles([join(alias, name)], caller)).rejects.toThrow("daemon state");
  }
  await expect(readMessageFiles([file], { renHome })).rejects.toThrow("agent caller");
  await expect(readMessageFiles([file], caller)).resolves.toMatchObject([
    { bytes: Buffer.from("ok") },
  ]);
});

it("rejects a batch over 100 MiB before reading its files", async () => {
  const dir = await tempDir();
  const large = join(dir, "large");
  const extra = join(dir, "extra");
  await writeFile(large, "");
  await truncate(large, MAX_UPLOADED_IMAGE_BYTES);
  await writeFile(extra, "x");
  await expect(readMessageFiles([large, large, extra])).rejects.toThrow("100 MiB");
});

it("removes earlier uploads when storing the next file fails", async () => {
  const renHome = await tempDir();
  const file = { fileName: "ok", mimeType: "text/plain", image: false, bytes: Buffer.from("ok") };
  const oversized = { ...file, bytes: Buffer.alloc(MAX_UPLOADED_IMAGE_BYTES + 1) };
  await expect(storeMessageFiles([file, oversized], { renHome })).rejects.toThrow("50 MiB");
  expect(await readdir(join(renHome, "uploads"))).toEqual([]);
});

it("checks local creation inputs before reading files and rolls back only new uploads on dispatch failure", async () => {
  const renHome = await tempDir();
  const cwd = await tempDir();
  const file = join(cwd, "spec.md");
  const uploads = join(renHome, "uploads");
  await mkdir(join(uploads, "keep"), { recursive: true });
  const caller = { id: "parent", cwd, workspaceId: "local", provider: "codex", config: {} };
  const recipient = { id: "target", lifecycle: "idle" };
  const fail = vi.fn<() => Promise<unknown>>(async () => {
    expect(await readdir(uploads)).toHaveLength(2);
    throw new Error("dispatch rejected");
  });
  const getAgent = vi.fn((id: string): typeof caller | typeof recipient | null =>
    id === caller.id ? caller : recipient,
  );
  const catalog = createRenToolCatalog({
    renHome,
    callerAgentId: caller.id,
    logger: createTestLogger(),
    agentManager: {
      getPluginTools: () => [],
      getActiveCaller: () => null,
      listAgents: () => [caller, recipient],
      getAgent,
      createAgent: fail,
      hasInFlightRun: () => false,
    },
    agentStorage: { get: async () => null },
    listActiveWorkspaces: async () => [],
    providerSnapshotManager: {
      hasProvider: (provider: string) => provider === "codex",
      resolveCreateConfig: async () => ({}),
    },
    agentMessages: () => ({ enqueue: fail }),
    agentSubscriptions: () => ({
      subscribe: async () => {
        throw new Error("subscribe failed");
      },
      unsubscribe: async () => {},
      isSubscribed: () => false,
    }),
  } as unknown as RenToolHostDependencies);
  const create = (overrides = {}) =>
    catalog.executeTool("create_agent", {
      title: "Reader",
      provider: "codex/model",
      initialPrompt: "Read",
      files: [file],
      ...overrides,
    });
  await expect(create({ workspaceId: "missing" })).rejects.toThrow("Workspace missing");
  await expect(create({ provider: "codex" })).rejects.toThrow("<provider>/<model>");
  await expect(create({ provider: "missing/model" })).rejects.toThrow("not configured");
  await expect(create({ labels: { "ren.parent-agent-id": "wrong" } })).rejects.toThrow("reserved");
  await writeFile(file, "ok");
  await expect(create()).rejects.toThrow("dispatch rejected");
  expect(await readdir(uploads)).toEqual(["keep"]);
  await expect(
    catalog.executeTool("send_agent_prompt", {
      agentId: recipient.id,
      prompt: "Read",
      files: [file],
    }),
  ).rejects.toThrow("dispatch rejected");
  getAgent.mockImplementationOnce(() => null);
  await expect(
    catalog.executeTool("send_agent_prompt", {
      agentId: recipient.id,
      prompt: "Read",
      files: [file],
    }),
  ).rejects.toThrow("Parent agent");
  expect(fail).toHaveBeenCalledTimes(2);
  expect(await readdir(uploads)).toEqual(["keep"]);
  fail.mockImplementationOnce(async () => ({
    id: "created-child",
    provider: "codex",
    lifecycle: "idle",
    cwd,
    workspaceId: "local",
    currentModeId: null,
    availableModes: [],
  }));
  await expect(create({ subscribe: true })).rejects.toThrow("subscribe failed");
  expect((await readdir(uploads)).filter((entry) => entry !== "keep")).toHaveLength(1);
  for (const selector of [{}, { serverId: "self" }]) {
    const cancelled = await catalog.executeTool("cancel_agent", {
      agentId: recipient.id,
      ...selector,
    });
    expect(cancelled.structuredContent).toEqual({ success: false });
  }
});
