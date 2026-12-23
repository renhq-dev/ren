import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SANDBOX_DNS_NAME, seedHostStubs, writeHostStubs } from "../scripts/sandbox/host-stubs.ts";
import type { TailscaleState } from "../scripts/sandbox/types.ts";
import {
  parseRemoteAccessResult,
  parseRemoteAccessStatus,
  REMOTE_ACCESS_URL,
} from "../src/lib/platform/remoteAccess.ts";
import { createLocalRoutes, type LocalRoutesOptions } from "./localRoutes.ts";

type Headers = Record<string, string>;

let dir: string;
let binDir: string;
let homeDir: string;
let stateDir: string;
const cleanups: (() => Promise<void>)[] = [];

beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-remote-access-"));
  binDir = path.join(dir, "bin");
  homeDir = path.join(dir, "home");
  stateDir = path.join(dir, "state");
  await fsp.mkdir(path.join(stateDir, "app"), { recursive: true });
  await fsp.writeFile(path.join(stateDir, "app/index.html"), "<html>");
  await fsp.mkdir(homeDir);
});

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
  await fsp.rm(dir, { recursive: true, force: true });
});

const script = (name: string, body: string) =>
  fsp.writeFile(path.join(binDir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });

const plist = () => path.join(homeDir, "Library/LaunchAgents/dev.renhq.server.plist");

async function start(
  tailscale: TailscaleState,
  options: Partial<LocalRoutesOptions> = {},
  env: Headers = {},
) {
  const bins = await writeHostStubs(binDir, tailscale);
  await script(
    "curl",
    `for last; do :; done\ncase "$last" in */api/daemon) printf '{"address":"127.0.0.1:6768"}' ;; *) printf '200 text/html' ;; esac`,
  );
  const routes = createLocalRoutes({
    stateDir,
    serverMode: "terminal",
    platform: "darwin",
    ...options,
    env: {
      ...bins,
      PATH: "/usr/bin:/bin",
      HOME: homeDir,
      REN_STATE_DIR: stateDir,
      CURL_BIN: path.join(binDir, "curl"),
      REN_DAEMON_BIN: "/usr/bin/false",
      SERVICE_READY_SECONDS: "0",
      ...env,
    },
  });
  const server = http.createServer((req, res) =>
    routes.middleware(req, res, () => res.writeHead(404).end()),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  cleanups.push(async () => {
    routes.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await seedHostStubs({ binDir, homeDir, port, tailscale });
  const origin = `http://127.0.0.1:${port}`;

  const request = (method: string, headers: Headers, body?: string) =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port, path: REMOTE_ACCESS_URL, method, headers },
        (res) => {
          let text = "";
          res.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
        },
      );
      req.on("error", reject);
      req.end(body);
    });

  const read = async (headers: Headers = {}) => {
    const res = await request("GET", headers);
    expect(res.status).toBe(200);
    const status = parseRemoteAccessStatus(JSON.parse(res.text));
    if (!status) throw new Error(`unreadable status: ${res.text}`);
    return status;
  };

  const act = async (action: string) => {
    const res = await request(
      "POST",
      { origin, "content-type": "application/json" },
      JSON.stringify({ action }),
    );
    expect(res.status).toBe(200);
    const result = parseRemoteAccessResult(JSON.parse(res.text));
    if (!result) throw new Error(`unreadable result: ${res.text}`);
    return result;
  };

  return { port, origin, request, read, act, bins };
}

describe("reading remote access", () => {
  it("reports a host without Tailscale", async () => {
    const { read } = await start("missing");
    expect(await read()).toMatchObject({
      state: "missing",
      url: null,
      command: null,
      canManage: true,
    });
  });

  it("reports a stopped Tailscale", async () => {
    const { read } = await start("stopped");
    expect(await read()).toMatchObject({ state: "stopped", url: null, command: null });
  });

  it.each([
    ["no-https", "no_https"],
    ["ready", "ready"],
  ] as const)("shows the exact command when Tailscale is %s", async (tailscale, state) => {
    const { read, port } = await start(tailscale);
    expect(await read()).toMatchObject({
      state,
      dnsName: SANDBOX_DNS_NAME,
      url: null,
      command: `tailscale serve --bg --https=${port} http://127.0.0.1:${port}`,
    });
  });

  it("reports the address once ren is served", async () => {
    const { read, port } = await start("active");
    expect(await read()).toMatchObject({
      state: "active",
      url: `https://${SANDBOX_DNS_NAME}:${port}`,
      command: `tailscale serve --https=${port} off`,
    });
  });

  it("reports the server mode and the service command only where the service can be installed", async () => {
    const { read, port } = await start("ready");
    expect(await read()).toMatchObject({
      serverMode: "terminal",
      serviceInstalled: false,
      serviceCommand: `PORT=${port} pnpm run service:install`,
    });
    expect(
      (await (await start("ready", { serverMode: "service" })).read()).serviceCommand,
    ).toBeNull();
    expect((await (await start("ready", { platform: "linux" })).read()).serviceCommand).toBeNull();
  });

  it("lets only this host manage it", async () => {
    const { read, port } = await start("active");
    const remote = `${SANDBOX_DNS_NAME}:${port}`;
    expect((await read({ host: remote })).canManage).toBe(false);
    expect((await read({ "x-forwarded-for": "100.64.0.9" })).canManage).toBe(false);
    expect((await read({ "x-forwarded-proto": "https" })).canManage).toBe(false);
    expect((await read({ "tailscale-user-login": "qa@example.com" })).canManage).toBe(false);
    expect((await read({ host: `localhost:${port}` })).canManage).toBe(true);
  });

  it("refuses another site", async () => {
    const { request } = await start("ready");
    expect((await request("GET", { origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("changing remote access", () => {
  it("turns on and off, and reads the result back", async () => {
    const { act, read, port } = await start("ready");
    const on = await act("enable");
    expect(on).toMatchObject({
      error: null,
      status: { state: "active", url: `https://${SANDBOX_DNS_NAME}:${port}` },
    });
    expect((await act("enable")).error).toBeNull();
    expect(await act("disable")).toMatchObject({
      error: null,
      status: { state: "ready", url: null },
    });
    expect((await read()).state).toBe("ready");
  });

  it("links to the admin page when the tailnet has no HTTPS", async () => {
    const { act } = await start("no-https");
    expect(await act("enable")).toMatchObject({
      status: { state: "no_https" },
      error: expect.stringContaining("HTTPS"),
      adminUrl: "https://login.tailscale.com/f/serve?node=nSANDBOX",
    });
  });

  it.each(["missing", "stopped"] as const)(
    "explains why it can't turn on when Tailscale is %s",
    async (tailscale) => {
      const { act } = await start(tailscale);
      expect(await act("enable")).toMatchObject({
        status: { state: tailscale },
        error: expect.stringContaining("Tailscale"),
      });
    },
  );

  it("leaves another service on the same port alone", async () => {
    const { act, port } = await start("ready");
    const entry = path.join(`${binDir}-state/serve`, String(port));
    await fsp.writeFile(entry, "http://127.0.0.1:9000");
    for (const action of ["enable", "disable"]) {
      expect((await act(action)).status).toMatchObject({
        state: "conflict",
        conflict: "http://127.0.0.1:9000",
      });
    }
    expect(await fsp.readFile(entry, "utf8")).toBe("http://127.0.0.1:9000");
  });

  it("changes nothing when it can't read what is already served", async () => {
    const { request, bins, origin } = await start("ready");
    const real = `${bins.TAILSCALE_BIN}-real`;
    await fsp.rename(bins.TAILSCALE_BIN, real);
    await script(
      "tailscale",
      `case "$*" in "serve status --json") exit 1 ;; esac\nexec "${real}" "$@"`,
    );
    const headers = { origin, "content-type": "application/json" };
    const res = await request("POST", headers, '{"action":"enable"}');
    expect(res.status).toBe(502);
    expect(JSON.parse(res.text)).toEqual({ error: expect.stringContaining("Couldn't read") });
    expect(await fsp.readdir(`${binDir}-state/serve`)).toEqual([]);
    expect((await request("GET", {})).status).toBe(502);
  });

  it("never says it is off when it can't check", async () => {
    const { request, bins, origin } = await start("active");
    const real = `${bins.TAILSCALE_BIN}-real`;
    const tried = path.join(dir, "tried");
    await fsp.rename(bins.TAILSCALE_BIN, real);
    await script(
      "tailscale",
      `case "$*" in *off) touch "${tried}"; exit 1 ;; "serve status --json") [ -f "${tried}" ] && exit 1 ;; esac\nexec "${real}" "$@"`,
    );
    const res = await request(
      "POST",
      { origin, "content-type": "application/json" },
      '{"action":"disable"}',
    );
    expect(fs.existsSync(tried)).toBe(true);
    expect(res.status).toBe(502);
  });

  it("says so when another port still serves ren after turning off", async () => {
    const { act, port } = await start("active");
    await fsp.writeFile(path.join(`${binDir}-state/serve`, "443"), `http://127.0.0.1:${port}`);
    expect(await act("disable")).toMatchObject({
      status: { state: "active", servePort: 443 },
      error: expect.stringContaining("port 443"),
    });
    expect(await act("disable")).toMatchObject({ status: { state: "ready" }, error: null });
  });

  it("doesn't wait forever for a CLI that blocks", async () => {
    const { act, bins } = await start("ready", {}, { TAILSCALE_SECONDS: "1" });
    const real = `${bins.TAILSCALE_BIN}-real`;
    await fsp.rename(bins.TAILSCALE_BIN, real);
    await script("tailscale", `case "$*" in *--bg*) exec sleep 60 ;; esac\nexec "${real}" "$@"`);
    expect(await act("enable")).toMatchObject({
      status: { state: "ready" },
      error: expect.stringContaining("too long"),
    });
  });

  it("stops waiting as soon as a blocked CLI prints the admin page", async () => {
    const { act, bins } = await start("no-https", {}, { TAILSCALE_SECONDS: "25" });
    const real = `${bins.TAILSCALE_BIN}-real`;
    await fsp.rename(bins.TAILSCALE_BIN, real);
    await script(
      "tailscale",
      `case "$*" in *--bg*) "${real}" "$@"; exec sleep 60 ;; esac\nexec "${real}" "$@"`,
    );
    const startedAt = Date.now();
    expect((await act("enable")).adminUrl).toBe(
      "https://login.tailscale.com/f/serve?node=nSANDBOX",
    );
    expect(Date.now() - startedAt).toBeLessThan(15_000);
  });

  it("refuses every request that didn't come from this host's own page", async () => {
    const { request, read, origin, port } = await start("ready");
    const json = { "content-type": "application/json" };
    const remoteHost = `${SANDBOX_DNS_NAME}:${port}`;
    const refused: Headers[] = [
      json,
      { ...json, origin: "https://evil.example" },
      { ...json, origin: `https://${remoteHost}`, host: remoteHost, "x-forwarded-proto": "https" },
      { ...json, origin, "x-forwarded-for": "100.64.0.9" },
      { ...json, origin: origin.replace("http:", "https:"), "x-forwarded-proto": "https" },
      { ...json, origin, "tailscale-user-login": "qa@example.com" },
    ];
    for (const action of ["enable", "install-service"]) {
      for (const headers of refused) {
        expect((await request("POST", headers, JSON.stringify({ action }))).status).toBe(403);
      }
    }
    expect(await read()).toMatchObject({ state: "ready", serviceInstalled: false });
  });

  it("refuses requests it can't read", async () => {
    const { request, origin } = await start("ready");
    const json = { origin, "content-type": "application/json" };
    expect((await request("POST", { origin, "content-type": "text/plain" }, "{}")).status).toBe(
      415,
    );
    expect((await request("POST", json, "{")).status).toBe(400);
    expect((await request("POST", json, '{"action":"funnel"}')).status).toBe(400);
    expect((await request("DELETE", json)).status).toBe(405);
  });
});

describe("installing the background service", () => {
  it("installs it on the port this server uses", async () => {
    const { act, port } = await start("ready");
    expect(await act("install-service")).toMatchObject({
      error: null,
      status: { serverMode: "terminal", serviceInstalled: true, serviceCommand: null },
    });
    expect(await fsp.readFile(plist(), "utf8")).toContain(
      `<key>PORT</key>\n    <string>${port}</string>`,
    );
    expect(await fsp.readFile(`${binDir}-state/launchagent`, "utf8")).toBe(plist());
  });

  it("never replaces an installed service", async () => {
    const { act } = await start("ready");
    await fsp.mkdir(path.dirname(plist()), { recursive: true });
    await fsp.writeFile(plist(), "existing");
    expect(await act("install-service")).toMatchObject({
      error: null,
      status: { serviceInstalled: true },
    });
    expect(await fsp.readFile(plist(), "utf8")).toBe("existing");
    expect(fs.existsSync(`${binDir}-state/launchagent`)).toBe(false);
  });

  it("leaves nothing behind when launchctl can't load it", async () => {
    const { act, bins } = await start("ready");
    const real = `${bins.LAUNCHCTL_BIN}-real`;
    await fsp.rename(bins.LAUNCHCTL_BIN, real);
    await script("launchctl", `[ "$1" = bootstrap ] && exit 5\nexec "${real}" "$@"`);
    expect(await act("install-service")).toMatchObject({
      status: { serviceInstalled: false },
      error: expect.stringContaining("couldn't load"),
    });
    await fsp.rename(real, bins.LAUNCHCTL_BIN);
    expect(await act("install-service")).toMatchObject({
      error: null,
      status: { serviceInstalled: true },
    });
  });

  it("refuses where the service isn't supported", async () => {
    const { act } = await start("ready", { platform: "linux" });
    expect((await act("install-service")).error).toContain("can't be installed");
    expect(fs.existsSync(plist())).toBe(false);
  });
});
