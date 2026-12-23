use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::thread::sleep;
use std::time::{Duration, Instant};

use crate::probe::probe;

const LABEL: &str = "dev.renhq.server";

pub struct Paths {
    pub plist: PathBuf,
    pub port: u16,
    pub launchctl: PathBuf,
    pub uid: u32,
    pub wait_limit: Duration,
}

impl Paths {
    pub fn standard() -> Self {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/"));
        Self {
            plist: home
                .join("Library/LaunchAgents")
                .join(format!("{LABEL}.plist")),
            port: 5173,
            launchctl: PathBuf::from("/bin/launchctl"),
            uid: unsafe { libc::getuid() },
            wait_limit: Duration::from_secs(15),
        }
    }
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

    fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.paths.port)
    }

    fn healthy(&self) -> bool {
        tauri::async_runtime::block_on(probe(&self.url(), Duration::from_secs(2))).is_ok()
    }

    pub fn ensure(&self) -> Result<String, String> {
        let _gate = self.gate.lock().unwrap();
        if self.healthy() {
            return Ok(self.url());
        }
        if self.paths.plist.is_file() && self.kickstart() {
            let deadline = Instant::now() + self.paths.wait_limit;
            while Instant::now() < deadline {
                sleep(Duration::from_millis(250));
                if self.healthy() {
                    return Ok(self.url());
                }
            }
        }
        Err(format!(
            "ren's server isn't running on localhost:{}. In Terminal, run npm install --global renhq (needs Node 22.16+), then ren service install.",
            self.paths.port
        ))
    }

    fn kickstart(&self) -> bool {
        Command::new(&self.paths.launchctl)
            .args(["kickstart", &format!("gui/{}/{LABEL}", self.paths.uid)])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::os::unix::fs::PermissionsExt;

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
        fn new(name: &str, serves: bool) -> Self {
            let dir =
                std::env::temp_dir().join(format!("ren-runtime-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            let server = if serves {
                format!(
                    "python3 -c '\nimport http.server, sys\nclass H(http.server.BaseHTTPRequestHandler):\n    def do_GET(self):\n        body = b\"<html>\" if self.path == \"/\" else b\"{{\\\"address\\\":\\\"127.0.0.1:6768\\\"}}\"\n        self.send_response(200)\n        self.send_header(\"Content-Type\", \"text/html\" if self.path == \"/\" else \"application/json\")\n        self.send_header(\"Content-Length\", str(len(body)))\n        self.end_headers()\n        self.wfile.write(body)\n    def log_message(self, *args):\n        pass\nhttp.server.HTTPServer((\"127.0.0.1\", int(sys.argv[1])), H).serve_forever()\n' \"$(cat '{port}')\" >/dev/null 2>&1 </dev/null &\necho $! > '{pid}'\n",
                    port = dir.join("port").display(),
                    pid = dir.join("pid").display()
                )
            } else {
                String::new()
            };
            let launchctl = format!(
                "#!/bin/sh\necho \"$*\" >> '{calls}'\n{server}",
                calls = dir.join("calls").display()
            );
            fs::write(dir.join("launchctl"), launchctl).unwrap();
            fs::set_permissions(dir.join("launchctl"), fs::Permissions::from_mode(0o755)).unwrap();
            Self { dir }
        }

        fn install(&self) {
            fs::write(self.dir.join(format!("{LABEL}.plist")), "<plist/>").unwrap();
        }

        fn runtime(&self, port: u16) -> Runtime {
            fs::write(self.dir.join("port"), port.to_string()).unwrap();
            Runtime::new(Paths {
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

    fn free_port() -> u16 {
        TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port()
    }

    fn missing(port: u16) -> String {
        format!(
            "ren's server isn't running on localhost:{port}. In Terminal, run npm install --global renhq (needs Node 22.16+), then ren service install."
        )
    }

    #[test]
    fn attaches_to_a_server_that_is_already_running() {
        let fixture = Fixture::new("attach", true);
        fixture.install();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let response: &[u8] = if buf.starts_with(b"GET / ") {
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 6\r\nConnection: close\r\n\r\n<html>"
                } else {
                    b"HTTP/1.1 200 OK\r\nContent-Length: 28\r\nConnection: close\r\n\r\n{\"address\":\"127.0.0.1:6768\"}"
                };
                let _ = stream.write_all(response);
            }
        });
        assert_eq!(
            fixture.runtime(port).ensure(),
            Ok(format!("http://127.0.0.1:{port}"))
        );
        assert_eq!(fixture.calls(), "");
    }

    #[test]
    fn kickstarts_the_installed_launch_agent_and_waits_for_its_server() {
        let fixture = Fixture::new("kickstart", true);
        fixture.install();
        let port = free_port();
        assert_eq!(
            fixture.runtime(port).ensure(),
            Ok(format!("http://127.0.0.1:{port}"))
        );
        assert_eq!(fixture.calls(), format!("kickstart gui/501/{LABEL}\n"));
    }

    #[test]
    fn explains_a_missing_server_without_a_launch_agent() {
        let fixture = Fixture::new("missing", true);
        let port = free_port();
        assert_eq!(fixture.runtime(port).ensure(), Err(missing(port)));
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
        assert_eq!(runtime.ensure(), Err(missing(port)));
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(fixture.calls(), format!("kickstart gui/501/{LABEL}\n"));
    }
}
