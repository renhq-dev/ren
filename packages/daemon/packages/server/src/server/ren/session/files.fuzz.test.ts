import { readFile, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PathInspectResponseSchema } from "@ren/protocol/messages";
import { expect, it, vi } from "vitest";
import { DaemonStateGuard } from "../../daemon-state-guard.js";
import { MAX_UPLOADED_IMAGE_BYTES } from "../../file-upload/index.js";
import { messageFilesSchema, readMessageFiles, storeMessageFiles } from "../message-files.js";
import { attachmentFields } from "../sent-attachments.js";
import { seededPick, tempDir } from "../test-utils/testkit.js";
import { answerPathInspect } from "./inspect-path.js";

it("preserves mixed attachment order, bytes and image roles through local uploads", async () => {
  const dir = await tempDir();
  const pick = seededPick(0x5e55);
  const inputs = Array.from({ length: 16 }, (_, i) => ({
    path: join(dir, `${i} ${pick(["🌿", "file", "図"])}.${pick(["txt", "png", "json"])}`),
    bytes: pick([Buffer.from("text"), Buffer.from([255, 216, 255]), Buffer.alloc(0)]),
  }));
  await Promise.all(inputs.map(({ path, bytes }) => writeFile(path, bytes)));
  const paths = inputs.map(({ path }) => path);
  expect(messageFilesSchema.safeParse([...paths, dir]).success).toBe(false);
  const files = await readMessageFiles(messageFilesSchema.parse(paths));
  const stored = await storeMessageFiles(files, { renHome: dir });
  const { attachments, images } = attachmentFields(stored);
  expect(attachments).toHaveLength(inputs.length);
  expect(images?.map((entry) => entry.mimeType)).toEqual(
    inputs.filter(({ bytes }) => bytes[0] === 255).map(() => "image/jpeg"),
  );
  for (const [i, { bytes }] of inputs.entries()) {
    const receipt = stored?.[i];
    if (!receipt) throw new Error("Missing receipt");
    expect(receipt.role === "image").toBe(bytes[0] === 255);
    expect(await readFile(receipt.path)).toEqual(bytes);
  }
});

it("keeps missing, invalid and non-file results distinct across inspection and attachment reads", async () => {
  const dir = await tempDir();
  const guard = new DaemonStateGuard({ renHome: join(dir, "daemon") });
  const getCheckout = vi.fn(async (cwd: string) => ({
    cwd,
    isGit: false as const,
    currentBranch: null,
    remoteUrl: null,
    isRenOwnedWorktree: false as const,
    mainRepoRoot: null,
    worktreeRoot: null,
  }));
  const file = join(dir, "ok.txt");
  const big = join(dir, "large.bin");
  await writeFile(file, "ok");
  await writeFile(big, "");
  await truncate(big, MAX_UPLOADED_IMAGE_BYTES + 1);
  const pick = seededPick(0x5e56);
  const missing = join(dir, "missing");
  const invalid = [dir, missing, "relative", big, file + "\0"];
  for (const path of [...invalid, file]) {
    const requestId = `id-${path}`;
    const response = await answerPathInspect(
      { type: "path.inspect.request", path, requestId },
      guard,
      { getCheckout },
    );
    const { payload } = PathInspectResponseSchema.parse(response);
    expect(payload.requestId).toBe(requestId);
    expect(payload.exists).toBe([dir, big, file].includes(path));
    expect(payload.isDirectory).toBe(path === dir);
    expect(payload.error === null).toBe([dir, big, file, missing].includes(path));
  }
  for (const path of invalid) {
    const paths = pick([true, false]) ? [file, path] : [path, file];
    await expect(readMessageFiles(paths)).rejects.toThrow("Cannot attach");
  }
  expect(getCheckout).toHaveBeenCalledExactlyOnceWith(dir);
});
