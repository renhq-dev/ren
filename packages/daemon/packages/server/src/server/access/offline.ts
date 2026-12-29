import path from "node:path";
import { mkdir } from "node:fs/promises";
import pino from "pino";
import type {
  AccessAccountEntry,
  AccessAccountSummary,
  AccessInvitationRequest,
  AccessInvitationSummary,
  AccessPolicy,
} from "@ren/protocol/messages";
import { OWNER_PERMISSIONS } from "../authorization/index.js";
import { openDaemonDatabase } from "../database/index.js";
import { exists } from "../file-backup.js";
import { readPersistedConfig } from "../persisted-config.js";
import { AccessService, type AccessCallerContext } from "./index.js";
import { AccessError } from "./internal/errors.js";
import { accessSchema } from "./internal/schema.js";
import { UNSTORED_POLICY } from "./internal/store.js";

export interface OfflineRevokeTarget {
  kind: "account" | "credential" | "invitation";
  id: string;
}

/**
 * The owner's administration of a stopped daemon's access state, answering with the same shapes
 * a running daemon's `access.*` RPCs do. Failures that a caller can act on are `AccessError`s;
 * recognise them with {@link isAccessError}.
 */
export interface OfflineAccess {
  getStatus(): { policy: AccessPolicy; account: AccessAccountSummary; passwordConfigured: boolean };
  setPolicy(input: { mode?: AccessPolicy["mode"] }): {
    policy: AccessPolicy;
  };
  createInvitation(input: AccessInvitationRequest): {
    invitation: AccessInvitationSummary;
    token: string;
  };
  list(): { accounts: AccessAccountEntry[]; invitations: AccessInvitationSummary[] };
  /** Resolves false when nothing matched the id. */
  revoke(target: OfflineRevokeTarget): Promise<boolean>;
  close(): void;
}

export function isAccessError(error: unknown): error is AccessError {
  return error instanceof AccessError;
}

// A damaged config file must not block recovery; the daemon reports it on its next start.
function hasSavedPassword(renHome: string): boolean {
  try {
    return Boolean(readPersistedConfig(renHome).daemon?.auth?.password);
  } catch {
    return false;
  }
}

function databasePath(renHome: string): string {
  return path.join(renHome, "ren.db");
}

/** The access control a stopped daemon's home has stored. Creates nothing where none is stored. */
export async function readOfflinePolicy(input: {
  renHome: string;
}): Promise<Pick<AccessPolicy, "mode">> {
  if (!(await exists(databasePath(input.renHome)))) {
    return UNSTORED_POLICY;
  }
  const access = await openOfflineAccess(input);
  try {
    return access.getStatus().policy;
  } finally {
    access.close();
  }
}

/**
 * Opens the access state in `$REN_DAEMON_HOME/ren.db` for a daemon that is not running, so the
 * owner can recover from a lockout. The next daemon start reads whatever this wrote.
 * Callers must not use it while a daemon owns the home.
 *
 * Needs only the database: the daemon's identity matters for challenging connecting clients,
 * which an offline home never does, so a damaged key or server id file cannot block recovery.
 * A password is reported from config.json alone: the stopped daemon's environment is not known.
 */
export async function openOfflineAccess(input: { renHome: string }): Promise<OfflineAccess> {
  await mkdir(input.renHome, { recursive: true });
  const logger = pino({ level: "silent" });
  const database = openDaemonDatabase({
    path: databasePath(input.renHome),
    modules: [accessSchema],
    logger,
  });
  let service: AccessService;
  try {
    service = new AccessService({
      database,
      renHome: input.renHome,
      serverId: "",
      daemonPublicKeyB64: "",
      logger,
    });
  } catch (error) {
    database.close();
    throw error;
  }
  const owner: AccessCallerContext = {
    accountId: "owner",
    permissions: OWNER_PERMISSIONS,
    transport: "local_ipc",
  };
  return {
    getStatus() {
      const status = service.getStatus("owner");
      return {
        policy: status.policy,
        account: status.currentAccount,
        passwordConfigured: hasSavedPassword(input.renHome),
      };
    },
    setPolicy: (change) => ({ policy: service.setPolicy(owner, change).policy }),
    createInvitation: (request) => service.createInvitation(owner, request),
    list() {
      const snapshot = service.listAccounts(owner);
      return { accounts: snapshot.accounts, invitations: snapshot.invitations ?? [] };
    },
    async revoke(target) {
      if (target.kind === "account") {
        return (await service.revokeAccount(owner, target.id)).revoked;
      }
      if (target.kind === "credential") {
        return service.revokeCredential(owner, target.id).revoked;
      }
      return service.revokeInvitation(owner, target.id).revoked;
    },
    close: () => database.close(),
  };
}
