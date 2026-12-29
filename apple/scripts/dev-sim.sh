#!/usr/bin/env bash
set -euo pipefail

[[ $# -ge 1 && $# -le 2 ]] || { echo "Usage: $0 simulator-udid [ws-url]" >&2; exit 1; }
source "$(dirname "$0")/build.sh"

build_app RenIOS "platform=iOS Simulator,id=$1" Debug "REN_WS_URL=${2:-${REN_WS_URL:-}}" build
xcrun simctl bootstatus "$1" -b
xcrun simctl install "$1" DerivedData/Build/Products/Debug-iphonesimulator/RenIOS.app
xcrun simctl launch --terminate-running-process "$1" dev.renhq.apple.ios
