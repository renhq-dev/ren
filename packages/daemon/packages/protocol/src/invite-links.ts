import {
  isLoopbackHostname,
  normalizeHostname,
  parseHostPort,
  serializeConnectionUriForStorage,
} from "./daemon-endpoints.js";


export interface DirectEndpoint {
  /** `host:port`, with IPv6 hosts bracketed. */
  hostPort: string;
  useTls: boolean;
}

export interface InviteLinks {
  /** Pairs a client over the daemon's own TCP address, for LAN, Tailscale or another VPN. */
  direct?: string;
}

/**
 * Turns an invite token into the links a teammate can use, from whichever addresses the daemon
 * can be reached at. An address the teammate could not reach (this machine's loopback) gets no link.
 */
export function composeInviteLinks(input: {
  token: string;
  /** Where the daemon accepts a direct connection, as the teammate would dial it. */
  directEndpoint: DirectEndpoint | null;
}): InviteLinks {
  return {
    ...composeDirectLink(input.token, input.directEndpoint),
  };
}

function composeDirectLink(token: string, endpoint: DirectEndpoint | null): InviteLinks {
  if (!endpoint) {
    return {};
  }
  try {
    const parts = parseHostPort(endpoint.hostPort);
    const host = parts.isIpv6 ? `[${parts.host}]` : parts.host;
    // The URL parser canonicalizes every spelling of an address (`0:0:0:0:0:0:0:0` is `::`).
    const dialable = new URL(`ws://${host}:${parts.port}/ws`);
    if (isUnreachableFromTeammate(dialable)) {
      return {};
    }
    return {
      direct: serializeConnectionUriForStorage({
        ...parts,
        useTls: endpoint.useTls,
        invite: token,
      }),
    };
  } catch {
    // Not an address a teammate could dial, such as an unbracketed IPv6 address.
    return {};
  }
}

const UNSPECIFIED_HOSTS = new Set(["0.0.0.0", "::", "::ffff:0:0"]);

function isUnreachableFromTeammate(url: URL): boolean {
  const host = normalizeHostname(url);
  return UNSPECIFIED_HOSTS.has(host) || isLoopbackHostname(host);
}
