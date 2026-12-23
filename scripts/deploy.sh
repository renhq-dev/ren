#!/bin/sh
set -eu

cd "$(dirname "$0")/.."

require_main() {
  git fetch --quiet origin main
  if [ -n "$(git status --porcelain)" ] || [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
    echo "deploy: checkout must be clean and at origin/main" >&2
    exit 1
  fi
}

work="$(mktemp -d)"
build="$work/build"
mkdir -p "$build"
tsc_pid=""
vite_pid=""
cleanup() {
  for pid in "$vite_pid" "$tsc_pid"; do
    if [ -n "$pid" ]; then
      kill "$pid" 2>/dev/null || true
    fi
  done
  for pid in "$vite_pid" "$tsc_pid"; do
    if [ -n "$pid" ]; then
      wait "$pid" 2>/dev/null || true
    fi
  done
  vite_pid=""
  tsc_pid=""
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

require_main
head="$(git rev-parse HEAD)"
pnpm run build:daemon
pnpm exec tsc &
tsc_pid=$!
pnpm exec vite build --outDir "$build" &
vite_pid=$!
vite_status=0
wait "$vite_pid" || vite_status=$?
vite_pid=""
tsc_status=0
wait "$tsc_pid" || tsc_status=$?
tsc_pid=""
if [ "$vite_status" -ne 0 ] || [ "$tsc_status" -ne 0 ]; then
  exit 1
fi
node scripts/check-bundle.mjs "$build"
require_main
if [ "$(git rev-parse HEAD)" != "$head" ]; then
  echo "deploy: HEAD moved during the build" >&2
  exit 1
fi

node scripts/publish-app.ts "$build"

echo "deployed $head"
