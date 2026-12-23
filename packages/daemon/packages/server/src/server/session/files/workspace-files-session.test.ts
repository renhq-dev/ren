import { SessionDelivery } from "../owned-subscriptions/index.js";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import pino from "pino";
import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@ren/protocol/binary-frames/index";
import {
  WorkspaceFilesSession,
  type WorkspaceFilesSessionHost,
} from "./workspace-files-session.js";
import { DaemonStateGuard } from "../../daemon-state-guard.js";
import type { SessionOutboundMessage } from "../../messages.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function makeSubsystem(
  options: {
    emitBinary?: (frame: Uint8Array) => Promise<void> | void;
    renHome?: string;
    worktreesRoot?: string;
    canAccessDaemonState?: () => boolean;
  } = {},
) {
  const emitted: SessionOutboundMessage[] = [];
  const binary: Uint8Array[] = [];
  const host: WorkspaceFilesSessionHost = {
    emit: (msg) => emitted.push(msg),
    emitBinary: async (frame) => {
      binary.push(frame);
      await options.emitBinary?.(frame);
    },
  };
  const renHome = options.renHome ?? makeDir("workspace-files-home-");
  const subsystem = new WorkspaceFilesSession({
    host,
    renHome,
    daemonState: new DaemonStateGuard({
      renHome,
      worktreesRoot: options.worktreesRoot,
      canAccessDaemonState: options.canAccessDaemonState,
    }),
    logger: pino({ level: "silent" }),
  });
  return { subsystem, emitted, binary, renHome };
}

function uploadFrame(args: Parameters<typeof encodeFileTransferFrame>[0]): FileTransferFrame {
  const frame = decodeFileTransferFrame(encodeFileTransferFrame(args));
  if (!frame) {
    throw new Error("Expected a file transfer frame");
  }
  return frame;
}

describe("WorkspaceFilesSession", () => {

  test("lists directory entries", async () => {
    const cwd = makeDir("workspace-files-list-");
    writeFileSync(join(cwd, "a.txt"), "alpha");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: ".",
      mode: "list",
      requestId: "req-list",
    });

    expect(emitted).toHaveLength(1);
    const message = emitted[0];
    if (message.type !== "file_explorer_response") {
      throw new Error(`expected file_explorer_response, got ${message.type}`);
    }
    expect(message.payload.error).toBeNull();
    expect(message.payload.directory).not.toBeNull();
  });

  test("streams a file as binary frames", async () => {
    const cwd = makeDir("workspace-files-binary-");
    writeFileSync(join(cwd, "notes.txt"), "hello world");
    const { subsystem, emitted, binary } = makeSubsystem();

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "notes.txt",
      mode: "file",
      requestId: "req-binary",
    });

    expect(emitted).toEqual([]);
    expect(binary).toHaveLength(3);
    const opcodes = binary.map((frame) => decodeFileTransferFrame(frame)?.opcode);
    expect(opcodes).toEqual([
      FileTransferOpcode.FileBegin,
      FileTransferOpcode.FileChunk,
      FileTransferOpcode.FileEnd,
    ]);
  });

  test("rejects an over-budget file before opening a binary transfer", async () => {
    const cwd = makeDir("workspace-files-read-budget-");
    writeFileSync(join(cwd, "notes.txt"), "hello world");
    const { subsystem, emitted, binary } = makeSubsystem();

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "notes.txt",
      mode: "file",
      requestId: "req-read-budget",
      maxBytes: 5,
    });

    expect(binary).toEqual([]);
    expect(emitted).toEqual([
      expect.objectContaining({
        type: "file_explorer_response",
        payload: expect.objectContaining({ error: "File is too large to display" }),
      }),
    ]);
  });

  test("streams a real file larger than the socket limit as paced ordered chunks", async () => {
    const cwd = makeDir("workspace-files-large-binary-");
    const fileBytes = Buffer.alloc(8 * 1024 * 1024 + 123);
    for (let index = 0; index < fileBytes.length; index += 1) {
      fileBytes[index] = index % 251;
    }
    writeFileSync(join(cwd, "large.bin"), fileBytes);

    let releaseFirstChunk: (() => void) | undefined;
    const firstChunkSent = new Promise<void>((resolve) => {
      releaseFirstChunk = resolve;
    });
    let chunkSends = 0;
    const { subsystem, emitted, binary } = makeSubsystem({
      emitBinary: async (frame) => {
        if (decodeFileTransferFrame(frame)?.opcode !== FileTransferOpcode.FileChunk) return;
        chunkSends += 1;
        if (chunkSends === 1) await firstChunkSent;
      },
    });

    const transfer = subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "large.bin",
      mode: "file",
      requestId: "req-large-binary",
    });

    await expect.poll(() => chunkSends).toBe(1);
    expect(binary.map((frame) => decodeFileTransferFrame(frame)?.opcode)).toEqual([
      FileTransferOpcode.FileBegin,
      FileTransferOpcode.FileChunk,
    ]);

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: ".",
      mode: "list",
      requestId: "req-unrelated-list",
    });
    expect(emitted).toEqual([
      expect.objectContaining({
        type: "file_explorer_response",
        payload: expect.objectContaining({ requestId: "req-unrelated-list", error: null }),
      }),
    ]);

    releaseFirstChunk?.();
    await transfer;

    const frames = binary.map((frame) => decodeFileTransferFrame(frame));
    const chunks = frames.flatMap((frame) =>
      frame?.opcode === FileTransferOpcode.FileChunk ? [frame.payload] : [],
    );
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.byteLength <= 256 * 1024)).toBe(true);
    expect(
      Buffer.compare(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))), fileBytes),
    ).toBe(0);
    expect(frames.at(0)?.opcode).toBe(FileTransferOpcode.FileBegin);
    expect(frames.at(-1)?.opcode).toBe(FileTransferOpcode.FileEnd);
    expect(emitted).toHaveLength(1);
  }, 30_000);

  test("rejects an empty file-explorer cwd with an error envelope", async () => {
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd: "  ",
      path: ".",
      mode: "list",
      requestId: "req-empty",
    });

    expect(emitted).toEqual([
      {
        type: "file_explorer_response",
        payload: expect.objectContaining({
          error: "cwd is required",
          directory: null,
          requestId: "req-empty",
        }),
      },
    ]);
  });

  test("round-trips an upload through transfer frames", async () => {
    const { subsystem, emitted, renHome } = makeSubsystem();

    const source = {};
    const ownership = new SessionDelivery((_source, message) => {
      emitted.push(message);
    });
    ownership.attach(source, true);
    const request = {
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-upload",
    } as const;
    await ownership.request(source, request, async () =>
      subsystem.handleFileUploadRequest(request, ownership),
    );
    await subsystem.handleFileTransferFrame(
      uploadFrame({
        opcode: FileTransferOpcode.FileBegin,
        requestId: "req-upload",
        metadata: {
          mime: "text/plain",
          size: 11,
          encoding: "binary",
          modifiedAt: "2026-05-02T00:00:00.000Z",
          fileName: "notes.txt",
        },
      }),
      source,
    );
    await subsystem.handleFileTransferFrame(
      uploadFrame({
        opcode: FileTransferOpcode.FileChunk,
        requestId: "req-upload",
        payload: new TextEncoder().encode("hello world"),
      }),
      source,
    );
    await subsystem.handleFileTransferFrame(
      uploadFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "req-upload" }),
      source,
    );

    const message = emitted.find((entry) => entry.type === "file.upload.response");
    if (message?.type !== "file.upload.response") {
      throw new Error("expected a file.upload.response message");
    }
    expect(message.payload.error).toBeNull();
    expect(message.payload.file?.fileName).toBe("notes.txt");
    const file = message.payload.file;
    if (!file) throw new Error("Expected uploaded file");
    expect(file.path.startsWith(join(renHome, "uploads"))).toBe(true);
    expect(readFileSync(file.path, "utf8")).toBe("hello world");
    await ownership.close();
  });
});

describe("WorkspaceFilesSession daemon state", () => {
  const DENIED = "Access to ren daemon state is not allowed";

  /**
   * A machine root holding the daemon home (with its secrets and a managed
   * worktree) next to an ordinary project. Clients choose `cwd`, so the root
   * stands in for `/` or the user's home.
   */
  function makeMachine() {
    const root = makeDir("workspace-files-machine-");
    const home = join(root, "ren-home");
    const worktree = join(home, "worktrees", "proj", "feature");
    const project = join(root, "project");
    mkdirSync(worktree, { recursive: true });
    mkdirSync(join(home, "uploads", "upload-1"), { recursive: true });
    mkdirSync(join(home, "plans"));
    mkdirSync(join(home, "terminal-worker"));
    mkdirSync(project);
    writeFileSync(join(home, ".hosts.json.123.abc"), '{"secretKey":"k-tmp"}');
    writeFileSync(join(home, "hosts.json"), '{"hosts":[]}');
    writeFileSync(join(home, ".hosts-abc.tmp"), '{"hosts":[]}');
    writeFileSync(join(home, "terminal-worker", "worker.json"), '{"secret":"tw-secret"}');
    writeFileSync(join(home, "config.json"), "{}");
    writeFileSync(join(home, "daemon.log"), "daemon started\n");
    writeFileSync(join(worktree, "README.md"), "worktree file");
    writeFileSync(join(home, "uploads", "upload-1", "pasted.txt"), "uploaded");
    writeFileSync(join(home, "plans", "feature.md"), "# Plan");
    writeFileSync(join(project, "notes.txt"), "project file");
    symlinkSync(join(home, "hosts.json"), join(project, "credential-link"));
    symlinkSync(join(home, "hosts.json"), join(worktree, "credential-link"));
    symlinkSync(home, join(project, "home-link"));
    return { root, home, worktree, project };
  }

  async function readFile(
    { subsystem, emitted, binary }: ReturnType<typeof makeSubsystem>,
    cwd: string,
    path: string,
  ) {
    emitted.length = 0;
    binary.length = 0;
    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path,
      mode: "file",
      requestId: "req-read",
    });
    const message = emitted[0];
    if (message?.type === "file_explorer_response") {
      expect(binary).toEqual([]);
      return { error: message.payload.error, content: null };
    }
    const chunks = binary.flatMap((bytes) => {
      const frame = decodeFileTransferFrame(bytes);
      return frame?.opcode === FileTransferOpcode.FileChunk ? [frame.payload] : [];
    });
    return { error: null, content: Buffer.concat(chunks).toString("utf8") };
  }

  test.each([
    ["the daemon home as cwd", (m: ReturnType<typeof makeMachine>) => [m.home, "hosts.json"]],
    [
      "a path into the daemon home",
      (m: ReturnType<typeof makeMachine>) => [m.root, "ren-home/hosts.json"],
    ],
    [
      "a `..` traversal",
      (m: ReturnType<typeof makeMachine>) => [m.root, "project/../ren-home/hosts.json"],
    ],
    [
      "a symlinked file",
      (m: ReturnType<typeof makeMachine>) => [m.root, "project/credential-link"],
    ],
    [
      "a symlinked directory",
      (m: ReturnType<typeof makeMachine>) => [m.root, "project/home-link/hosts.json"],
    ],
    [
      "a symlink in a managed worktree",
      (m: ReturnType<typeof makeMachine>) => [
        m.root,
        "ren-home/worktrees/proj/feature/credential-link",
      ],
    ],
  ])("refuses to read daemon secrets through %s", async (_name, target) => {
    const machine = makeMachine();
    const files = makeSubsystem({ renHome: machine.home });
    const [cwd, path] = target(machine);

    const payload = await readFile(files, cwd, path);

    expect(payload.content).toBeNull();
    expect(payload.error).toBe(DENIED);
  });

  test("refuses to stream daemon secrets as binary frames", async () => {
    const machine = makeMachine();
    const { subsystem, emitted, binary } = makeSubsystem({
      renHome: machine.home,
    });

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd: machine.home,
      path: "hosts.json",
      mode: "file",
      requestId: "req-stream",
    });

    expect(binary).toEqual([]);
    expect(emitted).toMatchObject([
      { type: "file_explorer_response", payload: { error: DENIED } },
    ]);
  });

  test("refuses to list the daemon home", async () => {
    const machine = makeMachine();
    const { subsystem, emitted } = makeSubsystem({ renHome: machine.home });

    for (const [cwd, path] of [
      [machine.home, "."],
      [machine.root, "ren-home"],
      [machine.project, "home-link"],
    ]) {
      emitted.length = 0;
      await subsystem.handleFileExplorerRequest({
        type: "file_explorer_request",
        cwd,
        path,
        mode: "list",
        requestId: "req-list",
      });
      expect(emitted).toMatchObject([
        { type: "file_explorer_response", payload: { directory: null, error: DENIED } },
      ]);
    }
  });

  test("keeps files in managed worktrees, uploads, plans, and ordinary projects readable", async () => {
    const machine = makeMachine();
    const files = makeSubsystem({ renHome: machine.home });

    for (const [cwd, path, content] of [
      [machine.worktree, "README.md", "worktree file"],
      [machine.root, "ren-home/worktrees/proj/feature/README.md", "worktree file"],
      [join(machine.home, "uploads", "upload-1"), "pasted.txt", "uploaded"],
      [machine.root, "ren-home/plans/feature.md", "# Plan"],
      [machine.project, "notes.txt", "project file"],
    ]) {
      const payload = await readFile(files, cwd, path);
      expect(payload.error).toBeNull();
      expect(payload.content).toBe(content);
    }
  });

  test("keeps a configured worktrees root inside the daemon home readable", async () => {
    const machine = makeMachine();
    const custom = join(machine.home, "custom-worktrees", "proj");
    mkdirSync(custom, { recursive: true });
    writeFileSync(join(custom, "README.md"), "custom worktree file");
    const files = makeSubsystem({
      renHome: machine.home,
      worktreesRoot: "custom-worktrees",
    });

    const payload = await readFile(files, custom, "README.md");

    expect(payload.error).toBeNull();
    expect(payload.content).toBe("custom worktree file");
  });

  test("lets owners read and list daemon settings and logs while blanket-banning secrets", async () => {
    const machine = makeMachine();
    let isOwner = true;
    const files = makeSubsystem({
      renHome: machine.home,
      canAccessDaemonState: () => isOwner,
    });

    // Owner can read config.json and daemon.log
    const configPayload = await readFile(files, machine.home, "config.json");
    expect(configPayload.error).toBeNull();
    expect(configPayload.content).toBe("{}");

    const logPayload = await readFile(files, machine.home, "daemon.log");
    expect(logPayload.error).toBeNull();
    expect(logPayload.content).toBe("daemon started\n");

    // Owner can list $REN_DAEMON_HOME, and secret entries are filtered out
    const { subsystem, emitted } = files;
    emitted.length = 0;
    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd: machine.home,
      path: ".",
      mode: "list",
      requestId: "req-owner-list",
    });
    const listMessage = emitted[0];
    if (listMessage?.type !== "file_explorer_response") throw new Error("expected list response");
    expect(listMessage.payload.error).toBeNull();
    const names = (listMessage.payload.directory?.entries ?? []).map((entry) => entry.name);
    expect(names).toContain("config.json");
    expect(names).toContain("daemon.log");
    expect(names).not.toContain(".hosts.json.123.abc");
    expect(names).not.toContain("hosts.json");
    expect(names).not.toContain(".hosts-abc.tmp");
    expect(names).not.toContain("terminal-worker");

    // Owner still cannot read any blanket-banned secret directly or through symlinks
    for (const [cwd, secretPath] of [
      [machine.home, ".hosts.json.123.abc"],
      [machine.home, "hosts.json"],
      [machine.home, ".hosts-abc.tmp"],
      [machine.home, "terminal-worker/worker.json"],
      [machine.root, "project/credential-link"],
    ]) {
      const payload = await readFile(files, cwd, secretPath);
      expect(payload.content).toBeNull();
      expect(payload.error).toBe(DENIED);
    }

    // Revoking owner authority immediately blocks config.json and daemon.log
    isOwner = false;
    const revokedConfig = await readFile(files, machine.home, "config.json");
    expect(revokedConfig.content).toBeNull();
    expect(revokedConfig.error).toBe(DENIED);
  });
});
