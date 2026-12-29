import type { DaemonRequestOptions } from "../daemon-client.js";

/** Request controls for one call to the host. */
export interface RenRequestOptions {
  requestId?: string;
  /** How long to wait for the host to answer. */
  timeoutMs?: number;
}

export function toRequestOptions(options: RenRequestOptions | undefined): DaemonRequestOptions {
  return { requestId: options?.requestId, timeout: options?.timeoutMs };
}
