#!/bin/sh
set -eu

cd "$(dirname "$0")/.."

dest="${REN_APP_DEST:-/Applications/ren.app}"
bundle="${CARGO_TARGET_DIR:-src-tauri/target}/release/bundle/macos/ren.app"

case "$dest" in
  *.app) ;;
  *) echo "deploy:app: $dest must end in .app" >&2; exit 1 ;;
esac

if [ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  pnpm exec tauri build --bundles app
else
  pnpm exec tauri build --bundles app --no-sign --config '{"bundle":{"createUpdaterArtifacts":false}}'
fi

staged="$dest.deploying"
rm -rf "$staged"
ditto "$bundle" "$staged"
rm -rf "$dest"
mv "$staged" "$dest"

echo "deployed $(git rev-parse --short HEAD) to $dest"
