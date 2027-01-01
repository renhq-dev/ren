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
pub(crate) fn install_crypto() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

pub(crate) fn with_network_timeouts(builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    network_timeouts(builder, Duration::from_mins(1))
}

fn network_timeouts(builder: reqwest::ClientBuilder, idle: Duration) -> reqwest::ClientBuilder {
    builder
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(idle)
}

pub(crate) fn no_redirect_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            install_crypto();
            with_network_timeouts(reqwest::Client::builder())
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|err| err.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

const MAX_DAEMON_INFO_BYTES: usize = 64 * 1024;

async fn read_metadata(mut response: reqwest::Response) -> reqwest::Result<Option<Vec<u8>>> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if body.len().saturating_add(chunk.len()) > MAX_DAEMON_INFO_BYTES {
            return Ok(None);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(Some(body))
}

pub(crate) async fn bundle_manifest(
    client: &reqwest::Client,
    page: &Url,
    timeout: Duration,
) -> Option<serde_json::Value> {
    let response = client
        .get(page.join("/api/bundle-manifest").ok()?)
        .timeout(timeout)
        .header("Accept", "application/json")
        .send()
        .await
        .ok()?;
    if response.status() != reqwest::StatusCode::OK {
        return None;
    }
    serde_json::from_slice(&read_metadata(response).await.ok()??).ok()
}

pub fn is_html(content_type: Option<&str>) -> bool {
    content_type.is_some_and(|value| {
        value
            .split(';')
            .next()
            .is_some_and(|media_type| media_type.trim().eq_ignore_ascii_case("text/html"))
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
    let body = read_metadata(response)
        .await
        .map_err(|_| unreachable())?
        .ok_or_else(not_ren)?;
    if !is_daemon_info(&body) {
        return Err(not_ren());
    }
    if let Some(manifest) = bundle_manifest(client, &page, timeout).await
        && let Some(floor) = manifest["minNativeApi"].as_u64()
        && floor > u64::from(crate::navigation::APP_NATIVE_API)
    {
        let params = [("url", page.as_str()), ("host", host.as_str())]
            .into_iter()
            .chain(
                manifest["appVersion"]
                    .as_str()
                    .map(|version| ("appVersion", version)),
            );
        return Err(SetupError::with_params(
            "native_update_required",
            format!("{host} requires a newer ren client."),
            params,
        ));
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
    fn a_connected_server_cannot_stall_downloads_indefinitely() {
        install_crypto();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        tauri::async_runtime::block_on(async {
            let client = network_timeouts(
                reqwest::Client::builder().no_proxy(),
                Duration::from_millis(100),
            )
            .build()
            .unwrap();
            let err = tokio::time::timeout(Duration::from_secs(5), client.get(url).send())
                .await
                .expect("stalled waiting for response headers")
                .unwrap_err();
            assert!(err.is_timeout(), "{err}");
        });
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

    const MISSING: &str =
        "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    const HTML: &str = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: 6\r\nConnection: close\r\n\r\n<html>";

    #[test]
    fn accepts_compatible_or_missing_manifests() {
        for manifest in [
            MISSING,
            "HTTP/1.1 302 Found\r\nLocation: /elsewhere\r\nConnection: close\r\n\r\n",
            HTML,
            "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"minNativeApi\":1}",
        ] {
            let server = serve(&[DAEMON_INFO, manifest, HTML]);
            assert_eq!(run(&server).unwrap().as_str(), format!("{server}/"));
        }
    }

    #[test]
    fn rejects_incompatible_bundles_before_loading_the_page() {
        let server = serve(&[
            DAEMON_INFO,
            "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"minNativeApi\":999,\"appVersion\":\"2.0.0\"}",
        ]);
        let err = run(&server).unwrap_err();
        assert_eq!(err.code, "native_update_required");
        let params = err.params.unwrap();
        assert_eq!(params["url"], format!("{server}/"));
        assert_eq!(params["host"], "127.0.0.1");
        assert_eq!(params["appVersion"], "2.0.0");
    }

    #[test]
    fn rejects_a_server_that_redirects_its_page_elsewhere() {
        let server = serve(&[
            DAEMON_INFO,
            MISSING,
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
            MISSING,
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
            MISSING,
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

    fn oracle_allows_plain_http(host: &str) -> bool {
        let stripped = host
            .strip_prefix('[')
            .and_then(|rest| rest.strip_suffix(']'))
            .filter(|inner| !inner.is_empty());
        if let Some(ip) = stripped
            .or_else(|| (!host.contains(['[', ']'])).then_some(host))
            .and_then(|raw| raw.parse::<Ipv6Addr>().ok())
        {
            return ip == Ipv6Addr::LOCALHOST;
        }
        if let Ok(ip) = host.parse::<Ipv4Addr>() {
            let [a, b, c, d] = ip.octets();
            return (a, b, c, d) == (127, 0, 0, 1)
                || a == 10
                || (a == 192 && b == 168)
                || (a == 172 && (16..=31).contains(&b))
                || (a == 100 && (64..=127).contains(&b));
        }
        if host.eq_ignore_ascii_case("localhost") {
            return true;
        }
        let Some((prefix, tld)) = host.rsplit_once('.') else {
            return false;
        };
        !prefix.is_empty()
            && tld.eq_ignore_ascii_case("local")
            && prefix.split('.').all(|label| {
                !label.is_empty()
                    && label
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
    }

    fn fuzz_probe_host(rng: &mut crate::tests::FuzzRng) -> String {
        const FIXED_HOSTS: &[&str] = &[
            "localhost",
            "LOCALHOST",
            "127.0.0.1",
            "127.0.0.2",
            "127.1",
            "0.0.0.0",
            "8.8.8.8",
            "1.1.1.1",
            "10.0.0.1",
            "172.15.255.255",
            "172.16.0.1",
            "172.31.255.255",
            "172.32.0.1",
            "192.168.0.1",
            "192.169.0.1",
            "100.63.255.255",
            "100.64.0.1",
            "100.127.255.255",
            "100.128.0.1",
            "169.254.1.1",
            "[::1]",
            "[0:0:0:0:0:0:0:1]",
            "::1",
            "[::2]",
            "[::ffff:127.0.0.1]",
            "[::ffff:10.0.0.1]",
            "[fe80::1]",
            "[fc00::1]",
            "[fd00::1]",
            "[2001:db8::1]",
            "[::1",
            "studio.local",
            "sub.studio-1.LOCAL",
            ".local",
            "..local",
            "a..local",
            "local",
            "localhost.example.com",
            "mac.tail1234.ts.net",
            "example.com",
            "user@studio.local",
            "",
        ];
        match rng.next_usize(3) {
            0 => (*rng.choose(FIXED_HOSTS)).to_string(),
            1 => format!(
                "{}.{}.{}.{}",
                rng.next_u8(),
                rng.next_u8(),
                rng.next_u8(),
                rng.next_u8()
            ),
            _ => {
                let bytes = rng.next_bytes(32);
                String::from_utf8_lossy(&bytes).into_owned()
            }
        }
    }

    #[test]
    fn fuzz_daemon_url_and_allows_plain_http() {
        const SCHEMES: &[&str] = &[
            "http://",
            "https://",
            "HTTP://",
            "HTTPS://",
            "ftp://",
            "file://",
            "javascript:",
            "data:",
            "ws://",
            "wss://",
            "tauri://",
            "about:",
            "",
        ];
        const USERINFOS: &[&str] = &["", "user@", "user:pass@", ":pass@", ":@", "a%40b:c@"];
        const PORTS: &[&str] = &["", ":80", ":443", ":5173", ":0", ":65535", ":99999", ":abc"];
        const SUFFIXES: &[&str] = &[
            "",
            "/",
            "/x/?a=1#frag",
            "/../../api/daemon",
            "\r\nX-Injected: 1",
            "\\evil.example",
            "/?q=\r\n",
        ];

        let mut rng = crate::tests::FuzzRng::new(0x5072_6f62_655f_0001);
        let mut ok_http = 0usize;
        let mut ok_https = 0usize;
        let mut err_https_required = 0usize;
        let mut err_invalid_address = 0usize;
        let mut err_invalid_scheme = 0usize;

        for _ in 0..1_200 {
            let host = fuzz_probe_host(&mut rng);
            assert_eq!(
                allows_plain_http(&host),
                oracle_allows_plain_http(&host),
                "allows_plain_http mismatch on {host:?}"
            );

            let candidate = if rng.next_usize(5) == 0 {
                let raw = rng.next_bytes(64);
                String::from_utf8_lossy(&raw).into_owned()
            } else {
                format!(
                    "{}{}{}{}{}",
                    rng.choose(SCHEMES),
                    rng.choose(USERINFOS),
                    host,
                    rng.choose(PORTS),
                    rng.choose(SUFFIXES)
                )
            };

            match daemon_url(&candidate) {
                Ok(parsed) => {
                    assert!(matches!(parsed.scheme(), "http" | "https"), "{parsed}");
                    assert!(
                        parsed.username().is_empty() && parsed.password().is_none(),
                        "userinfo leaked in {parsed} from {candidate:?}"
                    );
                    assert_eq!(parsed.path(), "/api/daemon");
                    assert!(!parsed.as_str().contains(['\r', '\n']), "{parsed}");
                    let parsed_host = parsed.host_str().unwrap();
                    if parsed.scheme() == "http" {
                        assert!(
                            oracle_allows_plain_http(parsed_host),
                            "plain http allowed for {parsed_host:?} from {candidate:?}"
                        );
                        ok_http += 1;
                    } else {
                        ok_https += 1;
                    }
                }
                Err(err) => {
                    assert!(
                        matches!(
                            err.code,
                            "https_required" | "invalid_address" | "invalid_scheme"
                        ),
                        "unexpected SetupError code {} for {candidate:?}",
                        err.code
                    );
                    match err.code {
                        "https_required" => err_https_required += 1,
                        "invalid_address" => err_invalid_address += 1,
                        _ => err_invalid_scheme += 1,
                    }
                }
            }
        }

        assert!(ok_http > 0);
        assert!(ok_https > 0);
        assert!(err_https_required > 0);
        assert!(err_invalid_address > 0);
        assert!(err_invalid_scheme > 0);
    }

    #[test]
    fn fuzz_is_daemon_info() {
        let mut rng = crate::tests::FuzzRng::new(0x5072_6f62_655f_0002);
        let mut accepted = 0usize;
        let mut rejected = 0usize;

        for _ in 0..400 {
            let body: Vec<u8> = match rng.next_usize(6) {
                0 => rng.next_bytes(256),
                1 => {
                    let addr = String::from_utf8_lossy(&rng.next_bytes(24)).into_owned();
                    serde_json::json!({ "address": addr })
                        .to_string()
                        .into_bytes()
                }
                2 => br#"{"address":""}"#.to_vec(),
                3 => serde_json::json!({ "address": rng.next_u64() })
                    .to_string()
                    .into_bytes(),
                4 => serde_json::json!([{"address": "127.0.0.1:6768"}])
                    .to_string()
                    .into_bytes(),
                _ => {
                    let mut buf = br#"{"address":"127.0.0.1:6768"}"#.to_vec();
                    let cut = rng.next_usize(buf.len() + 1);
                    buf.truncate(cut);
                    buf
                }
            };
            let actual = is_daemon_info(&body);
            let expected =
                serde_json::from_slice::<serde_json::Map<String, serde_json::Value>>(&body)
                    .ok()
                    .and_then(|map| {
                        map.get("address")
                            .and_then(serde_json::Value::as_str)
                            .map(|address| !address.is_empty())
                    })
                    .unwrap_or(false);
            assert_eq!(actual, expected, "mismatch on {body:?}");
            if actual {
                accepted += 1;
            } else {
                rejected += 1;
            }
        }
        assert!(accepted > 0);
        assert!(rejected > 0);
    }

    #[test]
    fn fuzz_is_html() {
        let mut rng = crate::tests::FuzzRng::new(0x5072_6f62_655f_0003);
        assert!(is_html(Some("text/html")));
        assert!(is_html(Some("  TEXT/HTML ; charset=utf-8 ")));
        assert!(!is_html(Some("text/htmlx")));
        assert!(!is_html(Some("text/html+xml")));
        assert!(!is_html(Some("text/html/evil")));
        assert!(!is_html(None));

        let bases = [
            "text/html",
            "TEXT/HTML",
            "Text/Html",
            "text/htmlx",
            "text/html+xml",
            "text/html-custom",
            "text/html/evil",
            "text/plain",
            "application/xhtml+xml",
            "",
        ];
        let pads = ["", " ", "\t", "  \t "];
        let params = [
            "",
            "; charset=utf-8",
            ";charset=UTF-8",
            "; boundary=x",
            ";",
            " extra",
        ];
        let mut accepted = 0usize;
        let mut rejected = 0usize;
        for _ in 0..400 {
            let candidate = if rng.next_usize(5) == 0 {
                String::from_utf8_lossy(&rng.next_bytes(32)).into_owned()
            } else {
                format!(
                    "{}{}{}{}",
                    rng.choose(&pads),
                    rng.choose(&bases),
                    rng.choose(&pads),
                    rng.choose(&params)
                )
            };
            let actual = is_html(Some(&candidate));
            let expected = candidate
                .split(';')
                .next()
                .is_some_and(|head| head.trim().eq_ignore_ascii_case("text/html"));
            assert_eq!(actual, expected, "mismatch on {candidate:?}");
            if actual {
                accepted += 1;
            } else {
                rejected += 1;
            }
        }
        assert!(accepted > 0 && rejected > 0);
    }

    #[test]
    fn rejects_oversized_daemon_info_body() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let body = format!(
            "{{\"address\":\"127.0.0.1:6768\",\"pad\":\"{}\"}}",
            "a".repeat(MAX_DAEMON_INFO_BYTES + 1024)
        );
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let _ = stream.write_all(response.as_bytes());
            }
        });
        let err = run(&format!("http://{addr}")).unwrap_err();
        assert_eq!(err.code, "not_ren_server");
    }
}
