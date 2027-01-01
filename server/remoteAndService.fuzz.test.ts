import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseRemoteAccessStatus } from "../src/lib/platform/remoteAccess.ts";
import { CliError, DEFAULT_SERVICE_URL, SERVICE_LABEL } from "./layout.ts";
import { describeTailscale, findAdminUrl, hasCompleteAdminUrl } from "./remoteAccess.ts";
import { parseDaemonPort } from "./daemonControl.ts";
import { serverUp } from "./probe.ts";
import { servicePaths } from "./installation.ts";

const VALID_STATES = new Set(["missing", "stopped", "no_https", "ready", "active", "conflict"]);
const VALID_EXPOSURES = new Set(["none", "tailnet", "public"]);

describe("server/remoteAccess and server/service adversarial boundary checks", () => {
  let tmpRoot = "";

  beforeAll(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-remote-service-fuzz-"));
  });

  afterAll(async () => {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  it("findAdminUrl and hasCompleteAdminUrl accept only safe, complete login.tailscale.com HTTPS URLs", () => {
    for (const [input, expected] of [
      [
        "To enable, visit:\n  https://login.tailscale.com/f/serve?node=n1234\n",
        "https://login.tailscale.com/f/serve?node=n1234",
      ],
      [
        "Visit https://login.tailscale.com/a/b?x=1&y=2 now",
        "https://login.tailscale.com/a/b?x=1&y=2",
      ],
    ] as const) {
      expect(findAdminUrl(input)).toBe(expected);
      expect(hasCompleteAdminUrl(input)).toBe(true);
    }

    expect(hasCompleteAdminUrl("https://login.tailscale.com/f/ser")).toBe(false);

    for (const bad of [
      "",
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
    ]) {
      expect(findAdminUrl(bad), bad).toBeNull();
      expect(hasCompleteAdminUrl(`${bad}\n`), bad).toBe(false);
    }
  });

  it("describeTailscale rejects malformed DNS/ports, tolerates hostile JSON/nesting, and round-trips RemoteAccessStatus", () => {
    const host = "mac.tail0a1b2c.ts.net";
    const running = JSON.stringify({
      BackendState: "Running",
      Self: { DNSName: `${host}.` },
      CertDomains: [host],
    });

    for (const badStatus of ["", "{ bad", "null", "[]", '"Running"']) {
      const result = describeTailscale({ status: badStatus, serve: "{}", port: 5173 });
      expect(result === null || (VALID_STATES.has(result.state) && result.url === null)).toBe(true);
      expect(
        result === null ||
          parseRemoteAccessStatus({
            ...result,
            port: 5173,
            command: null,
            canManage: false,
            serverMode: null,
            serviceInstalled: false,
            serviceCommand: null,
          }) !== null,
      ).toBe(true);
    }

    for (const badDns of [
      "evil.com/path",
      "evil.test/phish@",
      "user@mac.ts.net",
      "mac.ts.net:8443",
      "has space.ts.net",
      "javascript:alert(1)",
      "-bad.ts.net",
      "bad-.ts.net",
      "a..b.ts.net",
      "mac.ts.net..",
      `${"a".repeat(260)}.ts.net`,
    ]) {
      expect(
        describeTailscale({
          status: JSON.stringify({
            BackendState: "Running",
            Self: { DNSName: badDns },
            CertDomains: [host],
          }),
          serve: "{}",
          port: 5173,
        }),
        `dns ${badDns}`,
      ).toBeNull();
    }

    for (const edgeDns of ["singlelabel", "", ".", "..", null, 123]) {
      const result = describeTailscale({
        status: JSON.stringify({
          BackendState: "Running",
          Self: { DNSName: edgeDns },
          CertDomains: [host],
        }),
        serve: "{}",
        port: 5173,
      });
      expect(
        result === null ||
          (VALID_STATES.has(result.state) &&
            parseRemoteAccessStatus({
              ...result,
              port: 5173,
              command: null,
              canManage: false,
              serverMode: null,
              serviceInstalled: false,
              serviceCommand: null,
            }) !== null),
      ).toBe(true);
    }

    for (const badPort of [0, -1, 65536, 70000, 5173.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(describeTailscale({ status: running, serve: "{}", port: badPort })).toBeNull();
    }

    let deep: Record<string, unknown> = {
      TCP: { 5173: { HTTPS: true } },
      Web: { [`${host}:5173`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:5173" } } } },
    };
    for (let i = 0; i < 60; i++) {
      deep = { Foreground: { nested: deep } };
    }

    for (const badServe of ["", "{ broken", "null", "[]"]) {
      const result = describeTailscale({ status: running, serve: badServe, port: 5173 });
      expect(result === null || VALID_STATES.has(result.state)).toBe(true);
    }

    const servePayloads = [
      JSON.stringify(deep),
      JSON.stringify({
        TCP: {
          garbage: { TCPForward: "127.0.0.1:5173" },
          "99999": { TCPForward: "127.0.0.1:5173" },
          "0": { TCPForward: "127.0.0.1:5173" },
          __proto__: { HTTPS: true },
        },
        Web: {
          "__proto__:443": { Handlers: { "/": { Proxy: "javascript:alert(1)" } } },
          [`${host}:5173`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:5173" } } },
        },
        AllowFunnel: { [`${host}:5173`]: true },
      }),
      JSON.stringify({
        Services: {
          "svc:ren": {
            TCP: { 443: { HTTPS: true } },
            Web: { [`${host}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:5173" } } } },
          },
        },
      }),
    ];

    for (const serve of servePayloads) {
      const result = describeTailscale({ status: running, serve, port: 5173 });
      expect(result).not.toBeNull();
      if (!result) continue;
      expect(VALID_STATES.has(result.state)).toBe(true);
      expect(VALID_EXPOSURES.has(result.exposure)).toBe(true);
      expect(
        Number.isInteger(result.servePort) && result.servePort >= 1 && result.servePort <= 65535,
      ).toBe(true);
      const parsedUrl = result.url !== null ? new URL(result.url) : null;
      expect(
        parsedUrl === null ||
          (parsedUrl.protocol === "https:" &&
            parsedUrl.hostname === result.dnsName &&
            parsedUrl.username === "" &&
            parsedUrl.password === ""),
      ).toBe(true);
      expect(
        parseRemoteAccessStatus({
          ...result,
          port: 5173,
          command: null,
          canManage: false,
          serverMode: null,
          serviceInstalled: false,
          serviceCommand: null,
        }),
      ).not.toBeNull();
    }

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
        status: running,
        serve: JSON.stringify({
          TCP: { 443: { HTTPS: true } },
          Web: { [`${host}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:0" } } } },
        }),
        port: 80,
      }),
    ).toMatchObject({ state: "ready", exposure: "none" });
  });

  it("parseDaemonPort strictly accepts only valid non-reserved TCP ports 1..65535", () => {
    for (const [raw, expected] of [
      ["1", 1],
      ["80", 80],
      ["5173", 5173],
      ["6768", 6768],
      ["65535", 65535],
      ["  6768  ", 6768],
      ["\n 65535 \t", 65535],
    ] as const) {
      expect(parseDaemonPort(raw, "boundary"), raw).toBe(expected);
    }

    for (const invalid of [
      "",
      " ",
      "\t\n",
      "0",
      "6767",
      " 6767 ",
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
    ]) {
      expect(() => parseDaemonPort(invalid, "boundary"), invalid).toThrow(CliError);
      expect(() => parseDaemonPort(invalid, "boundary"), invalid).toThrow(/^boundary: /);
    }
  });

  it("servicePaths().server and serverUp tolerate adversarial plist and daemon JSON payloads", async () => {
    const agentsDir = path.join(tmpRoot, "agents");
    await fsp.mkdir(agentsDir, { recursive: true });
    const plistPath = path.join(agentsDir, `${SERVICE_LABEL}.plist`);

    for (const badXml of [
      "<not-valid-plist",
      "<plist><dict><key>HOST</key><string></string><key>PORT</key><string>5173</string></dict></plist>",
      "<plist><dict><key>HOST</key><string>evil@127.0.0.1</string><key>PORT</key><string>5173</string></dict></plist>",
      "<plist><dict><key>HOST</key><string>127.0.0.1/path</string><key>PORT</key><string>5173</string></dict></plist>",
      "<plist><dict><key>HOST</key><string>127.0.0.1?q=1</string><key>PORT</key><string>5173</string></dict></plist>",
      "<plist><dict><key>HOST</key><string>127.0.0.1#frag</string><key>PORT</key><string>5173</string></dict></plist>",
      "<plist><dict><key>HOST</key><string>http://evil.test</string><key>PORT</key><string>5173</string></dict></plist>",
      "<plist><dict><key>HOST</key><string>127.0.0.1</string><key>PORT</key><string>0</string></dict></plist>",
      "<plist><dict><key>HOST</key><string>127.0.0.1</string><key>PORT</key><string>99999</string></dict></plist>",
      "<plist><dict><key>HOST</key><string>127.0.0.1</string><key>PORT</key><string>8080/x</string></dict></plist>",
    ]) {
      await fsp.writeFile(plistPath, badXml, "utf8");
      expect(
        servicePaths({
          HOME: tmpRoot,
          REN_STATE_DIR: tmpRoot,
          REN_LAUNCH_AGENTS_DIR: agentsDir,
        }).server,
        badXml,
      ).toBe(DEFAULT_SERVICE_URL);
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

    const probeCases: ReadonlyArray<readonly [string, string, boolean]> = [
      ['{"address":"127.0.0.1:6768"}', "text/html; charset=utf-8", true],
      ['{"address":"127.0.0.1:6768"}', "application/json", false],
      ['{"address":"127.0.0.1:6768"}', "text/plain", false],
      ['{"address":""}', "text/html; charset=utf-8", false],
      ['{"address":123}', "text/html; charset=utf-8", false],
      ['{"__proto__":{"address":"127.0.0.1:6768"}}', "text/html; charset=utf-8", false],
      ["[]", "text/html; charset=utf-8", false],
      ["null", "text/html; charset=utf-8", false],
      ["{ broken", "text/html; charset=utf-8", false],
    ];
    for (const [body, htmlType, expectedUp] of probeCases) {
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
      expect(up, `${body} / ${htmlType}`).toBe(expectedUp);
    }
  });
});
