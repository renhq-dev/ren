#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

fail() {
  echo "deploy:ios: $*" >&2
  exit 1
}

trim() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "$value"
}

state_home="$(trim "${XDG_STATE_HOME:-}")"
state_dir="$(trim "${REN_STATE_DIR:-}")"
state_dir="${state_dir:-${state_home:-$HOME/.local/state}/ren}"
signing_dir="${REN_SIGNING_DIR:-$state_dir/signing}"
deploy_env="$signing_dir/deploy.env"
deploy_keys=(APPLE_API_KEY APPLE_API_ISSUER APPLE_DEVELOPMENT_TEAM REN_ASC_APP_ID)

load_deploy_env() {
  local line key value
  [ -f "$deploy_env" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    line="$(trim "${line%$'\r'}")"
    case "$line" in
      "" | "#"*) continue ;;
      "export "*) line="$(trim "${line#export }")" ;;
    esac
    case "$line" in
      *=*) ;;
      *) continue ;;
    esac
    key="$(trim "${line%%=*}")"
    value="$(trim "${line#*=}")"
    case "$key" in
      APPLE_API_KEY | APPLE_API_ISSUER | APPLE_DEVELOPMENT_TEAM | REN_ASC_APP_ID) ;;
      *) continue ;;
    esac
    case "$value" in
      \"*\" | \'*\') value="${value:1:${#value}-2}" ;;
    esac
    if [ -z "${!key:-}" ]; then
      printf -v "$key" '%s' "$value"
    fi
  done <"$deploy_env"
}

[ "$#" -le 1 ] || fail "usage: scripts/deploy-ios.sh [BUILD_NUM]"
build_num="${1:-}"
case "$build_num" in
  "") ;;
  *[!0-9]* | 0*) fail "build number must be a positive integer, got '$build_num'" ;;
esac

load_deploy_env
missing=()
for key in "${deploy_keys[@]}"; do
  [ -n "${!key:-}" ] || missing+=("$key")
done
[ "${#missing[@]}" -eq 0 ] || fail "missing ${missing[*]}; set them in the environment or in $deploy_env"

plist="src-tauri/gen/apple/ren_iOS/Info.plist"
expected_locales=(en ja es zh-Hans zh-Hant ko de fr pt-BR)

verify_ipa() {
  local ipa_path="$1"
  local inspect_dir="$work/ipa-verify"
  rm -rf "$inspect_dir"
  mkdir -p "$inspect_dir"
  unzip -q "$ipa_path" -d "$inspect_dir" || fail "couldn't unpack IPA $ipa_path"
  local app_dir="$inspect_dir/Payload/ren.app"
  [ -d "$app_dir" ] || fail "IPA missing Payload/ren.app"
  [ -f "$app_dir/Info.plist" ] || fail "IPA missing Payload/ren.app/Info.plist"
  plutil -lint "$app_dir/Info.plist" >/dev/null || fail "IPA Payload/ren.app/Info.plist failed plutil -lint"
  local locale strings_file
  for locale in "${expected_locales[@]}"; do
    strings_file="$app_dir/${locale}.lproj/InfoPlist.strings"
    [ -f "$strings_file" ] || fail "IPA missing Payload/ren.app/${locale}.lproj/InfoPlist.strings"
    plutil -lint "$strings_file" >/dev/null || fail "IPA Payload/ren.app/${locale}.lproj/InfoPlist.strings failed plutil -lint"
  done
}
p12="$signing_dir/apple-dist.p12"
p12_pass_file="$signing_dir/apple-dist.pass"
api_key="$signing_dir/AuthKey_${APPLE_API_KEY}.p8"

for file in "$p12" "$p12_pass_file" "$api_key"; do
  [ -f "$file" ] || fail "missing signing file $file"
done

plist_status="$(git status --porcelain -- "$plist")" || fail "couldn't read the git status of $plist"
[ -z "$plist_status" ] || fail "$plist has uncommitted changes; commit or discard them first"

if [ -z "$build_num" ]; then
  build_num="$(node scripts/asc-build.mjs next-build "$api_key" "$APPLE_API_KEY" "$APPLE_API_ISSUER" "$REN_ASC_APP_ID")"
fi
echo "deploy:ios: building ren build $build_num"

work="$(mktemp -d)"
keychain="$work/ren-signing.keychain-db"
keychains=()
keychains_saved=0
keychain_created=0
staged_key=""
build_started=0

cleanup() {
  local code=$?
  local failed=0
  set +e
  if [ "$keychains_saved" = 1 ]; then
    if ! security list-keychains -d user -s ${keychains[@]+"${keychains[@]}"}; then
      echo "deploy:ios: couldn't restore the keychain search list" >&2
      failed=1
    fi
  fi
  if [ "$keychain_created" = 1 ]; then
    if ! security delete-keychain "$keychain" >/dev/null 2>&1; then
      echo "deploy:ios: couldn't delete the temporary keychain $keychain" >&2
      failed=1
    fi
  fi
  if [ -n "$staged_key" ]; then
    if ! rm -f "$staged_key"; then
      echo "deploy:ios: couldn't remove the staged API key $staged_key" >&2
      failed=1
    fi
  fi
  if [ "$build_started" = 1 ]; then
    if ! git checkout -- "$plist" >/dev/null 2>&1; then
      echo "deploy:ios: couldn't restore $plist" >&2
      failed=1
    fi
  fi
  rm -rf "$work"
  if [ "$code" = 0 ] && [ "$failed" = 1 ]; then
    code=1
  fi
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

listing="$(security list-keychains -d user)"
while IFS= read -r line; do
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line#\"}"
  line="${line%\"}"
  if [ -n "$line" ]; then
    keychains+=("$line")
  fi
done <<<"$listing"
keychains_saved=1

keychain_pass="$(openssl rand -base64 24)"
security create-keychain -p "$keychain_pass" "$keychain"
keychain_created=1
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$keychain_pass" "$keychain"
security import "$p12" -k "$keychain" -P "$(cat "$p12_pass_file")" -f pkcs12 -A \
  -T /usr/bin/codesign -T /usr/bin/security >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_pass" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" ${keychains[@]+"${keychains[@]}"}

key_dir="$HOME/.appstoreconnect/private_keys"
key_path="$key_dir/AuthKey_${APPLE_API_KEY}.p8"
if [ ! -f "$key_path" ]; then
  mkdir -p "$key_dir"
  staged_key="$key_path"
  (umask 077 && cp "$api_key" "$key_path")
fi

export APPLE_API_KEY APPLE_API_ISSUER APPLE_DEVELOPMENT_TEAM
export APPLE_API_KEY_PATH="$key_path"

if [ -d src-tauri/gen/apple/build ]; then
  find src-tauri/gen/apple/build -name '*.ipa' -type f -delete
fi
build_started=1
pnpm tauri ios build --ci --export-method app-store-connect \
  --config "{\"bundle\":{\"iOS\":{\"bundleVersion\":\"$build_num\"}}}"

ipa="$(find src-tauri/gen/apple/build -name '*.ipa' -type f -print -quit 2>/dev/null || true)"
[ -n "$ipa" ] || fail "no IPA was built"

verify_ipa "$ipa"

xcrun altool --upload-app --type ios --file "$ipa" --apiKey "$APPLE_API_KEY" --apiIssuer "$APPLE_API_ISSUER"
echo "deploy:ios: uploaded ren build $build_num to TestFlight"
