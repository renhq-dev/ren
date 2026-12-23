import base64
import json
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ASC_API = "https://api.appstoreconnect.apple.com/v1/builds"


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def read_der_length(der, pos):
    first = der[pos]
    if first < 0x80:
        return first, pos + 1
    count = first & 0x7F
    return int.from_bytes(der[pos + 1 : pos + 1 + count], "big"), pos + 1 + count


def read_der_integer(der, pos):
    if der[pos] != 0x02:
        raise ValueError("expected an INTEGER in the ECDSA signature")
    length, pos = read_der_length(der, pos + 1)
    value = der[pos : pos + length].lstrip(b"\x00")
    if len(value) > 32:
        raise ValueError("ECDSA integer is longer than 32 bytes")
    return value.rjust(32, b"\x00"), pos + length


def der_to_raw(der):
    if not der or der[0] != 0x30:
        raise ValueError("expected a DER SEQUENCE")
    _, pos = read_der_length(der, 1)
    r, pos = read_der_integer(der, pos)
    s, _ = read_der_integer(der, pos)
    return r + s


def make_token(key_path, key_id, issuer, now=None):
    issued = int(time.time() if now is None else now)
    header = {"alg": "ES256", "kid": key_id, "typ": "JWT"}
    payload = {"iss": issuer, "iat": issued, "exp": issued + 600, "aud": "appstoreconnect-v1"}
    signing_input = (
        b64url(json.dumps(header, separators=(",", ":")).encode())
        + "."
        + b64url(json.dumps(payload, separators=(",", ":")).encode())
    )
    der = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", key_path],
        input=signing_input.encode(),
        capture_output=True,
        check=True,
    ).stdout
    return signing_input + "." + b64url(der_to_raw(der))


def next_build_number(response):
    data = response.get("data") or []
    if not data:
        return 1
    version = str(data[0].get("attributes", {}).get("version", ""))
    if not version.isdigit():
        raise ValueError("latest build number is not a positive integer: " + version)
    return int(version) + 1


def fetch_latest(token, app_id):
    query = urllib.parse.urlencode({"filter[app]": app_id, "sort": "-version", "limit": "1"})
    request = urllib.request.Request(
        ASC_API + "?" + query, headers={"Authorization": "Bearer " + token}
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def main(argv):
    if len(argv) != 5 or argv[0] != "next-build":
        print("usage: asc_build.py next-build KEY_PATH KEY_ID ISSUER APP_ID", file=sys.stderr)
        return 2
    _, key_path, key_id, issuer, app_id = argv
    try:
        token = make_token(key_path, key_id, issuer)
        print(next_build_number(fetch_latest(token, app_id)))
    except urllib.error.HTTPError as error:
        print("App Store Connect answered HTTP " + str(error.code), file=sys.stderr)
        return 1
    except ValueError as error:
        print("Couldn't read the latest build number: " + str(error), file=sys.stderr)
        return 1
    except (urllib.error.URLError, subprocess.CalledProcessError) as error:
        print("Couldn't read the latest build number: " + type(error).__name__, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
