import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, symlink, truncate, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { FileTransferOpcode, type FileTransferFrame } from "@ren/protocol/binary-frames/index";
import type { FileUploadRequest, FileUploadResponse } from "@ren/protocol/messages";
import { expect, it, onTestFinished, vi } from "vitest";
import { RenToolInputError } from "../agent/tools/types.js";
import { FileUploadStore, MAX_UPLOADED_IMAGE_BYTES } from "../file-upload/index.js";
import { remoteInput } from "./host-operation-inputs.js";
import { readMessageFiles, storeMessageFiles, withLocalMessageFiles } from "./message-files.js";
import { seededPick, tempDir } from "./test-utils/testkit.js";

it("checks canonical parents, regular files and batch limits before attaching files", async () => {
  const pick = seededPick(0x4a10);
  const dir = await tempDir();
  const renHome = join(dir, "daemon");
  const caller = { callerAgentId: "caller", renHome };
  const alias = join(dir, "alias");
  const uploads = join(renHome, "uploads", "entry");
  await mkdir(uploads, { recursive: true });
  await symlink(renHome, alias, "dir");
  const ok = join(uploads, "file");
  await writeFile(ok, "x");
  const viaAlias = join(alias, "uploads", "entry", "file");
  const batch = Array.from({ length: 16 }, () => pick([ok, viaAlias]));
  expect(await readMessageFiles(batch, caller)).toHaveLength(16);
  await expect(readMessageFiles([...batch, ok], caller)).rejects.toThrow(/too many/i);
  for (const name of [
    "Hosts.JSON",
    "nested/Credentials.json",
    "Uploads-old/Private.KEY",
    "deep/state/auth.db",
  ]) {
    const file = join(renHome, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "private");
    for (const root of [alias, renHome]) {
      const denied = join(root, name);
      const paths = pick([true, false]) ? [ok, denied] : [denied, ok];
      await expect(readMessageFiles(paths, caller)).rejects.toThrow(/daemon state/);
    }
  }
  const leaf = join(dir, "link");
  await symlink(ok, leaf);
  const irregular = [leaf, dir, uploads];
  if (process.platform !== "win32") {
    const fifo = join(dir, "fifo");
    execFileSync("mkfifo", [fifo]);
    irregular.push(fifo);
  }
  for (const invalid of irregular) {
    await expect(readMessageFiles([pick(batch), invalid], caller)).rejects.toThrow(/regular file/);
  }
  const large = join(dir, "large");
  await writeFile(large, "");
  await truncate(large, MAX_UPLOADED_IMAGE_BYTES);
  const full = [large, large];
  expect(
    (await readMessageFiles(full, caller)).reduce((sum, file) => sum + file.bytes.length, 0),
  ).toBe(100 * 1024 * 1024);
  full.splice(pick([0, 1, 2]), 0, ok);
  await expect(readMessageFiles(full, caller)).rejects.toThrow(/100 MiB/);
});

it("assigns image roles only to complete raster signatures and rolls back uncommitted batches", async () => {
  const pick = seededPick(0x4a11);
  const dir = await tempDir();
  const renHome = join(dir, "home");
  const caller = { callerAgentId: "caller", renHome };
  const uploads = join(renHome, "uploads");
  await mkdir(join(uploads, "keep"), { recursive: true });
  const samples = [
    ["image/gif", Buffer.from("GIF87a")],
    ["image/gif", Buffer.from("GIF89a")],
    ["image/png", Buffer.from("89504e470d0a1a0a", "hex")],
    ["image/jpeg", Buffer.from("ffd8ff", "hex")],
    ["image/webp", Buffer.from("RIFF0000WEBP")],
  ] as const;
  const inputs = samples.flatMap(([mimeType, bytes]) => [
    { bytes, mimeType },
    { bytes: bytes.subarray(0, pick([1, bytes.length - 1])), mimeType: "application/octet-stream" },
    {
      bytes:
        mimeType === "image/gif"
          ? Buffer.from("GIF8xx")
          : Buffer.concat([bytes.subarray(0, -1), Buffer.of(0)]),
      mimeType: "application/octet-stream",
    },
  ]);
  const paths = await Promise.all(
    inputs.map(async ({ bytes }, i) => {
      const file = join(dir, `${i}.${pick(["gif", "bin", "jpeg"])}`);
      await writeFile(file, bytes);
      return file;
    }),
  );
  const files = await readMessageFiles(paths, caller);
  expect(files.map(({ mimeType }) => mimeType)).toEqual(inputs.map((input) => input.mimeType));
  const oversized = { ...pick(files), bytes: Buffer.alloc(MAX_UPLOADED_IMAGE_BYTES + 1) };
  await expect(
    storeMessageFiles([...files.slice(0, pick([1, 4, 9])), oversized], caller),
  ).rejects.toThrow(/50 MiB/);
  expect(await readdir(uploads)).toEqual(["keep"]);
  const retained = ["keep"];
  for (const committed of [true, false, pick([true, false])]) {
    await expect(
      withLocalMessageFiles(paths, caller, async (attachments, onCreated) => {
        if (!attachments) throw new Error("Missing attachments");
        expect(attachments.map((file) => file.role === "image")).toEqual(
          inputs.map((input) => input.mimeType.startsWith("image/")),
        );
        if (committed) {
          onCreated();
          retained.push(...attachments.map((file) => file.id));
        }
        throw new Error("dispatch failed");
      }),
    ).rejects.toThrow("dispatch failed");
    expect((await readdir(uploads)).sort()).toEqual(retained.sort());
  }
});

function request(requestId: string, size: number): FileUploadRequest {
  return {
    type: "file.upload.request",
    fileName: "data",
    mimeType: "application/octet-stream",
    modifiedAt: "",
    requestId,
    size,
  };
}

function frames(requestId: string, payload: Buffer) {
  const empty = Buffer.alloc(0);
  const metadata = {
    mime: "application/octet-stream",
    encoding: "binary",
    modifiedAt: "",
    size: payload.length,
  } as const;
  return {
    begin: { opcode: FileTransferOpcode.FileBegin, requestId, payload: empty, metadata },
    chunk: { opcode: FileTransferOpcode.FileChunk, requestId, payload },
    end: { opcode: FileTransferOpcode.FileEnd, requestId, payload: empty },
  } satisfies Record<string, FileTransferFrame>;
}

async function uploadStore() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const renHome = await tempDir();
  const uploads = join(renHome, "uploads");
  await mkdir(uploads);
  return { store: new FileUploadStore({ renHome }), uploads };
}

it.each([0x4a12, 0x4a13])(
  "serializes concurrent uploads per source and discards late frames, seed %i",
  async (seed) => {
    const pick = seededPick(seed);
    const { store, uploads } = await uploadStore();
    const sources = [{}, {}, {}];
    const completed: string[] = [];
    const scenarios = [
      "success",
      "cancel",
      "earlyEnd",
      "earlyChunk",
      "short",
      "overflow",
      "repeat",
    ] as const;
    for (let round = 0; round < 12; round++) {
      const requestId = String(round % 2);
      await Promise.all(
        sources.map(async (source, index) => {
          const data = Buffer.alloc(pick([1, 32, 257]), 1 + index);
          const { begin, chunk, end } = frames(requestId, data);
          const scenario = scenarios[round + index] ?? pick(scenarios);
          const finished = vi.fn<(response: FileUploadResponse | null) => void>();
          const cancel = store.beginUpload(request(requestId, data.length), source, finished);
          const send = (frame: FileTransferFrame) => store.receiveFrame(frame, source);
          const sequences = {
            success: [begin, chunk, end],
            cancel: [begin, chunk, end],
            earlyEnd: [end, begin, chunk],
            earlyChunk: [chunk, begin, end],
            short: [begin, end, chunk],
            overflow: [begin, chunk, chunk, end],
            repeat: [begin, begin, end],
          };
          const pending = [];
          for (const frame of sequences[scenario]) {
            pending.push(send(frame));
            if (scenario === "cancel" && frame === begin && pick([true, false])) await pending[0];
            if (scenario === "cancel" && frame === chunk) await cancel();
          }
          const replies = (await Promise.all(pending)).filter((reply) => reply !== null);
          const response = replies[0] ?? null;
          expect(replies).toHaveLength(scenario === "cancel" ? 0 : 1);
          expect(finished).toHaveBeenCalledExactlyOnceWith(response);
          const file = response?.payload.file;
          const success = scenario === "success";
          expect(Boolean(response?.payload.error)).toBe(!success && scenario !== "cancel");
          expect(file ? await readFile(file.path) : null).toEqual(success ? data : null);
          if (file) completed.push(file.id);
          expect(await send(end)).toBeNull();
          expect(finished).toHaveBeenCalledOnce();
        }),
      );
      expect(vi.getTimerCount()).toBe(0);
      expect((await readdir(uploads)).sort()).toEqual(completed.sort());
    }
  },
);

it("returns per-source slots and byte reservations after replacement and cancellation", async () => {
  const pick = seededPick(0x4a14);
  const { store, uploads } = await uploadStore();
  const small = {};
  const large = {};
  const finished = vi.fn<(response: FileUploadResponse | null) => void>();
  const limit = MAX_UPLOADED_IMAGE_BYTES;
  const active = [
    ...Array.from({ length: 16 }, (_, i) =>
      store.beginUpload(request(String(i), pick([0, 1, 254])), small, finished),
    ),
    ...["0", "1"].map((id) => store.beginUpload(request(id, limit), large, finished)),
  ];
  expect(finished).not.toHaveBeenCalled();
  for (const [source, size, error] of [
    [small, 1, /too many/i],
    [large, 1, /100 MiB/],
    [large, limit + 1, /50 MiB/],
  ] as const) {
    store.beginUpload(request("excess", size), source, finished);
    expect(finished.mock.lastCall?.[0]?.payload.error).toMatch(error);
    expect(await store.receiveFrame(frames("excess", Buffer.alloc(0)).end, source)).toBeNull();
    expect(vi.getTimerCount()).toBe(18);
  }
  const replacement = store.beginUpload(request("0", limit), large, finished);
  expect(finished).toHaveBeenLastCalledWith(null);
  expect(vi.getTimerCount()).toBe(18);
  while (active.length) {
    const cancel = pick(active);
    active.splice(active.indexOf(cancel), 1);
    await cancel();
  }
  expect(vi.getTimerCount()).toBe(1);
  await replacement();
  expect(vi.getTimerCount()).toBe(0);
  expect(await readdir(uploads)).toEqual([]);
});

it("validates remote operation inputs before dispatch, including extra keys and numeric limits", () => {
  const pick = seededPick(0x4a15);
  const agent = { agentId: "a" };
  const workspace = { workspaceId: "w" };
  const samples = {
    agent,
    sendPrompt: { ...agent, prompt: "hello", files: ["/tmp/file"] },
    getActivity: { ...agent, afterSeq: 0, beforeSeq: 1 },
    listAgents: { limit: 100, includeArchived: false },
    listModels: { provider: "codex" },
    inspectProvider: { provider: "codex/model", cwd: "~/repo", settings: { modeId: "auto" } },
    listWorkspaces: { projectId: "p", limit: 1 },
    inspectWorkspace: workspace,
    archiveWorkspace: { ...workspace, force: true },
    updateWorkspace: { ...workspace, metadata: { tags: ["one"] } },
    createWorkspace: { isolation: "worktree", prNumber: 1 },
  } satisfies Record<keyof typeof remoteInput, Record<string, unknown>>;
  for (const key of Object.keys(remoteInput) as (keyof typeof remoteInput)[]) {
    const parse = remoteInput[key];
    const valid = samples[key];
    expect(parse(valid)).toMatchObject(valid);
    for (const extra of ["unexpected", "constructor", "prototype", "__proto__"]) {
      expect(() => parse({ ...valid, [extra]: pick([0, {}, "x".repeat(16385)]) }), key).toThrow(
        RenToolInputError,
      );
    }
    for (const field of Object.keys(valid)) {
      for (const value of [null, pick([[null], Number.NaN, Infinity])]) {
        expect(() => parse({ ...valid, [field]: value }), `${key}.${field}`).toThrow(
          RenToolInputError,
        );
      }
    }
  }
  for (const limit of [101, 1.5, -1, Infinity, 2 ** 53]) {
    expect(() => remoteInput.listAgents({ limit })).toThrow(RenToolInputError);
    expect(() => remoteInput.listWorkspaces({ limit })).toThrow(RenToolInputError);
  }
  expect(() =>
    remoteInput.sendPrompt({ ...samples.sendPrompt, files: Array(17).fill("/file") }),
  ).toThrow(RenToolInputError);
});
