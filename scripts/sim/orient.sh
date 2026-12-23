#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
usage: scripts/sim/orient.sh <udid> <portrait|landscape|landscape-right|upside-down>
       scripts/sim/orient.sh <udid> --commands <file> [--shots <dir>]

Drives a booted Simulator through the RenSimDriver XCUITest in scripts/sim/uitest.
The first form rotates the device and waits 1.5s. The second runs a command
script (one command per line, see scripts/sim/README.md) and writes "shot"
screenshots to --shots (default: a new directory under $TMPDIR).
The Xcode project and DerivedData are generated under
${REN_SIM_DRIVER_DIR:-$TMPDIR/ren-sim-driver}, which must sit outside the
repository and must not be / or $HOME.
Set REN_SIM_BUNDLE to drive another bundle ID (default dev.renhq.ren).
EOF
}

case "${1:-}" in
  -h | --help) usage; exit 0 ;;
  "" | -*) usage >&2; exit 2 ;;
esac
udid="$1"
shift
commands=""
shots=""
orientation=""
while [ $# -gt 0 ]; do
  case "$1" in
    -h | --help) usage; exit 0 ;;
    --commands) commands="${2:?--commands needs a file}"; shift 2 ;;
    --shots) shots="${2:?--shots needs a directory}"; shift 2 ;;
    portrait | landscape | landscape-left | landscape-right | upside-down)
      orientation="$1"; shift ;;
    *) usage >&2; exit 2 ;;
  esac
done
if [ -z "$commands" ] && [ -z "$orientation" ]; then usage >&2; exit 2; fi
if [ -n "$commands" ] && [ -n "$orientation" ]; then usage >&2; exit 2; fi

here="$(cd "$(dirname "$0")" && pwd)"
realpath_of() {
  python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$1"
}
cache="${REN_SIM_DRIVER_DIR-${TMPDIR:-/tmp}/ren-sim-driver}"
if [ -z "$cache" ]; then echo "orient: REN_SIM_DRIVER_DIR is empty" >&2; exit 1; fi
cache="$(realpath_of "$cache")"
repo="$(realpath_of "$(git -C "$here" rev-parse --show-toplevel 2>/dev/null || (cd "$here/../.." && pwd))")"
home="$(realpath_of "$HOME")"
case "$cache" in
  / | "$home" | "$repo" | "$repo"/*)
    echo "orient: refusing REN_SIM_DRIVER_DIR=$cache; use a directory outside the repository, \$HOME, and /" >&2
    exit 1 ;;
esac
driver="$cache/ren-sim-driver-src"
run="$(mktemp -d "${TMPDIR:-/tmp}/ren-sim-run.XXXXXX")"
trap 'rm -rf "$run"' EXIT

if [ -n "$orientation" ]; then
  printf '%s\nwait 1.5\n' "$orientation" > "$run/commands.txt"
  commands="$run/commands.txt"
  shots="$run"
fi
if [ ! -f "$commands" ]; then echo "orient: no such command file: $commands" >&2; exit 1; fi
commands="$(cd "$(dirname "$commands")" && pwd)/$(basename "$commands")"
if [ -z "$shots" ]; then shots="$(mktemp -d "${TMPDIR:-/tmp}/ren-sim-shots.XXXXXX")"; fi
mkdir -p "$shots"
shots="$(cd "$shots" && pwd)"

mkdir -p "$driver"
rsync -a --delete "$here/uitest/" "$driver/"
xcodegen generate --quiet --spec "$driver/project.yml" --project "$driver"

status=0
TEST_RUNNER_REN_SIM_COMMANDS="$commands" \
TEST_RUNNER_REN_SIM_SHOTS="$shots" \
TEST_RUNNER_REN_SIM_LOG="$run/run.log" \
TEST_RUNNER_REN_SIM_BUNDLE="${REN_SIM_BUNDLE:-dev.renhq.ren}" \
  xcodebuild test \
    -project "$driver/RenSimDriver.xcodeproj" \
    -scheme RenSimDriver \
    -destination "id=$udid" \
    -derivedDataPath "$cache/ren-sim-driver-DerivedData" \
    -only-testing:RunnerUITests/Driver/testScript \
    > "$run/xcodebuild.log" 2>&1 || status=$?

if [ -f "$run/run.log" ]; then cat "$run/run.log"; fi
if [ -z "$orientation" ]; then echo "shots in $shots"; fi
if [ "$status" -ne 0 ]; then
  tail -n 40 "$run/xcodebuild.log" >&2
  echo "orient: xcodebuild exited $status" >&2
fi
exit "$status"
