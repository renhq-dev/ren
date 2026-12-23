import { describe, expect, it } from "vitest";
import {
  describeTailscale,
  findAdminUrl,
  hasCompleteAdminUrl,
  parseRemoteAccessStatus,
} from "./remoteAccess";

const HOST = "mac.tail0a1b2c.ts.net";
const running = JSON.stringify({
  BackendState: "Running",
  Self: { DNSName: `${HOST}.` },
  CertDomains: [HOST],
});
const describeServe = (serve: unknown, status = running) =>
  describeTailscale({
    status,
    serve: typeof serve === "string" ? serve : JSON.stringify(serve),
    port: 5173,
  });
const REN = { Proxy: "http://127.0.0.1:5173" };
const site = (port: number, handlers: Record<string, unknown>, host = HOST) => ({
  TCP: { [port]: { HTTPS: true } },
  Web: { [`${host}:${port}`]: { Handlers: handlers } },
});

describe("describeTailscale", () => {
  it("tells signed out from stopped, and treats unreadable output as stopped", () => {
    expect(describeServe({}, '{"BackendState":"NeedsLogin"}')).toMatchObject({
      state: "stopped",
      signedOut: true,
    });
    expect(describeServe({}, '{"BackendState":"Stopped"}')).toMatchObject({
      state: "stopped",
      signedOut: false,
    });
    expect(describeServe({}, "The Tailscale GUI failed to start")).toMatchObject({
      state: "stopped",
    });
  });

  it("finds ren on any HTTPS port, and drops the default port from the address", () => {
    expect(describeServe(site(443, { "/": REN }))).toMatchObject({
      state: "active",
      url: `https://${HOST}`,
      servePort: 443,
    });
    expect(describeServe(site(8443, { "/": { Proxy: "http://localhost:5173/" } }))).toMatchObject({
      state: "active",
      url: `https://${HOST}:8443`,
      servePort: 8443,
    });
  });

  it("reports whatever else holds the port", () => {
    expect(describeServe(site(5173, { "/": { Path: "/srv/site" } }))).toMatchObject({
      state: "conflict",
      conflict: "/srv/site",
    });
    expect(describeServe({ TCP: { 5173: { TCPForward: "127.0.0.1:22" } } })).toMatchObject({
      state: "conflict",
      conflict: "127.0.0.1:22",
    });
  });

  it("ignores other ports", () => {
    expect(describeServe(site(3000, { "/": { Proxy: "http://127.0.0.1:3000" } }))).toMatchObject({
      state: "ready",
    });
  });

  it("leaves alone anything it can't turn off cleanly", () => {
    const shared = site(5173, { "/": REN, "/files": { Path: "/srv/files" } });
    expect(describeServe(shared)).toMatchObject({ state: "conflict", exposure: "tailnet" });
    const nested = site(5173, { "/files": { Path: "/srv/files" } });
    expect(describeServe(nested)).toMatchObject({ state: "conflict", conflict: "/srv/files" });
    expect(describeServe({ Foreground: { session: site(5173, { "/": REN }) } })).toMatchObject({
      state: "conflict",
    });
    const plain = { ...site(5173, { "/": REN }), TCP: { 5173: { HTTP: true } } };
    expect(describeServe(plain)).toMatchObject({ state: "conflict", url: null });
  });

  it("never calls itself off while any route still reaches ren", () => {
    for (const target of [
      "5173",
      "localhost:5173",
      "http://127.0.0.1:5173/?a=b",
      "http://[::1]:5173",
      "https+insecure://localhost:5173",
    ]) {
      expect(describeServe(site(443, { "/": { Proxy: target } }))).toMatchObject({
        exposure: "tailnet",
        servePort: 443,
      });
    }
    const http = { ...site(8080, { "/": REN }), TCP: { 8080: { HTTP: true } } };
    expect(describeServe(http)).toMatchObject({
      state: "conflict",
      exposure: "tailnet",
      servePort: 8080,
    });
    const forward = {
      TCP: { 9443: { TCPForward: "127.0.0.1:5173" } },
      AllowFunnel: { [`${HOST}:9443`]: true },
    };
    expect(describeServe(forward)).toMatchObject({
      state: "conflict",
      exposure: "public",
      servePort: 9443,
    });
  });

  it("recognises its own entry on port 80", () => {
    const serve = JSON.stringify(site(80, { "/": { Proxy: "http://127.0.0.1:80" } }));
    expect(describeTailscale({ status: running, serve, port: 80 })).toMatchObject({
      state: "active",
      url: `https://${HOST}:80`,
      exposure: "tailnet",
    });
  });

  it("counts every section, name, and spelling that may reach ren", () => {
    const own = site(5173, { "/": REN });
    const left = {
      service: { Services: { "svc:ren": site(443, { "/": REN }, "ren.tail0a1b2c.ts.net") } },
      "old name over HTTP": {
        TCP: { 8080: { HTTP: true } },
        Web: { "old.tail0a1b2c.ts.net:8080": { Handlers: { "/": REN } } },
      },
      "mapped address": site(443, { "/": { Proxy: "http://[::ffff:127.0.0.1]:5173" } }),
      "any address": site(443, { "/": { Proxy: "http://0.0.0.0:5173" } }),
      unreadable: site(443, { "/": { Proxy: "http://:bad:" } }),
    };
    for (const [name, config] of Object.entries(left)) {
      expect(describeServe(config), name).toMatchObject({ state: "conflict", exposure: "tailnet" });
      const both = {
        ...config,
        TCP: { ...("TCP" in config ? config.TCP : {}), ...own.TCP },
        Web: { ...("Web" in config ? config.Web : {}), ...own.Web },
      };
      expect(describeServe(both), name).toMatchObject({
        state: "active",
        servePort: 5173,
        exposure: "tailnet",
      });
    }
  });

  it("only turns off an entry that is its own and alone on its port", () => {
    const own = site(5173, { "/": REN });
    const shared = {
      TCP: { 443: { HTTPS: true } },
      Web: {
        [`${HOST}:443`]: { Handlers: { "/": REN } },
        "web.example:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } },
      },
      AllowFunnel: { "web.example:443": true },
    };
    const both = {
      ...shared,
      TCP: { ...shared.TCP, ...own.TCP },
      Web: { ...shared.Web, ...own.Web },
    };
    expect(describeServe(both)).toMatchObject({
      state: "active",
      servePort: 5173,
      exposure: "public",
    });
    expect(describeServe(shared)).toMatchObject({ state: "conflict", servePort: 443 });
    for (const handler of [
      { ...REN, AcceptAppCaps: ["example.org/cap/reports"] },
      { Proxy: "http://127.0.0.1:5173/reports/.." },
      { Proxy: "http://127.0.0.1:5173/ " },
    ]) {
      expect(describeServe(site(8443, { "/": handler }))).toMatchObject({
        state: "conflict",
        exposure: "tailnet",
      });
    }
  });

  it("counts another name that can still have a certificate", () => {
    const custom = {
      TCP: { 443: { HTTPS: true }, 8443: { HTTPS: true } },
      Web: {
        "web.example:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } },
        "web.example:8443": { Handlers: { "/": REN } },
      },
      AllowFunnel: { "web.example:443": true },
    };
    expect(describeServe(custom)).toMatchObject({
      state: "conflict",
      servePort: 8443,
      exposure: "tailnet",
    });
    const second = "second.tail0a1b2c.ts.net";
    const status = JSON.stringify({
      BackendState: "Running",
      Self: { DNSName: `${HOST}.` },
      CertDomains: [HOST, second],
    });
    expect(describeServe(site(8443, { "/": REN }, second), status)).toMatchObject({
      state: "conflict",
      exposure: "tailnet",
    });
  });

  it("notices a custom Funnel domain", () => {
    const custom = {
      ...site(443, { "/": REN }, "ren.example"),
      AllowFunnel: { "ren.example:443": true },
    };
    expect(describeServe(custom)).toMatchObject({
      state: "conflict",
      exposure: "public",
      url: null,
    });
  });

  it("ignores what can't reach ren", () => {
    const other = {
      ...site(443, {
        "/": { Proxy: "http://127.0.0.1:3000" },
        "/files": { Path: "/srv/5173" },
        "/sock": { Proxy: "unix:/tmp/app.sock" },
      }),
      Services: { "svc:db": { TCP: { 5173: { TCPForward: "127.0.0.1:5432" } } } },
    };
    expect(describeServe(other)).toMatchObject({ state: "ready", exposure: "none" });
  });

  it("never takes the address of another host", () => {
    expect(describeServe(site(5173, { "/": REN }, "old-name.tail0a1b2c.ts.net"))).toMatchObject({
      state: "conflict",
      url: null,
      exposure: "tailnet",
    });
  });

  it("notices when Funnel makes ren public, in the background or not", () => {
    const funnel = { ...site(443, { "/": REN }), AllowFunnel: { [`${HOST}:443`]: true } };
    expect(describeServe(funnel)).toMatchObject({
      state: "active",
      exposure: "public",
      servePort: 443,
    });
    expect(describeServe({ Foreground: { session: funnel } })).toMatchObject({
      state: "conflict",
      exposure: "public",
      servePort: 443,
    });
    const other = {
      ...site(443, { "/": { Proxy: "http://127.0.0.1:3000" } }),
      AllowFunnel: { [`${HOST}:443`]: true },
    };
    expect(describeServe(other)).toMatchObject({ state: "ready", exposure: "none" });
  });

  it("doesn't guess when the settings can't be read", () => {
    expect(describeServe("")).toBeNull();
    expect(describeServe("failed to get serve config")).toBeNull();
    expect(describeServe({}, '{"BackendState":"Running"}')).toBeNull();
  });

  it("needs a certificate domain before it is ready", () => {
    const status = JSON.stringify({
      BackendState: "Running",
      Self: { DNSName: `${HOST}.` },
      CertDomains: null,
    });
    expect(describeServe("null", status)).toMatchObject({ state: "no_https", dnsName: HOST });
  });
});

describe("admin links", () => {
  it("waits for the whole address before stopping", () => {
    const partial = "To enable, visit:\n\n  https://login.tailscale.com/f/ser";
    expect(hasCompleteAdminUrl(partial)).toBe(false);
    expect(hasCompleteAdminUrl(`${partial}ve?node=n1\n`)).toBe(true);
    expect(findAdminUrl(`${partial}ve?node=n1`)).toBe(
      "https://login.tailscale.com/f/serve?node=n1",
    );
  });

  it("never returns another site", () => {
    expect(findAdminUrl("https://login.tailscale.com.evil.example/f/serve")).toBeNull();
  });
});

describe("parseRemoteAccessStatus", () => {
  it("refuses an answer from an older server", () => {
    expect(parseRemoteAccessStatus(null)).toBeNull();
    expect(parseRemoteAccessStatus({ state: "later", port: 5173, servePort: 5173 })).toBeNull();
  });

  it("drops an address that isn't this host over HTTPS", () => {
    const read = (url: string) =>
      parseRemoteAccessStatus({ state: "active", port: 5173, servePort: 5173, dnsName: HOST, url })
        ?.url;
    expect(read(`https://${HOST}:5173`)).toBe(`https://${HOST}:5173`);
    for (const url of [
      "javascript:alert(1)",
      `http://${HOST}`,
      "https://evil.example",
      `https://${HOST}@evil.example`,
    ]) {
      expect(read(url)).toBeNull();
    }
  });
});
