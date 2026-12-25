type ContentEncoding = "br" | "gzip";

const COMPRESSIBLE_EXACT = new Set([
  "application/javascript",
  "application/ecmascript",
  "application/json",
  "application/xml",
  "application/wasm",
]);

const QVALUE_RE = /^q\s*=\s*(?:1(?:\.0{0,3})?|0(?:\.[0-9]{0,3})?)$/i;

export function selectContentEncoding(acceptEncoding: string | undefined): ContentEncoding | null {
  if (!acceptEncoding || !acceptEncoding.trim()) return null;

  let brQ: number | null = null;
  let gzipQ: number | null = null;
  let identityQ: number | null = null;
  let starQ: number | null = null;

  for (const part of acceptEncoding.split(",")) {
    const segments = part.trim().split(";");
    const token = segments[0]?.trim().toLowerCase();
    if (!token) continue;

    let q = 1;
    let validQ = true;
    for (let i = 1; i < segments.length; i++) {
      const seg = segments[i]?.trim();
      if (!seg) continue;
      if (/^q\s*=/i.test(seg)) {
        if (!QVALUE_RE.test(seg)) {
          validQ = false;
        } else {
          const val = seg.slice(seg.indexOf("=") + 1).trim();
          q = Number.parseFloat(val);
        }
        break;
      }
    }
    if (!validQ) continue;

    if (token === "br") brQ = brQ === null ? q : Math.max(brQ, q);
    else if (token === "gzip" || token === "x-gzip")
      gzipQ = gzipQ === null ? q : Math.max(gzipQ, q);
    else if (token === "identity") identityQ = identityQ === null ? q : Math.max(identityQ, q);
    else if (token === "*") starQ = starQ === null ? q : Math.max(starQ, q);
  }

  const fallbackQ = starQ ?? 0;
  const effectiveBr = brQ ?? fallbackQ;
  const effectiveGzip = gzipQ ?? fallbackQ;
  const bestCompressedQ = Math.max(effectiveBr, effectiveGzip);

  if (bestCompressedQ <= 0) return null;
  if (identityQ !== null && identityQ > bestCompressedQ) return null;
  return effectiveBr >= effectiveGzip ? "br" : "gzip";
}

export function isCompressibleContentType(
  contentType: string | number | readonly string[] | undefined,
): boolean {
  if (!contentType) return false;
  const raw =
    typeof contentType === "string"
      ? contentType
      : typeof contentType === "number"
        ? String(contentType)
        : (contentType[0] ?? "");
  const mime = raw.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (!mime || mime === "text/event-stream") return false;
  if (mime.startsWith("text/")) return true;
  if (COMPRESSIBLE_EXACT.has(mime)) return true;
  return mime.endsWith("+json") || mime.endsWith("+xml");
}

export const DEFAULT_DAEMON_URL = "ws://127.0.0.1:6768";

export function parseDaemonTarget(rawUrl: string): { host: string; port: number } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid daemon URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported daemon URL scheme: ${parsed.protocol}`);
  }
  const port = parsed.port ? Number(parsed.port) : 80;
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!host || port < 1) {
    throw new Error(`Daemon URL needs a host and a port above 0: ${rawUrl}`);
  }
  return { host, port };
}

export function formatDaemonAddress(rawUrl: string): string {
  const { host, port } = parseDaemonTarget(rawUrl);
  return `${host.includes(":") ? `[${host}]` : host}:${port}`;
}

export function resolveDaemonUrl(env: Readonly<Record<string, string | undefined>>): string {
  const rawUrl = env.REN_DAEMON_URL?.trim();
  if (!rawUrl) return DEFAULT_DAEMON_URL;
  parseDaemonTarget(rawUrl);
  return rawUrl;
}

export const SERVER_MODES = ["service", "terminal", "dev"] as const;
export type ServerMode = (typeof SERVER_MODES)[number];

export function resolveServerMode(
  env: Readonly<Record<string, string | undefined>>,
): Exclude<ServerMode, "dev"> {
  return env.REN_SERVER_MODE?.trim() === "service" ? "service" : "terminal";
}

export function resolveDevServerMode(
  env: Readonly<Record<string, string | undefined>>,
): ServerMode {
  const mode = env.REN_DEV_SERVER_MODE?.trim();
  return mode ? resolveServerMode({ REN_SERVER_MODE: mode }) : "dev";
}

export function isOptimizedDepModuleId(id: string): boolean {
  const clean = (id.split("?", 1)[0] ?? "").replace(/\\/g, "/");
  return clean.includes("/.vite/deps/") && /\.(?:m?js)$/.test(clean);
}

export function resolveStateDir(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): string {
  const explicit = env.REN_STATE_DIR?.trim();
  if (explicit) return explicit;
  const xdg = env.XDG_STATE_HOME?.trim();
  return xdg ? `${xdg.replace(/\/+$/, "")}/ren` : `${home}/.local/state/ren`;
}

export function buildAllowedDevHosts(hostname: string, extra?: string): string[] {
  const hosts = [".ts.net", ".local"];
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, "");
  const shortName = normalized.endsWith(".local")
    ? normalized.slice(0, -".local".length)
    : normalized;
  if (shortName && /^[a-z0-9-]+$/i.test(shortName)) {
    hosts.push(shortName);
  }
  for (const entry of extra?.split(",") ?? []) {
    const host = entry.trim().toLowerCase();
    if (host && !hosts.includes(host)) hosts.push(host);
  }
  return hosts;
}

function extractHostname(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  const trimmed = hostHeader.trim();
  if (!trimmed) return null;
  try {
    return new URL(`http://${trimmed}`).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

export function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "127.0.0.1" ||
    hostname === "localhost" ||
    hostname === "[::1]" ||
    hostname === "::1"
  );
}

export function isLoopbackAddress(address: string | undefined): boolean {
  return address === "::1" || /^(?:::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(address ?? "");
}

export function isLoopbackHostHeader(hostHeader: string | undefined): boolean {
  return isLoopbackHost(extractHostname(hostHeader) ?? "");
}

const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export function isAllowedHost(
  hostHeader: string | undefined,
  allowedHosts: readonly string[],
): boolean {
  const hostname = extractHostname(hostHeader);
  if (!hostname) return false;
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
  if (hostname.startsWith("[") && hostname.endsWith("]")) return true;
  if (IPV4_RE.test(hostname)) {
    return hostname.split(".").every((octet) => Number(octet) <= 255);
  }
  for (const rule of allowedHosts) {
    const normalized = rule.trim().toLowerCase();
    if (!normalized) continue;
    if (normalized.startsWith(".")) {
      if (hostname.length > normalized.length && hostname.endsWith(normalized)) return true;
    } else if (hostname === normalized) {
      return true;
    }
  }
  return false;
}

export function isAllowedSameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true;
  if (!host || origin === "null") return false;
  try {
    const parsed = new URL(origin);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.host === host;
  } catch {
    return false;
  }
}

export function isStrictSameOrigin(
  origin: string | undefined,
  host: string | undefined,
  scheme: string,
): boolean {
  if (!origin || !isAllowedSameOrigin(origin, host)) return false;
  return new URL(origin).protocol === `${scheme}:`;
}

export function forwardedScheme(
  header: string | readonly string[] | undefined,
): "http" | "https" | null {
  const raw = typeof header === "string" ? header : header?.[0];
  const first = typeof raw === "string" ? (raw.split(",")[0] ?? "").trim().toLowerCase() : "";
  return first === "http" || first === "https" ? first : null;
}
