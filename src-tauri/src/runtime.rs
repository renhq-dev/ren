use crate::host_install::{ENABLED, Host, failure};
use objc2::rc::Retained;
use objc2_foundation::ns_string;
use objc2_service_management::{SMAppService, SMAppServiceStatus};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::thread::sleep;
use std::time::{Duration, Instant};

use tauri::Url;

use crate::probe::{self, SetupError};

const LABEL: &str = "dev.renhq.server";
const INSTALL_COMMAND: &str = "npm install --global renhq";
const SERVICE_COMMAND: &str = "ren service install";

const AGENT: &str = "dev.renhq.host";

#[allow(unsafe_code)]
fn agent() -> Retained<SMAppService> {
    unsafe { SMAppService::agentServiceWithPlistName(ns_string!("dev.renhq.host.plist")) }
}

#[allow(unsafe_code)]
fn registration() -> SMAppServiceStatus {
    unsafe { agent().status() }
}

#[allow(unsafe_code)]
fn register() -> Result<(), SetupError> {
    if registration() == SMAppServiceStatus::NotRegistered {
        let result = unsafe { agent().registerAndReturnError() };
        if registration() != SMAppServiceStatus::RequiresApproval {
            result.map_err(failure)?;
        }
    }
    match registration() {
        SMAppServiceStatus::Enabled => Ok(()),
        SMAppServiceStatus::RequiresApproval => Err(approval()),
        _ => Err(failure("Managed Login Item not found in ren.app")),
    }
}

fn approval() -> SetupError {
    SetupError::new("host_approval", "Allow ren in Login Items")
}

#[allow(unsafe_code)]
pub fn open_login_items() {
    unsafe { SMAppService::openSystemSettingsLoginItems() }
}

fn verified_npm(plist: &Path, root: &Path, state: &Path) -> Result<(), SetupError> {
    let config = plist::Value::from_file(plist).map_err(failure)?;
    let dict = config
        .as_dictionary()
        .ok_or_else(|| failure("Invalid npm service"))?;
    let vars = dict
        .get("EnvironmentVariables")
        .and_then(plist::Value::as_dictionary);
    let args = dict
        .get("ProgramArguments")
        .and_then(plist::Value::as_array);
    if dict.get("Label").and_then(plist::Value::as_string) != Some(LABEL)
        || vars
            .and_then(|v| v.get("REN_STATE_DIR"))
            .and_then(plist::Value::as_string)
            .map(Path::new)
            != Some(state)
        || args
            .and_then(|a| a.get(1))
            .and_then(plist::Value::as_string)
            .map(Path::new)
            != Some(root.join("bin/ren.mjs").as_path())
    {
        return Err(failure("The service belongs to another installation"));
    }
    Ok(())
}

#[allow(unsafe_code)]
fn unregister() -> Result<(), SetupError> {
    unsafe { agent().unregisterAndReturnError() }.map_err(failure)
}

pub struct Paths {
    host: Option<Host>,
    registration: fn() -> SMAppServiceStatus,
    pub plist: PathBuf,
    pub port: u16,
    pub launchctl: PathBuf,
    pub uid: u32,
    pub wait_limit: Duration,
}

impl Paths {
    pub fn standard() -> Self {
        let home = std::env::var_os("HOME").map_or_else(|| PathBuf::from("/"), PathBuf::from);
        #[allow(unsafe_code)]
        let uid = unsafe { libc::getuid() };
        Self {
            host: Host::standard().ok(),
            registration,
            plist: home
                .join("Library/LaunchAgents")
                .join(format!("{LABEL}.plist")),
            port: 5173,
            launchctl: PathBuf::from("/bin/launchctl"),
            uid,
            wait_limit: Duration::from_secs(15),
        }
    }
}

fn parse_plist_port(xml: &str) -> Option<u16> {
    let env_key = "<key>EnvironmentVariables</key>";
    let after_env = xml.split_once(env_key)?.1.trim_start();
    let after_dict = after_env.strip_prefix("<dict>")?;
    let mut depth = 1usize;
    let mut cursor = after_dict;
    let mut env_end = None;
    let mut offset = 0;
    while depth > 0 {
        let next_open = cursor.find("<dict>");
        let next_close = cursor.find("</dict>");
        match (next_open, next_close) {
            (Some(open), Some(close)) if open < close => {
                depth += 1;
                let step = open + "<dict>".len();
                cursor = &cursor[step..];
                offset += step;
            }
            (_, Some(close)) => {
                depth -= 1;
                if depth == 0 {
                    env_end = Some(offset + close);
                    break;
                }
                let step = close + "</dict>".len();
                cursor = &cursor[step..];
                offset += step;
            }
            _ => return None,
        }
    }
    let env_body = &after_dict[..env_end?];
    let after_port = find_top_level_key(env_body, "<key>PORT</key>")?.trim_start();
    let raw = after_port
        .strip_prefix("<string>")?
        .split_once("</string>")?
        .0
        .trim();
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    raw.parse::<u16>().ok().filter(|&port| port > 0)
}

fn find_top_level_key<'a>(body: &'a str, key_tag: &str) -> Option<&'a str> {
    let mut depth = 0usize;
    let mut cursor = body;
    while !cursor.is_empty() {
        let next_open = cursor.find("<dict>");
        let next_close = cursor.find("</dict>");
        let next_key = if depth == 0 {
            cursor.find(key_tag)
        } else {
            None
        };
        let mut best: Option<(usize, u8)> = None;
        for (pos, kind) in [(next_open, 0u8), (next_close, 1u8), (next_key, 2u8)] {
            if let Some(pos) = pos
                && best.is_none_or(|(best_pos, _)| pos < best_pos)
            {
                best = Some((pos, kind));
            }
        }
        let (pos, kind) = best?;
        match kind {
            0 => {
                depth += 1;
                cursor = &cursor[pos + "<dict>".len()..];
            }
            1 => {
                depth = depth.saturating_sub(1);
                cursor = &cursor[pos + "</dict>".len()..];
            }
            _ => return Some(&cursor[pos + key_tag.len()..]),
        }
    }
    None
}

fn read_plist_port(plist: &Path) -> Option<u16> {
    let xml = fs::read_to_string(plist).ok()?;
    parse_plist_port(&xml)
}

pub struct Runtime {
    paths: Paths,
    gate: Mutex<()>,
}

impl Runtime {
    pub fn new(paths: Paths) -> Self {
        Self {
            paths,
            gate: Mutex::new(()),
        }
    }

    pub fn settings(&self, page: &Url) -> Result<&'static str, String> {
        if page.scheme() != "http"
            || page.host_str() != Some("127.0.0.1")
            || page.port_or_known_default() != Some(self.effective_port())
        {
            return Err(crate::native::auth::DENIED.into());
        }
        let Some(host) = &self.paths.host else {
            return Ok("none");
        };
        let owner = host.owner().map_err(|e| e.message)?;
        Ok(match owner["kind"].as_str() {
            Some("managed")
                if (self.paths.registration)() == SMAppServiceStatus::RequiresApproval =>
            {
                "approval"
            }
            Some("managed") if host.has_tools() => "installed",
            Some("managed") => "managed",
            Some("npm") if ENABLED => "npm",
            _ => "none",
        })
    }

    fn control(&self, action: &str, argument: &Path) -> Result<(), SetupError> {
        let status = Command::new(&self.paths.launchctl)
            .args([action, &format!("gui/{}", self.paths.uid)])
            .arg(argument)
            .status()
            .map_err(failure)?;
        if !status.success() {
            return Err(failure(format!("Could not {action} the npm service")));
        }
        Ok(())
    }

    fn start_managed(&self, host: &Host, port: u16) -> Result<(), SetupError> {
        let url = Self::url_for(port);
        if Self::healthy(&url)?.is_none() && !self.kickstart_label(AGENT) {
            return Err(failure("Could not start the managed service"));
        }
        let deadline = Instant::now() + Duration::from_secs(45);
        let root = host.dir.join("current");
        while Instant::now() < deadline {
            if Self::healthy(&url)?.is_some() {
                let expected = serde_json::from_slice::<Value>(
                    &fs::read(root.join("dist/manifest.json")).map_err(failure)?,
                )
                .map_err(failure)?;
                let response = tauri::async_runtime::block_on(async {
                    probe::no_redirect_client()
                        .map_err(failure)?
                        .get(format!("{url}/api/bundle-manifest"))
                        .timeout(Duration::from_secs(3))
                        .send()
                        .await
                        .map_err(failure)?
                        .error_for_status()
                        .map_err(failure)?
                        .bytes()
                        .await
                        .map_err(failure)
                })?;
                let actual: Value = serde_json::from_slice(&response).map_err(failure)?;
                if expected["bundleId"].is_string() && actual["bundleId"] == expected["bundleId"] {
                    return host.check_daemon(&root);
                }
            }
            sleep(Duration::from_millis(300));
        }
        Err(failure("Managed host did not become ready"))
    }

    fn migrate(
        &self,
        host: &Host,
        owner: &Value,
        progress: &impl Fn(&str),
    ) -> Result<(), SetupError> {
        let root = Path::new(
            owner["root"]
                .as_str()
                .ok_or_else(|| failure("Missing npm root"))?,
        );
        let plist = &self.paths.plist;
        let service = plist.try_exists().map_err(failure)?;
        let port = self.effective_port();
        let check = || {
            if host.owner()? != *owner || host.state.join("pending-update.json").exists() {
                return Err(failure("Resolve the pending host change first"));
            }
            if service {
                verified_npm(plist, root, &host.state)?;
            } else if plist.exists() || Self::healthy(&Self::url_for(port))?.is_some() {
                return Err(SetupError::new(
                    "host_terminal",
                    "Stop ren up in Terminal, then retry.",
                ));
            }
            Ok(())
        };
        check()?;
        let backup = host.state.join("npm-service.plist");
        if backup.exists() {
            return Err(failure("Existing npm service backup found"));
        }
        let version =
            tauri::async_runtime::block_on(host.stage(owner["version"].as_str(), progress))?;
        let runtime = host.dir.join(&version);
        let previous = host.reader_versions()?;
        check()?;
        register()?;
        progress("starting");
        if service {
            self.control("bootout", plist)?;
        }
        let switched = (|| {
            if service {
                fs::rename(plist, &backup).map_err(failure)?;
            }
            host.stop_daemon(&runtime)?;
            host.claim(&version, owner)?;
            self.start_managed(host, port)
        })();
        if let Err(err) = switched {
            let registration_result = unregister();
            if host.owner()?["kind"] == "managed" {
                registration_result?;
                host.stop_daemon(&runtime)?;
                host.rollback(owner, &previous)?;
            }
            if service {
                if backup.exists() {
                    fs::rename(backup, plist).map_err(failure)?;
                }
                self.control("bootstrap", plist)?;
            }
            return Err(err);
        }
        Ok(())
    }

    pub fn manage(&self, action: &str, progress: impl Fn(&str)) -> Result<(), SetupError> {
        let _gate = crate::lock_unpoisoned(&self.gate);
        let host = self
            .paths
            .host
            .as_ref()
            .ok_or_else(|| failure("No Mac host"))?;
        let owner = host.owner()?;
        if action == "tools" {
            return host.install_tools();
        }
        if action == "migrate" && ENABLED && owner["kind"] == "npm" {
            return self.migrate(host, &owner, &progress);
        }
        if action != "install" {
            return Err(failure("Host action unavailable"));
        }
        if owner.is_null() && ENABLED && !self.paths.plist.exists() {
            let ver = tauri::async_runtime::block_on(host.stage(None, &progress))?;
            if self.paths.plist.exists() {
                return Err(failure("Another installation exists"));
            }
            host.claim(&ver, &owner)?;
        } else if owner["kind"] != "managed" {
            return Err(failure("Use the existing installation"));
        }
        progress("starting");
        register()?;
        self.start_managed(host, self.effective_port())
    }

    fn effective_port(&self) -> u16 {
        read_plist_port(&self.paths.plist)
            .or_else(|| {
                self.paths
                    .host
                    .as_ref()
                    .and_then(|h| read_plist_port(&h.state.join("npm-service.plist")))
            })
            .unwrap_or(self.paths.port)
    }

    fn url_for(port: u16) -> String {
        format!("http://127.0.0.1:{port}")
    }

    pub fn local_url(&self) -> String {
        Self::url_for(self.effective_port())
    }

    pub async fn probe_local(&self) -> Result<Url, SetupError> {
        probe::probe(&self.local_url(), Duration::from_secs(2)).await
    }

    fn healthy(url: &str) -> Result<Option<Url>, SetupError> {
        match tauri::async_runtime::block_on(probe::probe(url, Duration::from_secs(2))) {
            Ok(server) => Ok(Some(server)),
            Err(err) if err.code == "native_update_required" => Err(err),
            Err(_) => Ok(None),
        }
    }

    fn missing_error(code: &'static str, port: u16) -> SetupError {
        SetupError::with_params(
            code,
            format!(
                "ren server isn't running on localhost:{port}. In Terminal, run {INSTALL_COMMAND} (needs Node 22.18+), then {SERVICE_COMMAND}."
            ),
            [
                ("port", port.to_string()),
                ("installCommand", INSTALL_COMMAND.to_string()),
                ("serviceCommand", SERVICE_COMMAND.to_string()),
            ],
        )
    }

    pub fn ensure(&self) -> Result<Url, SetupError> {
        let _gate = crate::lock_unpoisoned(&self.gate);
        let port = self.effective_port();
        let url = Self::url_for(port);
        if let Some(verified) = Self::healthy(&url)? {
            return Ok(verified);
        }
        if let Some(host) = &self.paths.host {
            let owner = host.owner()?;
            if owner["kind"] == "managed" {
                let status = (self.paths.registration)();
                if status == SMAppServiceStatus::RequiresApproval {
                    return Err(approval());
                }
                if status == SMAppServiceStatus::Enabled && !update_failed(&host.state)? {
                    self.kickstart_label(AGENT);
                    if let Some(verified) = self.wait_for_server(&url)? {
                        return Ok(verified);
                    }
                }
                return Err(SetupError::new("host_stopped", "Managed host stopped"));
            }
            if !owner.is_null() && !self.paths.plist.exists() {
                return Err(SetupError::new(
                    "host_existing",
                    "Start your existing ren installation",
                ));
            }
            if ENABLED && owner.is_null() && !self.paths.plist.exists() {
                return Err(SetupError::new("host_available", "Choose a host"));
            }
        }
        if !self.paths.plist.is_file() {
            return Err(Self::missing_error("local_server_not_installed", port));
        }
        if !self.kickstart_label(LABEL) {
            return Err(Self::missing_error("local_server_kickstart_failed", port));
        }
        self.wait_for_server(&url)?
            .ok_or_else(|| Self::missing_error("local_server_timeout", port))
    }

    fn wait_for_server(&self, url: &str) -> Result<Option<Url>, SetupError> {
        let deadline = Instant::now() + self.paths.wait_limit;
        while Instant::now() < deadline {
            sleep(Duration::from_millis(250));
            if let Some(verified) = Self::healthy(url)? {
                return Ok(Some(verified));
            }
        }
        Ok(None)
    }

    fn kickstart_label(&self, label: &str) -> bool {
        Command::new(&self.paths.launchctl)
            .args(["kickstart", &format!("gui/{}/{label}", self.paths.uid)])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    }
}

fn update_failed(state: &Path) -> Result<bool, SetupError> {
    let bytes = match fs::read(state.join("pending-update.json")) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(failure(err)),
    };
    let pending: Value = serde_json::from_slice(&bytes).map_err(failure)?;
    Ok(pending["state"] == "failed")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ServerPin, attach_host, native::test_support::app, primary_host, startup_server};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Arc;
    use tauri::Manager;

    struct Fixture {
        dir: PathBuf,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            if let Ok(pid) = fs::read_to_string(self.dir.join("pid")) {
                let _ = Command::new("kill").arg(pid.trim()).status();
            }
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    impl Fixture {
        fn new_with_script(name: &str, body: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("ren-runtime-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            let launchctl = format!(
                "#!/bin/sh\necho \"$*\" >> '{calls}'\n{body}",
                calls = dir.join("calls").display()
            );
            fs::write(dir.join("launchctl"), launchctl).unwrap();
            fs::set_permissions(dir.join("launchctl"), fs::Permissions::from_mode(0o755)).unwrap();
            Self { dir }
        }

        fn new(name: &str, serves: bool) -> Self {
            let dir =
                std::env::temp_dir().join(format!("ren-runtime-{name}-{}", std::process::id()));
            let launch_server = if serves {
                format!(
                    "python3 -c '\nimport http.server, sys\nclass H(http.server.BaseHTTPRequestHandler):\n    def do_GET(self):\n        body = b\"<html>\" if self.path == \"/\" else b\"{{\\\"address\\\":\\\"127.0.0.1:6768\\\"}}\"\n        self.send_response(200)\n        self.send_header(\"Content-Type\", \"text/html\" if self.path == \"/\" else \"application/json\")\n        self.send_header(\"Content-Length\", str(len(body)))\n        self.end_headers()\n        self.wfile.write(body)\n    def log_message(self, *args):\n        pass\nhttp.server.HTTPServer((\"127.0.0.1\", int(sys.argv[1])), H).serve_forever()\n' \"$(cat '{port}')\" >/dev/null 2>&1 </dev/null &\necho $! > '{pid}'\n",
                    port = dir.join("port").display(),
                    pid = dir.join("pid").display()
                )
            } else {
                String::new()
            };
            Self::new_with_script(name, &launch_server)
        }

        fn install(&self) {
            self.install_plist("<plist/>");
        }

        fn install_plist(&self, contents: &str) {
            fs::write(self.dir.join(format!("{LABEL}.plist")), contents).unwrap();
        }

        fn runtime(&self, port: u16) -> Runtime {
            fs::write(self.dir.join("port"), port.to_string()).unwrap();
            Runtime::new(Paths {
                host: None,
                registration: || SMAppServiceStatus::NotRegistered,
                plist: self.dir.join(format!("{LABEL}.plist")),
                port,
                launchctl: self.dir.join("launchctl"),
                uid: 501,
                wait_limit: Duration::from_secs(10),
            })
        }

        fn calls(&self) -> String {
            fs::read_to_string(self.dir.join("calls")).unwrap_or_default()
        }
    }

    #[test]
    fn migration_only_accepts_the_npm_service_for_this_owner_and_state() {
        let fixture = Fixture::new("npm-owner", false);
        let runtime = fixture.runtime(free_port());
        fixture.install_plist(r#"<?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0"><dict>
        <key>Label</key><string>dev.renhq.server</string>
        <key>ProgramArguments</key><array><string>/bin/node</string><string>/npm/renhq/bin/ren.mjs</string><string>up</string></array>
        <key>EnvironmentVariables</key><dict><key>REN_STATE_DIR</key><string>/state</string></dict>
        </dict></plist>"#);
        let checked = |root: &str, state: &str| {
            verified_npm(&runtime.paths.plist, Path::new(root), Path::new(state))
        };
        assert!(checked("/npm/renhq", "/state").is_ok());
        assert!(checked("/other", "/state").is_err());
        assert!(checked("/npm/renhq", "/other").is_err());
        assert_eq!(fixture.calls(), "");
    }

    fn free_port() -> u16 {
        TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port()
    }

    fn missing(code: &'static str, port: u16) -> SetupError {
        SetupError::with_params(
            code,
            format!(
                "ren server isn't running on localhost:{port}. In Terminal, run {INSTALL_COMMAND} (needs Node 22.18+), then {SERVICE_COMMAND}."
            ),
            [
                ("port", port.to_string()),
                ("installCommand", INSTALL_COMMAND.to_string()),
                ("serviceCommand", SERVICE_COMMAND.to_string()),
            ],
        )
    }

    #[test]
    fn parses_port_from_launch_agent_plist_environment_variables() {
        let plist = r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>dev.renhq.server</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/usr/bin</string>
    <key>PORT</key>
    <string>5188</string>
  </dict>
</dict>
</plist>"#;
        assert_eq!(parse_plist_port(plist), Some(5188));
        assert_eq!(parse_plist_port("<plist/>"), None);
        assert_eq!(
            parse_plist_port(
                "<dict><key>PORT</key><string>5188</string><key>EnvironmentVariables</key><dict></dict></dict>"
            ),
            None
        );
        assert_eq!(
            parse_plist_port(
                "<dict><key>EnvironmentVariables</key><dict><key>PORT</key><string>0</string></dict></dict>"
            ),
            None
        );
        assert_eq!(
            parse_plist_port(
                "<dict><key>EnvironmentVariables</key><dict><key>PORT</key><string>not-a-port</string></dict></dict>"
            ),
            None
        );
    }

    fn running_server(manifest: &'static str) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten().take(3) {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let response: &[u8] = if buf.starts_with(b"GET /api/bundle-manifest ") {
                    let _ = stream.write_all(manifest.as_bytes());
                    if manifest.starts_with("HTTP/1.1 200") {
                        break;
                    }
                    continue;
                } else if buf.starts_with(b"GET / ") {
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 6\r\nConnection: close\r\n\r\n<html>"
                } else {
                    b"HTTP/1.1 200 OK\r\nContent-Length: 28\r\nConnection: close\r\n\r\n{\"address\":\"127.0.0.1:6768\"}"
                };
                let _ = stream.write_all(response);
            }
        });
        port
    }

    #[test]
    fn startup_pins_the_configured_local_server_only_without_a_saved_primary() {
        let fixture = Fixture::new("startup", false);
        let file = fixture.dir.join("primary-host");
        let port = running_server("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        fixture.install_plist(&format!(
            "<dict><key>EnvironmentVariables</key><dict><key>PORT</key><string>{port}</string></dict></dict>"
        ));
        let app = app();
        app.manage(Arc::new(fixture.runtime(free_port())));
        let pin = app.state::<ServerPin>();
        let startup = || startup_server(app.handle(), &file);

        fs::write(&file, "invalid").unwrap();
        assert_eq!(startup(), None);
        let stalled = TcpListener::bind("127.0.0.1:0").unwrap();
        let remote =
            primary_host::remote(&format!("https://{}", stalled.local_addr().unwrap())).unwrap();
        primary_host::save(&file, Some(&remote)).unwrap();
        let start = Instant::now();
        assert_eq!(startup(), None);
        assert!(start.elapsed() < Duration::from_secs(2));
        stalled.set_nonblocking(true).unwrap();
        assert!(stalled.accept().is_ok());
        assert_eq!(primary_host::read(&file), Ok(Some(remote)));
        assert!(crate::lock_unpoisoned(&pin.0).is_none());

        primary_host::save(&file, None).unwrap();
        let server = startup().unwrap();
        assert_eq!(server.port(), Some(port));
        assert_eq!(*crate::lock_unpoisoned(&pin.0), Some(server));
        assert_eq!(fixture.calls(), "");
    }

    #[test]
    fn startup_leaves_offline_and_incompatible_servers_to_setup() {
        let fixture = Fixture::new("startup-fallback", false);
        fixture.install();
        let incompatible =
            running_server("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"minNativeApi\":999}");
        for port in [free_port(), incompatible] {
            let app = app();
            app.manage(Arc::new(fixture.runtime(port)));
            assert_eq!(
                startup_server(app.handle(), &fixture.dir.join("primary-host")),
                None
            );
            assert!(crate::lock_unpoisoned(&app.state::<ServerPin>().0).is_none());
        }
        assert_eq!(fixture.calls(), "");
    }

    #[test]
    fn incompatible_server_does_not_trigger_kickstart() {
        let fixture = Fixture::new("incompatible", false);
        fixture.install();
        let port =
            running_server("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"minNativeApi\":999}");
        assert_eq!(
            fixture.runtime(port).ensure().unwrap_err().code,
            "native_update_required"
        );
        assert_eq!(fixture.calls(), "");
    }

    #[test]
    fn checking_a_switch_back_to_this_mac_never_starts_a_service() {
        let fixture = Fixture::new("switch-local", false);
        fixture.install();
        let runtime = fixture.runtime(free_port());
        assert!(tauri::async_runtime::block_on(runtime.probe_local()).is_err());
        assert_eq!(fixture.calls(), "");
    }

    #[test]
    fn saved_remote_never_starts_local_services_and_only_clears_after_local_success() {
        let app = app();
        let pin = ServerPin::default();
        let fixture = Fixture::new_with_script("remote", "exit 1");
        let file = fixture.dir.join("primary-host");
        let remote = primary_host::remote(&format!("https://127.0.0.1:{}", free_port())).unwrap();
        primary_host::save(&file, Some(&remote)).unwrap();
        let attach = |port, use_local| {
            tauri::async_runtime::block_on(attach_host(
                app.handle(),
                &file,
                use_local,
                &Arc::new(fixture.runtime(port)),
                &pin,
            ))
        };
        fixture.install();
        let port = free_port();
        let err = attach(port, false).unwrap_err();
        assert_eq!(err.params.unwrap()["primaryHost"], "127.0.0.1");
        assert_eq!(fixture.calls(), "");
        assert_eq!(
            attach(port, true).unwrap_err().code,
            "local_server_kickstart_failed"
        );
        assert_eq!(primary_host::read(&file), Ok(Some(remote)));
        let running = running_server("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        assert_eq!(attach(running, true).unwrap(), Runtime::url_for(running));
        assert_eq!(primary_host::read(&file), Ok(None));
    }

    #[test]
    fn attaches_to_a_server_that_is_already_running_without_a_launch_agent() {
        let fixture = Fixture::new("attach", true);
        let port = running_server("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        assert_eq!(
            fixture.runtime(port).ensure().unwrap().as_str(),
            format!("http://127.0.0.1:{port}/")
        );
        assert_eq!(fixture.calls(), "");
    }

    #[test]
    fn uses_port_from_launch_agent_plist_when_configured() {
        let fixture = Fixture::new("plist-port", true);
        let fallback_port = free_port();
        let plist_port = free_port();
        fixture.install_plist(&format!(
            "<plist><dict><key>EnvironmentVariables</key><dict><key>PORT</key><string>{plist_port}</string></dict></dict></plist>"
        ));
        let runtime = fixture.runtime(fallback_port);
        fs::write(fixture.dir.join("port"), plist_port.to_string()).unwrap();
        assert_eq!(
            runtime.ensure().unwrap().as_str(),
            format!("http://127.0.0.1:{plist_port}/")
        );
        assert_eq!(fixture.calls(), format!("kickstart gui/501/{LABEL}\n"));
    }

    #[test]
    fn kickstarts_the_installed_launch_agent_and_waits_for_its_server() {
        let fixture = Fixture::new("kickstart", true);
        fixture.install();
        let port = free_port();
        assert_eq!(
            fixture.runtime(port).ensure().unwrap().as_str(),
            format!("http://127.0.0.1:{port}/")
        );
        assert_eq!(fixture.calls(), format!("kickstart gui/501/{LABEL}\n"));
    }

    #[test]
    fn managed_startup_waits_for_the_enabled_agent_unless_recovery_is_required() {
        let fixture = Fixture::new("managed", true);
        let port = free_port();
        let mut runtime = fixture.runtime(port);
        let mut host = Host::standard().unwrap();
        host.state.clone_from(&fixture.dir);
        host.dir = fixture.dir.join("runtimes");
        fs::create_dir(&host.dir).unwrap();
        host.claim("1.0.0", &Value::Null).unwrap();
        runtime.paths.host = Some(host);
        assert_eq!(runtime.ensure().unwrap_err().code, "host_stopped");
        runtime.paths.registration = || SMAppServiceStatus::RequiresApproval;
        assert_eq!(runtime.ensure().unwrap_err().code, "host_approval");

        runtime.paths.registration = || SMAppServiceStatus::Enabled;
        let pending = fixture.dir.join("pending-update.json");
        fs::write(&pending, r#"{"state":"failed"}"#).unwrap();
        assert_eq!(runtime.ensure().unwrap_err().code, "host_stopped");
        assert_eq!(fixture.calls(), "");

        fs::remove_file(pending).unwrap();
        assert_eq!(runtime.ensure().unwrap().port(), Some(port));
        assert_eq!(fixture.calls(), format!("kickstart gui/501/{AGENT}\n"));
    }

    #[test]
    fn fails_immediately_when_launchctl_kickstart_exits_nonzero() {
        let fixture = Fixture::new_with_script("kickstart-fail", "exit 113\n");
        fixture.install();
        let port = free_port();
        let runtime = fixture.runtime(port);
        let started = Instant::now();
        assert_eq!(
            runtime.ensure(),
            Err(missing("local_server_kickstart_failed", port))
        );
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "kickstart failure should not spin for wait_limit ({:?})",
            started.elapsed()
        );
        assert_eq!(fixture.calls(), format!("kickstart gui/501/{LABEL}\n"));
    }

    #[test]
    fn explains_a_missing_server_without_a_launch_agent() {
        let fixture = Fixture::new("missing", true);
        let port = free_port();
        assert_eq!(
            fixture.runtime(port).ensure(),
            Err(missing("local_server_not_installed", port))
        );
        assert_eq!(fixture.calls(), "");
    }

    #[test]
    fn gives_up_when_the_launch_agent_never_answers() {
        let fixture = Fixture::new("silent", false);
        fixture.install();
        let port = free_port();
        let mut runtime = fixture.runtime(port);
        runtime.paths.wait_limit = Duration::from_millis(600);
        let started = Instant::now();
        assert_eq!(runtime.ensure(), Err(missing("local_server_timeout", port)));
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(fixture.calls(), format!("kickstart gui/501/{LABEL}\n"));
    }

    #[test]
    fn parse_plist_port_handles_boundaries_nesting_and_malformed_xml() {
        for bad in [
            "+5173",
            "-1",
            "0",
            "65536",
            "99999999999999999999",
            "",
            "5173a",
            "5173\0",
        ] {
            let plist = format!(
                "<plist><dict><key>EnvironmentVariables</key><dict><key>PORT</key><string>{bad}</string></dict></dict></plist>"
            );
            assert_eq!(parse_plist_port(&plist), None, "expected None for {bad:?}");
        }

        let deep = format!(
            "<key>EnvironmentVariables</key>{}{}",
            "<dict>".repeat(4_000),
            "</dict>".repeat(4_000)
        );
        assert_eq!(parse_plist_port(&deep), None);

        for malformed in [
            "<dict><key>EnvironmentVariables</key><dict><key>A</key><string>1</string></dict><key>PORT</key><string>5173</string></dict>",
            "<dict><key>EnvironmentVariables</key><dict/><key>PORT</key><string>5173</string></dict>",
            "<dict><key>EnvironmentVariables</key><dict><key>PORT</key><string>5173</string>",
        ] {
            assert_eq!(parse_plist_port(malformed), None, "{malformed}");
        }

        for boundary_port in [1u16, 80, 443, 5173, u16::MAX] {
            let xml = format!(
                "<plist><dict><key>SUB</key><dict><key>A</key><string>1</string></dict><key>EnvironmentVariables</key>\n<dict><key>SUB</key><dict><key>A</key><string>1</string></dict><key>PORT</key>\t<string> {boundary_port}\n</string></dict></dict></plist>"
            );
            assert_eq!(parse_plist_port(&xml), Some(boundary_port));
            let parsed = Url::parse(&Runtime::url_for(boundary_port)).unwrap();
            assert_eq!(parsed.scheme(), "http");
            assert_eq!(parsed.host_str(), Some("127.0.0.1"));
            assert_eq!(parsed.port_or_known_default(), Some(boundary_port));
        }
    }

    fn assert_port_helpers(port_num: u16, rng: &mut crate::tests::FuzzRng) {
        let url_str = Runtime::url_for(port_num);
        let parsed = Url::parse(&url_str).unwrap();
        assert_eq!(parsed.scheme(), "http");
        assert_eq!(parsed.host_str(), Some("127.0.0.1"));
        assert_eq!(parsed.port_or_known_default(), Some(port_num));

        let code = *rng.choose(&[
            "local_server_not_installed",
            "local_server_kickstart_failed",
            "local_server_timeout",
        ]);
        let err = Runtime::missing_error(code, port_num);
        assert_eq!(err.code, code);
        assert!(err.message.contains(&format!("localhost:{port_num}")));
        assert_eq!(
            err.params
                .as_ref()
                .and_then(|params| params.get("port"))
                .map(String::as_str),
            Some(port_num.to_string().as_str())
        );
    }

    const PLIST_FRAGMENTS: &[&str] = &[
        "<plist>",
        "</plist>",
        "<dict>",
        "</dict>",
        "<dict/>",
        "<key>EnvironmentVariables</key>",
        "<key>PORT</key>",
        "<key>OTHER</key>",
        "<string>",
        "</string>",
        "5173",
        "0",
        "+5173",
        "65535",
        "65536",
        " \t\r\n ",
        "日本語",
        "🚀",
        "\0",
    ];

    #[test]
    fn fuzz_parse_plist_port_url_for_and_missing_error() {
        let mut rng = crate::tests::FuzzRng::new(0x5275_6e74_696d_0001);
        let mut valid_hits = 0usize;
        let mut none_hits = 0usize;

        for _ in 0..500 {
            match rng.next_usize(5) {
                0 => {
                    let port_num =
                        u16::try_from(1 + rng.next_usize(usize::from(u16::MAX))).unwrap();
                    let pad_l = rng.choose(&["", " ", "\n\t"]);
                    let pad_r = rng.choose(&["", " ", "\r\n"]);
                    let nested = if rng.next_bool() {
                        "<key>SUB</key><dict><key>PORT</key><string>9999</string></dict>"
                    } else {
                        ""
                    };
                    let xml = format!(
                        "<?xml version=\"1.0\"?><plist><dict>{nested}<key>EnvironmentVariables</key>{pad_l}<dict>{nested}<key>PORT</key>{pad_r}<string>{pad_l}{port_num}{pad_r}</string></dict></dict></plist>"
                    );
                    assert_eq!(parse_plist_port(&xml), Some(port_num));
                    let nested_only = "<dict><key>EnvironmentVariables</key><dict><key>SUB</key><dict><key>PORT</key><string>9999</string></dict></dict></dict>";
                    assert_eq!(parse_plist_port(nested_only), None);
                    assert_port_helpers(port_num, &mut rng);
                    valid_hits += 1;
                }
                1 => {
                    let bad_port = match rng.next_usize(5) {
                        0 => "0".to_string(),
                        1 => format!("+{}", 1 + rng.next_usize(60_000)),
                        2 => format!("-{}", 1 + rng.next_usize(60_000)),
                        3 => format!("{}", 65_536 + rng.next_usize(100_000)),
                        _ => String::from_utf8_lossy(&rng.next_bytes(16)).into_owned(),
                    };
                    let xml = format!(
                        "<dict><key>EnvironmentVariables</key><dict><key>PORT</key><string>{bad_port}</string></dict></dict>"
                    );
                    if let Some(port) = parse_plist_port(&xml) {
                        assert!(port > 0);
                        valid_hits += 1;
                    } else {
                        none_hits += 1;
                    }
                }
                2 => {
                    let count = rng.next_usize(24);
                    let mut xml = String::new();
                    for _ in 0..count {
                        xml.push_str(rng.choose(PLIST_FRAGMENTS));
                    }
                    if let Some(port) = parse_plist_port(&xml) {
                        assert!(port > 0);
                        valid_hits += 1;
                    } else {
                        none_hits += 1;
                    }
                }
                3 => {
                    let port_num =
                        u16::try_from(1 + rng.next_usize(usize::from(u16::MAX))).unwrap();
                    let xml = format!(
                        "<dict><key>EnvironmentVariables</key><dict><key>A</key><string>1</string></dict><key>PORT</key><string>{port_num}</string></dict>"
                    );
                    assert_eq!(parse_plist_port(&xml), None);
                    none_hits += 1;
                }
                _ => {
                    let raw = rng.next_bytes(128);
                    let xml = String::from_utf8_lossy(&raw);
                    if let Some(port) = parse_plist_port(&xml) {
                        assert!(port > 0);
                        valid_hits += 1;
                    } else {
                        none_hits += 1;
                    }
                }
            }
        }

        assert!(valid_hits > 60);
        assert!(none_hits > 150);
    }
}
