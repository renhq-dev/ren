import { statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildAllowedDevHosts,
  forwardedScheme,
  isAllowedHost,
  isAllowedSameOrigin,
  isCompressibleContentType,
  isOptimizedDepModuleId,
  isStrictSameOrigin,
  parseDaemonTarget,
  resolveDaemonUrl,
  resolveDevServerMode,
  resolveServerMode,
  selectContentEncoding,
} from "./devServer.ts";
import { matchOriginFormPath, parseOriginFormUrl } from "./httpUtils.ts";
import { formatHost, parsePort, reachableHost, resolveStateDir, stateDirOf } from "./layout.ts";

describe("selectContentEncoding", () => {
  it("prefers br over gzip when both are supported with equal priority", () => {
    expect(selectContentEncoding("gzip, deflate, br")).toBe("br");
    expect(selectContentEncoding("br, gzip")).toBe("br");
  });

  it("falls back to gzip over plain HTTP when br is absent", () => {
    expect(selectContentEncoding("gzip, deflate")).toBe("gzip");
    expect(selectContentEncoding("x-gzip")).toBe("gzip");
  });

  it("respects q-values, trailing dots, and explicit exclusions", () => {
    expect(selectContentEncoding("br;q=0, gzip;q=1")).toBe("gzip");
    expect(selectContentEncoding("br;q=0.5, gzip;q=0.9")).toBe("gzip");
    expect(selectContentEncoding("br;q=0, gzip;q=0")).toBeNull();
    expect(selectContentEncoding("br;q=0., gzip;q=0")).toBeNull();
    expect(selectContentEncoding("br;q=1., gzip;q=0.5")).toBe("br");
    expect(selectContentEncoding("identity;q=1, gzip;q=0.5")).toBeNull();
    expect(selectContentEncoding("identity")).toBeNull();
    expect(selectContentEncoding(undefined)).toBeNull();
  });

  it("combines aliases and duplicates while ignoring invalid weights", () => {
    expect(selectContentEncoding("gzip;q=0, X-GZIP; Q = 0.9, br;q=0.8")).toBe("gzip");
    expect(selectContentEncoding("br;q=1.001, gzip;q=0.1234")).toBeNull();
    expect(selectContentEncoding("br;ext;q=bad;q=1, gzip;q=0.2")).toBe("gzip");
    expect(selectContentEncoding("identity;q=0.5, gzip;q=0.5")).toBe("gzip");
  });

  it("applies wildcard quality to unspecified encodings", () => {
    expect(selectContentEncoding("*")).toBe("br");
    expect(selectContentEncoding("gzip;q=0, *;q=0.5, identity;q=0")).toBe("br");
    expect(selectContentEncoding("br;q=0, *;q=0.5")).toBe("gzip");
    expect(selectContentEncoding("br;q=0, gzip;q=0, *;q=0.5")).toBeNull();
  });
});

describe("isCompressibleContentType", () => {
  it("allows JS, CSS, HTML, JSON, manifest, and SVG", () => {
    expect(isCompressibleContentType("text/javascript; charset=utf-8")).toBe(true);
    expect(isCompressibleContentType("application/javascript")).toBe(true);
    expect(isCompressibleContentType("text/html")).toBe(true);
    expect(isCompressibleContentType("text/css")).toBe(true);
    expect(isCompressibleContentType("application/json; charset=utf-8")).toBe(true);
    expect(isCompressibleContentType("application/manifest+json")).toBe(true);
    expect(isCompressibleContentType("image/svg+xml")).toBe(true);
  });

  it("excludes SSE streams and already-compressed binary formats", () => {
    expect(isCompressibleContentType("text/event-stream")).toBe(false);
    expect(isCompressibleContentType("text/event-stream; charset=utf-8")).toBe(false);
    expect(isCompressibleContentType("image/png")).toBe(false);
    expect(isCompressibleContentType("image/jpeg")).toBe(false);
    expect(isCompressibleContentType("image/webp")).toBe(false);
    expect(isCompressibleContentType("font/woff2")).toBe(false);
    expect(isCompressibleContentType("application/octet-stream")).toBe(false);
    expect(isCompressibleContentType(undefined)).toBe(false);
  });
});

describe("isOptimizedDepModuleId", () => {
  it("matches Vite pre-bundled dependency JS chunks and ignores app source", () => {
    expect(
      isOptimizedDepModuleId(
        "/Users/dev/Developer/ren/node_modules/.vite/deps/daemon-client-Y7U9vkB0.js?v=d5fc5bb9",
      ),
    ).toBe(true);
    expect(isOptimizedDepModuleId("C:\\repo\\node_modules\\.vite\\deps\\chunk.mjs?v=1")).toBe(true);
    expect(isOptimizedDepModuleId("/Users/dev/Developer/ren/src/App.tsx")).toBe(false);
    expect(
      isOptimizedDepModuleId("/Users/dev/Developer/ren/node_modules/.vite/deps/_metadata.json"),
    ).toBe(false);
  });
});

describe("buildAllowedDevHosts", () => {
  it("allows Tailscale, mDNS .local, and the machine short hostname", () => {
    expect(buildAllowedDevHosts("Dev-MacBook-Pro.local")).toEqual([
      ".ts.net",
      ".local",
      "dev-macbook-pro",
    ]);
    expect(buildAllowedDevHosts("mybox")).toEqual([".ts.net", ".local", "mybox"]);
    expect(buildAllowedDevHosts("box.corp.example.com")).toEqual([".ts.net", ".local"]);
  });

  it("adds trimmed REN_ALLOWED_HOSTS entries and skips empty or repeated ones", () => {
    expect(buildAllowedDevHosts("mybox", " Ren.Example.com , ,.corp.internal,mybox,")).toEqual([
      ".ts.net",
      ".local",
      "mybox",
      "ren.example.com",
      ".corp.internal",
    ]);
    expect(buildAllowedDevHosts("mybox", "")).toEqual([".ts.net", ".local", "mybox"]);
    const allowed = buildAllowedDevHosts("mybox", "ren.example.com,.corp.internal");
    expect(isAllowedHost("ren.example.com:5173", allowed)).toBe(true);
    expect(isAllowedHost("box.corp.internal", allowed)).toBe(true);
    expect(isAllowedHost("evil.example.com", allowed)).toBe(false);
  });
});

describe("resolveStateDir", () => {
  it("runs server tests against temporary state unless the test supplies a directory", () => {
    const state = stateDirOf(process.env);
    expect(path.dirname(state)).toBe(path.resolve(os.tmpdir()));
    expect(statSync(state).isDirectory()).toBe(true);
    expect(stateDirOf({ ...process.env, REN_STATE_DIR: "/fixture" })).toBe("/fixture");
  });

  it("prefers REN_STATE_DIR, then XDG_STATE_HOME/ren, then ~/.local/state/ren", () => {
    const home = "/Users/dev";
    expect(resolveStateDir({}, home)).toBe("/Users/dev/.local/state/ren");
    expect(resolveStateDir({ XDG_STATE_HOME: "/var/state/" }, home)).toBe("/var/state/ren");
    expect(
      resolveStateDir({ REN_STATE_DIR: " /srv/ren ", XDG_STATE_HOME: "/var/state" }, home),
    ).toBe("/srv/ren");
  });

  it("treats blank values as unset", () => {
    expect(
      resolveStateDir({ REN_STATE_DIR: "  ", XDG_STATE_HOME: "/var/state" }, "/Users/dev"),
    ).toBe("/var/state/ren");
    expect(resolveStateDir({ REN_STATE_DIR: "", XDG_STATE_HOME: " " }, "/Users/dev")).toBe(
      "/Users/dev/.local/state/ren",
    );
  });
});

describe("formatHost and reachableHost", () => {
  it("brackets bare IPv6 addresses without double-bracketing and maps wildcard binds to loopback", () => {
    expect(formatHost("127.0.0.1")).toBe("127.0.0.1");
    expect(formatHost("::1")).toBe("[::1]");
    expect(formatHost("[::1]")).toBe("[::1]");
    expect(reachableHost("0.0.0.0")).toBe("127.0.0.1");
    expect(reachableHost("::")).toBe("127.0.0.1");
    expect(reachableHost("::1")).toBe("[::1]");
  });
});

describe("isAllowedSameOrigin", () => {
  const host = "ren.local:5173";

  it("allows requests without an Origin header", () => {
    expect(isAllowedSameOrigin(undefined, host)).toBe(true);
    expect(isAllowedSameOrigin("", host)).toBe(true);
    expect(isAllowedSameOrigin(undefined, undefined)).toBe(true);
  });

  it("allows the same host over http or https", () => {
    expect(isAllowedSameOrigin("http://ren.local:5173", host)).toBe(true);
    expect(isAllowedSameOrigin("https://ren.local:5173", host)).toBe(true);
    expect(isAllowedSameOrigin("https://ren.local", "ren.local")).toBe(true);
  });

  it("denies a different host or port", () => {
    expect(isAllowedSameOrigin("http://evil.example:5173", host)).toBe(false);
    expect(isAllowedSameOrigin("http://ren.local:5174", host)).toBe(false);
    expect(isAllowedSameOrigin("http://ren.local", host)).toBe(false);
    expect(isAllowedSameOrigin("http://ren.local:5173.evil.example", host)).toBe(false);
  });

  it("denies opaque, unparseable, and non-http origins", () => {
    expect(isAllowedSameOrigin("null", host)).toBe(false);
    expect(isAllowedSameOrigin("null", "null")).toBe(false);
    expect(isAllowedSameOrigin("not a url", host)).toBe(false);
    expect(isAllowedSameOrigin("ws://ren.local:5173", host)).toBe(false);
    expect(isAllowedSameOrigin("chrome-extension://ren.local:5173", host)).toBe(false);
  });

  it("denies an Origin when the Host header is missing", () => {
    expect(isAllowedSameOrigin("http://ren.local:5173", undefined)).toBe(false);
    expect(isAllowedSameOrigin("http://ren.local:5173", "")).toBe(false);
  });
});

describe("isAllowedHost", () => {
  it("allows loopback, IP literals, and configured hostnames while rejecting arbitrary Host headers", () => {
    const allowed = buildAllowedDevHosts("dev-mac.local");
    expect(isAllowedHost("localhost:5173", allowed)).toBe(true);
    expect(isAllowedHost("sub.localhost:5173", allowed)).toBe(true);
    expect(isAllowedHost("127.0.0.1:5173", allowed)).toBe(true);
    expect(isAllowedHost("[::1]:5173", allowed)).toBe(true);
    expect(isAllowedHost("100.64.0.1:5173", allowed)).toBe(true);
    expect(isAllowedHost("mac.tailnet.ts.net:5173", allowed)).toBe(true);
    expect(isAllowedHost("dev-mac.local:5173", allowed)).toBe(true);
    expect(isAllowedHost("dev-mac:5173", allowed)).toBe(true);
    expect(isAllowedHost("evil.test:5173", allowed)).toBe(false);
    expect(isAllowedHost("ts.net:5173", allowed)).toBe(false);
    expect(isAllowedHost(undefined, allowed)).toBe(false);
  });
});

describe("isStrictSameOrigin", () => {
  const host = "ren.local:5173";

  it("requires an Origin on the same host and scheme", () => {
    expect(isStrictSameOrigin("http://ren.local:5173", host, "http")).toBe(true);
    expect(isStrictSameOrigin("https://ren.ts.net", "ren.ts.net", "https")).toBe(true);
    expect(isStrictSameOrigin(undefined, host, "http")).toBe(false);
    expect(isStrictSameOrigin("", host, "http")).toBe(false);
  });

  it("denies a mismatched scheme, host, or port", () => {
    expect(isStrictSameOrigin("https://ren.local:5173", host, "http")).toBe(false);
    expect(isStrictSameOrigin("http://ren.ts.net", "ren.ts.net", "https")).toBe(false);
    expect(isStrictSameOrigin("http://ren.local:5174", host, "http")).toBe(false);
    expect(isStrictSameOrigin("null", host, "http")).toBe(false);
  });
});

describe("forwardedScheme", () => {
  it("reads the first http or https value", () => {
    expect(forwardedScheme("https")).toBe("https");
    expect(forwardedScheme(" HTTPS , http")).toBe("https");
    expect(forwardedScheme(["http"])).toBe("http");
  });

  it("ignores missing or unknown values", () => {
    expect(forwardedScheme(undefined)).toBeNull();
    expect(forwardedScheme("")).toBeNull();
    expect(forwardedScheme("ws")).toBeNull();
  });
});

describe("resolveServerMode", () => {
  it("knows it runs as the background service from its plist, and otherwise from a terminal", () => {
    expect(resolveServerMode({ REN_SERVER_MODE: "service" })).toBe("service");
    expect(resolveServerMode({})).toBe("terminal");
    expect(resolveServerMode({ REN_SERVER_MODE: "dev" })).toBe("terminal");
  });
});

describe("resolveDevServerMode", () => {
  it("stays dev when only the service's own inherited mode is set", () => {
    expect(resolveDevServerMode({ REN_SERVER_MODE: "service" })).toBe("dev");
    expect(resolveDevServerMode({ REN_DEV_SERVER_MODE: "service" })).toBe("service");
    expect(resolveDevServerMode({ REN_DEV_SERVER_MODE: "terminal" })).toBe("terminal");
  });
});

describe("resolveDaemonUrl", () => {
  it("defaults to ren's own daemon on 6768, never 6767", () => {
    expect(resolveDaemonUrl({})).toBe("ws://127.0.0.1:6768");
  });

  it("reads REN_DAEMON_URL and treats a blank value as unset", () => {
    expect(resolveDaemonUrl({ REN_DAEMON_URL: " ws://127.0.0.1:6767 " })).toBe(
      "ws://127.0.0.1:6767",
    );
    expect(resolveDaemonUrl({ REN_DAEMON_URL: "  " })).toBe("ws://127.0.0.1:6768");
  });

  it("rejects an explicit port 0 or a URL without a usable host instead of falling back to the default", () => {
    expect(() => resolveDaemonUrl({ REN_DAEMON_URL: "ws://127.0.0.1:0" })).toThrow(/port above 0/);
    expect(() => resolveDaemonUrl({ REN_DAEMON_URL: "127.0.0.1:6768" })).toThrow(/daemon URL/);
    expect(() => resolveDaemonUrl({ REN_DAEMON_URL: "ws://" })).toThrow(/Invalid daemon URL/);
    expect(() => resolveDaemonUrl({ REN_DAEMON_URL: "unix:///tmp/daemon.sock" })).toThrow(
      /Unsupported/,
    );
  });

  it("reads the host and port the proxy connects to", () => {
    expect(parseDaemonTarget("ws://127.0.0.1:6768")).toEqual({ host: "127.0.0.1", port: 6768 });
    expect(parseDaemonTarget("ws://[::1]:6768")).toEqual({ host: "::1", port: 6768 });
    expect(parseDaemonTarget("ws://daemon.local")).toEqual({ host: "daemon.local", port: 80 });
  });
});

describe("parsePort", () => {
  it("parses canonical TCP ports 1..65535 by default and supports allowZero and allowLeadingZeros", () => {
    expect(parsePort("1")).toBe(1);
    expect(parsePort("5173")).toBe(5173);
    expect(parsePort("65535")).toBe(65535);
    expect(parsePort("0")).toBeNull();
    expect(parsePort("0", { allowZero: true })).toBe(0);
    expect(parsePort("08080")).toBeNull();
    expect(parsePort("08080", { allowLeadingZeros: true })).toBe(8080);
    expect(parsePort("0000", { allowLeadingZeros: true })).toBeNull();
    expect(parsePort("0000", { allowZero: true, allowLeadingZeros: true })).toBe(0);
    for (const bad of [undefined, "", " ", " 80 ", "-1", "65536", "80abc", "3.14"]) {
      expect(parsePort(bad)).toBeNull();
    }
  });
});

describe("origin-form URL helpers", () => {
  it("accepts only origin-form paths and matches exact pathnames", () => {
    expect(parseOriginFormUrl("/ws?token=1")?.pathname).toBe("/ws");
    expect(matchOriginFormPath("/ws", "/ws")).toBe(true);
    expect(matchOriginFormPath("/ws?a=1", "/ws")).toBe(true);
    expect(matchOriginFormPath("/ws/other", "/ws")).toBe(false);
    for (const bad of [
      undefined,
      "",
      "//evil.test/ws",
      "/\\evil.test/ws",
      "https://evil.test/ws",
      "/ws\r\nX-Injected: 1",
    ]) {
      expect(parseOriginFormUrl(bad)).toBeNull();
      expect(matchOriginFormPath(bad, "/ws")).toBe(false);
    }
  });
});
