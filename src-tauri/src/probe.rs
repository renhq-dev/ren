use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::OnceLock;
use std::time::Duration;

use tauri::Url;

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
                    !prefix.is_empty() && tld.eq_ignore_ascii_case("local")
                })
        }
    }
}

pub fn daemon_url(server: &str) -> Result<Url, String> {
    let base = Url::parse(server).map_err(|_| format!("{server} isn't a valid address."))?;
    if !matches!(base.scheme(), "http" | "https") || base.host_str().is_none() {
        return Err(format!("{server} isn't an http or https address."));
    }
    if base.scheme() == "http" && !base.host_str().is_some_and(allows_plain_http) {
        return Err("Use https:// for Tailscale or remote addresses.".into());
    }
    base.join("/api/daemon")
        .map_err(|_| format!("{server} isn't a valid address."))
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

pub async fn probe(server: &str, timeout: Duration) -> Result<(), String> {
    let target = daemon_url(server)?;
    let host = target.host_str().unwrap_or(server).to_string();
    let unreachable = || format!("Couldn't reach {host}.");
    let not_ren = || format!("{host} isn't running ren.");
    let client = no_redirect_client()?;
    let page = target
        .join("/")
        .map_err(|_| format!("{server} isn't a valid address."))?;
    let response = client
        .get(target)
        .timeout(timeout)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|_| unreachable())?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("{host} answered {}.", status.as_u16()));
    }
    let body = response.bytes().await.map_err(|_| unreachable())?;
    if !is_daemon_info(&body) {
        return Err(not_ren());
    }
    let response = client
        .get(page)
        .timeout(timeout)
        .header("Accept", "text/html")
        .send()
        .await
        .map_err(|_| unreachable())?;
    let status = response.status();
    if status.is_redirection() {
        return Err(format!("{host} redirects away from ren."));
    }
    if !status.is_success() {
        return Err(format!("{host} answered {}.", status.as_u16()));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok());
    if is_html(content_type) {
        Ok(())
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

    fn run(server: &str) -> Result<(), String> {
        tauri::async_runtime::block_on(probe(server, Duration::from_secs(2)))
    }

    #[test]
    fn recognizes_daemon_info() {
        assert!(is_daemon_info(br#"{"address":"127.0.0.1:6768"}"#));
        assert!(!is_daemon_info(br#"{"address":""}"#));
        assert!(!is_daemon_info(br#"{"address":6768}"#));
        assert!(!is_daemon_info(b"<!doctype html>"));
        assert!(!is_daemon_info(b"[]"));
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
            "http://8.8.8.8",
            "http://172.32.0.1",
            "http://100.128.0.1",
            "http://192.169.0.1",
            "http://[::2]:5173",
            "http://[fe80::1]:5173",
            "http://[2001:db8::1]:5173",
            "http://[::ffff:127.0.0.1]:5173",
            "http://localhost.example.com",
        ] {
            assert_eq!(
                daemon_url(server),
                Err("Use https:// for Tailscale or remote addresses.".into()),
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
        assert_eq!(run(&server), Ok(()));
    }

    #[test]
    fn rejects_a_server_that_redirects_its_page_elsewhere() {
        let server = serve(&[
            DAEMON_INFO,
            "HTTP/1.1 302 Found\r\nLocation: https://evil.example/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ]);
        assert_eq!(
            run(&server),
            Err("127.0.0.1 redirects away from ren.".into())
        );
    }

    #[test]
    fn rejects_a_server_whose_page_isnt_html() {
        let server = serve(&[
            DAEMON_INFO,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
        ]);
        assert_eq!(run(&server), Err("127.0.0.1 isn't running ren.".into()));
        let missing = serve(&[
            DAEMON_INFO,
            "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ]);
        assert_eq!(run(&missing), Err("127.0.0.1 answered 404.".into()));
    }

    #[test]
    fn rejects_other_servers() {
        let html =
            serve(&["HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\n<html>"]);
        assert_eq!(run(&html), Err("127.0.0.1 isn't running ren.".into()));
        let forbidden =
            serve(&["HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"]);
        assert_eq!(run(&forbidden), Err("127.0.0.1 answered 403.".into()));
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
            Err("Couldn't reach 127.0.0.1.".into())
        );
    }
}
