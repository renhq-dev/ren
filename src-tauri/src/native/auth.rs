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
}
