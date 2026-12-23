#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
usage: scripts/sim/pin-server.sh <udid> <server-url>

Rewrites the ren.serverUrl.v1 pin in the app's WebKit localStorage on a booted
Simulator, so the next launch opens <server-url>. The app must have pinned a
server once already. Terminates the app first so WebKit reloads the value.
Set REN_SIM_BUNDLE to target another bundle ID (default dev.renhq.ren).
EOF
}

case "${1:-}" in -h | --help) usage; exit 0 ;; esac
if [ $# -ne 2 ]; then usage >&2; exit 2; fi

udid="$1"
url="$2"
bundle="${REN_SIM_BUNDLE:-dev.renhq.ren}"
key="ren.serverUrl.v1"

data="$(xcrun simctl get_app_container "$udid" "$bundle" data)"
store="$data/Library/WebKit/$bundle/WebsiteData/Default"
if [ ! -d "$store" ]; then
  echo "pin-server: no WebKit data at $store; launch the app and pick a server first" >&2
  exit 1
fi

xcrun simctl terminate "$udid" "$bundle" >/dev/null 2>&1 || true
hex="$(printf '%s' "$url" | iconv -f UTF-8 -t UTF-16LE | xxd -p | tr -d '\n' | tr 'a-f' 'A-F')"
pinned=0
while IFS= read -r -d '' db; do
  if [ "$(sqlite3 "$db" "select count(*) from ItemTable where key = '$key'")" != "0" ]; then
    sqlite3 "$db" "update ItemTable set value = X'$hex' where key = '$key'"
    echo "pinned $url in $db"
    pinned=$((pinned + 1))
  fi
done < <(find "$store" -name localstorage.sqlite3 -print0)

if [ "$pinned" -eq 0 ]; then
  echo "pin-server: no $key entry under $store; launch the app and pick a server first" >&2
  exit 1
fi
