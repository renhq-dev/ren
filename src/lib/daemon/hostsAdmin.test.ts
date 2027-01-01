import type { HostSummary, RenWorkspace } from "@ren/client";
import { createSignal } from "solid-js";
import { parseHostTarget } from "@ren/protocol/host-target";
import { describe, expect, it } from "vitest";
import { createTranslator } from "../i18n/messages.ts";
import { sortMergedLocations } from "./daemon";
import { asHostId, scopeRemoteLocation } from "./hostRef";
import type { PeerChannel } from "./hostPool";
import { createMergedList } from "./mergedList";
import {
  buildHostDiagnostics,
  buildHostFacts,
  describeHostError,
  describeHostStatus,
  describeVersionDrift,
  hasPendingRetryCountdown,
  retryDeadline,
  normalizeHostConnection,
  sortPeerHosts,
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

  it("ticks only until a valid offline deadline for an enabled registration", () => {
    const retry = host({ status: "offline", nextRetryAt: new Date(now + 1000).toISOString() });
    expect(retryDeadline(retry)).toBe(now + 1000);
    expect(hasPendingRetryCountdown([retry], now + 999)).toBe(true);
    expect(hasPendingRetryCountdown([retry], now + 1000)).toBe(false);
    expect(
      hasPendingRetryCountdown(
        [
          { ...retry, enabled: false },
          { ...retry, status: "online" },
          { ...retry, nextRetryAt: "invalid" },
        ],
        now,
      ),
    ).toBe(false);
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
      id: "status",
      label: "Host connection",
      value: "Offline, retrying in 7s",
      danger: false,
    });
    expect(must(buildHostFacts(retrying, now + 7000)[0]).value).toBe("Offline");
  });

  const primary = { version: "0.22.3", build: "0123456789ab" };
  it("compares online versions both ways and compares builds only when both are known", () => {
    const drift = (version: string | null, build: string | null = primary.build) =>
      describeVersionDrift(host({}), primary, { ...primary, version, build });
    expect(drift("0.21.4")).toMatch(/older/i);
    expect(drift("0.23.0")).toMatch(/newer/i);
    const buildDrift = drift(primary.version, "fedcba987654");
    expect(buildDrift).toBeTruthy();
    const tooltip = { text: "fedcba987654", detail: null };
    const version = {
      id: "version",
      label: "Version",
      value: primary.version,
      detail: "(fedcba98)",
      tooltip,
    };
    const facts = buildHostFacts(host({}), now, [version], undefined, undefined, buildDrift);
    expect(facts.find((fact) => fact.id === version.id)).toMatchObject({
      value: version.value,
      detail: `${version.detail} ${buildDrift}`,
      tooltip,
    });
    expect(drift(primary.version)).toBeNull();
    expect(drift(primary.version, null)).toBeNull();
    expect(drift(null)).toBeNull();
    for (const patch of [{ status: "offline" }, { enabled: false }] as const) {
      expect(
        describeVersionDrift(host(patch), primary, { ...primary, version: "0.23.0" }),
      ).toBeNull();
    }
  });

  it("omits standalone status but reports an offline controller without exposing peer policies", () => {
    const state = {
      inboundControllerId: null,
      inboundConnected: false,
      controlledPeers: [],
      peerPolicies: { secret: false },
    };
    expect(
      JSON.parse(buildHostDiagnostics(primary, [], state, "")).primary.sidebar,
    ).toBeUndefined();
    const report = buildHostDiagnostics(
      primary,
      [],
      { ...state, inboundControllerId: "secret" },
      "",
    );
    expect(JSON.parse(report).primary.sidebar).toEqual({ hasController: true, connected: false });
    expect(report).not.toContain("secret");
  });

  it("only includes structured health and safe metrics in a shareable report", () => {
    const text = buildHostDiagnostics(
      primary,
      [
        {
          host: host({
            label: "person@example.org",
            serverId: "private-id",
            targetDescription: "ssh://user:password@host?token=secret",
            metadata: { key: "api-key" },
            status: "offline",
            nextRetryAt: new Date(now + 59001).toISOString(),
            error: { code: "secret-code", message: "/Users/person/.ssh/id_rsa" },
          }),
          health: {
            version: "0.22.3-secret",
            build: "/home/person",
            route: "offline",
            threadsReady: false,
            locationsReady: false,
          },
        },
      ],
      {
        inboundControllerId: "private-id",
        inboundConnected: false,
        controlledPeers: [],
        peerPolicies: {},
      },
      "  Node: v22.1.0\n  PATH: /home/person\n  RSS: 42 MiB token=secret\nAuthorization: Bearer secret",
      undefined,
      now,
    );
    expect(JSON.parse(text)).toMatchObject({
      primary: {
        renBuild: primary.build,
        sidebar: { hasController: true, connected: false },
        metrics: { Node: "v22.1.0" },
      },
      remotes: [
        {
          version: null,
          renBuild: null,
          retrySeconds: 60,
          sidebar: { controlsPrimary: true, enabled: false },
        },
      ],
    });
    expect(text).not.toMatch(/secret|password|private-id|api-key|person|@|ssh|token|RSS|Bearer/);
  });

  it("live daemon facts replace the version from the handshake", () => {
    const handshake = buildHostFacts(host({ version: "0.21.4" }), now);
    expect(handshake).toContainEqual({
      id: "hostId",
      label: "Host ID",
      value: "srv_gpu",
      mono: true,
    });
    expect(handshake).toContainEqual({
      id: "version",
      label: "Version",
      value: "0.21.4",
      mono: true,
    });
    const live = buildHostFacts(host({ version: "0.21.4" }), now, [
      { id: "version", label: "Version", value: "v0.21.4", detail: "(abc12345)", mono: true },
      { id: "listen", label: "Listen", value: "127.0.0.1:6768", mono: true },
    ]);
    expect(live.filter(({ label }) => label === "Version")).toEqual([
      { id: "version", label: "Version", value: "v0.21.4", detail: "(abc12345)", mono: true },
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
      id: "error",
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
    expect(buildHostFacts(retrying, now, [], undefined, custom)[0]).toEqual({
      id: "status",
      label: "ステータス",
      value: "オフライン、7秒後に再試行",
      danger: false,
    });
  });

  it("sorts peer hosts alphabetically with registrationId tiebreaker regardless of volatile status", () => {
    const hosts = [
      host({ registrationId: "reg_z", label: "Zeta", status: "online", enabled: true }),
      host({ registrationId: "reg_b", label: "Alpha", status: "error", enabled: true }),
      host({ registrationId: "reg_a", label: "alpha", status: "disabled", enabled: false }),
      host({ registrationId: "reg_c", label: "Beta", status: "connecting", enabled: true }),
      host({ registrationId: "reg_d", label: "Gamma", status: "offline", enabled: true }),
    ];
    expect(sortPeerHosts(hosts).map((entry) => entry.registrationId)).toEqual([
      "reg_a",
      "reg_b",
      "reg_c",
      "reg_d",
      "reg_z",
    ]);

    const toggled = hosts.map((entry) =>
      entry.registrationId === "reg_z"
        ? { ...entry, enabled: false, status: "disabled" as const }
        : entry.registrationId === "reg_a"
          ? { ...entry, enabled: true, status: "online" as const }
          : entry,
    );
    expect(sortPeerHosts(toggled).map((entry) => entry.registrationId)).toEqual([
      "reg_a",
      "reg_b",
      "reg_c",
      "reg_d",
      "reg_z",
    ]);
  });

  it("sorts merged locations deterministically by primary first, host order, and id", () => {
    const loc = (id: string) => ({ id }) as RenWorkspace;
    const hostOrder = new Map([
      ["srv_alpha", 0],
      ["srv_beta", 1],
    ]);
    const connectOrderA = [
      loc("srv_beta:w2"),
      loc("srv_alpha:w2"),
      loc("local_2"),
      loc("srv_beta:w1"),
      loc("local_1"),
      loc("srv_alpha:w1"),
    ];
    const connectOrderB = [
      loc("local_2"),
      loc("srv_alpha:w1"),
      loc("srv_beta:w1"),
      loc("local_1"),
      loc("srv_beta:w2"),
      loc("srv_alpha:w2"),
    ];
    const expected = [
      "local_1",
      "local_2",
      "srv_alpha:w1",
      "srv_alpha:w2",
      "srv_beta:w1",
      "srv_beta:w2",
    ];
    expect(sortMergedLocations(connectOrderA, hostOrder).map((w) => w.id)).toEqual(expected);
    expect(sortMergedLocations(connectOrderB, hostOrder).map((w) => w.id)).toEqual(expected);

    const localValue: RenWorkspace[] = [loc("local_2"), loc("local_1")];
    const local = () => localValue;
    const [peers, setPeers] = createSignal<readonly PeerChannel[]>([]);
    const merged = createMergedList<RenWorkspace>({
      local,
      peers,
      peerItems: (peer) => peer.locations(),
      primaryHostId: () => asHostId("srv_primary"),
      scope: scopeRemoteLocation,
      sort: (items) => sortMergedLocations(items, hostOrder),
    });
    expect(merged.items().map((w) => w.id)).toEqual(["local_1", "local_2"]);
    setPeers([{ hostId: asHostId("srv_alpha"), locations: () => [] } as unknown as PeerChannel]);
    expect(merged.items().map((w) => w.id)).toEqual(["local_1", "local_2"]);
    setPeers([]);
    expect(merged.items().map((w) => w.id)).toEqual(["local_1", "local_2"]);
  });
});
