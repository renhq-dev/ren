import http from "node:http";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EDGE_ERROR_CODE_HEADER } from "../src/lib/platform/edgeContract.ts";
import { runSeeded } from "../src/test/prng.ts";
import {
  buildAllowedDevHosts,
  forwardedScheme,
  isAllowedHost,
  isAllowedSameOrigin,
  isLoopbackAddress,
  isLoopbackHostHeader,
  isStrictSameOrigin,
  selectContentEncoding,
} from "./devServer.ts";
import {
  createRouteDispatcher,
  hasAllowedOrigin,
  hasStrictOrigin,
  isLocalRequest,
  loopbackOnlyAction,
  sameOriginRead,
  sendJson,
  strictJsonMutation,
} from "./httpUtils.ts";

const SEEDS = Array.from({ length: 24 }, (_, i) => 0x4110_0001 + i * 3137);

const SPOOF_PROXY_HEADERS = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "tailscale-user-login",
] as const;

function makeMockReq(options: {
  method?: string;
  url?: string;
  headers?: http.IncomingHttpHeaders;
  remoteAddress?: string | undefined;
  encrypted?: boolean;
}): http.IncomingMessage {
  const stream = new PassThrough();
  const req = Object.assign(stream, {
    method: options.method ?? "GET",
    url: options.url ?? "/",
    headers: options.headers ?? {},
    socket: {
      remoteAddress: options.remoteAddress,
      ...(options.encrypted ? { encrypted: true } : {}),
    },
  });
  return req as unknown as http.IncomingMessage;
}

function makeMockRes(req: http.IncomingMessage): {
  res: http.ServerResponse;
  headers: Map<string, string | number | readonly string[]>;
  body: () => string;
  done: Promise<void>;
} {
  const headers = new Map<string, string | number | readonly string[]>();
  const chunks: Buffer[] = [];
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const res = {
    req,
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    setHeader(name: string, value: string | number | readonly string[]) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    removeHeader(name: string) {
      headers.delete(name.toLowerCase());
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
      }
      this.headersSent = true;
      this.writableEnded = true;
      resolveDone();
      return this;
    },
    destroy() {
      this.destroyed = true;
      resolveDone();
      return this;
    },
  };
  return {
    res: res as unknown as http.ServerResponse,
    headers,
    body: () => Buffer.concat(chunks).toString("utf8"),
    done,
  };
}

function sendHttp(
  port: number,
  method: string,
  reqPath: string,
  headers: Record<string, string>,
  body?: string,
  chunked = false,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: reqPath, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    req.on("error", reject);
    if (body !== undefined) {
      if (chunked) {
        const mid = Math.max(1, Math.floor(body.length / 2));
        req.write(body.slice(0, mid));
        req.write(body.slice(mid));
      } else {
        req.write(body);
      }
    }
    req.end();
  });
}

describe("host, origin, loopback, and forwarding adversarial fuzz", () => {
  it("enforces loopback address and Host header invariants across IPv4/IPv6/userinfo/path attacks", async () => {
    for (const valid of ["127.0.0.1", "127.0.0.2", "127.255.255.254", "::1", "::ffff:127.0.0.1"]) {
      expect(isLoopbackAddress(valid), `loopback addr ${valid}`).toBe(true);
    }
    for (const invalid of [
      undefined,
      "",
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "192.168.1.1",
      "127.999.0.1",
      "127.0.0.256",
      "127.00.0.1",
      "::ffff:127.999.0.1",
      "::ffff:10.0.0.1",
      "::ffff:100.64.0.1",
      "::",
      "fe80::1",
      "127.0.0.1:5173",
      "localhost",
    ]) {
      expect(isLoopbackAddress(invalid), `non-loopback addr ${String(invalid)}`).toBe(false);
    }

    const validLoopbackHosts = [
      "localhost",
      "LOCALHOST",
      "localhost:5173",
      "localhost.",
      "localhost.:5173",
      "127.0.0.1",
      "127.0.0.1:5173",
      "[::1]",
      "[::1]:5173",
    ];
    for (const host of validLoopbackHosts) {
      expect(isLoopbackHostHeader(host), `loopback host ${host}`).toBe(true);
    }

    const disallowedByAll = [
      undefined,
      "",
      "   ",
      "evil.com",
      "localhost.evil.com",
      "localhost..:5173",
      "evil.com@localhost:5173",
      "user:pass@127.0.0.1:5173",
      "localhost@evil.com",
      "localhost/evil.com",
      "localhost?evil=1",
      "localhost#evil",
      "localhost\\evil",
      "127.0.0.1/evil",
      "[::1]@evil.com",
      "evil@[::1]:5173",
      "localhost:99999",
    ];
    const allowedNonLoopbackHosts = ["100.64.0.1:5173", "mac.tailnet.ts.net:5173"];
    const allowed = buildAllowedDevHosts("devbox.local");
    for (const host of disallowedByAll) {
      expect(isLoopbackHostHeader(host), `evil loopback host ${String(host)}`).toBe(false);
      expect(isAllowedHost(host, allowed), `evil allowed host ${String(host)}`).toBe(false);
    }
    for (const host of allowedNonLoopbackHosts) {
      expect(isLoopbackHostHeader(host), `non-loopback host ${host}`).toBe(false);
    }
  });

  it("rejects userinfo, paths, queries, fragments, opaque origins, and cross-scheme origins", async () => {
    const hosts = [
      "localhost:5173",
      "127.0.0.1:5173",
      "[::1]:5173",
      "ren.local:5173",
      "ren.ts.net",
    ];
    const badOrigins = [
      "null",
      "http://localhost@evil.com",
      "http://evil@localhost:5173",
      "http://user:pass@127.0.0.1:5173",
      "http://localhost:5173/evil",
      "http://localhost:5173/",
      "http://localhost:5173?a=1",
      "http://localhost:5173#hash",
      " http://localhost:5173 ",
      "ws://localhost:5173",
      "file://localhost",
      "javascript:alert(1)",
      "data:text/html,hi",
      "HTTP://localhost:5173",
      "http://LOCALHOST:5173",
    ];

    for (const host of hosts) {
      expect(isAllowedSameOrigin(`http://${host}`, host)).toBe(true);
      expect(isAllowedSameOrigin(`https://${host}`, host)).toBe(true);
      expect(isStrictSameOrigin(`http://${host}`, host, "http")).toBe(true);
      expect(isStrictSameOrigin(`https://${host}`, host, "https")).toBe(true);
      expect(isStrictSameOrigin(`https://${host}`, host, "http")).toBe(false);
      expect(isStrictSameOrigin(`http://${host}`, host, "https")).toBe(false);
      expect(isStrictSameOrigin(undefined, host, "http")).toBe(false);

      for (const bad of badOrigins) {
        expect(isAllowedSameOrigin(bad, host), `allowed ${bad} vs ${host}`).toBe(false);
        expect(isStrictSameOrigin(bad, host, "http"), `strict-http ${bad} vs ${host}`).toBe(false);
        expect(isStrictSameOrigin(bad, host, "https"), `strict-https ${bad} vs ${host}`).toBe(
          false,
        );
      }
    }

    for (const seed of SEEDS) {
      await runSeeded("origin-and-headers", seed, (rng) => {
        const loopbackAddrs = ["127.0.0.1", "127.0.0.42", "::1", "::ffff:127.0.0.1"] as const;
        const remoteAddrs = ["10.0.0.1", "100.64.0.1", "203.0.113.5", "::ffff:10.0.0.1"] as const;

        for (let i = 0; i < 40; i++) {
          const host = rng.pick([
            "localhost:5173",
            "127.0.0.1:5173",
            "[::1]:5173",
            "localhost.:5173",
          ]);
          const remoteAddress = rng.pick(loopbackAddrs);
          const cleanReq = makeMockReq({
            headers: { host, origin: `http://${host}` },
            remoteAddress,
          });
          expect(isLocalRequest(cleanReq)).toBe(true);
          expect(hasAllowedOrigin(cleanReq)).toBe(true);
          expect(hasStrictOrigin(cleanReq)).toBe(true);

          const spoofHeaders: http.IncomingHttpHeaders = { host, origin: `http://${host}` };
          const headerCount = 1 + rng.int(SPOOF_PROXY_HEADERS.length);
          for (let j = 0; j < headerCount; j++) {
            const name = rng.pick(SPOOF_PROXY_HEADERS);
            spoofHeaders[name] = rng.pick([
              "",
              "127.0.0.1",
              "100.64.0.1",
              "for=127.0.0.1;proto=https",
              "https",
              "user@example.com",
            ]);
          }
          expect(
            isLocalRequest(makeMockReq({ headers: spoofHeaders, remoteAddress })),
            `spoofed headers ${Object.keys(spoofHeaders).join(",")}`,
          ).toBe(false);

          const remoteReq = makeMockReq({
            headers: { host, origin: `http://${host}` },
            remoteAddress: rng.bool(0.2) ? undefined : rng.pick(remoteAddrs),
          });
          expect(isLocalRequest(remoteReq)).toBe(false);

          const proto = rng.bool(0.15)
            ? undefined
            : rng.pick([
                "",
                "http",
                "https",
                "HTTPS, http",
                " HTTP , https",
                "ws",
                "ftp",
                ["https", "http"],
              ] as const);
          const scheme = forwardedScheme(proto);
          expect([null, "http", "https"]).toContain(scheme);

          const enc = selectContentEncoding(
            rng.bool(0.15)
              ? undefined
              : rng.pick([
                  "",
                  "*",
                  "gzip, br",
                  "br;q=0, gzip;q=0.5",
                  "identity;q=1, br;q=0.5",
                  "br;q=invalid, gzip;q=1.5",
                  "x-gzip;q=0.8, deflate",
                  "br;q=0.000, *;q=0",
                ]),
          );
          expect([null, "br", "gzip"]).toContain(enc);
        }
      });
    }
  });
});

describe("createRouteDispatcher adversarial fuzz", () => {
  let server: http.Server;
  let port: number;
  let origin: string;
  let loopbackCalls = 0;
  let strictCalls = 0;
  let readCalls = 0;

  beforeAll(async () => {
    const middleware = createRouteDispatcher([
      sameOriginRead({
        path: "/api/read",
        methods: ["GET", "HEAD"],
        handle: ({ res }) => {
          readCalls += 1;
          sendJson(res, 200, { ok: true });
        },
      }),
      loopbackOnlyAction({
        path: "/api/local-action",
        method: "POST",
        handle: ({ res }) => {
          loopbackCalls += 1;
          sendJson(res, 200, { ok: true });
        },
      }),
      strictJsonMutation({
        path: "/api/strict-json",
        method: "POST",
        origin: "strict",
        locality: "any",
        maxBytes: 128,
        parse: (raw) =>
          typeof raw === "object" && raw !== null && "ok" in raw && raw.ok === true
            ? { ok: true as const }
            : null,
        invalidMessage: "Bad payload",
        invalidCode: "edge.invalid_request",
        handle: ({ res, body }) => {
          strictCalls += 1;
          sendJson(res, 200, body);
        },
      }),
      sameOriginRead({
        path: "/api/sync-throw",
        handle: () => {
          throw new Error("sync boom");
        },
      }),
      sameOriginRead({
        path: "/api/async-throw",
        handle: async () => {
          await Promise.resolve();
          throw new Error("async boom");
        },
      }),
    ]);

    server = http.createServer((req, res) =>
      middleware(req, res, () => {
        res.statusCode = 404;
        res.end("next");
      }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
    origin = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });

  it("enforces origin, loopback, JSON size/parse limits, and never leaks rejections over live HTTP", async () => {
    await runSeeded("dispatcher-http", 0x55aa_1234, async (rng) => {
      for (let i = 0; i < 40; i++) {
        const beforeStrict = strictCalls;
        const badOrigin = rng.pick([
          "",
          "null",
          "https://evil.example",
          `https://127.0.0.1:${port}`,
          `http://evil@127.0.0.1:${port}`,
          `http://127.0.0.1:${port}/path`,
          `http://localhost@evil.example`,
        ]);
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (badOrigin) headers.Origin = badOrigin;
        const res = await sendHttp(port, "POST", "/api/strict-json", headers, '{"ok":true}');
        expect(res.status, `cross-origin strict ${badOrigin}`).toBe(403);
        expect(strictCalls).toBe(beforeStrict);
      }

      for (const proxyHeader of SPOOF_PROXY_HEADERS) {
        const beforeLocal = loopbackCalls;
        const res = await sendHttp(port, "POST", "/api/local-action", {
          Origin: origin,
          [proxyHeader]: proxyHeader === "forwarded" ? "for=100.64.0.1" : "100.64.0.1",
        });
        expect(res.status, `spoofed ${proxyHeader}`).toBe(403);
        expect(loopbackCalls).toBe(beforeLocal);
      }

      for (const chunked of [false, true]) {
        const beforeStrict = strictCalls;
        const oversizedBody = JSON.stringify({ ok: true, pad: "x".repeat(200) });
        const headers: Record<string, string> = {
          Origin: origin,
          "Content-Type": "application/json",
          ...(chunked ? { "Transfer-Encoding": "chunked" } : {}),
        };
        const res = await sendHttp(
          port,
          "POST",
          "/api/strict-json",
          headers,
          oversizedBody,
          chunked,
        );
        expect(res.status, `oversized chunked=${chunked}`).toBe(413);
        expect(JSON.parse(res.body)).toEqual({
          error: "Too large",
          code: "edge.payload_too_large",
        });
        expect(strictCalls).toBe(beforeStrict);
      }

      const malformedBodies = ["", "{", "[1,2", "undefined", '{"ok":false}', "123", "null"];
      for (const badBody of malformedBodies) {
        const beforeStrict = strictCalls;
        const res = await sendHttp(
          port,
          "POST",
          "/api/strict-json",
          { Origin: origin, "Content-Type": "application/json; charset=utf-8" },
          badBody,
        );
        expect(res.status, `malformed ${badBody}`).toBe(400);
        expect(strictCalls).toBe(beforeStrict);
      }

      for (const routePath of ["/api/sync-throw", "/api/async-throw"]) {
        const res = await sendHttp(port, "GET", routePath, { Origin: origin });
        expect(res.status).toBe(500);
        expect(res.headers[EDGE_ERROR_CODE_HEADER]).toBe("edge.internal_error");
      }

      const beforeRead = readCalls;
      const okRead = await sendHttp(port, "GET", "/api/read", { Origin: origin });
      expect(okRead.status).toBe(200);
      expect(readCalls).toBe(beforeRead + 1);
    });
  });

  it("handles malformed req.url and non-loopback sockets directly without uncaught exceptions", async () => {
    let actionCount = 0;
    const middleware = createRouteDispatcher([
      loopbackOnlyAction({
        path: "/api/local-action",
        method: "POST",
        handle: ({ res }) => {
          actionCount += 1;
          sendJson(res, 200, { ok: true });
        },
      }),
      sameOriginRead({
        path: "/api/sync-boom",
        handle: () => {
          throw new Error("boom");
        },
      }),
      sameOriginRead({
        path: "/api/async-boom",
        handle: async () => {
          throw new Error("async boom");
        },
      }),
    ]);

    const malformedUrls = [
      "http://[::1",
      "//[::1",
      "http://evil:badport/api/local-action",
      "http://%",
      "",
      "/api/local-action?%E0%A4%A",
    ];
    for (const rawUrl of malformedUrls) {
      const req = makeMockReq({
        method: "POST",
        url: rawUrl,
        headers: { host: "127.0.0.1:5173", origin: "http://127.0.0.1:5173" },
        remoteAddress: "127.0.0.1",
      });
      const mock = makeMockRes(req);
      let nextCalled = false;
      middleware(req, mock.res, () => {
        nextCalled = true;
      });
      if (!nextCalled) {
        await mock.done;
      }
      expect(nextCalled || [200, 400, 403, 405].includes(mock.res.statusCode)).toBe(true);
    }

    for (const addr of ["10.0.0.1", "100.64.0.1", "::ffff:10.0.0.1", "127.999.0.1", undefined]) {
      const before = actionCount;
      const req = makeMockReq({
        method: "POST",
        url: "/api/local-action",
        headers: { host: "127.0.0.1:5173", origin: "http://127.0.0.1:5173" },
        remoteAddress: addr,
      });
      const mock = makeMockRes(req);
      middleware(req, mock.res, () => {});
      await mock.done;
      expect(mock.res.statusCode).toBe(403);
      expect(actionCount).toBe(before);
    }

    for (const boomPath of ["/api/sync-boom", "/api/async-boom"]) {
      const req = makeMockReq({
        method: "GET",
        url: boomPath,
        headers: { host: "127.0.0.1:5173", origin: "http://127.0.0.1:5173" },
        remoteAddress: "127.0.0.1",
      });
      const mock = makeMockRes(req);
      middleware(req, mock.res, () => {});
      await mock.done;
      expect(mock.res.statusCode).toBe(500);
      expect(mock.headers.get(EDGE_ERROR_CODE_HEADER)).toBe("edge.internal_error");
    }
  });
});
