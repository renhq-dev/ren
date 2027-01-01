import { once } from "node:events";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BuiltinPluginLoader, createRenDaemon, createRootLogger } from "@ren/server/sandbox";
import { onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import type { MultiHostFixture } from "../../src/test/multiHostFixture.ts";
import { createSandboxAgentClients } from "./fake-providers.ts";

export async function boot(dir: string, peer = false) {
  vi.stubEnv("REN_STATE_DIR", dir);
  const renHome = join(dir, "daemon");
  const cwd = join(dir, "project");
  await mkdir(cwd, { recursive: true });
  const daemon = await createRenDaemon(
    {
      listen: "127.0.0.1:0",
      renHome,
      corsAllowedOrigins: [],
      hostnames: true,
      mcpEnabled: false,
      mcpDebug: false,
      pluginsEnabled: false,
      agentClients: createSandboxAgentClients("single"),
      agentStoragePath: join(renHome, "agents"),
    },
    createRootLogger({ level: "error" }),
    {
      builtinPlugins: new BuiltinPluginLoader(dir, peer ? ["usage-source-fixture"] : []),
      lazyTerminalWorker: true,
    },
  );
  await daemon.start();
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= daemon.stop());
  onTestFinished(stop);
  const target = daemon.getListenTarget();
  if (target?.type !== "tcp") throw new Error("Expected a loopback daemon");
  const terminal = async () => {
    const session = await daemon.terminalManager.createTerminal({
      cwd,
      command: "/bin/cat",
      name: "Remote",
    });
    return session.id;
  };
  return {
    stop,
    cwd,
    port: target.port,
    ownerEndpoint: daemon.getOwnerEndpoint(),
    id: daemon.getServerId(),
    terminal,
    async previewLinks() {
      const link = join(cwd, "linked.txt");
      const protectedLink = join(cwd, "protected.txt");
      await writeFile(join(dir, "notes.txt"), "peer notes");
      await symlink("../notes.txt", link);
      await writeFile(join(renHome, "hosts.json.fixture"), "protected");
      await symlink("../daemon/hosts.json.fixture", protectedLink);
      return { link, protectedLink };
    },
    archive: (id: string) => daemon.agentManager.archiveAgent(id),
  };
}

async function bridge(port: number) {
  const sockets = new Set<Socket>();
  let destination: number | null = port;
  let upstream: Socket;
  const server = createServer((socket) => {
    if (!destination) {
      socket.destroy();
      return;
    }
    const remote = connect(destination, "127.0.0.1");
    upstream = remote;
    for (const [from, to] of [
      [socket, remote],
      [remote, socket],
    ] as const) {
      sockets.add(from);
      from.on("error", () => from.destroy());
      from.on("close", () => {
        sockets.delete(from);
        to.destroy();
      });
      from.pipe(to);
    }
  });
  const drop = () => {
    destination = null;
    for (const socket of sockets) socket.destroy();
  };
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    drop();
    await new Promise<void>((done) => server.close(() => done()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP bridge");
  return {
    address: `127.0.0.1:${address.port}`,
    pause: () => upstream.pause(),
    drop,
    restore: (next: number) => {
      destination = next;
    },
  };
}

export async function start(): Promise<MultiHostFixture> {
  const root = await mkdtemp(join(tmpdir(), "ren-host-pool-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  vi.stubEnv("HOME", root);
  const primary = await boot(join(root, "primary"));
  const peerDir = join(root, "peer");
  await cp(
    resolve(
      "packages/daemon/packages/server/src/server/plugins/test-fixtures/usage-source-directory",
    ),
    join(peerDir, "usage-source-fixture"),
    { recursive: true },
  );
  const peer = await boot(peerDir, true);
  const wire = await bridge(peer.port);
  let disconnectOrigin: () => void;
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { location: new URL(`http://127.0.0.1:${primary.port}/`) }),
  );
  vi.stubGlobal(
    "WebSocket",
    class extends WebSocket {
      constructor(url: string, protocols?: string[]) {
        super(url, protocols);
        disconnectOrigin = () => this.terminate();
      }
    },
  );
  return {
    primary,
    peer,
    wire,
    restartPeer: () => boot(peerDir, true),
    disconnectOrigin: () => disconnectOrigin(),
  };
}
