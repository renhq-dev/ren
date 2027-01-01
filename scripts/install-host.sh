#!/bin/sh
set -eu
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) target=linux-x64 ;;
  Linux-aarch64|Linux-arm64) target=linux-arm64 ;;
  *) echo "This installer requires Linux x64 or arm64." >&2; exit 1 ;;
esac
for tool in curl jq minisign sha256sum tar systemctl; do
  command -v "$tool" >/dev/null || { echo "Install $tool first." >&2; exit 1; }
done
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
key=RWRqWNYeYOPequjdwWdzSVdW74Kgy+mVH+7oC3gKAC8TqrMupBnrIWYe
curl -fsSL https://api.github.com/repos/renhq-dev/ren/releases -o "$work/releases.json"
tag=$(jq -er '[.[] | select(.draft == false and .prerelease == false and any(.assets[]; .name == "host-latest.json")) | .tag_name | select(test("^v[0-9]+\\.[0-9]+\\.[0-9]+$"))] | max_by(ltrimstr("v") | split(".") | map(tonumber))' "$work/releases.json")
base="https://github.com/renhq-dev/ren/releases/download/$tag"
manifest="$work/host-latest.json"
curl -fsSL "$base/host-latest.json" -o "$manifest"
curl -fsSL "$base/host-latest.json.sig" -o "$manifest.sig"
base64 -d "$manifest.sig" > "$manifest.minisig"
minisign -Vm "$manifest" -P "$key"
file="ren-host-${tag#v}-$target.tar.gz"
hash=$(jq -er --arg target "$target" --arg tag "$tag" --arg url "$base/$file" 'select("v"+.version == $tag) | .platforms[$target] | select(.url == $url) | .sha256 | select(test("^[a-f0-9]{64}$"))' "$manifest")
curl -fsSL "$base/$file" -o "$work/$file"
(cd "$work" && printf '%s  %s\n' "$hash" "$file" | sha256sum -c -)
mkdir "$work/runtime"
tar -xzf "$work/$file" -C "$work/runtime"
"$work/runtime/ren" service install
