import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../../server/process.ts";
import type { Layout } from "../../server/layout.ts";
import { runService } from "../../server/service.ts";
import { SANDBOX_DNS_NAME, seedHostStubs, writeHostStubs } from "./host-stubs.ts";
import type { SandboxServerMode, TailscaleState } from "./types.ts";

const PORT = 5199;
const PROXY = `http://127.0.0.1:${PORT}`;
const ENABLE = ["serve", "--bg", `--https=${PORT}`, PROXY];
const DISABLE = ["serve", `--https=${PORT}`, "off"];

describe("sandbox host stubs", () => {
  let root: string;
  let home: string;
  let bins: { TAILSCALE_BIN: string; LAUNCHCTL_BIN: string };

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "ren host-stubs-"));
    home = path.join(root, "home");
  });
  afterEach(() => fsp.rm(root, { recursive: true, force: true }));

  const seed = async (tailscale: TailscaleState, serverMode?: SandboxServerMode) => {
    const binDir = path.join(root, "bin");
    bins = await writeHostStubs(binDir, tailscale);
    await seedHostStubs({
      binDir,
      homeDir: home,
      port: PORT,
      tailscale,
      ...(serverMode !== undefined ? { serverMode } : {}),
    });
  };
  const tailscale = (...args: string[]) => run([bins.TAILSCALE_BIN, ...args]);
  const status = async () => JSON.parse((await tailscale("status", "--json")).stdout);
  const serveConfig = async () => JSON.parse((await tailscale("serve", "status", "--json")).stdout);

  it("leaves the tailscale binary out when it is missing", async () => {
    await seed("missing");
    expect(fs.existsSync(bins.TAILSCALE_BIN)).toBe(false);
    expect((await tailscale("status", "--json")).code).toBe(127);
  });

  it("reports a stopped backend and refuses to serve", async () => {
    await seed("stopped");
    expect((await status()).BackendState).toBe("Stopped");
    expect(await tailscale(...ENABLE)).toEqual({
      code: 1,
      stdout: "",
      stderr: "Tailscale is stopped.\n",
    });
    expect(await serveConfig()).toEqual({});
  });

  it("prints the enable-HTTPS link and serves nothing when the tailnet has no certificates", async () => {
    await seed("no-https");
    expect(await status()).toMatchObject({ BackendState: "Running", CertDomains: null });
    const result = await tailscale(...ENABLE);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Serve is not enabled on your tailnet.");
    expect(result.stdout).toContain("https://login.tailscale.com/f/serve?node=");
    expect(await serveConfig()).toEqual({});
  });

  it("turns serve on and off again from ready", async () => {
    await seed("ready");
    expect(await status()).toMatchObject({
      BackendState: "Running",
      CertDomains: [SANDBOX_DNS_NAME],
    });
    expect((await tailscale("serve", "status")).stdout).toBe("No serve config\n");
    expect((await tailscale(...ENABLE)).stdout).toContain(
      `https://${SANDBOX_DNS_NAME}:${PORT}/\n|-- proxy ${PROXY}\n`,
    );
    expect((await tailscale("serve", "status")).stdout).toBe(
      `https://${SANDBOX_DNS_NAME}:${PORT} (tailnet only)\n|-- / proxy ${PROXY}\n\n`,
    );
    expect((await tailscale(...DISABLE)).code).toBe(0);
    expect(await serveConfig()).toEqual({});
    expect(await tailscale(...DISABLE)).toMatchObject({
      code: 1,
      stderr: expect.stringContaining("handler does not exist"),
    });
  });

  it("starts active on its port and keeps other ports when that one turns off", async () => {
    await seed("active");
    expect((await tailscale("serve", "--bg", "--https=8443", "http://127.0.0.1:3000")).code).toBe(
      0,
    );
    const other = { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } };
    expect(await serveConfig()).toEqual({
      TCP: { [PORT]: { HTTPS: true }, 8443: { HTTPS: true } },
      Web: {
        [`${SANDBOX_DNS_NAME}:${PORT}`]: { Handlers: { "/": { Proxy: PROXY } } },
        [`${SANDBOX_DNS_NAME}:8443`]: other,
      },
    });
    expect((await tailscale(...DISABLE)).code).toBe(0);
    expect(await serveConfig()).toEqual({
      TCP: { 8443: { HTTPS: true } },
      Web: { [`${SANDBOX_DNS_NAME}:8443`]: other },
    });
    expect((await tailscale(...ENABLE)).code).toBe(0);
    expect((await serveConfig()).TCP).toHaveProperty(String(PORT));
  });

  it("fails loudly on commands it does not model", async () => {
    await seed("ready", "service");
    for (const args of [
      ["up"],
      ["serve", "reset"],
      ["serve", "--https=x", PROXY],
      ["serve", "--bg", PROXY],
    ]) {
      expect((await tailscale(...args)).code, args.join(" ")).toBe(2);
    }
    expect((await run([bins.LAUNCHCTL_BIN, "list"])).code).toBe(2);
  });

  const service = async (command: string) => {
    const state = path.join(root, "state");
    await fsp.mkdir(path.join(state, "app"), { recursive: true });
    await fsp.writeFile(path.join(state, "app/index.html"), "");
    const stubFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return url.endsWith("/api/daemon")
        ? new Response('{"address":"127.0.0.1:6768"}', {
            headers: { "Content-Type": "application/json" },
          })
        : new Response("<html>", { headers: { "Content-Type": "text/html" } });
    };
    const layout: Layout = {
      mode: "checkout",
      root,
      entry: path.join(root, "cli.ts"),
      version: "0.0.1",
      daemon: ["/usr/bin/false"],
      daemonManifest: path.join(root, "package.json"),
      daemonStamp: path.join(root, ".ren-build"),
      appSource: null,
    };
    const lines: string[] = [];
    const push = (line: string) => void lines.push(line);
    await runService(command, {
      layout,
      env: {
        ...bins,
        PATH: "/usr/bin:/bin",
        HOME: home,
        REN_STATE_DIR: state,
        SERVICE_READY_SECONDS: "0",
      },
      platform: "darwin",
      uid: 501,
      execPath: process.execPath,
      fetch: stubFetch,
      out: push,
      err: push,
    });
    return lines.join("\n");
  };

  it("lets ren install, restart, and uninstall its service from terminal mode", async () => {
    await seed("missing", "terminal");
    expect(await service("status")).toContain("LaunchAgent: not installed");
    expect(await service("install")).toContain("LaunchAgent: loaded, running (pid 4242)");
    expect(await service("restart")).toContain("service: restarted dev.renhq.server");
    expect(await service("uninstall")).toContain("service: uninstalled dev.renhq.server");
    expect(await service("status")).toContain("LaunchAgent: not installed");
  });

  it("starts service mode with the LaunchAgent installed on the sandbox port", async () => {
    await seed("missing", "service");
    const status = await service("status");
    expect(status).toContain("LaunchAgent: loaded, running (pid 4242)");
    expect(status).toContain(`server: up at http://127.0.0.1:${PORT}`);
    expect(status).toContain(`plist: ${home}/`);
  });
});
