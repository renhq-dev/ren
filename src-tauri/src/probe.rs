#![forbid(unsafe_code)]

use std::collections::BTreeMap;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::OnceLock;
use std::time::Duration;

use serde::Serialize;
use tauri::Url;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SetupError {
    pub code: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<BTreeMap<String, String>>,
}

impl SetupError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            params: None,
        }
    }

    pub fn with_params<I, K, V>(code: &'static str, message: impl Into<String>, params: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<String>,
        V: Into<String>,
    {
        let map: BTreeMap<String, String> = params
            .into_iter()
            .map(|(k, v)| (k.into(), v.into()))
            .collect();
        Self {
            code,
            message: message.into(),
            params: (!map.is_empty()).then_some(map),
        }
    }
}

pub fn is_daemon_info(body: &[u8]) -> bool {
    serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .and_then(|value| {
            value
                .get("address")
                .and_then(serde_json::Value::as_str)
                .map(|address| !address.is_empty())
        })
        .unwrap_or(false)
}

pub fn allows_plain_http(host: &str) -> bool {
    let unbracketed = host
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .filter(|inner| !inner.is_empty());
    if unbracketed
        .or_else(|| (!host.contains(['[', ']'])).then_some(host))
        .and_then(|raw| raw.parse::<Ipv6Addr>().ok())
        .is_some_and(|ip| ip.is_loopback())
    {
        return true;
    }
    match host.parse::<Ipv4Addr>() {
        Ok(ip) => {
            let [a, b, ..] = ip.octets();
            ip.octets() == [127, 0, 0, 1]
                || a == 10
                || (a == 192 && b == 168)
                || (a == 172 && (16..=31).contains(&b))
                || (a == 100 && (64..=127).contains(&b))
        }
        Err(_) => {
            host.eq_ignore_ascii_case("localhost")
                || host.rsplit_once('.').is_some_and(|(prefix, tld)| {
                    !prefix.is_empty()
                        && tld.eq_ignore_ascii_case("local")
                        && prefix.split('.').all(|label| {
                            !label.is_empty()
                                && label
                                    .bytes()
                                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                        })
                })
        }
    }
}

pub fn daemon_url(server: &str) -> Result<Url, SetupError> {
    let base = Url::parse(server).map_err(|_| {
        SetupError::with_params(
            "invalid_address",
            format!("{server} isn't a valid address."),
            [("server", server)],
        )
    })?;
    if !matches!(base.scheme(), "http" | "https") || base.host_str().is_none() {
        return Err(SetupError::with_params(
            "invalid_scheme",
            format!("{server} isn't an http or https address."),
            [("server", server)],
        ));
    }
    if !base.username().is_empty() || base.password().is_some() {
        return Err(SetupError::with_params(
            "invalid_address",
            format!("{server} isn't a valid address."),
            [("server", server)],
        ));
    }
    if base.scheme() == "http" && !base.host_str().is_some_and(allows_plain_http) {
        return Err(SetupError::new(
            "https_required",
            "Use https:// for Tailscale or remote addresses.",
        ));
    }
    base.join("/api/daemon").map_err(|_| {
        SetupError::with_params(
            "invalid_address",
            format!("{server} isn't a valid address."),
            [("server", server)],
        )
    })
}

#[expect(deprecated)]
fn install_crypto() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

pub(crate) fn no_redirect_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            install_crypto();
            reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|err| err.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

pub fn is_html(content_type: Option<&str>) -> bool {
    content_type.is_some_and(|value| {
        value
            .trim_start()
            .to_ascii_lowercase()
            .starts_with("text/html")
    })
}

pub async fn probe(server: &str, timeout: Duration) -> Result<Url, SetupError> {
    let target = daemon_url(server)?;
    let host = target.host_str().unwrap_or(server).to_string();
    let unreachable = || {
        SetupError::with_params(
            "unreachable",
            format!("Couldn't reach {host}."),
            [("host", host.as_str())],
        )
    };
    let not_ren = || {
        SetupError::with_params(
            "not_ren_server",
            format!("{host} isn't running ren."),
            [("host", host.as_str())],
        )
    };
    let http_status = |code: u16| {
        SetupError::with_params(
            "http_status",
            format!("{host} answered {code}."),
            [("host", host.clone()), ("status", code.to_string())],
        )
    };
    let client = no_redirect_client().map_err(|detail| {
        SetupError::with_params("client_init_failed", detail.clone(), [("detail", detail)])
    })?;
    let page = target.join("/").map_err(|_| {
        SetupError::with_params(
            "invalid_address",
            format!("{server} isn't a valid address."),
            [("server", server)],
        )
    })?;
    let response = client
        .get(target)
        .timeout(timeout)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|_| unreachable())?;
    let status = response.status();
    if !status.is_success() {
        return Err(http_status(status.as_u16()));
    }
    let body = response.bytes().await.map_err(|_| unreachable())?;
    if !is_daemon_info(&body) {
        return Err(not_ren());
    }
    let response = client
        .get(page.clone())
        .timeout(timeout)
        .header("Accept", "text/html")
        .send()
        .await
        .map_err(|_| unreachable())?;
    let status = response.status();
    if status.is_redirection() {
        return Err(SetupError::with_params(
            "redirect_blocked",
            format!("{host} redirects away from ren."),
            [("host", host.as_str())],
        ));
    }
    if !status.is_success() {
        return Err(http_status(status.as_u16()));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok());
    if is_html(content_type) {
        Ok(page)
    } else {
        Err(not_ren())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn serve(responses: &[&'static str]) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let responses = responses.to_vec();
        std::thread::spawn(move || {
            for response in responses {
                let Ok((mut stream, _)) = listener.accept() else {
                    return;
                };
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                stream.write_all(response.as_bytes()).unwrap();
            }
        });
        format!("http://{addr}")
    }

    const DAEMON_INFO: &str = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 28\r\nConnection: close\r\n\r\n{\"address\":\"127.0.0.1:6768\"}";

    fn run(server: &str) -> Result<Url, SetupError> {
        tauri::async_runtime::block_on(probe(server, Duration::from_secs(2)))
    }

    #[test]
    fn recognizes_daemon_info() {
        assert!(is_daemon_info(br#"{"address":"127.0.0.1:6768"}"#));
        assert!(!is_daemon_info(br#"{"address":""}"#));
        assert!(!is_daemon_info(br#"{"address":6768}"#));
        assert!(!is_daemon_info(b"<!doctype html>"));
        assert!(!is_daemon_info(b"[]"));
        assert!(!is_daemon_info(br#"{"address":"127.0.0.1"#));
        let deep_open = "[".repeat(256) + &"]".repeat(256);
        assert!(!is_daemon_info(deep_open.as_bytes()));
        let oversized = format!("{{\"address\":\"{}\"}}", "a".repeat(65_536));
        assert!(is_daemon_info(oversized.as_bytes()));
        let oversized_bad = format!("{{\"other\":\"{}\"}}", "a".repeat(65_536));
        assert!(!is_daemon_info(oversized_bad.as_bytes()));
    }

    #[test]
    fn builds_the_daemon_url_from_any_server_path() {
        assert_eq!(
            daemon_url("https://mac.tail1234.ts.net:5173")
                .unwrap()
                .as_str(),
            "https://mac.tail1234.ts.net:5173/api/daemon"
        );
        assert_eq!(
            daemon_url("http://127.0.0.1:5173/x/").unwrap().as_str(),
            "http://127.0.0.1:5173/api/daemon"
        );
        assert_eq!(
            daemon_url("http://[::1]:5173/x/").unwrap().as_str(),
            "http://[::1]:5173/api/daemon"
        );
        assert_eq!(
            daemon_url("http://10.0.4.2:5173").unwrap().as_str(),
            "http://10.0.4.2:5173/api/daemon"
        );
        assert!(daemon_url("ftp://mac").is_err());
        assert!(daemon_url("mac:5173").is_err());
    }

    #[test]
    fn plain_http_reaches_only_local_and_private_hosts() {
        for server in [
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://[::1]:5173",
            "http://[0:0:0:0:0:0:0:1]:5173",
            "http://studio.local:5173",
            "http://sub.studio-1.LOCAL:5173",
            "http://10.1.2.3",
            "http://192.168.1.20:5173",
            "http://172.16.0.1",
            "http://172.31.255.255",
            "http://100.64.0.1",
            "http://100.127.9.9:5173",
            "https://mac.tail1234.ts.net:5173",
            "https://example.com",
        ] {
            assert!(daemon_url(server).is_ok(), "{server}");
        }
        for server in [
            "http://mac.tail1234.ts.net:5173",
            "http://example.com",
            "http://0.0.0.0",
            "http://8.8.8.8",
            "http://127.0.0.2:5173",
            "http://169.254.1.1",
            "http://172.15.255.255",
            "http://172.32.0.1",
            "http://100.63.255.255",
            "http://100.128.0.1",
            "http://192.169.0.1",
            "http://[::2]:5173",
            "http://[fe80::1]:5173",
            "http://[fc00::1]:5173",
            "http://[fd00::1]:5173",
            "http://[2001:db8::1]:5173",
            "http://[::ffff:127.0.0.1]:5173",
            "http://[::ffff:10.0.0.1]:5173",
            "http://localhost.example.com",
        ] {
            assert_eq!(
                daemon_url(server),
                Err(SetupError::new(
                    "https_required",
                    "Use https:// for Tailscale or remote addresses.",
                )),
                "{server}"
            );
        }
        assert!(allows_plain_http("LOCALHOST"));
        assert!(allows_plain_http("studio.LOCAL"));
        assert!(allows_plain_http("::1"));
        assert!(allows_plain_http("[::1]"));
        assert!(!allows_plain_http("[::1"));
        assert!(!allows_plain_http("local"));
        assert!(!allows_plain_http(".local"));
    }

    #[test]
    fn accepts_a_ren_server() {
        let server = serve(&[
            DAEMON_INFO,
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: 6\r\nConnection: close\r\n\r\n<html>",
        ]);
        assert_eq!(run(&server).unwrap().as_str(), format!("{server}/"));
    }

    #[test]
    fn rejects_a_server_that_redirects_its_page_elsewhere() {
        let server = serve(&[
            DAEMON_INFO,
            "HTTP/1.1 302 Found\r\nLocation: https://evil.example/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ]);
        assert_eq!(
            run(&server),
            Err(SetupError::with_params(
                "redirect_blocked",
                "127.0.0.1 redirects away from ren.",
                [("host", "127.0.0.1")],
            ))
        );
    }

    #[test]
    fn rejects_a_server_whose_page_isnt_html() {
        let server = serve(&[
            DAEMON_INFO,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
        ]);
        assert_eq!(
            run(&server),
            Err(SetupError::with_params(
                "not_ren_server",
                "127.0.0.1 isn't running ren.",
                [("host", "127.0.0.1")],
            ))
        );
        let missing = serve(&[
            DAEMON_INFO,
            "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ]);
        assert_eq!(
            run(&missing),
            Err(SetupError::with_params(
                "http_status",
                "127.0.0.1 answered 404.",
                [("host", "127.0.0.1"), ("status", "404")],
            ))
        );
    }

    #[test]
    fn rejects_other_servers() {
        let html =
            serve(&["HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\n<html>"]);
        assert_eq!(
            run(&html),
            Err(SetupError::with_params(
                "not_ren_server",
                "127.0.0.1 isn't running ren.",
                [("host", "127.0.0.1")],
            ))
        );
        let forbidden =
            serve(&["HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"]);
        assert_eq!(
            run(&forbidden),
            Err(SetupError::with_params(
                "http_status",
                "127.0.0.1 answered 403.",
                [("host", "127.0.0.1"), ("status", "403")],
            ))
        );
    }

    #[test]
    fn reports_an_unreachable_server() {
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        assert_eq!(
            run(&format!("http://127.0.0.1:{port}")),
            Err(SetupError::with_params(
                "unreachable",
                "Couldn't reach 127.0.0.1.",
                [("host", "127.0.0.1")],
            ))
        );
    }

    #[test]
    fn daemon_url_rejects_userinfo_and_allows_plain_http_rejects_malformed_mdns() {
        for with_userinfo in [
            "http://user:pass@127.0.0.1:5173",
            "http://user@127.0.0.1:5173",
            "http://user:@127.0.0.1:5173",
            "http://:pass@127.0.0.1:5173",
            "http://a%40b:c@127.0.0.1:5173",
            "https://user:pass@mac.tail1234.ts.net:5173",
            "https://user@example.com",
            "http://127.0.0.1:99999",
        ] {
            assert_eq!(
                daemon_url(with_userinfo).unwrap_err().code,
                "invalid_address",
                "{with_userinfo}"
            );
        }
        for bad_scheme in [
            "javascript:alert(1)",
            "data:text/html,hi",
            "file:///etc/hosts",
            "ws://127.0.0.1:5173",
            "tauri://localhost",
            "about:blank",
        ] {
            assert_eq!(
                daemon_url(bad_scheme).unwrap_err().code,
                "invalid_scheme",
                "{bad_scheme}"
            );
        }
        assert_eq!(
            daemon_url("http://127.0.0.1:5173/../../other?q=1#frag")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:5173/api/daemon"
        );
        for bad_mdns in [
            "",
            "..local",
            "a..local",
            ".a.local",
            "user@host.local",
            "a/b.local",
            "a b.local",
        ] {
            assert!(!allows_plain_http(bad_mdns), "{bad_mdns}");
        }
    }
}
