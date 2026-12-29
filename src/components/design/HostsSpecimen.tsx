import { createSignal } from "solid-js";
import type { HostAdd, HostSummary, HostUpdate } from "@ren/client";
import type { BundleManifest } from "../../lib/platform/bundleManifest";
import HostsSettings, { type HostsSettingsData } from "../settings/HostsSettings";
import { DialogHeader } from "../ui/DialogHeader";
import { createDialogTrail, DialogTrailContext } from "../ui/DialogTrail";
import { Specimen, specimenSettings, WidthFrame } from "./Specimen";
import styles from "./HostsSpecimen.module.css";

const INITIAL_PEERS: HostSummary[] = [
  {
    registrationId: "reg_gpu",
    serverId: "srv_gpu",
    label: "GPU Box",
    source: { id: "manual", key: "gpu" },
    metadata: {},
    enabled: true,
    status: "online",
    targetDescription: "ssh ml@gpu-box",
    lastOnlineAt: "2026-12-18T12:00:00.000Z",
    nextRetryAt: null,
    error: null,
    version: "0.21.4",
  },
  {
    registrationId: "reg_mini",
    serverId: "srv_mini",
    label: "Mac Mini",
    source: { id: "manual", key: "mini" },
    metadata: {},
    enabled: true,
    status: "connecting",
    targetDescription: "mini.local:6768",
    lastOnlineAt: "2026-12-18T11:30:00.000Z",
    nextRetryAt: null,
    error: null,
  },
  {
    registrationId: "reg_ci",
    serverId: "srv_ci",
    label: "Build Runner",
    source: { id: "manual", key: "ci" },
    metadata: {},
    enabled: true,
    status: "offline",
    targetDescription: "ssh ci@runner-2",
    lastOnlineAt: "2026-12-18T08:00:00.000Z",
    nextRetryAt: new Date(Date.now() + 38_000).toISOString(),
    error: null,
  },
  {
    registrationId: "reg_old",
    serverId: "srv_old",
    label: "Archive Box",
    source: { id: "manual", key: "old" },
    metadata: {},
    enabled: false,
    status: "disabled",
    targetDescription: "ssh ops@archive-box",
    lastOnlineAt: null,
    nextRetryAt: null,
    error: null,
  },
  {
    registrationId: "reg_err",
    serverId: null,
    label: "Staging",
    source: { id: "manual", key: "err" },
    metadata: {},
    enabled: true,
    status: "error",
    targetDescription: "wss://staging.example.com/ws",
    lastOnlineAt: null,
    nextRetryAt: null,
    error: { code: "auth_failed", message: "Authentication rejected." },
  },
];

export function HostsSpecimen() {
  const { phone } = specimenSettings;
  const [customLabel, setCustomLabel] = createSignal<string | null>(null);
  const [peers, setPeers] = createSignal<HostSummary[]>(INITIAL_PEERS);
  const trail = createDialogTrail();
  const current = () => trail.steps().at(-1);

  const hostsData: HostsSettingsData = {
    loaded: true,
    get primaryHost() {
      const hostname = "Mac Studio";
      return {
        serverId: "srv_mac_studio_01",
        hostname,
        label: customLabel() ?? hostname,
        customLabel: customLabel(),
      };
    },
    onSetPrimaryHostLabel: async (label) => {
      setCustomLabel(label);
    },
    get hosts() {
      return peers();
    },
    onAddHost: async (input: HostAdd) => {
      const added: HostSummary = {
        registrationId: `reg_${Date.now()}`,
        serverId: `srv_new_${Date.now()}`,
        label: input.label ?? null,
        source: { id: "manual", key: "specimen" },
        metadata: {},
        enabled: true,
        status: "connecting",
        targetDescription: input.connection,
        lastOnlineAt: null,
        nextRetryAt: null,
        error: null,
      };
      setPeers((prev) => [...prev, added]);
      return added;
    },
    onUpdateHost: async (registrationId: string, patch: HostUpdate) => {
      let updated!: HostSummary;
      setPeers((prev) =>
        prev.map((h) => {
          if (h.registrationId !== registrationId) return h;
          updated = {
            ...h,
            ...(patch.label !== undefined ? { label: patch.label } : {}),
            ...(patch.enabled !== undefined
              ? { enabled: patch.enabled, status: patch.enabled ? "online" : "disabled" }
              : {}),
            ...(patch.connection ? { targetDescription: patch.connection } : {}),
          };
          return updated;
        }),
      );
      return updated;
    },
    onRemoveHost: async (registrationId: string) => {
      setPeers((prev) => prev.filter((h) => h.registrationId !== registrationId));
    },
  };

  const bundleManifest: BundleManifest = {
    bundleId: "specimen",
    builtAt: "2026-12-18T10:00:00.000Z",
    minNativeApi: 1,
    appVersion: "0.12.0",
  };

  return (
    <Specimen
      title="Hosts settings"
      source="HostsSettings.tsx"
      note="Hosts shows the primary host, then one row for each connection state: online, connecting, offline with a retry countdown, turned off, and failed. Adding, editing, and removing a host update this page only."
      wide
    >
      <WidthFrame>
        <DialogTrailContext.Provider value={trail}>
          <div class={styles.frame}>
            <DialogHeader
              title={current()?.label() ?? "Hosts"}
              trail={
                current() ? [{ label: "Hosts", onSelect: () => trail.backTo(0, false) }] : undefined
              }
              action={(current() ?? trail.root())?.action?.()}
              closeLabel="Close"
              onClose={() => {}}
            />
            <HostsSettings
              serverUpdateVersion="0.29.0"
              data={hostsData}
              primaryClient={null}
              current={bundleManifest}
              shell={null}
              connected
              isMobile={phone()}
              onRegisterCloseGuard={() => {}}
              onRequestDialogClose={() => {}}
            />
          </div>
        </DialogTrailContext.Provider>
      </WidthFrame>
    </Specimen>
  );
}
