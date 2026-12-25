#![forbid(unsafe_code)]

use tauri::{Manager, Runtime, Url, Webview};

use crate::ServerPin;
use crate::navigation::same_origin;

pub const DENIED: &str = "This page can't use ren's native features.";

pub fn caller_allowed(page: &Url, pinned: Option<&Url>, home: &Url, dev: bool) -> bool {
    let pinned = pinned.is_some_and(|server| {
        matches!(page.scheme(), "http" | "https") && same_origin(server, page)
    });
    pinned || (dev && same_origin(home, page))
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
    Some(committed.origin().ascii_serialization())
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
    use crate::capability;
    use tauri::test::{MockRuntime, mock_builder};
    use tauri::{App, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    fn app() -> App<MockRuntime> {
        mock_builder()
            .manage(ServerPin::default())
            .manage(crate::CommittedPage::default())
            .manage(capability::ServerGrants::default())
            .build(tauri::generate_context!(test = true))
            .unwrap()
    }

    fn window(app: &App<MockRuntime>, page: &str) -> WebviewWindow<MockRuntime> {
        WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url(page)))
            .build()
            .unwrap()
    }

    fn pin(app: &App<MockRuntime>, server: &str) {
        let server = url(server);
        capability::grant_server(app.handle(), &server).unwrap();
        *app.state::<ServerPin>().0.lock().unwrap() = Some(server);
    }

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
}
