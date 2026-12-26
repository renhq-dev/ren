import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseRemoteAccessStatus } from "../src/lib/platform/remoteAccess.ts";
import { runSeeded, type SeededPrng } from "../src/test/prng.ts";
import { CliError, DEFAULT_SERVICE_URL, SERVICE_LABEL } from "./layout.ts";
import { describeTailscale, findAdminUrl, hasCompleteAdminUrl } from "./remoteAccess.ts";
import { parseDaemonPort, serverUp, servicePaths } from "./service.ts";

const SEEDS = Array.from({ length: 24 }, (_, i) => 0x6300_0001 + i * 3571);
const VALID_STATES = new Set(["missing", "stopped", "no_https", "ready", "active", "conflict"]);
const VALID_EXPOSURES = new Set(["none", "tailnet", "public"]);

function assertInvariant(condition: boolean, detail: string): void {
  if (!condition) throw new Error(`server/remoteAndService fuzz invariant failed: ${detail}`);
}

async function withInput<T>(input: unknown, fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const serialized = JSON.stringify(input);
    if (detail.includes("input=")) throw err;
    throw new Error(`${detail} (input=${serialized})`, { cause: err });
  }
}

function hasControlOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return true;
  }
  return false;
}

function assertSafeAdminUrl(url: string, context: string): void {
  assertInvariant(!hasControlOrBackslash(url), `control/backslash char in ${url} (${context})`);
  const parsed = new URL(url);
  assertInvariant(parsed.protocol === "https:", `non-https adminUrl ${url} (${context})`);
  assertInvariant(
    parsed.hostname === "login.tailscale.com",
    `wrong host in adminUrl ${url} (${context})`,
  );
  assertInvariant(parsed.port === "", `unexpected port in adminUrl ${url} (${context})`);
  assertInvariant(
    parsed.username === "" && parsed.password === "",
    `userinfo in adminUrl ${url} (${context})`,
  );
  assertInvariant(
    parsed.pathname.length > 1 || parsed.search.length > 1,
    `incomplete path in adminUrl ${url} (${context})`,
  );
}

function randomAdminOutput(rng: SeededPrng): string {
  const fragments = [
    "To enable, visit:\n  ",
    "https://login.tailscale.com/f/serve?node=n1234",
    "https://login.tailscale.com/f/ser",
    "https://login.tailscale.com/",
    "https://login.tailscale.com/..",
    "https://login.tailscale.com:8443/f/serve",
    "http://login.tailscale.com/f/serve",
    "javascript:alert(1)",
    "javascript:https://login.tailscale.com/f/serve",
    "file:///login.tailscale.com/f/serve",
    "https://user:pass@login.tailscale.com/f/serve",
    "https://login.tailscale.com@evil.test/f/serve",
    "https://login.tailscale.com.evil.test/f/serve",
    "https://evil.test/https://login.tailscale.com/f/serve",
    "https://evil.test/?next=https://login.tailscale.com/f/serve",
    "https://login.tailscale.com/f/serve\x00evil",
    "https://login.tailscale.com/f/serve\x1b[0m",
    "https://login.tailscale.com/f/serve\\evil",
    "https://login.tailscale.com/a/b?x=1&y=2",
    " ",
    "\n",
    "\t",
    '"',
    "'",
    "<",
    ">",
    "",
  ];
  const count = 1 + rng.int(5);
  let out = "";
  for (let i = 0; i < count; i++) {
    out += rng.pick(fragments);
  }
  return out;
}

function randomDnsName(rng: SeededPrng): unknown {
  return rng.pick([
    "mac.tail0a1b2c.ts.net.",
    "mac.tail0a1b2c.ts.net",
    "host-1.ts.net.",
    "singlelabel",
    "",
    ".",
    "..",
    "mac.ts.net..",
    "evil.com/path",
    "user@mac.ts.net",
    "mac.ts.net:8443",
    "has space.ts.net",
    "javascript:alert(1)",
    "-bad.ts.net",
    "bad-.ts.net",
    "a..b.ts.net",
    `${"a".repeat(260)}.ts.net`,
    null,
    123,
    {},
  ]);
}

function randomServePayload(rng: SeededPrng, host: string, port: number): string {
  const mode = rng.int(8);
  if (mode === 0) return rng.pick(["", "null", "[]", "42", "{ broken", '"str"']);
  const keys = [
    `${host}:${port}`,
    `${host}:443`,
    `${host}:0`,
    `${host}:99999`,
    `${host}:1e3`,
    `${host}:-1`,
    "other.ts.net:443",
    "no-colon",
    ":443",
    "__proto__:443",
  ];
  const tcpKeys = [String(port), "443", "0", "-1", "65536", "99999", "garbage", "__proto__", "1e2"];
  const targets = [
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}/`,
    "http://127.0.0.1:0",
    "http://127.0.0.1:3000",
    "http://:bad:",
    "unix:/tmp/ren.sock",
    "javascript:alert(1)",
    String(port),
    "99999",
    null,
    42,
  ];
  const tcp: Record<string, unknown> = {};
  for (let i = 0; i < 1 + rng.int(3); i++) {
    const k = rng.pick(tcpKeys);
    Object.defineProperty(tcp, k, {
      value: rng.pick([
        { HTTPS: true },
        { HTTP: true },
        { TCPForward: rng.pick(targets) },
        { HTTPS: "yes" },
        null,
      ]),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  const web: Record<string, unknown> = {};
  for (let i = 0; i < 1 + rng.int(3); i++) {
    const k = rng.pick(keys);
    Object.defineProperty(web, k, {
      value: {
        Handlers: {
          [rng.pick(["/", "/api", "/files"])]: rng.pick([
            { Proxy: rng.pick(targets) },
            { Path: "/srv/site" },
            { Proxy: `http://127.0.0.1:${port}`, Extra: true },
            null,
          ]),
        },
      },
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  const allowFunnel: Record<string, unknown> = {};
  if (rng.bool(0.5)) {
    Object.defineProperty(allowFunnel, rng.pick(keys), {
      value: rng.pick([true, false, "true", 1]),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  const root: Record<string, unknown> = { TCP: tcp, Web: web, AllowFunnel: allowFunnel };
  if (rng.bool(0.3)) {
    root.Foreground = { s1: { TCP: tcp, Web: web } };
  }
  if (rng.bool(0.3)) {
    root.Services = { "svc:ren": { TCP: tcp, Web: web } };
  }
  return JSON.stringify(root);
}

function randomDaemonPortInput(rng: SeededPrng): string {
  const fixed = [
    "",
    " ",
    "\t\n",
    "0",
    "1",
    "80",
    "5173",
    "6767",
    "6768",
    "65535",
    "65536",
    "70000",
    "999999999999999999999999",
    "-1",
    "-6768",
    "+6768",
    "06768",
    "6768.0",
    "6768.5",
    "1e3",
    "0x1a70",
    "6768abc",
    "6768\0",
    "NaN",
    "Infinity",
    "  6768  ",
    "\n 65535 \t",
    " 6767 ",
  ];
  if (rng.bool(0.6)) return rng.pick(fixed);
  const n = rng.int(80000) - 5000;
  const pad = rng.pick(["", " ", "\t"]);
  return `${pad}${n}${pad}`;
}

describe("server/remoteAccess and server/service adversarial fuzz", () => {
  let tmpRoot = "";

  beforeAll(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-remote-service-fuzz-"));
  });

  afterAll(async () => {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  it("findAdminUrl and hasCompleteAdminUrl only accept safe, complete login.tailscale.com HTTPS URLs", async () => {
    let checked = 0;
    for (const seed of SEEDS) {
      await runSeeded("remote-admin-url", seed, async (rng) => {
        for (let step = 0; step < 60; step++) {
          checked += 1;
          const output = randomAdminOutput(rng);
          await withInput({ step, output }, () => {
            const found = findAdminUrl(output);
            const complete = hasCompleteAdminUrl(output);
            const ctx = `step=${step}`;

            if (found !== null) {
              assertSafeAdminUrl(found, ctx);
            }
            if (complete) {
              assertInvariant(
                found !== null,
                `hasCompleteAdminUrl=true but findAdminUrl=null on ${ctx}`,
              );
            }
          });
        }
      });
    }
    expect(checked).toBe(SEEDS.length * 60);
  });

  it("describeTailscale never throws and always produces valid, contract-compatible TailscaleAccess or null", async () => {
    let checked = 0;
    for (const seed of SEEDS) {
      await runSeeded("remote-describe-tailscale", seed, async (rng) => {
        for (let step = 0; step < 40; step++) {
          checked += 1;
          const port = rng.bool(0.75)
            ? rng.pick([80, 443, 5173, 8080, 65535])
            : rng.pick([0, -1, 65536, 99999, Number.NaN, Number.POSITIVE_INFINITY, 5173.5]);
          const rawDns = randomDnsName(rng);
          const status = rng.bool(0.15)
            ? rng.pick(["", "{ bad", "null", "[]", '"Running"'])
            : JSON.stringify({
                BackendState: rng.pick(["Running", "Stopped", "NeedsLogin", "Starting", null]),
                Self: rng.bool(0.85) ? { DNSName: rawDns } : null,
                CertDomains: rng.pick([["mac.tail0a1b2c.ts.net"], [], null, "bad"]),
              });
          const hostStr =
            typeof rawDns === "string" ? rawDns.replace(/\.$/, "") : "mac.tail0a1b2c.ts.net";
          const serve = randomServePayload(rng, hostStr, Number.isInteger(port) ? port : 5173);

          await withInput({ step, port, status, serve }, () => {
            const result = describeTailscale({ status, serve, port });
            if (result === null) return;

            const ctx = `step=${step} result=${JSON.stringify(result)}`;
            assertInvariant(VALID_STATES.has(result.state), `invalid state on ${ctx}`);
            assertInvariant(VALID_EXPOSURES.has(result.exposure), `invalid exposure on ${ctx}`);
            assertInvariant(
              Number.isInteger(result.servePort) &&
                result.servePort >= 1 &&
                result.servePort <= 65535,
              `invalid servePort on ${ctx}`,
            );
            if (result.url !== null) {
              const parsed = new URL(result.url);
              assertInvariant(parsed.protocol === "https:", `non-https url on ${ctx}`);
              assertInvariant(parsed.hostname === result.dnsName, `host mismatch on ${ctx}`);
              assertInvariant(
                parsed.username === "" && parsed.password === "",
                `userinfo in url on ${ctx}`,
              );
            }
            const roundTrip = parseRemoteAccessStatus({
              ...result,
              port,
              command: null,
              canManage: false,
              serverMode: null,
              serviceInstalled: false,
              serviceCommand: null,
            });
            assertInvariant(roundTrip !== null, `failed RemoteAccessStatus contract on ${ctx}`);
          });
        }
      });
    }
    expect(checked).toBe(SEEDS.length * 40);
  });

  it("parseDaemonPort strictly accepts only valid non-reserved TCP ports 1..65535", async () => {
    let checked = 0;
    for (const seed of SEEDS) {
      await runSeeded("service-daemon-port", seed, async (rng) => {
        for (let step = 0; step < 60; step++) {
          checked += 1;
          const raw = randomDaemonPortInput(rng);
          await withInput({ step, raw }, () => {
            const trimmed = raw.trim();
            const shouldAccept =
              /^[1-9][0-9]*$/.test(trimmed) &&
              Number(trimmed) >= 1 &&
              Number(trimmed) <= 65535 &&
              trimmed !== "6767";

            let threw: unknown = null;
            let parsed: number | null = null;
            try {
              parsed = parseDaemonPort(raw, "fuzz");
            } catch (err) {
              threw = err;
            }

            if (shouldAccept) {
              assertInvariant(threw === null, `unexpected throw`);
              assertInvariant(
                parsed === Number(trimmed) &&
                  Number.isInteger(parsed) &&
                  parsed >= 1 &&
                  parsed <= 65535 &&
                  parsed !== 6767,
                `bad parsed port ${String(parsed)}`,
              );
            } else {
              assertInvariant(
                threw instanceof CliError && threw.message.startsWith("fuzz: "),
                `expected CliError, got parsed=${String(parsed)} threw=${String(threw)}`,
              );
            }
          });
        }
      });
    }
    expect(checked).toBe(SEEDS.length * 60);
  });

  it("servicePaths().server and serverUp tolerate adversarial plist and daemon JSON payloads", async () => {
    let checked = 0;
    const agentsDir = path.join(tmpRoot, "agents");
    await fsp.mkdir(agentsDir, { recursive: true });
    const plistPath = path.join(agentsDir, `${SERVICE_LABEL}.plist`);

    const hostCandidates = [
      "127.0.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "",
      "   ",
      "evil.test@127.0.0.1",
      "127.0.0.1/path",
      "127.0.0.1?q=1",
      "127.0.0.1#frag",
      "bad host",
      "http://evil.test",
    ];
    const portCandidates = ["5173", "8080", "0", "-1", "65536", "notaport", "", "  ", "8080/x"];

    for (const seed of SEEDS.slice(0, 12)) {
      await runSeeded("service-plist-and-probe", seed, async (rng) => {
        for (let step = 0; step < 10; step++) {
          checked += 1;
          const host = rng.pick(hostCandidates);
          const port = rng.pick(portCandidates);
          const xml = rng.bool(0.2)
            ? "<not-valid-plist"
            : `<plist><dict><key>HOST</key><string>${host}</string><key>PORT</key><string>${port}</string></dict></plist>`;
          const body = rng.pick([
            '{"address":"127.0.0.1:6768"}',
            '{"address":""}',
            '{"address":123}',
            '{"__proto__":{"address":"127.0.0.1:6768"}}',
            "[]",
            "null",
            "{ broken",
          ]);
          const htmlType = rng.pick(["text/html; charset=utf-8", "application/json", "text/plain"]);

          await withInput({ step, xml, body, htmlType }, async () => {
            await fsp.writeFile(plistPath, xml, "utf8");

            const url = servicePaths({
              HOME: tmpRoot,
              REN_STATE_DIR: tmpRoot,
              REN_LAUNCH_AGENTS_DIR: agentsDir,
            }).server;

            const parsed = new URL(url);
            assertInvariant(parsed.protocol === "http:", `non-http server url ${url}`);
            assertInvariant(
              parsed.username === "" && parsed.password === "",
              `userinfo in server url ${url}`,
            );
            assertInvariant(
              parsed.pathname === "/" && parsed.search === "" && parsed.hash === "",
              `unexpected path/query/hash in server url ${url}`,
            );
            const parsedPort = Number(parsed.port || "80");
            assertInvariant(
              Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535,
              `invalid port in server url ${url}`,
            );

            const up = await serverUp("http://127.0.0.1:5173", async (input) => {
              const reqUrl =
                typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
              if (reqUrl.endsWith("/api/daemon")) {
                return new Response(body, {
                  status: 200,
                  headers: { "Content-Type": "application/json" },
                });
              }
              return new Response("<html></html>", {
                status: 200,
                headers: { "Content-Type": htmlType },
              });
            });
            const expectedUp =
              body === '{"address":"127.0.0.1:6768"}' && htmlType.startsWith("text/html");
            assertInvariant(up === expectedUp, `serverUp mismatch`);
          });
        }
      });
    }
    expect(checked).toBe(12 * 10);
  });

  it("regressions: blocks spoofed admin URLs, deeply nested Tailscale sections, invalid TCP ports/DNS names, :0 port confusion, and malformed plist URLs", async () => {
    for (const bad of [
      "https://evil.test/https://login.tailscale.com/f/serve",
      "javascript:https://login.tailscale.com/f/serve",
      "https://user:pass@login.tailscale.com/f/serve",
      "https://login.tailscale.com/f/serve\x00evil",
      "https://login.tailscale.com/f/serve\x1b[0m",
      "https://login.tailscale.com/f/serve\\evil",
      "https://login.tailscale.com/..",
      "https://login.tailscale.com:8443/f/serve",
    ]) {
      expect(findAdminUrl(bad), bad).toBeNull();
      expect(hasCompleteAdminUrl(`${bad}\n`), bad).toBe(false);
    }

    const host = "mac.tail0a1b2c.ts.net";
    const running = JSON.stringify({
      BackendState: "Running",
      Self: { DNSName: `${host}.` },
      CertDomains: [host],
    });

    let deep: Record<string, unknown> = {
      TCP: { 5173: { HTTPS: true } },
      Web: { [`${host}:5173`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:5173" } } } },
    };
    for (let i = 0; i < 60; i++) {
      deep = { Foreground: { nested: deep } };
    }
    expect(
      describeTailscale({ status: running, serve: JSON.stringify(deep), port: 5173 }),
    ).not.toBeNull();

    expect(
      describeTailscale({
        status: running,
        serve: JSON.stringify({
          TCP: {
            garbage: { TCPForward: "127.0.0.1:5173" },
            "99999": { TCPForward: "127.0.0.1:5173" },
            "0": { TCPForward: "127.0.0.1:5173" },
          },
        }),
        port: 5173,
      }),
    ).toMatchObject({ state: "ready", servePort: 5173 });

    expect(
      describeTailscale({
        status: JSON.stringify({
          BackendState: "Running",
          Self: { DNSName: "evil.test/phish@" },
          CertDomains: ["evil.test"],
        }),
        serve: "{}",
        port: 5173,
      }),
    ).toBeNull();

    expect(describeTailscale({ status: running, serve: "{}", port: 0 })).toBeNull();
    expect(describeTailscale({ status: running, serve: "{}", port: 70000 })).toBeNull();
    expect(describeTailscale({ status: running, serve: "{}", port: Number.NaN })).toBeNull();

    expect(
      describeTailscale({
        status: running,
        serve: JSON.stringify({
          TCP: { 443: { HTTPS: true } },
          Web: { [`${host}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:0" } } } },
        }),
        port: 80,
      }),
    ).toMatchObject({ state: "ready", exposure: "none" });

    const agentsDir = path.join(tmpRoot, "regression-agents");
    await fsp.mkdir(agentsDir, { recursive: true });
    const plistPath = path.join(agentsDir, `${SERVICE_LABEL}.plist`);
    for (const badXml of [
      "<plist><dict><key>HOST</key><string></string><key>PORT</key><string>5173</string></dict></plist>",
      "<plist><dict><key>HOST</key><string>evil@127.0.0.1</string><key>PORT</key><string>5173</string></dict></plist>",
      "<plist><dict><key>HOST</key><string>127.0.0.1</string><key>PORT</key><string>99999</string></dict></plist>",
    ]) {
      await fsp.writeFile(plistPath, badXml, "utf8");
      const url = servicePaths({
        HOME: tmpRoot,
        REN_STATE_DIR: tmpRoot,
        REN_LAUNCH_AGENTS_DIR: agentsDir,
      }).server;
      expect(url).toBe(DEFAULT_SERVICE_URL);
    }

    await fsp.writeFile(
      plistPath,
      "<plist><dict><key>HOST</key><string>127.0.0.1</string><key>PORT</key><string>08080</string></dict></plist>",
      "utf8",
    );
    expect(
      servicePaths({
        HOME: tmpRoot,
        REN_STATE_DIR: tmpRoot,
        REN_LAUNCH_AGENTS_DIR: agentsDir,
      }).server,
    ).toBe("http://127.0.0.1:8080");
  });
});
