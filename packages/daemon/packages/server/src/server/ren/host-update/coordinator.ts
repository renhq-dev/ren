import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  HostUpdateStateSchema,
  ReleaseVersionSchema,
  type BlockingWork,
} from "@ren/protocol/ren/host-update";
import { z } from "zod";
import { errorCode } from "../utils.js";

const ownerSchema = z.object({
  kind: z.enum(["checkout", "managed", "npm"]),
  version: ReleaseVersionSchema.optional(),
  serviceUrl: z.string().optional(),
});

async function owner(home: string) {
  try {
    return ownerSchema.parse(JSON.parse(await readFile(join(home, "..", "owner.json"), "utf8")));
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

type Action = { action: "apply-now" | "when-idle"; targetVersion: string } | { action: "cancel" };

async function request(home: string, serviceUrl: string, action?: Action) {
  const url = new URL("/api/host-update", serviceUrl);
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))
    throw new Error("Expected a loopback host update service.");
  const serverId = (await readFile(join(home, "server-id"), "utf8")).trim();
  const response = await fetch(url, {
    method: action ? "POST" : "GET",
    headers: { Origin: url.origin, "Content-Type": "application/json", "X-Ren-Host-Id": serverId },
    ...(action && { body: JSON.stringify(action) }),
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  const body: unknown = await response.json();
  if (response.status === 501) throw new Error("UPDATE_UNSUPPORTED");
  if (!response.ok) throw new Error(z.object({ error: z.string() }).parse(body).error);
  return body;
}

const releaseStatus = HostUpdateStateSchema.extend({
  latestVersion: ReleaseVersionSchema.nullable(),
});

export function hostCoordinator(home: string, work: () => Promise<BlockingWork>) {
  return {
    async status() {
      const record = await owner(home);
      const identity = {
        ownerKind: record?.kind ?? "checkout",
        currentVersion: record?.version ?? null,
      } as const;
      if (!record?.serviceUrl || record.kind === "checkout")
        return {
          ...identity,
          latestVersion: null,
          canSelfUpdate: false,
          pending: null,
          work: await work(),
        };
      const state = releaseStatus.parse(await request(home, record.serviceUrl));
      return { ...identity, ...state, work: state.canSelfUpdate ? state.work : await work() };
    },
    async act(action: Action) {
      const record = await owner(home);
      if (!record?.serviceUrl || record.kind === "checkout") throw new Error("UPDATE_UNSUPPORTED");
      return HostUpdateStateSchema.parse(await request(home, record.serviceUrl, action));
    },
  };
}
