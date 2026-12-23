#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
usage: scripts/sim/build.sh [-- extra tauri args]

Builds the debug iOS Simulator app with
  pnpm tauri ios build --target aarch64-sim --debug
from the repository root, sharing CARGO_TARGET_DIR across worktrees
(default $HOME/.local/state/ren/cargo-target), and puts back
src-tauri/gen/apple/ren_iOS/Info.plist if the build rewrote it.
EOF
}

extra=()
while [ $# -gt 0 ]; do
  case "$1" in
    -h | --help) usage; exit 0 ;;
    --) shift; extra=("$@"); break ;;
    *) usage >&2; exit 2 ;;
  esac
done

here="$(cd "$(dirname "$0")" && pwd)"
root="$(git -C "$here" rev-parse --show-toplevel 2>/dev/null || (cd "$here/../.." && pwd))"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.local/state/ren/cargo-target}"
mkdir -p "$CARGO_TARGET_DIR"

plist="$root/src-tauri/gen/apple/ren_iOS/Info.plist"
saved="$(mktemp "${TMPDIR:-/tmp}/ren-sim-plist.XXXXXX")"
cp "$plist" "$saved"
restore() {
  if ! cmp -s "$saved" "$plist"; then cp "$saved" "$plist"; fi
  rm -f "$saved"
}
trap restore EXIT

cd "$root"
echo "build: CARGO_TARGET_DIR=$CARGO_TARGET_DIR"
pnpm tauri ios build --target aarch64-sim --debug "${extra[@]+"${extra[@]}"}"

