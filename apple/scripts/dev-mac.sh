#!/usr/bin/env bash
set -euo pipefail

[[ $# -le 1 ]] || { echo "Usage: $0 [ws-url]" >&2; exit 1; }
source "$(dirname "$0")/build.sh"

build_app RenMac "platform=macOS,arch=$(uname -m)" Debug CODE_SIGNING_ALLOWED=NO build
app=DerivedData/Build/Products/Debug/RenMac.app
url="${1:-${REN_WS_URL:-}}"
if [[ -n "$url" ]]; then
  open -n "$app" --args --ws-url "$url"
else
  open -n "$app"
fi
