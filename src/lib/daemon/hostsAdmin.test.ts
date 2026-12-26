import type { HostSummary } from "@ren/client";
import { parseHostTarget } from "@ren/protocol/host-target";
import { describe, expect, it } from "vitest";
import { createTranslator } from "../i18n/messages.ts";
import {
  buildHostFacts,
  describeHostError,
  describeHostStatus,
  describeVersionDrift,
  normalizeHostConnection,
  validateHostConnection,
} from "./hostsAdmin";
import { must } from "../../test/assert";

describe("host connection entry", () => {
  it.each([
    ["ssh deploy@build-box", "ssh://deploy@build-box"],
    ["  SSH   deploy@build-box  ", "ssh://deploy@build-box"],
    ["ssh://deploy@build-box", "ssh://deploy@build-box"],
    ["build-box:6767", "build-box:6767"],
    ["wss://devbox.example.com/ws", "wss://devbox.example.com/ws"],
  ])("%s submits as a connection the daemon accepts", (raw, connection) => {
    expect(validateHostConnection(raw)).toBeNull();
    expect(normalizeHostConnection(raw)).toBe(connection);
    expect(() => parseHostTarget(normalizeHostConnection(raw))).not.toThrow();
  });

  it("an SSH command target parses as the same SSH host", () => {
    expect(parseHostTarget(normalizeHostConnection("ssh deploy@build-box"))).toMatchObject({
      kind: "ssh",
      ssh: { host: "deploy@build-box" },
    });
  });

  it.each(["", "   ", "ssh -p 2222 deploy@build-box", "build box:6767"])(
    "%j is rejected before it reaches the daemon",
    (raw) => {
      expect(validateHostConnection(raw)).not.toBeNull();
    },
  );
});

describe("host status", () => {
  const now = Date.parse("2026-12-20T10:00:00.000Z");
  const host = (patch: Partial<HostSummary>): HostSummary => ({
    registrationId: "reg_gpu",
    serverId: "srv_gpu",
    label: "GPU",
    source: { id: "manual", key: "gpu" },
    metadata: {},
    enabled: true,
    status: "online",
    targetDescription: "gpu:6768",
    lastOnlineAt: null,
    nextRetryAt: null,
    error: null,
    ...patch,
  });

  it.each<[Partial<HostSummary>, string]>([
    [{ status: "online" }, "online"],
    [{ status: "connecting" }, "connecting"],
    [{ status: "offline", nextRetryAt: "2026-12-20T10:00:07.000Z" }, "retrying"],
    [{ status: "offline", nextRetryAt: "2026-12-20T09:59:59.000Z" }, "offline"],
    [{ status: "offline" }, "offline"],
    [
      { status: "error", error: { code: "auth_failed", message: "Authentication rejected." } },
      "error",
    ],
    [{ status: "online", enabled: false }, "disabled"],
  ])("%j reads as %s", (patch, tone) => {
    expect(describeHostStatus(host(patch), now).tone).toBe(tone);
  });

  it("a retrying host counts down in its row and still reads as offline in its facts", () => {
    const retrying = host({ status: "offline", nextRetryAt: "2026-12-20T10:00:07.000Z" });
    expect(describeHostStatus(retrying, now).label).toBe("Retrying in 7s");
    expect(buildHostFacts(retrying, now)[0]).toEqual({
      label: "Status",
      value: "Offline, retrying in 7s",
      danger: false,
    });
    expect(must(buildHostFacts(retrying, now + 7000)[0]).value).toBe("Offline");
  });

  it("an online host behind the primary's daemon shows its version, and any other host shows nothing", () => {
    expect(describeVersionDrift(host({ version: "0.21.4" }), "0.22.3")).toBe(
      "v0.21.4, update available",
    );
    for (const patch of [
      { version: "0.22.3" },
      { version: "0.23.0" },
      { version: undefined },
      { version: "0.21.4", status: "offline" },
      { version: "0.21.4", enabled: false },
    ] satisfies Partial<HostSummary>[]) {
      expect(describeVersionDrift(host(patch), "0.22.3")).toBeNull();
    }
    expect(describeVersionDrift(host({ version: "0.21.4" }), null)).toBeNull();
  });

  it("live daemon facts replace the version from the handshake", () => {
    const handshake = buildHostFacts(host({ version: "0.21.4" }), now);
    expect(handshake).toContainEqual({ label: "Host ID", value: "srv_gpu", mono: true });
    expect(handshake).toContainEqual({ label: "Version", value: "0.21.4", mono: true });
    const live = buildHostFacts(host({ version: "0.21.4" }), now, [
      { label: "Version", value: "v0.21.4", detail: "(abc12345)", mono: true },
      { label: "Listen", value: "127.0.0.1:6768", mono: true },
    ]);
    expect(live.filter(({ label }) => label === "Version")).toEqual([
      { label: "Version", value: "v0.21.4", detail: "(abc12345)", mono: true },
    ]);
    expect(live.map(({ label }) => label)).toContain("Listen");
  });

  it("translates daemon host error codes into host-facing copy and keeps other messages", () => {
    for (const [code, raw] of [
      ["server_id_mismatch", "Daemon identity changed."],
      ["self_host", "This connection reaches this daemon."],
      ["duplicate_host", "Another registration already owns this daemon."],
      ["unsupported_capability", "Update the destination daemon to use connected hosts."],
    ] as const) {
      const text = describeHostError({ code, message: raw });
      expect(text).toBeTruthy();
      expect(text).not.toMatch(/\bdaemon\b/i);
    }
    expect(
      buildHostFacts(
        host({
          status: "error",
          error: { code: "self_host", message: "This connection reaches this daemon." },
        }),
        now,
      ),
    ).toContainEqual({
      label: "Error",
      value: "This connection reaches the primary host. Remove it or replace the connection.",
      danger: true,
    });
    expect(describeHostError({ code: "auth_failed", message: "Authentication rejected." })).toBe(
      "Authentication rejected.",
    );
    expect(describeHostError(null)).toBeNull();
  });

  it("formats host status and facts with an explicit translator snapshot", () => {
    const custom = createTranslator({
      locale: "ja",
      catalog: {
        "locations.host.retryDuration.seconds": "{seconds}秒",
        "locations.host.status.retryingIn": "{countdown}後に再試行",
        "locations.host.fact.status": "ステータス",
        "locations.host.fact.offlineRetryingIn": "オフライン、{countdown}後に再試行",
        "locations.host.fact.target": "接続先",
        "locations.host.fact.hostId": "ホストID",
      },
    });
    const retrying = host({ status: "offline", nextRetryAt: "2026-12-20T10:00:07.000Z" });
    expect(describeHostStatus(retrying, now, custom).label).toBe("7秒後に再試行");
    expect(buildHostFacts(retrying, now, [], custom)[0]).toEqual({
      label: "ステータス",
      value: "オフライン、7秒後に再試行",
      danger: false,
    });
  });
});
