#![forbid(unsafe_code)]

use tauri::{Manager, Runtime, Url, Webview};

use crate::ServerPin;
use crate::navigation::same_origin;

pub const DENIED: &str = "This page can't use ren's native features.";

pub fn caller_allowed(page: &Url, pinned: Option<&Url>, home: &Url, dev: bool) -> bool {
    if !matches!(page.scheme(), "http" | "https") {
        return false;
    }
    pinned.is_some_and(|server| same_origin(server, page)) || (dev && same_origin(home, page))
}

pub(crate) fn authorized_page<R: Runtime>(webview: &Webview<R>) -> Result<Url, String> {
    let page = webview.url().map_err(|err| err.to_string())?;
    let pinned = crate::lock_unpoisoned(&webview.state::<ServerPin>().0).clone();
    let home = crate::home_url(webview.config());
    if caller_allowed(&page, pinned.as_ref(), &home, tauri::is_dev()) {
        Ok(page)
    } else {
        Err(DENIED.into())
    }
}

pub(crate) fn authorize<R: Runtime>(webview: &Webview<R>) -> Result<(), String> {
    authorized_page(webview).map(|_| ())
}

#[cfg(any(target_os = "ios", test))]
pub fn wake_target_origin(
    live_page: &Url,
    committed: Option<&Url>,
    loading: Option<&Url>,
    pinned: Option<&Url>,
    home: &Url,
    dev: bool,
) -> Option<String> {
    if !caller_allowed(live_page, pinned, home, dev) {
        return None;
    }
    let committed = committed?;
    if !caller_allowed(committed, pinned, home, dev) || !same_origin(committed, live_page) {
        return None;
    }
    if loading.is_some_and(|pending| !same_origin(pending, committed)) {
        return None;
    }
    let origin = committed.origin();
    if !origin.is_tuple() {
        return None;
    }
    Some(origin.ascii_serialization())
}

#[cfg(any(target_os = "ios", test))]
pub fn notify_native_wake<R: Runtime>(
    app: &tauri::AppHandle<R>,
    reason: crate::navigation::NativeWakeReason,
) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    let Ok(page) = window.url() else {
        return false;
    };
    let (committed, loading) = app.state::<crate::CommittedPage>().snapshot();
    let pinned = crate::lock_unpoisoned(&app.state::<ServerPin>().0).clone();
    let home = crate::home_url(app.config());
    let Some(origin) = wake_target_origin(
        &page,
        committed.as_ref(),
        loading.as_ref(),
        pinned.as_ref(),
        &home,
        tauri::is_dev(),
    ) else {
        return false;
    };
    let script = crate::navigation::native_wake_script(reason, &origin);
    window.eval(&script).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native::test_support::{app, pin, url, window};

    #[test]
    fn only_the_pinned_server_reaches_native_commands() {
        let home = url("tauri://localhost");
        let server = url("http://127.0.0.1:5173");
        assert!(caller_allowed(
            &url("http://127.0.0.1:5173/?thread=a"),
            Some(&server),
            &home,
            false
        ));
        assert!(!caller_allowed(
            &url("http://127.0.0.1:5174/"),
            Some(&server),
            &home,
            false
        ));
        assert!(!caller_allowed(
            &url("https://127.0.0.1:5173/"),
            Some(&server),
            &home,
            false
        ));
        assert!(!caller_allowed(
            &url("http://127.0.0.1:5173/"),
            None,
            &home,
            false
        ));
        assert!(!caller_allowed(
            &url("tauri://localhost/"),
            Some(&server),
            &home,
            false
        ));
        assert!(!caller_allowed(
            &url("tauri://localhost/"),
            None,
            &home,
            false
        ));
    }

    #[test]
    fn a_previous_server_loses_native_commands_after_a_switch() {
        let home = url("tauri://localhost");
        let old = url("https://old.tail1234.ts.net");
        let new = url("https://mac.tail1234.ts.net");
        assert!(caller_allowed(
            &url("https://old.tail1234.ts.net/"),
            Some(&old),
            &home,
            false
        ));
        assert!(!caller_allowed(
            &url("https://old.tail1234.ts.net/"),
            Some(&new),
            &home,
            false
        ));
        assert!(caller_allowed(
            &url("https://mac.tail1234.ts.net/"),
            Some(&new),
            &home,
            false
        ));
    }

    #[test]
    fn the_dev_home_reaches_native_commands_only_in_dev() {
        let home = url("http://127.0.0.1:5174");
        assert!(caller_allowed(
            &url("http://127.0.0.1:5174/?thread=a"),
            None,
            &home,
            true
        ));
        assert!(!caller_allowed(
            &url("http://127.0.0.1:5174/?thread=a"),
            None,
            &home,
            false
        ));
        assert!(!caller_allowed(
            &url("http://127.0.0.1:5173/"),
            None,
            &home,
            true
        ));
    }

    #[test]
    fn notify_native_wake_checks_caller_allowed_and_committed_document_before_notifying() {
        use crate::navigation::NativeWakeReason;

        let app = app();
        assert!(!notify_native_wake(
            app.handle(),
            NativeWakeReason::Foreground
        ));
        let main = window(&app, "http://127.0.0.1:5173/");
        assert!(!notify_native_wake(app.handle(), NativeWakeReason::Network));

        pin(&app, "http://127.0.0.1:5173");
        app.state::<crate::CommittedPage>()
            .set_committed(url("tauri://localhost/"));
        app.state::<crate::CommittedPage>()
            .set_loading(url("http://127.0.0.1:5173/"));
        assert!(!notify_native_wake(
            app.handle(),
            NativeWakeReason::Foreground
        ));
        assert!(!notify_native_wake(app.handle(), NativeWakeReason::Network));

        app.state::<crate::CommittedPage>()
            .set_committed(url("http://127.0.0.1:5173/"));
        assert!(notify_native_wake(
            app.handle(),
            NativeWakeReason::Foreground
        ));
        assert!(notify_native_wake(app.handle(), NativeWakeReason::Network));

        app.state::<crate::CommittedPage>()
            .set_loading(url("tauri://localhost/?setup"));
        assert!(!notify_native_wake(app.handle(), NativeWakeReason::Network));

        app.state::<crate::CommittedPage>()
            .set_committed(url("http://127.0.0.1:5173/?thread=abc"));
        pin(&app, "https://mac.tail1234.ts.net");
        assert!(!notify_native_wake(
            app.handle(),
            NativeWakeReason::Foreground
        ));

        pin(&app, "http://127.0.0.1:5173");
        main.navigate(url("tauri://localhost/")).unwrap();
        assert!(!notify_native_wake(app.handle(), NativeWakeReason::Network));
    }

    #[test]
    fn wake_target_origin_blocks_provisional_cross_origin_and_normalizes_default_ports() {
        let home = url("tauri://localhost");
        let server = url("https://mac.tail1234.ts.net:443");
        let live = url("https://mac.tail1234.ts.net/?thread=1");
        let committed_home = url("tauri://localhost/");

        assert_eq!(
            wake_target_origin(
                &live,
                Some(&committed_home),
                Some(&live),
                Some(&server),
                &home,
                false
            ),
            None
        );
        assert_eq!(
            wake_target_origin(&live, None, Some(&live), Some(&server), &home, false),
            None
        );
        assert_eq!(
            wake_target_origin(&live, Some(&live), None, Some(&server), &home, false),
            Some("https://mac.tail1234.ts.net".into())
        );
        assert_eq!(
            wake_target_origin(
                &live,
                Some(&live),
                Some(&committed_home),
                Some(&server),
                &home,
                false
            ),
            None
        );
    }

    #[test]
    fn dev_mode_rejects_non_http_home_and_never_emits_null_wake_origin() {
        let tauri_home = url("tauri://localhost/");
        let file_home = url("file://localhost/index.html");
        assert!(!caller_allowed(&tauri_home, None, &tauri_home, true));
        assert!(!caller_allowed(&file_home, None, &file_home, true));
        assert_eq!(
            wake_target_origin(
                &tauri_home,
                Some(&tauri_home),
                None,
                None,
                &tauri_home,
                true
            ),
            None
        );
        assert_eq!(
            wake_target_origin(&file_home, Some(&file_home), None, None, &file_home, true),
            None
        );
    }

    #[test]
    fn caller_allowed_rejects_opaque_and_spoofed_origins_and_normalizes_ipv6_and_ports() {
        let home = url("tauri://localhost");
        let tailnet = url("https://mac.tail1234.ts.net");
        let ipv6 = url("http://[::1]:5173");

        assert!(caller_allowed(
            &url("https://MAC.TAIL1234.TS.NET:443/app"),
            Some(&tailnet),
            &home,
            false
        ));
        assert!(caller_allowed(
            &url("http://[0:0:0:0:0:0:0:1]:5173/?thread=1"),
            Some(&ipv6),
            &home,
            false
        ));

        for rejected in [
            "javascript:alert(1)",
            "data:text/html,<h1>hi</h1>",
            "about:blank",
            "about:srcdoc",
            "file:///etc/passwd",
            "blob:https://mac.tail1234.ts.net/1234",
            "ws://127.0.0.1:5173/",
            "ftp://mac.tail1234.ts.net/",
            "https://mac.tail1234.ts.net.evil.example/",
            "https://mac.tail1234.ts.net:8443/",
        ] {
            let page = url(rejected);
            assert!(
                !caller_allowed(&page, Some(&tailnet), &home, false),
                "{rejected}"
            );
            assert_eq!(
                wake_target_origin(&page, Some(&page), None, Some(&tailnet), &home, false),
                None,
                "{rejected}"
            );
        }
    }

    #[test]
    fn authorized_page_fails_closed_across_pin_changes_and_navigations() {
        let app = app();
        let main = window(&app, "tauri://localhost/");
        let webview = main.as_ref().clone();

        assert_eq!(authorized_page(&webview), Err(DENIED.into()));

        pin(&app, "http://[::1]:5173");
        main.navigate(url("http://[0:0:0:0:0:0:0:1]:5173/?thread=1"))
            .unwrap();
        assert_eq!(
            authorized_page(&webview),
            Ok(url("http://[::1]:5173/?thread=1"))
        );

        main.navigate(url("https://evil.example/phish")).unwrap();
        assert_eq!(authorized_page(&webview), Err(DENIED.into()));

        pin(&app, "https://mac.tail1234.ts.net");
        main.navigate(url("https://mac.tail1234.ts.net:443/app"))
            .unwrap();
        assert_eq!(
            authorized_page(&webview),
            Ok(url("https://mac.tail1234.ts.net/app"))
        );

        *app.state::<ServerPin>().0.lock().unwrap() = None;
        assert_eq!(authorized_page(&webview), Err(DENIED.into()));
    }

    fn fuzz_auth_url(rng: &mut crate::tests::FuzzRng) -> Url {
        const SCHEMES: &[&str] = &[
            "http://",
            "https://",
            "tauri://",
            "file://",
            "ws://",
            "wss://",
            "ftp://",
            "custom://",
        ];
        const OPAQUE_URLS: &[&str] = &[
            "javascript:alert(1)",
            "data:text/html,<h1>hi</h1>",
            "about:blank",
            "about:srcdoc",
            "file:///etc/passwd",
            "blob:http://127.0.0.1:5173/00000000-0000-0000-0000-000000000000",
            "blob:https://mac.tail1234.ts.net/1234",
            "tauri://localhost/",
            "tauri://localhost/?setup",
        ];
        const HOSTS: &[&str] = &[
            "127.0.0.1",
            "127.0.0.2",
            "localhost",
            "LOCALHOST",
            "[::1]",
            "[0:0:0:0:0:0:0:1]",
            "[fe80::1]",
            "[2001:db8::1]",
            "mac.tail1234.ts.net",
            "MAC.TAIL1234.TS.NET",
            "evil.example",
            "mac.tail1234.ts.net.evil.example",
            "studio.local",
        ];
        const USERINFOS: &[&str] = &["", "user@", "user:pass@"];
        const PORTS: &[&str] = &["", ":80", ":443", ":5173", ":5174", ":0", ":65535"];
        const SUFFIXES: &[&str] = &[
            "",
            "/",
            "/?thread=a",
            "/path/to/page#frag",
            "/local-visual?x=1",
        ];

        if rng.next_usize(5) == 0 {
            return url(rng.choose(OPAQUE_URLS));
        }
        let candidate = format!(
            "{}{}{}{}{}",
            rng.choose(SCHEMES),
            rng.choose(USERINFOS),
            rng.choose(HOSTS),
            rng.choose(PORTS),
            rng.choose(SUFFIXES),
        );
        Url::parse(&candidate).unwrap_or_else(|_| url("about:blank"))
    }

    fn oracle_origin_tuple(u: &Url) -> Option<(&str, &str, Option<u16>)> {
        Some((u.scheme(), u.host_str()?, u.port_or_known_default()))
    }

    fn oracle_caller_allowed(page: &Url, pinned: Option<&Url>, home: &Url, dev: bool) -> bool {
        if !matches!(page.scheme(), "http" | "https") {
            return false;
        }
        let page_origin = oracle_origin_tuple(page);
        let pinned_match = pinned.is_some_and(|server| {
            page_origin.is_some() && page_origin == oracle_origin_tuple(server)
        });
        let dev_match = dev && page_origin.is_some() && page_origin == oracle_origin_tuple(home);
        pinned_match || dev_match
    }

    #[test]
    fn fuzz_caller_allowed_and_wake_target_origin() {
        let mut rng = crate::tests::FuzzRng::new(0x4175_7468_5f00_0001);
        let mut allowed_count = 0usize;
        let mut denied_count = 0usize;
        let mut wake_some = 0usize;
        let mut wake_none = 0usize;

        for _ in 0..500 {
            let home = match rng.next_usize(4) {
                0 => url("tauri://localhost"),
                1 => url("http://127.0.0.1:5174"),
                2 => url("http://[::1]:5174"),
                _ => fuzz_auth_url(&mut rng),
            };
            let pinned = if rng.next_usize(4) == 0 {
                None
            } else {
                Some(fuzz_auth_url(&mut rng))
            };
            let page = match rng.next_usize(4) {
                0 => pinned.clone().unwrap_or_else(|| fuzz_auth_url(&mut rng)),
                1 => home.clone(),
                _ => fuzz_auth_url(&mut rng),
            };
            let dev = rng.next_bool();

            let actual = caller_allowed(&page, pinned.as_ref(), &home, dev);
            let expected = oracle_caller_allowed(&page, pinned.as_ref(), &home, dev);
            assert_eq!(
                actual, expected,
                "caller_allowed mismatch page={page} pinned={pinned:?} home={home} dev={dev}"
            );
            if !matches!(page.scheme(), "http" | "https") {
                assert!(!actual, "non-http(s) scheme passed caller_allowed: {page}");
            }
            if actual {
                allowed_count += 1;
            } else {
                denied_count += 1;
            }

            let committed = match rng.next_usize(4) {
                0 => None,
                1 => Some(page.clone()),
                2 => pinned.clone(),
                _ => Some(fuzz_auth_url(&mut rng)),
            };
            let loading = match rng.next_usize(4) {
                0 => None,
                1 => Some(page.clone()),
                2 => committed.clone(),
                _ => Some(fuzz_auth_url(&mut rng)),
            };

            let wake = wake_target_origin(
                &page,
                committed.as_ref(),
                loading.as_ref(),
                pinned.as_ref(),
                &home,
                dev,
            );
            if let Some(ref serialized) = wake {
                wake_some += 1;
                assert_ne!(serialized, "null");
                assert!(
                    serialized.starts_with("http://") || serialized.starts_with("https://"),
                    "unexpected wake origin {serialized}"
                );
                assert!(expected);
                let comm = committed.as_ref().unwrap();
                assert!(oracle_caller_allowed(comm, pinned.as_ref(), &home, dev));
                assert_eq!(oracle_origin_tuple(comm), oracle_origin_tuple(&page));
                if let Some(ref pend) = loading {
                    assert_eq!(oracle_origin_tuple(pend), oracle_origin_tuple(comm));
                }
                assert_eq!(serialized, &page.origin().ascii_serialization());
            } else {
                wake_none += 1;
            }
        }

        assert!(allowed_count > 25);
        assert!(denied_count > 120);
        assert!(wake_some > 10);
        assert!(wake_none > 120);
    }

    #[test]
    fn fuzz_authorized_page_fail_closed_across_pins_and_navigations() {
        let mut rng = crate::tests::FuzzRng::new(0x4175_7468_5f00_0002);
        let app = app();
        let main = window(&app, "tauri://localhost/");
        let webview = main.as_ref().clone();

        let servers = [
            "http://127.0.0.1:5173",
            "https://mac.tail1234.ts.net",
            "https://mac.tail1234.ts.net:8443",
            "http://[::1]:5173",
        ];
        let pages = [
            "tauri://localhost/",
            "http://127.0.0.1:5173/?thread=1",
            "http://127.0.0.1:5174/",
            "https://mac.tail1234.ts.net:443/app",
            "https://mac.tail1234.ts.net:8443/app",
            "http://[0:0:0:0:0:0:0:1]:5173/",
            "https://evil.example/phish",
            "about:blank",
            "data:text/html,x",
        ];

        let mut ok_count = 0usize;
        let mut err_count = 0usize;
        let home = crate::home_url(webview.config());

        for _ in 0..80 {
            if rng.next_usize(3) == 0 {
                *app.state::<ServerPin>().0.lock().unwrap() = None;
            } else {
                pin(&app, rng.choose(&servers));
            }
            let target = url(rng.choose(&pages));
            main.navigate(target.clone()).unwrap();

            let pinned = crate::lock_unpoisoned(&app.state::<ServerPin>().0).clone();
            let expected = caller_allowed(&target, pinned.as_ref(), &home, tauri::is_dev());
            match authorized_page(&webview) {
                Ok(page) => {
                    assert!(expected, "authorized_page allowed unexpected {page}");
                    assert_eq!(page, target);
                    ok_count += 1;
                }
                Err(msg) => {
                    assert!(!expected, "authorized_page denied expected {target}: {msg}");
                    assert_eq!(msg, DENIED);
                    err_count += 1;
                }
            }
        }

        assert!(ok_count > 3);
        assert!(err_count > 15);
    }
}
