#![forbid(unsafe_code)]

use std::collections::HashSet;
use std::sync::Mutex;

use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, Runtime, Url};

pub const SERVER_PERMISSIONS: &[&str] = &[
    "core:window:allow-start-dragging",
    "core:window:allow-internal-toggle-maximize",
    "allow-host-settings",
    "allow-switch-primary-host",
    "allow-pick-directory",
    "allow-clipboard-read",
    "allow-clipboard-write",
    "allow-focus-composer",
    "allow-haptic-tap",
    "allow-save-media",
    "allow-native-update-status",
    "allow-check-native-update",
    "allow-install-native-update",
    "allow-relaunch-app",
];

#[derive(Default)]
pub struct ServerGrants(Mutex<HashSet<String>>);

pub fn origin_pattern(server: &Url) -> Option<String> {
    if !matches!(server.scheme(), "http" | "https") {
        return None;
    }
    let host = server.host_str()?;
    if host == "[::1]" {
        let origin = server.origin().ascii_serialization();
        return Some(origin.replacen("[::1]", r"[\:\:1]", 1));
    }
    if host.is_empty()
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return None;
    }
    Some(server.origin().ascii_serialization())
}

pub fn server_capability(index: usize, pattern: String) -> CapabilityBuilder {
    SERVER_PERMISSIONS.iter().fold(
        CapabilityBuilder::new(format!("server-{index}"))
            .window("main")
            .local(false)
            .remote(pattern),
        |capability, permission| capability.permission(*permission),
    )
}

pub fn grant_server<R: Runtime>(app: &AppHandle<R>, server: &Url) -> Result<(), String> {
    let pattern = origin_pattern(server).ok_or_else(|| {
        "Use a server hostname or IP address supported by ren's native features.".to_string()
    })?;
    let grants = app.state::<ServerGrants>();
    let mut granted = crate::lock_unpoisoned(&grants.0);
    if granted.contains(&pattern) {
        return Ok(());
    }
    app.add_capability(server_capability(granted.len(), pattern.clone()))
        .map_err(|err| err.to_string())?;
    granted.insert(pattern);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::ipc::RuntimeCapability;
    use tauri::utils::acl::capability::{CapabilityFile, PermissionEntry};
    use tauri::utils::url::UrlPattern;

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    fn matcher(server: &str) -> UrlPattern {
        origin_pattern(&url(server)).unwrap().parse().unwrap()
    }

    #[test]
    fn the_pattern_is_the_pinned_origin() {
        assert_eq!(
            origin_pattern(&url("http://127.0.0.1:5173")).as_deref(),
            Some("http://127.0.0.1:5173")
        );
        assert_eq!(
            origin_pattern(&url("http://127.0.0.1:5173/x/?setup")).as_deref(),
            Some("http://127.0.0.1:5173")
        );
        assert_eq!(
            origin_pattern(&url("http://[::1]:5173")).as_deref(),
            Some(r"http://[\:\:1]:5173")
        );
        assert_eq!(
            origin_pattern(&url("http://[0:0:0:0:0:0:0:1]:5173/x/?setup")).as_deref(),
            Some(r"http://[\:\:1]:5173")
        );
        assert_eq!(
            origin_pattern(&url("https://[::1]:443")).as_deref(),
            Some(r"https://[\:\:1]")
        );
        assert_eq!(
            origin_pattern(&url("https://mac.tail1234.ts.net:5173/")).as_deref(),
            Some("https://mac.tail1234.ts.net:5173")
        );
        assert_eq!(
            origin_pattern(&url("https://mac.tail1234.ts.net:443")).as_deref(),
            Some("https://mac.tail1234.ts.net")
        );
    }

    #[test]
    fn the_pattern_matches_every_page_of_the_pinned_server() {
        let local = matcher("http://127.0.0.1:5173");
        assert!(local.test(&url("http://127.0.0.1:5173/")));
        assert!(local.test(&url("http://127.0.0.1:5173/?thread=abc")));
        assert!(local.test(&url("http://127.0.0.1:5173/local-visual?path=/x.html#top")));

        let ipv6_local = matcher("http://[::1]:5173");
        assert!(ipv6_local.test(&url("http://[::1]:5173/")));
        assert!(ipv6_local.test(&url("http://[::1]:5173/?thread=abc")));
        assert!(ipv6_local.test(&url(
            "http://[0:0:0:0:0:0:0:1]:5173/local-image?path=/a.png"
        )));

        let tailnet = matcher("https://mac.tail1234.ts.net");
        assert!(tailnet.test(&url("https://mac.tail1234.ts.net/?thread=abc")));
    }

    #[test]
    fn the_pattern_matches_no_other_origin() {
        let local = matcher("http://127.0.0.1:5173");
        for other in [
            "http://127.0.0.1:5174/",
            "http://127.0.0.1:51730/",
            "http://127.0.0.1/",
            "https://127.0.0.1:5173/",
            "http://127.0.0.10:5173/",
            "http://localhost:5173/",
            "http://[::1]:5173/",
            "tauri://localhost/",
        ] {
            assert!(!local.test(&url(other)), "{other}");
        }

        let ipv6_local = matcher("http://[::1]:5173");
        for other in [
            "http://[::1]:5174/",
            "http://[::1]/",
            "https://[::1]:5173/",
            "http://[::2]:5173/",
            "http://[fe80::1]:5173/",
            "http://[2001:db8::1]:5173/",
            "http://127.0.0.1:5173/",
            "http://localhost:5173/",
            "tauri://localhost/",
        ] {
            assert!(!ipv6_local.test(&url(other)), "{other}");
        }

        let tailnet = matcher("https://mac.tail1234.ts.net:5173");
        for other in [
            "https://mac.tail1234.ts.net/",
            "https://evil.mac.tail1234.ts.net:5173/",
            "https://mac.tail1234.ts.net.evil.example:5173/",
            "http://mac.tail1234.ts.net:5173/",
        ] {
            assert!(!tailnet.test(&url(other)), "{other}");
        }
    }

    #[test]
    fn only_web_servers_with_plain_hosts_or_ipv6_loopback_get_a_pattern() {
        assert_eq!(origin_pattern(&url("tauri://localhost")), None);
        assert_eq!(origin_pattern(&url("file:///tmp/x.html")), None);
        assert_eq!(origin_pattern(&url("https://[::2]:5173")), None);
        assert_eq!(origin_pattern(&url("http://[fe80::1]:5173")), None);
        assert_eq!(origin_pattern(&url("https://[2001:db8::1]:5173")), None);
        assert_eq!(origin_pattern(&url("http://[::ffff:127.0.0.1]:5173")), None);
        assert_eq!(origin_pattern(&url("data:text/html,x")), None);
    }

    #[test]
    fn the_capability_grants_window_chrome_to_the_main_window_on_that_origin_only() {
        let capability = match server_capability(2, "http://127.0.0.1:5173".into()).build() {
            CapabilityFile::Capability(capability) => Some(capability),
            _ => None,
        }
        .expect("expected one capability");
        assert_eq!(capability.identifier, "server-2");
        assert!(!capability.local);
        assert_eq!(capability.windows, vec!["main".to_string()]);
        assert_eq!(
            capability.remote.map(|remote| remote.urls),
            Some(vec!["http://127.0.0.1:5173".to_string()])
        );
        let permissions: Vec<String> = capability
            .permissions
            .iter()
            .map(|entry| match entry {
                PermissionEntry::PermissionRef(id) => id.get().to_string(),
                PermissionEntry::ExtendedPermission { identifier, .. } => {
                    identifier.get().to_string()
                }
            })
            .collect();
        assert_eq!(permissions, SERVER_PERMISSIONS);
    }

    #[test]
    fn fuzz_origin_pattern_and_server_capability() {
        let mut rng = crate::tests::FuzzRng::new(0x4361_7061_6269_0001);
        let schemes = ["http", "https", "tauri", "file", "javascript", "ws"];
        let hosts = [
            "127.0.0.1",
            "localhost",
            "[::1]",
            "[::ffff:127.0.0.1]",
            "[fe80::1]",
            "ren.tailnet.ts.net",
            "xn--bcher-kva.example",
            "a*b.example",
            "a(b).example",
            "192.168.1.10",
        ];
        let ports = ["", ":80", ":443", ":5173", ":65535"];
        let paths = ["", "/", "/thread/1?x=2#h", "/api/daemon"];
        let mut accepted = 0usize;
        let mut rejected = 0usize;

        for _ in 0..400 {
            let userinfo = if rng.next_usize(6) == 0 {
                "user:pass@"
            } else {
                ""
            };
            let raw = format!(
                "{}://{}{}{}{}",
                rng.choose(&schemes),
                userinfo,
                rng.choose(&hosts),
                rng.choose(&ports),
                rng.choose(&paths)
            );
            let Ok(url) = Url::parse(&raw) else {
                continue;
            };
            match origin_pattern(&url) {
                Some(pattern) => {
                    accepted += 1;
                    let compiled: UrlPattern = pattern
                        .parse()
                        .expect("origin_pattern output must parse as UrlPattern");
                    let same_page = url.join("/some/path?q=1").unwrap();
                    assert!(
                        compiled.test(&same_page),
                        "pattern {pattern} must match same-origin {same_page}"
                    );
                    let foreign = Url::parse("https://evil.example:9999/").unwrap();
                    assert!(
                        !compiled.test(&foreign),
                        "pattern {pattern} must not match cross-origin {foreign}"
                    );
                    let _ = server_capability(0, pattern);
                }
                None => {
                    rejected += 1;
                }
            }
        }
        assert!(accepted > 0 && rejected > 0);
    }
}
