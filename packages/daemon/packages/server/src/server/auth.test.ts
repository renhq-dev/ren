import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";
import path from "node:path";
import pino from "pino";
import { describe, expect, test } from "vitest";
import { AccessService, accessSchema } from "./access/index.js";
import { DaemonPasswordStore } from "./auth/daemon-password-store.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { openDaemonDatabase } from "./database/index.js";
import {
  createRequireBearerMiddleware,
  extractHttpBearerToken,
  extractWsBearerProtocol,
  extractWsBearerToken,
  hashDaemonPassword,
  isBearerTokenValidAsync,
  passwordSourceKeyForIp,
  resolveAgentMcpCaller,
  separateUpgradePassword,
  shouldBypassBearerAuth,
} from "./auth.js";
const CORRECT_PASSWORD_HASH = "$2b$12$OLxyuuP9uLK30Uzc4wQX0O6liuU/Q1t5P2b0Ebf36mULvpVK3DRZW";

describe("daemon bearer validator", () => {
  test("allows any token when no password is configured", async () => {
    expect(await isBearerTokenValidAsync({ password: undefined, token: null })).toBe(true);
    expect(await isBearerTokenValidAsync({ password: undefined, token: "anything" })).toBe(true);
  });

  test("accepts the plaintext token against the bcrypt hash and rejects missing or wrong tokens", async () => {
    expect(
      await isBearerTokenValidAsync({ password: CORRECT_PASSWORD_HASH, token: "correct-password" }),
    ).toBe(true);
    expect(await isBearerTokenValidAsync({ password: CORRECT_PASSWORD_HASH, token: null })).toBe(
      false,
    );
    expect(await isBearerTokenValidAsync({ password: CORRECT_PASSWORD_HASH, token: "wrong" })).toBe(
      false,
    );
  });

  test("hashes a password into a bcrypt value", async () => {
    const hash = hashDaemonPassword("correct-password");

    expect(hash).toMatch(/^\$2[aby]\$12\$/);
    expect(await isBearerTokenValidAsync({ password: hash, token: "correct-password" })).toBe(true);
  });

  test("extracts HTTP bearer tokens", () => {
    expect(extractHttpBearerToken("Bearer secret")).toBe("secret");
    expect(extractHttpBearerToken("Basic secret")).toBeNull();
    expect(extractHttpBearerToken(undefined)).toBeNull();
  });

  test("extracts WebSocket ren bearer subprotocol tokens", () => {
    const protocol = extractWsBearerProtocol("chat, ren.bearer.secret.with.dots");

    expect(protocol).toBe("ren.bearer.secret.with.dots");
    expect(extractWsBearerToken(protocol)).toBe("secret.with.dots");
    expect(extractWsBearerToken("ren.other.secret")).toBeNull();
  });

  test("separates the password from the rest of an upgrade's headers, wherever it was sent", () => {
    const host = "daemon.local";
    const password = "secret";
    const authorization = "Bearer secret";
    const protocol = { "sec-websocket-protocol": "ren.bearer.secret" };
    const separated = { password, otherHeaders: { host } };

    expect(separateUpgradePassword({ host, authorization })).toEqual(separated);
    expect(separateUpgradePassword({ host, ...protocol })).toEqual(separated);
    expect(separateUpgradePassword({ host, authorization, ...protocol })).toEqual(separated);

    const without = { host, authorization: "Basic abc", "sec-websocket-protocol": "chat" };
    expect(separateUpgradePassword(without)).toEqual({ password: null, otherHeaders: without });
  });

  test("bypasses bearer auth for preflight, liveness, and capability-token routes", () => {
    // Preflight is always bypassed regardless of path.
    expect(shouldBypassBearerAuth("OPTIONS", "/api/status")).toBe(true);
    // Unauthenticated liveness probe.
    expect(shouldBypassBearerAuth("GET", "/api/health")).toBe(true);
    // Guarded by its own per-agent capability tokens and owner credentials
    // (see resolveAgentMcpCaller), not the global daemon password middleware.
    expect(shouldBypassBearerAuth("POST", "/_internal/mcp/agents")).toBe(true);
    // Everything else stays behind the daemon password.
    expect(shouldBypassBearerAuth("GET", "/api/status")).toBe(false);
    expect(shouldBypassBearerAuth("POST", "/api/files/upload")).toBe(false);
  });

  test("returns 429 from HTTP bearer middleware when password verification is throttled", async () => {
    const middleware = createRequireBearerMiddleware({
      getPasswordHash: () => CORRECT_PASSWORD_HASH,
      verifyPassword: async () => ({ ok: false, throttled: true }),
    });
    const req = {
      method: "GET",
      path: "/api/status",
      header: (name: string) =>
        name.toLowerCase() === "authorization" ? "Bearer guess" : undefined,
    } as Parameters<typeof middleware>[0];
    let statusCode: number | undefined;
    let body: unknown;
    const settled = new Promise<void>((resolve) => {
      const res = {
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(payload: unknown) {
          body = payload;
          resolve();
          return this;
        },
      } as unknown as Parameters<typeof middleware>[1];
      middleware(req, res, () => resolve());
    });
    await settled;
    expect(statusCode).toBe(429);
    expect(body).toEqual({ error: "Too many authentication attempts" });
  });

  test("normalizes IPv4, IPv4-mapped IPv6, and upper-case IPv6 into source keys", () => {
    expect(passwordSourceKeyForIp("::ffff:192.0.2.10", "http")).toBe("ip:192.0.2.10");
    expect(passwordSourceKeyForIp("[2001:DB8::1%eth0]", "direct")).toBe("ip:2001:db8::1");
    expect(passwordSourceKeyForIp(undefined, "direct")).toBe("direct");
    expect(passwordSourceKeyForIp("not-an-ip", "http")).toBe("http");
  });
});

describe("agent MCP caller resolver", () => {
  const AGENT_TOKEN = "agent-cap-token-abc123";
  const resolveAgentToken = (token: string) => (token === AGENT_TOKEN ? "agent-1" : null);

  test("fails closed when Authorization is missing or unknown even on passwordless daemons", async () => {
    expect(
      await resolveAgentMcpCaller({
        authorizationHeader: undefined,
        queryCallerAgentId: undefined,
        resolveAgentToken,
        passwordHash: undefined,
      }),
    ).toEqual({ kind: "unauthorized" });

    expect(
      await resolveAgentMcpCaller({
        authorizationHeader: "Basic dXNlcjpwYXNz",
        queryCallerAgentId: undefined,
        resolveAgentToken,
        passwordHash: undefined,
      }),
    ).toEqual({ kind: "unauthorized" });

    expect(
      await resolveAgentMcpCaller({
        authorizationHeader: "Bearer unknown-token",
        queryCallerAgentId: "agent-1",
        resolveAgentToken,
        passwordHash: undefined,
      }),
    ).toEqual({ kind: "unauthorized" });
  });

  test("resolves a valid per-agent capability token to its bound agentId", async () => {
    expect(
      await resolveAgentMcpCaller({
        authorizationHeader: `Bearer ${AGENT_TOKEN}`,
        queryCallerAgentId: undefined,
        resolveAgentToken,
        passwordHash: undefined,
      }),
    ).toEqual({ kind: "agent", agentId: "agent-1" });

    expect(
      await resolveAgentMcpCaller({
        authorizationHeader: `Bearer ${AGENT_TOKEN}`,
        queryCallerAgentId: "agent-1",
        resolveAgentToken,
        passwordHash: CORRECT_PASSWORD_HASH,
      }),
    ).toEqual({ kind: "agent", agentId: "agent-1" });
  });

  test("forbids a per-agent capability token when query callerAgentId does not match", async () => {
    expect(
      await resolveAgentMcpCaller({
        authorizationHeader: `Bearer ${AGENT_TOKEN}`,
        queryCallerAgentId: "agent-2",
        resolveAgentToken,
        passwordHash: undefined,
      }),
    ).toEqual({
      kind: "forbidden",
      reason: "callerAgentId does not match token",
    });

    expect(
      await resolveAgentMcpCaller({
        authorizationHeader: `Bearer ${AGENT_TOKEN}`,
        queryCallerAgentId: "",
        resolveAgentToken,
        passwordHash: undefined,
      }),
    ).toEqual({
      kind: "forbidden",
      reason: "callerAgentId does not match token",
    });
  });

  test("authenticates IPC as owner on both passwordless and password-protected daemons", async () => {
    expect(
      await resolveAgentMcpCaller({
        authorizationHeader: undefined,
        localIpc: true,
        queryCallerAgentId: undefined,
        resolveAgentToken,
        passwordHash: undefined,
      }),
    ).toEqual({ kind: "owner", callerAgentId: undefined });

    expect(
      await resolveAgentMcpCaller({
        authorizationHeader: undefined,
        localIpc: true,
        queryCallerAgentId: "agent-2",
        resolveAgentToken,
        passwordHash: CORRECT_PASSWORD_HASH,
      }),
    ).toEqual({ kind: "owner", callerAgentId: "agent-2" });
  });

  test("authenticates daemon password as owner and surfaces throttled verification", async () => {
    expect(
      await resolveAgentMcpCaller({
        authorizationHeader: "Bearer correct-password",
        queryCallerAgentId: "agent-2",
        resolveAgentToken,
        passwordHash: CORRECT_PASSWORD_HASH,
      }),
    ).toEqual({ kind: "owner", callerAgentId: "agent-2" });

    expect(
      await resolveAgentMcpCaller({
        authorizationHeader: "Bearer wrong-password",
        queryCallerAgentId: undefined,
        resolveAgentToken,
        passwordHash: CORRECT_PASSWORD_HASH,
      }),
    ).toEqual({ kind: "unauthorized" });

    expect(
      await resolveAgentMcpCaller({
        authorizationHeader: "Bearer guess",
        queryCallerAgentId: undefined,
        resolveAgentToken,
        passwordHash: CORRECT_PASSWORD_HASH,
        verifyPassword: async () => ({ ok: false, throttled: true }),
      }),
    ).toEqual({ kind: "throttled" });
  });
});
