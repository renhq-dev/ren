#!/usr/bin/env bash
set -euo pipefail

[[ $# -ge 1 && $# -le 3 ]] || { echo "Usage: $0 device-udid [ws-url] [team-id]" >&2; exit 1; }
source "$(dirname "$0")/build.sh"

team="${3:-${APPLE_DEVELOPMENT_TEAM:-}}"
settings=(-allowProvisioningUpdates "REN_WS_URL=${2:-${REN_WS_URL:-}}")
if [[ -n "$team" ]]; then
  settings+=("DEVELOPMENT_TEAM=$team")
fi
build_app RenIOS "platform=iOS,id=$1" Debug "${settings[@]}" build
xcrun devicectl device install app --device "$1" DerivedData/Build/Products/Debug-iphoneos/RenIOS.app
