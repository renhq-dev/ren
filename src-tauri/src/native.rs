pub mod auth;
pub mod media;
pub mod updater;

use serde::Deserialize;
use tauri::{Runtime, Webview};
use tauri_plugin_clipboard_manager::ClipboardExt;

pub use auth::caller_allowed;
#[cfg(any(target_os = "ios", test))]
pub use auth::notify_native_wake;
pub use updater::NativeUpdateState;
#[cfg(desktop)]
pub use updater::{BACKGROUND_POLL_INTERVAL, is_update_check_disabled, run_native_update_check};

use auth::{authorize, authorized_page};

#[cfg(desktop)]
pub const SHELL_COMMANDS: &[&str] = &[
    "host_settings",
    "switch_primary_host",
    "pick_directory",
    "clipboard_read",
    "clipboard_write",
    "save_media",
    "native_update_status",
    "check_native_update",
    "install_native_update",
    "relaunch_app",
];
#[cfg(mobile)]
pub const SHELL_COMMANDS: &[&str] = &[
    "clipboard_read",
    "clipboard_write",
    "focus_composer",
    "haptic_tap",
    "save_media",
];

#[tauri::command]
pub async fn host_settings<R: Runtime>(webview: Webview<R>, open: bool) -> Result<String, String> {
    let page = authorized_page(&webview)?;
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        if page.scheme() != "http" || page.host_str() != Some("127.0.0.1") {
            return Err(auth::DENIED.into());
        }
        let app = webview.app_handle();
        let status = app
            .state::<std::sync::Arc<crate::runtime::Runtime>>()
            .settings(&page)?;
        if open && matches!(status, "managed" | "npm" | "approval") {
            let mut target = crate::home_url(app.config());
            target.query_pairs_mut().append_pair("host", status);
            webview.navigate(target).map_err(|e| e.to_string())?;
        }
        Ok(status.into())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (page, open);
        Ok("none".into())
    }
}

#[tauri::command]
pub async fn switch_primary_host<R: Runtime>(
    webview: Webview<R>,
    url: Option<String>,
) -> Result<(), String> {
    authorize(&webview)?;
    #[cfg(target_os = "macos")]
    {
        use crate::primary_host;
        use tauri::Manager;
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

        let app = webview.app_handle();
        let file = primary_host::preference(app)?;
        let target = if let Some(raw) = url {
            let remote = primary_host::remote(&raw)?;
            let dialog = webview
                .dialog()
                .message(remote.origin().ascii_serialization())
                .title("Change primary host?")
                .parent(&webview.window())
                .buttons(MessageDialogButtons::OkCancel);
            if !tauri::async_runtime::spawn_blocking(move || dialog.blocking_show())
                .await
                .map_err(|err| err.to_string())?
            {
                return Ok(());
            }
            authorize(&webview)?;
            Some(
                crate::probe::probe(remote.as_str(), std::time::Duration::from_secs(8))
                    .await
                    .map_err(|err| err.message)?,
            )
        } else {
            app.state::<std::sync::Arc<crate::runtime::Runtime>>()
                .probe_local()
                .await
                .map_err(|err| err.message)?;
            None
        };
        authorize(&webview)?;
        primary_host::save(&file, target.as_ref())?;
        webview
            .navigate(crate::home_url(app.config()))
            .map_err(|err| err.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = url;
        Err("Only available on macOS.".into())
    }
}

#[tauri::command]
pub async fn pick_directory<R: Runtime>(webview: Webview<R>) -> Result<Option<String>, String> {
    authorize(&webview)?;
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;
        let dialog = webview.dialog().file().set_parent(&webview.window());
        let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder())
            .await
            .map_err(|err| err.to_string())?;
        let Some(picked) = picked else {
            return Ok(None);
        };
        let path = picked.into_path().map_err(|err| err.to_string())?;
        Ok(Some(path.to_string_lossy().into_owned()))
    }
    #[cfg(mobile)]
    Err("Folders can only be picked in ren for Mac.".into())
}

#[tauri::command]
pub async fn clipboard_read<R: Runtime>(webview: Webview<R>) -> Result<String, String> {
    authorize(&webview)?;
    Ok(webview.clipboard().read_text().unwrap_or_default())
}

#[tauri::command]
pub async fn clipboard_write<R: Runtime>(webview: Webview<R>, text: String) -> Result<(), String> {
    authorize(&webview)?;
    webview
        .clipboard()
        .write_text(text)
        .map_err(|err| err.to_string())
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HapticStyle {
    Light,
    Medium,
    Selection,
}

#[tauri::command]
pub async fn focus_composer<R: Runtime>(webview: Webview<R>) -> Result<(), String> {
    authorize(&webview)?;
    #[cfg(target_os = "ios")]
    webview
        .with_webview(crate::keyboard::focus_composer)
        .map_err(|err| err.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn haptic_tap<R: Runtime>(webview: Webview<R>, style: HapticStyle) -> Result<(), String> {
    authorize(&webview)?;
    #[cfg(target_os = "ios")]
    {
        use tauri_plugin_haptics::{HapticsExt, ImpactFeedbackStyle};
        let haptics = webview.haptics();
        let tapped = match style {
            HapticStyle::Light => haptics.impact_feedback(ImpactFeedbackStyle::Light),
            HapticStyle::Medium => haptics.impact_feedback(ImpactFeedbackStyle::Medium),
            HapticStyle::Selection => haptics.selection_feedback(),
        };
        tapped.map_err(|err| err.to_string())?;
    }
    #[cfg(not(target_os = "ios"))]
    let _ = style;
    Ok(())
}

#[cfg(test)]
pub(crate) mod test_support {
    use crate::{CommittedPage, ServerPin, capability};
    use tauri::test::{MockRuntime, mock_builder};
    use tauri::{App, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

    use super::{
        NativeUpdateState, clipboard_read, clipboard_write, focus_composer, haptic_tap, media,
        pick_directory, switch_primary_host, updater,
    };

    pub(crate) fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    pub(crate) fn app() -> App<MockRuntime> {
        mock_builder()
            .manage(ServerPin::default())
            .manage(CommittedPage::default())
            .manage(capability::ServerGrants::default())
            .manage(NativeUpdateState::default())
            .invoke_handler(tauri::generate_handler![
                super::host_settings,
                crate::manage_local_host,
                switch_primary_host,
                pick_directory,
                clipboard_read,
                clipboard_write,
                focus_composer,
                haptic_tap,
                media::save_media,
                updater::native_update_status,
                updater::check_native_update,
                updater::install_native_update,
                updater::relaunch_app,
                crate::probe_server,
                crate::local_server
            ])
            .build(tauri::generate_context!(test = true))
            .unwrap()
    }

    pub(crate) fn window(app: &App<MockRuntime>, page: &str) -> WebviewWindow<MockRuntime> {
        WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url(page)))
            .build()
            .unwrap()
    }

    pub(crate) fn pin(app: &App<MockRuntime>, server: &str) {
        use tauri::Manager;
        app.state::<ServerPin>()
            .set(app.handle(), url(server))
            .unwrap();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capability;
    use auth::DENIED;
    use media::{MAX_INLINE_MEDIA_BYTES, NOT_SAME_ORIGIN};
    use serde_json::{Value, json};
    use std::collections::BTreeSet;
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{INVOKE_KEY, MockRuntime, get_ipc_response};
    use tauri::webview::InvokeRequest;
    use tauri::{Manager, WebviewWindow};
    use test_support::{app, pin, url, window};
    use updater::{NO_UPDATE_READY, NativeUpdateStatus};

    fn invoke_json(
        window: &WebviewWindow<MockRuntime>,
        cmd: &str,
        body: Value,
    ) -> Result<Value, String> {
        let page = window.url().unwrap();
        get_ipc_response(
            window,
            InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: page,
                body: InvokeBody::Json(body),
                headers: tauri::http::HeaderMap::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .map(|response| response.deserialize::<Value>().unwrap())
        .map_err(|err| err.to_string())
    }

    fn invoke(window: &WebviewWindow<MockRuntime>, cmd: &str, body: Value) -> Result<(), String> {
        invoke_json(window, cmd, body).map(|_| ())
    }

    fn tap() -> Value {
        json!({ "style": "light" })
    }

    fn save(url: &str) -> Value {
        json!({ "url": url, "filename": "clip.mp4" })
    }

    #[test]
    fn the_shell_offers_only_commands_its_server_may_call() {
        for command in SHELL_COMMANDS {
            let permission = format!("allow-{}", command.replace('_', "-"));
            assert!(
                capability::SERVER_PERMISSIONS.contains(&permission.as_str()),
                "{permission}"
            );
        }
    }

    #[test]
    fn a_remote_page_needs_its_server_capability() {
        let app = app();
        let main = window(&app, "http://127.0.0.1:5173/");
        let refused = invoke(&main, "haptic_tap", tap()).unwrap_err();
        assert!(refused.contains("not allowed"), "{refused}");
        pin(&app, "http://127.0.0.1:5173");
        assert_eq!(invoke(&main, "haptic_tap", tap()), Ok(()));
    }

    #[test]
    fn ipv6_loopback_origin_receives_server_capability_without_opening_other_hosts() {
        let app = app();
        let main = window(&app, "http://[::1]:5173/");
        let refused = invoke(&main, "haptic_tap", tap()).unwrap_err();
        assert!(refused.contains("not allowed"), "{refused}");

        pin(&app, "http://[::1]:5173");
        assert_eq!(invoke(&main, "haptic_tap", tap()), Ok(()));

        main.navigate(url("http://[::2]:5173/")).unwrap();
        let refused_other_v6 = invoke(&main, "haptic_tap", tap()).unwrap_err();
        assert!(
            refused_other_v6.contains("not allowed"),
            "{refused_other_v6}"
        );

        main.navigate(url("http://127.0.0.1:5173/")).unwrap();
        let refused_v4 = invoke(&main, "haptic_tap", tap()).unwrap_err();
        assert!(refused_v4.contains("not allowed"), "{refused_v4}");
    }

    #[test]
    fn a_server_without_a_capability_pattern_cannot_replace_a_working_pin() {
        let app = app();
        let main = window(&app, "http://[::1]:5173/");
        pin(&app, "http://[::1]:5173");
        let unsupported = url("https://[2001:db8::1]:5173/");
        let err = app
            .state::<crate::ServerPin>()
            .set(app.handle(), unsupported)
            .unwrap_err();
        assert_eq!(err.code, "pin_failed");
        assert_eq!(invoke(&main, "haptic_tap", tap()), Ok(()));
    }

    #[test]
    fn a_previously_pinned_server_keeps_its_capability_but_not_native_commands() {
        let app = app();
        let main = window(&app, "http://127.0.0.1:5173/");
        pin(&app, "http://127.0.0.1:5173");
        pin(&app, "https://mac.tail1234.ts.net");
        assert_eq!(
            invoke(&main, "haptic_tap", tap()),
            Err(format!("{DENIED:?}"))
        );
        main.navigate(url("https://mac.tail1234.ts.net/?thread=a"))
            .unwrap();
        assert_eq!(invoke(&main, "haptic_tap", tap()), Ok(()));
    }

    #[test]
    fn every_server_permitted_command_rejects_unpinned_stale_and_launch_callers_at_runtime() {
        let payloads: &[(&str, Value)] = &[
            ("host_settings", json!({"open":false})),
            ("switch_primary_host", json!({"url": null})),
            ("pick_directory", json!({})),
            ("clipboard_read", json!({})),
            ("clipboard_write", json!({ "text": "hello" })),
            ("focus_composer", json!({})),
            ("haptic_tap", tap()),
            ("save_media", save("/local-video?path=/tmp/a.mp4")),
            ("native_update_status", json!({})),
            ("check_native_update", json!({})),
            ("install_native_update", json!({})),
            ("relaunch_app", json!({})),
        ];

        let tested: BTreeSet<String> = payloads
            .iter()
            .map(|(cmd, _)| format!("allow-{}", cmd.replace('_', "-")))
            .collect();
        let expected: BTreeSet<String> = capability::SERVER_PERMISSIONS
            .iter()
            .copied()
            .filter(|perm| perm.starts_with("allow-"))
            .map(ToString::to_string)
            .collect();
        assert_eq!(
            tested, expected,
            "runtime auth test must cover every allow-* command in SERVER_PERMISSIONS"
        );

        for (cmd, body) in payloads {
            let remote = app();
            let main = window(&remote, "http://127.0.0.1:5173/");
            let refused = invoke(&main, cmd, body.clone()).unwrap_err();
            assert!(refused.contains("not allowed"), "{cmd}: {refused}");
            pin(&remote, "http://127.0.0.1:5173");
            pin(&remote, "https://mac.tail1234.ts.net");
            assert_eq!(
                invoke(&main, cmd, body.clone()),
                Err(format!("{DENIED:?}")),
                "{cmd} must reject previously pinned origin"
            );
            let launch = app();
            let launch_main = window(&launch, "tauri://localhost/");
            assert_eq!(
                invoke(&launch_main, cmd, body.clone()),
                Err(format!("{DENIED:?}")),
                "{cmd} must reject bundled launch origin"
            );
        }
    }

    #[test]
    fn a_server_page_never_reaches_the_launch_commands() {
        let app = app();
        let main = window(&app, "http://127.0.0.1:5173/");
        pin(&app, "http://127.0.0.1:5173");
        let refused = invoke(
            &main,
            "probe_server",
            json!({ "url": "http://127.0.0.1:1" }),
        )
        .unwrap_err();
        assert!(refused.contains("not allowed"), "{refused}");
        let refused = invoke(&main, "manage_local_host", json!({"action":"install"})).unwrap_err();
        assert!(refused.contains("not allowed"), "{refused}");
        main.navigate(url("https://mac.tail1234.ts.net/")).unwrap();
        pin(&app, "https://mac.tail1234.ts.net");
        assert_eq!(
            invoke(&main, "host_settings", json!({"open":true})),
            Err(format!("{DENIED:?}"))
        );
        let refused = invoke(&main, "local_server", json!({"useLocal": true})).unwrap_err();
        assert!(refused.contains("not allowed"), "{refused}");
    }

    #[test]
    fn the_launch_page_still_reaches_its_commands() {
        let app = app();
        let main = window(&app, "tauri://localhost/");
        let failed = invoke(&main, "probe_server", json!({ "url": "not an address" })).unwrap_err();
        assert!(!failed.contains("not allowed"), "{failed}");
        assert!(failed.contains("\"invalid_address\""), "{failed}");
        #[cfg(target_os = "macos")]
        {
            let failed = invoke(
                &main,
                "probe_server",
                json!({ "url": "http://127.0.0.1:1" }),
            )
            .unwrap_err();
            assert!(failed.contains("\"https_required\""), "{failed}");
        }
        assert_eq!(
            invoke(&main, "haptic_tap", tap()),
            Err(format!("{DENIED:?}"))
        );
    }

    #[test]
    fn save_media_refuses_other_origins_before_asking_where_to_save() {
        let app = app();
        let main = window(&app, "http://127.0.0.1:5173/");
        pin(&app, "http://127.0.0.1:5173");
        for target in [
            "http://127.0.0.1:5174/x.png",
            "https://127.0.0.1:5173/x.png",
            "//evil.example/x.png",
            "file:///etc/hosts",
        ] {
            assert_eq!(
                invoke(&main, "save_media", save(target)),
                Err(format!("{NOT_SAME_ORIGIN:?}")),
                "{target}"
            );
        }
        let both = json!({ "url": "/x.png", "dataBase64": "AA==", "filename": "x.png" });
        assert!(
            invoke(&main, "save_media", both)
                .unwrap_err()
                .contains("either")
        );
        let huge = "A".repeat(MAX_INLINE_MEDIA_BYTES.div_ceil(3) * 4 + 4);
        let oversized = invoke(
            &main,
            "save_media",
            json!({ "dataBase64": huge, "filename": "x.png" }),
        )
        .unwrap_err();
        assert!(oversized.contains("too large"), "{oversized}");
    }

    #[test]
    fn relaunch_app_rejects_relaunch_when_no_update_is_ready() {
        let app = app();
        let main = window(&app, "http://127.0.0.1:5173/");
        pin(&app, "http://127.0.0.1:5173");
        for status in [
            NativeUpdateStatus::Idle,
            NativeUpdateStatus::Checking,
            NativeUpdateStatus::Available {
                version: "0.29.0".into(),
            },
            NativeUpdateStatus::Installing {
                version: "0.29.0".into(),
            },
            NativeUpdateStatus::Error {
                message: "offline".into(),
                code: None,
            },
        ] {
            app.state::<NativeUpdateState>().set_for_test(status);
            assert_eq!(
                invoke(&main, "relaunch_app", json!({})),
                Err(format!("{NO_UPDATE_READY:?}"))
            );
        }
    }

    #[test]
    fn native_update_status_and_dev_check_return_serialized_status() {
        let app = app();
        let main = window(&app, "http://127.0.0.1:5173/");
        pin(&app, "http://127.0.0.1:5173");
        assert_eq!(
            invoke_json(&main, "native_update_status", json!({})),
            Ok(json!({ "status": "idle" }))
        );
        assert_eq!(
            invoke_json(&main, "check_native_update", json!({})),
            Ok(json!({ "status": "idle" }))
        );
        assert_eq!(
            invoke_json(&main, "check_native_update", json!({ "automatic": true })),
            Ok(json!({ "status": "idle" }))
        );
        assert_eq!(
            invoke(&main, "install_native_update", json!({})),
            Err(format!("{NO_UPDATE_READY:?}"))
        );
        app.state::<NativeUpdateState>()
            .set_for_test(NativeUpdateStatus::Available {
                version: "0.29.0".into(),
            });
        assert_eq!(
            invoke_json(&main, "check_native_update", json!({ "automatic": true })),
            Ok(json!({ "status": "available", "version": "0.29.0" }))
        );
        app.state::<NativeUpdateState>()
            .set_for_test(NativeUpdateStatus::Ready {
                version: "0.29.0".into(),
            });
        assert_eq!(
            invoke_json(&main, "native_update_status", json!({})),
            Ok(json!({ "status": "ready", "version": "0.29.0" }))
        );
        app.state::<NativeUpdateState>()
            .set_for_test(NativeUpdateStatus::Error {
                message: "offline".into(),
                code: Some(updater::NativeUpdateErrorCode::CheckFailed),
            });
        assert_eq!(
            invoke_json(&main, "native_update_status", json!({})),
            Ok(json!({
                "status": "error",
                "message": "offline",
                "code": "check_failed"
            }))
        );
    }

    #[test]
    fn fuzz_ipc_serde_deserialization() {
        let mut rng = crate::tests::FuzzRng::new(0x4e61_7469_7665_0001);
        let fragments = [
            "\"",
            "{",
            "}",
            "[",
            "]",
            ":",
            ",",
            "status",
            "idle",
            "ready",
            "error",
            "version",
            "message",
            "code",
            "selection",
            "impactLight",
            "success",
            "null",
            "true",
            "123",
            "\\u0000",
        ];
        for _ in 0..400 {
            let input = if rng.next_bool() {
                String::from_utf8_lossy(&rng.next_bytes(64)).into_owned()
            } else {
                let mut out = String::new();
                for _ in 0..=rng.next_usize(12) {
                    out.push_str(rng.choose(&fragments));
                }
                out
            };
            let _ = serde_json::from_str::<HapticStyle>(&input);
            let _ = serde_json::from_str::<NativeUpdateStatus>(&input);
        }
    }
}
