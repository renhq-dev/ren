import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import {
  SidebarControllerSchema,
  SidebarPoliciesSchema,
  type SidebarReplySchema,
  type SidebarRequestSchema,
} from "@ren/protocol/ren/plugin-rpc-schemas";
import type { RenPluginRpcOutput } from "@ren/protocol/ren/plugin-rpc";
import { isRecord } from "@ren/protocol/ren/records";
import { peerControlEnabled } from "@ren/protocol/ren/sidebar";
import type { z } from "zod";
import { writeJsonAtomic } from "../json-file.js";
import { createSerialQueue, errorCode, errorText } from "../utils.js";
import {
  applyMutation,
  resolveFolder,
  sidebarView,
  type SidebarExecute,
  type SidebarMutation,
  type SidebarResult,
} from "./operations.js";
import { controlSidebar } from "./controller.js";
import type { SidebarStore } from "./store.js";

type Controller = {
  caller: object;
  push(request: z.infer<typeof SidebarRequestSchema>): Promise<void>;
  signal: AbortSignal;
};

type Peer = {
  selfId: string;
  client: DaemonClient;
  control?: ReturnType<typeof controlSidebar>;
};

const TIMEOUT_MS = 5000;
const offline = {
  error: "Primary sidebar host is offline. Reconnect or use the local sidebar in Settings > Hosts.",
};

type Authority = Omit<
  RenPluginRpcOutput<"ren-sidebar", "get-delegation-status">,
  "controlledPeers"
>;

export function decideOutgoing(authority: Authority, peerId: string, started: boolean) {
  const enabled = peerControlEnabled(authority, peerId);
  if (enabled === started) return "keep";
  return enabled ? "start" : "release";
}

export function decideAttachment(
  { peerPolicies, inboundControllerId, inboundConnected }: Authority,
  controllerId: string,
  outgoing?: { selfId: string; connected: boolean },
) {
  if (
    (Object.hasOwn(peerPolicies, controllerId) && peerPolicies[controllerId]) ||
    (outgoing && (outgoing.connected || outgoing.selfId < controllerId))
  )
    return "cycle";
  if (inboundControllerId !== controllerId && inboundConnected) return "busy";
  return "allow";
}

export function createSidebarDelegation(
  store: SidebarStore,
  dir: string,
  detachThread: (threadId: string) => Promise<void>,
) {
  const enqueue = createSerialQueue();
  const policyFile = join(dir, "sidebar-delegation-policy.json");
  const bindingFile = join(dir, "sidebar-outbox.json");
  const peers = new Map<string, Peer>();
  let policies: Record<string, boolean> = {};
  let inboundControllerId: string | null | undefined;
  let controller: Controller | undefined;
  let pending: { requestId: string; finish(result: SidebarResult): void } | undefined;

  async function load() {
    if (inboundControllerId !== undefined) return;
    try {
      policies = SidebarPoliciesSchema.parse(JSON.parse(await readFile(policyFile, "utf8")));
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    try {
      const raw: unknown = JSON.parse(await readFile(bindingFile, "utf8"));
      const binding = SidebarControllerSchema.parse(raw);
      if (isRecord(raw) && Object.keys(raw).length > 1) await writeJsonAtomic(bindingFile, binding);
      inboundControllerId = binding.controllerId;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
      inboundControllerId = null;
    }
  }

  function authority(): Authority {
    return {
      inboundControllerId: inboundControllerId ?? null,
      inboundConnected: Boolean(controller),
      peerPolicies: policies,
    };
  }

  function reconcile(peerId: string) {
    const peer = peers.get(peerId);
    if (!peer) return;
    const decision = decideOutgoing(authority(), peerId, Boolean(peer.control));
    if (decision === "release") {
      peer.control?.release();
    } else if (decision === "start") {
      peer.control = controlSidebar(store, peer.selfId, peerId, peer.client, () => {
        delete peer.control;
      });
    }
  }

  function request(current: Controller, operation?: SidebarMutation) {
    if (current !== controller) return Promise.resolve(offline);
    const requestId = randomUUID();
    return new Promise<SidebarResult>((resolve) => {
      const finish = (result: SidebarResult) => {
        if (pending?.requestId !== requestId) return;
        pending = undefined;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(
        () =>
          finish({
            error: "Primary sidebar host did not respond. Check the sidebar before retrying.",
          }),
        TIMEOUT_MS,
      );
      timer.unref();
      pending = { requestId, finish };
      void current.push({ requestId, operation: operation ?? null }).catch(() => finish(offline));
    });
  }

  const run: SidebarExecute = (operation) =>
    enqueue(async () => {
      await load();
      const detach = operation?.kind === "organize" && operation.detached ? operation : null;
      const current = controller;
      if (!current && inboundControllerId) {
        if (
          !detach ||
          detach.folder !== undefined ||
          detach.pinned !== undefined ||
          detach.unread !== undefined
        )
          return offline;
        await detachThread(detach.threadId);
        return { threadId: detach.threadId, detached: true };
      }
      if (!operation) return current ? request(current) : sidebarView(await store.read());
      if (detach) {
        const view = current ? await request(current) : await store.read();
        if ("error" in view) return view;
        if (!("folders" in view)) return { error: "Invalid primary sidebar response." };
        if (current !== controller) return offline;
        if (detach.folder?.trim()) {
          const resolved = resolveFolder(view.folders, detach.folder);
          if (!resolved.ok) return { error: resolved.error };
          detach.folder = resolved.folder.id;
        }
        await detachThread(detach.threadId);
      }
      try {
        const result = current
          ? await request(current, operation)
          : await store.mutate((state) => applyMutation(state, operation));
        if (detach && "error" in result) throw new Error(result.error);
        return result;
      } catch (error) {
        if (!detach) throw error;
        return {
          error: `Thread "${detach.threadId}" was detached on the daemon, but updating ${current ? "the primary sidebar" : "sidebar.json"} failed: ${errorText(error)}`,
        };
      }
    });

  function changeControl(peerId: string, action: "enable" | "disable" | "release") {
    return enqueue(async () => {
      await load();
      const inbound = inboundControllerId === peerId;
      if (action === "release" && (!inbound || controller))
        throw new Error(
          "The sidebar controller changed or reconnected. Check Hosts and try again.",
        );
      if (action === "enable" && inbound && controller)
        throw new Error("Cannot control the sidebar of our active controller.");
      const next = SidebarPoliciesSchema.parse({ ...policies, [peerId]: action === "enable" });
      await writeJsonAtomic(policyFile, next);
      policies = next;
      if (inbound && action !== "disable") {
        await rm(bindingFile, { force: true });
        inboundControllerId = null;
        for (const id of peers.keys()) reconcile(id);
      } else reconcile(peerId);
      return null;
    });
  }

  return {
    run,
    connect(selfId: string, peerId: string, client: DaemonClient) {
      const peer: Peer = { selfId, client };
      peers.get(peerId)?.control?.release();
      peers.set(peerId, peer);
      void enqueue(async () => {
        await load();
        if (peers.get(peerId) === peer) reconcile(peerId);
      }).catch(() => undefined);
      return () => {
        peer.control?.release();
        if (peers.get(peerId) === peer) peers.delete(peerId);
      };
    },
    getDelegationStatus: () =>
      enqueue(async () => {
        await load();
        return {
          ...authority(),
          controlledPeers: [...peers]
            .filter(([, peer]) => peer.control?.connected())
            .map(([id]) => id),
        };
      }),
    setPeerControl: ({ peerId, enabled }: { peerId: string; enabled: boolean }) =>
      changeControl(peerId, enabled ? "enable" : "disable"),
    releaseController: (controllerId: string) => changeControl(controllerId, "release"),
    attach(controllerId: string, next: Controller) {
      return enqueue(async () => {
        const isCancelled = () => next.signal.aborted;
        await load();
        if (isCancelled()) return undefined;
        const peer = peers.get(controllerId);
        const decision = decideAttachment(
          authority(),
          controllerId,
          peer?.control && { selfId: peer.selfId, connected: peer.control.connected() },
        );
        if (decision === "cycle")
          throw new Error("Sidebar delegation cycle: this daemon controls the requesting peer.");
        if (decision === "busy") throw new Error("Sidebar already has a controller.");
        if (inboundControllerId !== controllerId) {
          await writeJsonAtomic(bindingFile, { controllerId });
          if (isCancelled()) {
            if (inboundControllerId)
              await writeJsonAtomic(bindingFile, { controllerId: inboundControllerId });
            else await rm(bindingFile, { force: true });
            return undefined;
          }
          inboundControllerId = controllerId;
        }
        controller = next;
        for (const peerId of peers.keys()) reconcile(peerId);
        const release = () => {
          next.signal.removeEventListener("abort", release);
          if (controller !== next) return;
          controller = undefined;
          pending?.finish(offline);
        };
        next.signal.addEventListener("abort", release, { once: true });
        return release;
      });
    },
    reply: ({ requestId, result }: z.infer<typeof SidebarReplySchema>, caller: object) => {
      if (controller?.caller === caller && pending?.requestId === requestId) pending.finish(result);
      return null;
    },
  };
}
