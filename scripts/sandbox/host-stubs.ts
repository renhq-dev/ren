import fsp from "node:fs/promises";
import path from "node:path";
import type { SandboxServerMode, TailscaleState } from "./types.ts";

const TAILNET = "tail0a1b2c.ts.net";
export const SANDBOX_DNS_NAME = `ren-qa.${TAILNET}`;
const SERVICE_LABEL = "dev.renhq.server";

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

function tailscaleStatus(state: Exclude<TailscaleState, "missing">): string {
  const running = state !== "stopped";
  const https = state === "ready" || state === "active";
  const ips = running ? ["100.101.102.103", "fd7a:115c:a1e0::1"] : null;
  return JSON.stringify(
    {
      Version: "1.98.1",
      TUN: true,
      BackendState: running ? "Running" : "Stopped",
      HaveNodeKey: true,
      AuthURL: "",
      TailscaleIPs: ips,
      Self: {
        ID: "nSANDBOX",
        HostName: "ren-qa",
        DNSName: `${SANDBOX_DNS_NAME}.`,
        OS: "macOS",
        TailscaleIPs: ips,
        Online: running,
        ...(https && { CapMap: { https: null } }),
      },
      Health: running ? [] : ["Tailscale is stopped."],
      MagicDNSSuffix: TAILNET,
      CurrentTailnet: { Name: "qa@example.com", MagicDNSSuffix: TAILNET, MagicDNSEnabled: true },
      CertDomains: https ? [SANDBOX_DNS_NAME] : null,
      Peer: null,
      User: null,
    },
    null,
    2,
  );
}

function tailscaleScript(serveDir: string, state: Exclude<TailscaleState, "missing">): string {
  const requireRunning = state === "stopped" ? 'echo "Tailscale is stopped." >&2; exit 1' : ":";
  const requireHttps =
    state === "no-https"
      ? `printf '\\nServe is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         https://login.tailscale.com/f/serve?node=nSANDBOX\\n\\n'; exit 0`
      : ":";
  return `#!/bin/sh
serve_dir=${shellQuote(serveDir)}
host=${SANDBOX_DNS_NAME}
unsupported() {
  echo "tailscale sandbox stub: unsupported arguments: $*" >&2
  exit 2
}
serve_status() {
  for entry in "$serve_dir"/*; do
    [ -f "$entry" ] || { echo "No serve config"; return; }
    printf 'https://%s:%s (tailnet only)\\n|-- / proxy %s\\n\\n' "$host" "\${entry##*/}" "$(cat "$entry")"
  done
}
serve_status_json() {
  tcp= web= sep=
  for entry in "$serve_dir"/*; do
    [ -f "$entry" ] || { echo "{}"; return; }
    port=\${entry##*/}
    tcp="$tcp$sep\\"$port\\":{\\"HTTPS\\":true}"
    web="$web$sep\\"$host:$port\\":{\\"Handlers\\":{\\"/\\":{\\"Proxy\\":\\"$(cat "$entry")\\"}}}"
    sep=,
  done
  printf '{"TCP":{%s},"Web":{%s}}\\n' "$tcp" "$web"
}
case "$*" in
  version) echo "1.98.1"; exit 0 ;;
  "status --json" | "status --json --peers=false" | "status --peers=false --json") printf '%s' ${shellQuote(tailscaleStatus(state))}; exit 0 ;;
  "serve status") serve_status; exit 0 ;;
  "serve status --json") serve_status_json; exit 0 ;;
esac
[ "$1" = serve ] || unsupported "$@"
shift
bg= port= target=
for arg; do
  case "$arg" in
    --bg) bg=1 ;;
    --https=*) port=\${arg#--https=} ;;
    off | http://127.0.0.1:*) [ -z "$target" ] || unsupported "$@"; target=$arg ;;
    *) unsupported "$@" ;;
  esac
done
case "$port" in "" | *[!0-9]*) unsupported "$@" ;; esac
[ -n "$target" ] || unsupported "$@"
${requireRunning}
if [ "$target" = off ]; then
  rm "$serve_dir/$port" 2>/dev/null || {
    printf 'error: failed to remove web serve: handler does not exist\\n\\ntry \`tailscale serve --help\` for usage info\\n' >&2
    exit 1
  }
  exit 0
fi
[ -n "$bg" ] || unsupported "$@"
${requireHttps}
printf '%s' "$target" > "$serve_dir/$port"
printf 'Available within your tailnet:\\n\\nhttps://%s:%s/\\n|-- proxy %s\\n\\nServe started and running in the background.\\nTo disable the proxy, run: tailscale serve --https=%s off\\n' "$host" "$port" "$target" "$port"
`;
}

function launchctlScript(loadedFile: string): string {
  return `#!/bin/sh
loaded=${shellQuote(loadedFile)}
not_found() {
  printf 'Bad request.\\nCould not find service "%s" in domain for user gui: %s\\n' "\${1##*/}" "$(id -u)" >&2
  exit 113
}
is_loaded() {
  case "$1" in gui/*/${SERVICE_LABEL}) [ -f "$loaded" ] ;; *) false ;; esac
}
case "$1" in
  print)
    is_loaded "$2" || not_found "$2"
    printf '%s = {\\n\\tactive count = 1\\n\\tpath = %s\\n\\ttype = LaunchAgent\\n\\tstate = running\\n\\n\\tpid = 4242\\n}\\n' "$2" "$(cat "$loaded")" ;;
  bootstrap)
    case "$3" in */${SERVICE_LABEL}.plist) ;; *) false ;; esac && [ -f "$3" ] && [ ! -f "$loaded" ] || {
      echo "Bootstrap failed: 5: Input/output error" >&2
      exit 5
    }
    printf '%s' "$3" > "$loaded" ;;
  bootout)
    case "\${3:-$2}" in *${SERVICE_LABEL} | *${SERVICE_LABEL}.plist) ;; *) false ;; esac && rm "$loaded" 2>/dev/null || {
      echo "Boot-out failed: 5: Input/output error" >&2
      exit 5
    } ;;
  kickstart)
    for target; do :; done
    is_loaded "$target" || not_found "$target" ;;
  *)
    echo "launchctl sandbox stub: unsupported arguments: $*" >&2
    exit 2 ;;
esac
`;
}

export async function writeHostStubs(
  binDir: string,
  tailscale: TailscaleState,
): Promise<{ TAILSCALE_BIN: string; LAUNCHCTL_BIN: string }> {
  const env = {
    TAILSCALE_BIN: path.join(binDir, "tailscale"),
    LAUNCHCTL_BIN: path.join(binDir, "launchctl"),
  };
  const { serveDir, loadedFile } = stubState(binDir);
  await fsp.mkdir(binDir, { recursive: true });
  await fsp.mkdir(serveDir, { recursive: true });
  await fsp.writeFile(env.LAUNCHCTL_BIN, launchctlScript(loadedFile), { mode: 0o755 });
  if (tailscale !== "missing") {
    await fsp.writeFile(env.TAILSCALE_BIN, tailscaleScript(serveDir, tailscale), { mode: 0o755 });
  }
  return env;
}

function stubState(binDir: string): { serveDir: string; loadedFile: string } {
  return { serveDir: `${binDir}-state/serve`, loadedFile: `${binDir}-state/launchagent` };
}

export async function seedHostStubs(input: {
  binDir: string;
  homeDir: string;
  port: number;
  tailscale: TailscaleState;
  serverMode?: SandboxServerMode;
}): Promise<void> {
  const { serveDir, loadedFile } = stubState(input.binDir);
  if (input.tailscale === "active") {
    await fsp.writeFile(path.join(serveDir, String(input.port)), `http://127.0.0.1:${input.port}`);
  }
  if (input.serverMode === "service") {
    const agents = path.join(input.homeDir, "Library/LaunchAgents");
    const plist = path.join(agents, `${SERVICE_LABEL}.plist`);
    await fsp.mkdir(agents, { recursive: true });
    await fsp.writeFile(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${SERVICE_LABEL}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>REN_SERVER_MODE</key>
    <string>service</string>
    <key>PORT</key>
    <string>${input.port}</string>
  </dict>
</dict>
</plist>
`,
    );
    await fsp.writeFile(loadedFile, plist);
  }
}
