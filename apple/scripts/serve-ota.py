import json
import plistlib
import signal
import subprocess
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import quote
from zipfile import ZipFile


def tailscale(*args):
    return json.loads(subprocess.check_output(["tailscale", *args, "--json"]))


def write_install_page(directory, base):
    with ZipFile(directory / "RenIOS.ipa") as archive:
        info = plistlib.loads(archive.read("Payload/RenIOS.app/Info.plist"))
    item = {
        "assets": [{"kind": "software-package", "url": f"{base}/RenIOS.ipa"}],
        "metadata": {
            "kind": "software",
            "bundle-identifier": info["CFBundleIdentifier"],
            "bundle-version": info["CFBundleVersion"],
            "title": info["CFBundleDisplayName"],
        },
    }
    (directory / "manifest.plist").write_bytes(plistlib.dumps({"items": [item]}))
    manifest = quote(f"{base}/manifest.plist", safe="")
    (directory / "index.html").write_text(
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f'<a href="itms-services://?action=download-manifest&amp;url={manifest}">Install ren</a>'
    )


class InstallHandler(SimpleHTTPRequestHandler):
    extensions_map = {".plist": "application/xml", ".ipa": "application/octet-stream"}


def serve(directory):
    dns = tailscale("status")["Self"]["DNSName"].rstrip(".")
    if not dns:
        sys.exit("Enable Tailscale MagicDNS and HTTPS before serving.")
    config = tailscale("serve", "status") or {}
    handler = partial(InstallHandler, directory=directory)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        port = server.server_port
        if str(port) in config.get("TCP", {}):
            sys.exit("Tailscale already serves this port. Retry for another ephemeral port.")
        base = f"https://{dns}:{port}"
        write_install_page(directory, base)
        Thread(target=server.serve_forever, daemon=True).start()
        print(f"Open {base}/ in Safari. Press Ctrl-C to stop, or wait 15 minutes.", flush=True)
        command = ["tailscale", "serve", f"--https={port}", f"http://127.0.0.1:{port}"]
        with subprocess.Popen(command) as proxy:
            try:
                sys.exit(proxy.wait(timeout=900))
            except (KeyboardInterrupt, subprocess.TimeoutExpired):
                pass
            finally:
                proxy.terminate()
                server.shutdown()


def stop(signum, frame):
    sys.exit(128 + signum)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGHUP, stop)
    serve(Path(sys.argv[1]))
