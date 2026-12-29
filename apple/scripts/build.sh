#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
xcodegen generate --spec project.yml

build_app() {
  local scheme="$1" destination="$2" configuration="$3"
  shift 3
  xcodebuild -project RenApple.xcodeproj -scheme "$scheme" \
    -derivedDataPath DerivedData -destination "$destination" \
    -configuration "$configuration" "$@"
}
