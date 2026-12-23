import base64
import json
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ASC_HOST = "https://api.appstoreconnect.apple.com"
ASC_API = ASC_HOST + "/v1/builds"
TRANSIENT_HTTP = {429, 500, 502, 503, 504}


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


def api_request(token, method, path, query=None, body=None):
    url = ASC_HOST + path
    if query:
        url += "?" + urllib.parse.urlencode(query)
    data = None if body is None else json.dumps(body).encode()
    headers = {"Authorization": "Bearer " + token}
    if data is not None:
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(request, timeout=30) as response:
        raw = response.read()
        return json.loads(raw) if raw else None


def next_build_number(response):
    data = response.get("data") or []
    if not data:
        return 1
    version = str(data[0].get("attributes", {}).get("version", ""))
    if not version.isdigit():
        raise ValueError("latest build number is not a positive integer: " + version)
    return int(version) + 1


def fetch_latest(token, app_id):
    return api_request(
        token, "GET", "/v1/builds", {"filter[app]": app_id, "sort": "-version", "limit": "1"}
    )


def find_app_id(request, bundle_id):
    response = request(
        "GET", "/v1/apps", {"filter[bundleId]": bundle_id, "fields[apps]": "bundleId"}
    )
    data = response.get("data") or []
    if not data:
        raise ValueError("no App Store Connect app matches bundle ID: " + bundle_id)
    return data[0]["id"]


def find_external_group_id(request, app_id, group_name):
    response = request("GET", f"/v1/apps/{app_id}/betaGroups", {"limit": "200"})
    for group in response.get("data") or []:
        attrs = group.get("attributes") or {}
        if attrs.get("name") == group_name and not attrs.get("isInternalGroup"):
            return group["id"]
    raise ValueError("no external TestFlight group named: " + group_name)


def find_build(request, app_id, version, build_number):
    response = request(
        "GET",
        "/v1/builds",
        {
            "filter[app]": app_id,
            "filter[preReleaseVersion.version]": version,
            "filter[version]": build_number,
            "filter[processingState]": "PROCESSING,FAILED,INVALID,VALID",
            "limit": "1",
        },
    )
    data = response.get("data") or []
    return data[0] if data else None


def find_build_upload(request, app_id, version, build_number):
    response = request("GET", f"/v1/apps/{app_id}/buildUploads", {"limit": "20"})
    for upload in response.get("data") or []:
        attrs = upload.get("attributes") or {}
        if (
            attrs.get("cfBundleShortVersionString") == version
            and attrs.get("cfBundleVersion") == build_number
        ):
            return upload
    return None


def wait_for_valid_build(
    get_request,
    app_id,
    version,
    build_number,
    timeout_sec=3000,
    interval_sec=60,
    now=time.monotonic,
    sleep=time.sleep,
):
    deadline = now() + timeout_sec
    while True:
        try:
            request = get_request()
            build = find_build(request, app_id, version, build_number)
            if build is not None:
                state = (build.get("attributes") or {}).get("processingState", "")
                if state == "VALID":
                    return build["id"]
                if state in ("FAILED", "INVALID"):
                    raise RuntimeError(f"build {version} ({build_number}) ended in {state}")
            else:
                upload = find_build_upload(request, app_id, version, build_number)
                if upload is not None:
                    upload_state = ((upload.get("attributes") or {}).get("state") or {}).get(
                        "state", ""
                    )
                    if upload_state == "FAILED":
                        raise RuntimeError(
                            f"build upload {version} ({build_number}) failed in App Store Connect"
                        )
        except urllib.error.HTTPError as error:
            if error.code not in TRANSIENT_HTTP:
                raise
        except urllib.error.URLError:
            pass
        remaining = deadline - now()
        if remaining <= 0:
            raise TimeoutError(
                f"timed out waiting for build {version} ({build_number}) to become VALID"
            )
        sleep(min(interval_sec, remaining))


def distribute_build(request, build_id, group_id):
    request(
        "POST",
        f"/v1/betaGroups/{group_id}/relationships/builds",
        body={"data": [{"type": "builds", "id": build_id}]},
    )
    try:
        request(
            "POST",
            "/v1/betaAppReviewSubmissions",
            body={
                "data": {
                    "type": "betaAppReviewSubmissions",
                    "relationships": {"build": {"data": {"type": "builds", "id": build_id}}},
                }
            },
        )
        return "submitted"
    except urllib.error.HTTPError as error:
        if error.code == 409:
            return "already-submitted"
        raise


def make_requester(key_path, key_id, issuer):
    token = make_token(key_path, key_id, issuer)
    return lambda method, path, query=None, body=None: api_request(
        token, method, path, query=query, body=body
    )


def run_distribute(argv):
    if len(argv) not in (7, 8, 9):
        print(
            "usage: asc_build.py distribute KEY_PATH KEY_ID ISSUER BUNDLE_ID VERSION BUILD_NUMBER GROUP_NAME [TIMEOUT_SEC] [INTERVAL_SEC]",
            file=sys.stderr,
        )
        return 2
    key_path, key_id, issuer, bundle_id, version, build_number, group_name = argv[:7]
    timeout_sec = int(argv[7]) if len(argv) >= 8 else 3000
    interval_sec = int(argv[8]) if len(argv) == 9 else 60
    get_request = lambda: make_requester(key_path, key_id, issuer)
    request = get_request()
    app_id = find_app_id(request, bundle_id)
    group_id = find_external_group_id(request, app_id, group_name)
    build_id = wait_for_valid_build(
        get_request,
        app_id,
        version,
        build_number,
        timeout_sec=timeout_sec,
        interval_sec=interval_sec,
    )
    outcome = distribute_build(get_request(), build_id, group_id)
    print(f"{build_id} {outcome}")
    return 0


def main(argv):
    if not argv:
        print(
            "usage: asc_build.py <next-build|distribute> ...",
            file=sys.stderr,
        )
        return 2
    try:
        if argv[0] == "next-build":
            if len(argv) != 5:
                print(
                    "usage: asc_build.py next-build KEY_PATH KEY_ID ISSUER APP_ID",
                    file=sys.stderr,
                )
                return 2
            _, key_path, key_id, issuer, app_id = argv
            token = make_token(key_path, key_id, issuer)
            print(next_build_number(fetch_latest(token, app_id)))
            return 0
        if argv[0] == "distribute":
            return run_distribute(argv[1:])
        print("usage: asc_build.py <next-build|distribute> ...", file=sys.stderr)
        return 2
    except urllib.error.HTTPError as error:
        print("App Store Connect answered HTTP " + str(error.code), file=sys.stderr)
        return 1
    except (ValueError, RuntimeError, TimeoutError) as error:
        print(str(error), file=sys.stderr)
        return 1
    except (urllib.error.URLError, subprocess.CalledProcessError) as error:
        print("App Store Connect request failed: " + type(error).__name__, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
