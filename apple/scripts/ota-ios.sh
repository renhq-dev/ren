#!/usr/bin/env bash
set -euo pipefail

[[ $# -le 2 ]] || { echo "Usage: $0 [ws-url] [team-id]" >&2; exit 1; }
signing="${REN_SIGNING_DIR:-${REN_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/ren}/signing}"
signing="$(cd "$signing" && pwd)"
pattern="^[[:space:]]*(export[[:space:]]+)?(APPLE_API_KEY|APPLE_API_ISSUER|APPLE_DEVELOPMENT_TEAM)[[:space:]]*=[[:space:]]*['\"]?([a-zA-Z0-9-]+)['\"]?[[:space:]]*$"
if [[ -f "$signing/deploy.env" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ $pattern ]] || continue
    key="${BASH_REMATCH[2]}"
    if [[ -z "${!key:-}" ]]; then
      printf -v "$key" '%s' "${BASH_REMATCH[3]}"
    fi
  done < "$signing/deploy.env"
fi
team="${2:-${APPLE_DEVELOPMENT_TEAM:-}}"
: "${team:?Set APPLE_DEVELOPMENT_TEAM}" "${APPLE_API_KEY:?}" "${APPLE_API_ISSUER:?}"
api_key="$signing/AuthKey_$APPLE_API_KEY.p8"
for file in "$api_key" "$signing/apple-dist.p12" "$signing/apple-dist.pass"; do
  [[ -r "$file" ]] || { echo "Missing signing file: $file" >&2; exit 1; }
done

source "$(dirname "$0")/build.sh"
original=()
listing="$(security list-keychains -d user)"
while IFS= read -r line; do
  line="${line#*\"}"
  line="${line%\"}"
  [[ -z "$line" ]] || original+=("$line")
done <<< "$listing"

work="$(mktemp -d)"
keychain="$work/signing.keychain-db"
restore_keychains() {
  [[ -e "$keychain" ]] || return 0
  local result=0
  security list-keychains -d user -s ${original[@]+"${original[@]}"} || result=1
  security delete-keychain "$keychain" || result=1
  return "$result"
}
trap 'restore_keychains || true; rm -rf "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

password="$(openssl rand -base64 24)"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$signing/apple-dist.p12" -k "$keychain" -P "$(cat "$signing/apple-dist.pass")" \
  -f pkcs12 -T /usr/bin/codesign -T /usr/bin/security >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" ${original[@]+"${original[@]}"}

auth=(-allowProvisioningUpdates -authenticationKeyPath "$api_key"
      -authenticationKeyID "$APPLE_API_KEY" -authenticationKeyIssuerID "$APPLE_API_ISSUER")
build_app RenIOS "generic/platform=iOS" Release ARCHS=arm64 "DEVELOPMENT_TEAM=$team" \
  "REN_WS_URL=${1:-${REN_WS_URL:-}}" "${auth[@]}" -archivePath "$work/RenIOS.xcarchive" archive

options="$work/ExportOptions.plist"
plutil -create xml1 "$options"
plutil -insert method -string release-testing "$options"
plutil -insert signingStyle -string automatic "$options"
plutil -insert teamID -string "$team" "$options"
xcodebuild -exportArchive -archivePath "$work/RenIOS.xcarchive" -exportOptionsPlist "$options" \
  -exportPath "$work/export" "${auth[@]}"
restore_keychains

mkdir "$work/public"
mv "$work/export/RenIOS.ipa" "$work/public/"
timeout -k 5s 930 python3 scripts/serve-ota.py "$work/public" &
server=$!
trap 'kill -TERM "$server" 2>/dev/null || true; wait "$server" || true; exit 143' INT TERM HUP
wait "$server"
