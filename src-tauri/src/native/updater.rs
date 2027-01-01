#![forbid(unsafe_code)]

use serde::{Deserialize, Serialize};
#[cfg(desktop)]
use tauri::Manager;
use tauri::{Runtime, Webview};

use crate::native::auth::authorize;

pub const NO_UPDATE_READY: &str = "No app update is ready to install.";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum NativeUpdateErrorCode {
    UpdaterUnavailable,
    CheckFailed,
    InstallFailed,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum NativeUpdateStatus {
    #[default]
    Idle,
    Checking,
    Available {
        version: String,
    },
    Installing {
        version: String,
    },
    Ready {
        version: String,
    },
    Error {
        message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<NativeUpdateErrorCode>,
    },
}

#[derive(Default)]
pub struct NativeUpdateState {
    #[cfg(any(desktop, test))]
    inner: std::sync::Mutex<desktop::UpdateInner>,
}

#[cfg(any(desktop, test))]
mod desktop {
    use std::time::{Duration, SystemTime};

    use tauri::{Manager, Runtime};

    #[cfg(desktop)]
    use super::NativeUpdateErrorCode;
    use super::{NativeUpdateState, NativeUpdateStatus};
    use crate::ServerPin;
    use crate::native::auth::caller_allowed;

    pub const BACKGROUND_UPDATE_TTL: Duration = Duration::from_hours(4);
    pub const BACKGROUND_ERROR_RETRY_TTL: Duration = Duration::from_mins(15);
    #[cfg(desktop)]
    pub const BACKGROUND_POLL_INTERVAL: Duration = Duration::from_mins(30);

    pub const NATIVE_UPDATE_EVENT_SCRIPT: &str =
        "window.dispatchEvent(new Event('ren-native-update'))";

    pub fn is_update_check_disabled_value(value: Option<&str>) -> bool {
        value.is_some_and(|raw| matches!(raw.trim().to_ascii_lowercase().as_str(), "1" | "true"))
    }

    #[cfg(desktop)]
    pub fn is_update_check_disabled() -> bool {
        is_update_check_disabled_value(std::env::var("REN_NO_UPDATE_CHECK").ok().as_deref())
    }

    #[derive(Default)]
    pub(super) struct UpdateInner {
        pub(super) status: NativeUpdateStatus,
        pub(super) in_flight: Option<tokio::sync::watch::Sender<Option<NativeUpdateStatus>>>,
        last_checked_at: Option<SystemTime>,
        #[cfg(desktop)]
        update: Option<tauri_plugin_updater::Update>,
    }

    pub(super) struct InFlightGuard<'a> {
        pub(super) state: &'a NativeUpdateState,
        pub(super) finished: bool,
    }

    impl Drop for InFlightGuard<'_> {
        fn drop(&mut self) {
            if !self.finished {
                let mut inner = crate::lock_unpoisoned(&self.state.inner);
                if matches!(
                    inner.status,
                    NativeUpdateStatus::Checking | NativeUpdateStatus::Installing { .. }
                ) {
                    inner.status = NativeUpdateStatus::Idle;
                }
                let status = inner.status.clone();
                if let Some(tx) = inner.in_flight.take() {
                    let _ = tx.send(Some(status));
                }
            }
        }
    }

    impl NativeUpdateState {
        pub fn snapshot(&self) -> NativeUpdateStatus {
            crate::lock_unpoisoned(&self.inner).status.clone()
        }

        pub fn is_ready(&self) -> bool {
            matches!(
                crate::lock_unpoisoned(&self.inner).status,
                NativeUpdateStatus::Ready { .. }
            )
        }

        fn is_due_inner(inner: &UpdateInner, now: SystemTime) -> bool {
            if inner.in_flight.is_some() || matches!(inner.status, NativeUpdateStatus::Ready { .. })
            {
                return false;
            }
            let Some(checked_at) = inner.last_checked_at else {
                return true;
            };
            let ttl = if matches!(inner.status, NativeUpdateStatus::Error { .. }) {
                BACKGROUND_ERROR_RETRY_TTL
            } else {
                BACKGROUND_UPDATE_TTL
            };
            match now.duration_since(checked_at) {
                Ok(elapsed) => elapsed >= ttl,
                Err(_) => true,
            }
        }

        pub fn is_background_check_due_at(&self, now: SystemTime) -> bool {
            let inner = crate::lock_unpoisoned(&self.inner);
            Self::is_due_inner(&inner, now)
        }

        #[cfg(desktop)]
        pub fn is_background_check_due(&self) -> bool {
            self.is_background_check_due_at(SystemTime::now())
        }

        pub(super) fn set_installing(&self, version: String) {
            crate::lock_unpoisoned(&self.inner).status = NativeUpdateStatus::Installing { version };
        }

        pub(super) fn finish_at(
            &self,
            status: NativeUpdateStatus,
            now: SystemTime,
        ) -> NativeUpdateStatus {
            let mut inner = crate::lock_unpoisoned(&self.inner);
            inner.status = status.clone();
            inner.last_checked_at = Some(now);
            if let Some(tx) = inner.in_flight.take() {
                let _ = tx.send(Some(status.clone()));
            }
            status
        }

        pub(super) async fn run_serialized_at<F, Fut, C>(
            &self,
            force: bool,
            now: C,
            job: F,
        ) -> (NativeUpdateStatus, bool)
        where
            F: FnOnce() -> Fut,
            Fut: Future<Output = NativeUpdateStatus>,
            C: Fn() -> SystemTime,
        {
            let receiver = {
                let mut inner = crate::lock_unpoisoned(&self.inner);
                if matches!(inner.status, NativeUpdateStatus::Ready { .. }) {
                    return (inner.status.clone(), false);
                }
                if let Some(tx) = &inner.in_flight {
                    if !force {
                        return (inner.status.clone(), false);
                    }
                    Some(tx.subscribe())
                } else if !force && !Self::is_due_inner(&inner, now()) {
                    return (inner.status.clone(), false);
                } else {
                    let (tx, _) = tokio::sync::watch::channel(None);
                    inner.in_flight = Some(tx);
                    inner.status = NativeUpdateStatus::Checking;
                    None
                }
            };
            if let Some(mut rx) = receiver {
                let status = rx
                    .wait_for(Option::is_some)
                    .await
                    .ok()
                    .and_then(|value| value.clone())
                    .unwrap_or_else(|| self.snapshot());
                return (status, false);
            }
            let mut guard = InFlightGuard {
                state: self,
                finished: false,
            };
            let status = job().await;
            guard.finished = true;
            (self.finish_at(status, now()), true)
        }

        #[cfg(test)]
        pub(super) async fn run_serialized<F, Fut>(&self, job: F) -> (NativeUpdateStatus, bool)
        where
            F: FnOnce() -> Fut,
            Fut: Future<Output = NativeUpdateStatus>,
        {
            self.run_serialized_at(true, SystemTime::now, job).await
        }

        #[cfg(test)]
        pub(crate) fn set_for_test(&self, status: NativeUpdateStatus) {
            crate::lock_unpoisoned(&self.inner).status = status;
        }

        #[cfg(test)]
        pub(super) fn waiter_count(&self) -> usize {
            crate::lock_unpoisoned(&self.inner)
                .in_flight
                .as_ref()
                .map_or(0, tokio::sync::watch::Sender::receiver_count)
        }
    }

    pub fn notify_native_update<R: Runtime>(app: &tauri::AppHandle<R>) -> bool {
        let Some(window) = app.get_webview_window("main") else {
            return false;
        };
        let Ok(page) = window.url() else {
            return false;
        };
        let pinned = crate::lock_unpoisoned(&app.state::<ServerPin>().0).clone();
        let home = crate::home_url(app.config());
        if !caller_allowed(&page, pinned.as_ref(), &home, tauri::is_dev()) {
            return false;
        }
        window.eval(NATIVE_UPDATE_EVENT_SCRIPT).is_ok()
    }

    #[cfg(desktop)]
    pub(super) async fn execute_native_update_check<R: Runtime>(
        app: &tauri::AppHandle<R>,
        manual: bool,
        builder: tauri_plugin_updater::UpdaterBuilder,
    ) -> NativeUpdateStatus {
        let state = app.state::<NativeUpdateState>();
        let (status, completed_leader) = state
            .run_serialized_at(manual, SystemTime::now, || async {
                crate::lock_unpoisoned(&state.inner).update = None;
                notify_native_update(app);
                let updater = match builder
                    .configure_client(crate::probe::with_network_timeouts)
                    .build()
                {
                    Ok(updater) => updater,
                    Err(err) => {
                        return NativeUpdateStatus::Error {
                            message: err.to_string(),
                            code: Some(NativeUpdateErrorCode::UpdaterUnavailable),
                        };
                    }
                };
                match updater.check().await {
                    Ok(Some(update)) => {
                        let version = update.version.clone();
                        crate::lock_unpoisoned(&state.inner).update = Some(update);
                        NativeUpdateStatus::Available { version }
                    }
                    Ok(None) => NativeUpdateStatus::Idle,
                    Err(err) => NativeUpdateStatus::Error {
                        message: err.to_string(),
                        code: Some(NativeUpdateErrorCode::CheckFailed),
                    },
                }
            })
            .await;
        if completed_leader {
            notify_native_update(app);
        }
        status
    }

    #[cfg(desktop)]
    pub async fn run_native_update_check<R: Runtime>(
        app: &tauri::AppHandle<R>,
        manual: bool,
    ) -> NativeUpdateStatus {
        use tauri_plugin_updater::UpdaterExt;
        if tauri::is_dev() || (!manual && is_update_check_disabled()) {
            return NativeUpdateStatus::Idle;
        }
        execute_native_update_check(app, manual, app.updater_builder()).await
    }

    #[cfg(desktop)]
    pub(super) async fn install<R: Runtime>(
        app: &tauri::AppHandle<R>,
    ) -> Result<NativeUpdateStatus, String> {
        let state = app.state::<NativeUpdateState>();
        let update = {
            let inner = crate::lock_unpoisoned(&state.inner);
            inner.update.clone().ok_or(super::NO_UPDATE_READY)?
        };
        let (status, completed_leader) = state
            .run_serialized_at(true, SystemTime::now, || async {
                let version = update.version.clone();
                state.set_installing(version.clone());
                notify_native_update(app);
                match update.download_and_install(|_, _| {}, || {}).await {
                    Ok(()) => NativeUpdateStatus::Ready { version },
                    Err(err) => NativeUpdateStatus::Error {
                        message: err.to_string(),
                        code: Some(NativeUpdateErrorCode::InstallFailed),
                    },
                }
            })
            .await;
        if completed_leader {
            if matches!(status, NativeUpdateStatus::Ready { .. }) {
                app.restart();
            }
            notify_native_update(app);
        }
        Ok(status)
    }
}

#[cfg(desktop)]
pub use desktop::{BACKGROUND_POLL_INTERVAL, is_update_check_disabled, run_native_update_check};

#[tauri::command]
pub async fn native_update_status<R: Runtime>(
    webview: Webview<R>,
    state: tauri::State<'_, NativeUpdateState>,
) -> Result<NativeUpdateStatus, String> {
    authorize(&webview)?;
    #[cfg(desktop)]
    {
        Ok(state.snapshot())
    }
    #[cfg(mobile)]
    {
        let _ = state;
        Ok(NativeUpdateStatus::Idle)
    }
}

#[tauri::command]
pub async fn check_native_update<R: Runtime>(
    webview: Webview<R>,
    automatic: Option<bool>,
) -> Result<NativeUpdateStatus, String> {
    authorize(&webview)?;
    #[cfg(desktop)]
    {
        if automatic.unwrap_or(false) {
            return Ok(webview.state::<NativeUpdateState>().snapshot());
        }
        Ok(run_native_update_check(webview.app_handle(), true).await)
    }
    #[cfg(mobile)]
    {
        let _ = automatic;
        Err("Native app updates are only available in ren for Mac.".into())
    }
}

#[tauri::command]
pub async fn install_native_update<R: Runtime>(
    webview: Webview<R>,
) -> Result<NativeUpdateStatus, String> {
    authorize(&webview)?;
    #[cfg(desktop)]
    {
        desktop::install(webview.app_handle()).await
    }
    #[cfg(mobile)]
    {
        Err("Native app updates are only available in ren for Mac.".into())
    }
}

#[tauri::command]
pub async fn relaunch_app<R: Runtime>(
    webview: Webview<R>,
    state: tauri::State<'_, NativeUpdateState>,
) -> Result<(), String> {
    authorize(&webview)?;
    #[cfg(desktop)]
    {
        if !state.is_ready() {
            return Err(NO_UPDATE_READY.into());
        }
        webview.app_handle().restart();
    }
    #[cfg(mobile)]
    {
        let _ = state;
        Err(NO_UPDATE_READY.into())
    }
}

#[cfg(test)]
mod tests {
    use super::desktop::{
        BACKGROUND_ERROR_RETRY_TTL, BACKGROUND_UPDATE_TTL, InFlightGuard,
        is_update_check_disabled_value, notify_native_update,
    };
    use super::*;
    use crate::native::test_support::{app, pin, url, window};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    #[cfg(desktop)]
    #[test]
    fn checks_only_fetch_metadata_until_explicit_install() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use tauri_plugin_updater::UpdaterExt;

        let app = app();
        app.handle()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let metadata =
            format!(r#"{{"version":"99.0.0","url":"{base}/app","signature":"invalid"}}"#);
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten().take(3) {
                let mut request = [0; 1024];
                let _ = stream.read(&mut request).unwrap();
                let manifest = request.starts_with(b"GET /latest.json ");
                tx.send(manifest).unwrap();
                let body = if manifest {
                    metadata.as_str()
                } else {
                    "invalid"
                };
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        });
        tauri::async_runtime::block_on(async {
            assert_eq!(
                desktop::install(app.handle()).await,
                Err(NO_UPDATE_READY.into())
            );
            for manual in [false, true] {
                let builder = app
                    .updater_builder()
                    .endpoints(vec![url(&format!("{base}/latest.json"))])
                    .unwrap()
                    .no_proxy()
                    .timeout(Duration::from_secs(3));
                let result =
                    desktop::execute_native_update_check(app.handle(), manual, builder).await;
                assert_eq!(
                    result,
                    NativeUpdateStatus::Available {
                        version: "99.0.0".into()
                    }
                );
                assert!(rx.try_recv().unwrap());
                assert!(rx.try_recv().is_err());
            }
            assert!(matches!(
                desktop::install(app.handle()).await,
                Ok(NativeUpdateStatus::Error {
                    code: Some(NativeUpdateErrorCode::InstallFailed),
                    ..
                })
            ));
            assert!(!rx.try_recv().unwrap());
        });
    }

    #[test]
    fn notify_native_update_checks_caller_allowed_before_notifying() {
        let app = app();
        assert!(!notify_native_update(app.handle()));
        let main = window(&app, "http://127.0.0.1:5173/");
        assert!(!notify_native_update(app.handle()));
        pin(&app, "https://mac.tail1234.ts.net");
        assert!(!notify_native_update(app.handle()));
        pin(&app, "http://127.0.0.1:5173");
        assert!(notify_native_update(app.handle()));
        main.navigate(url("tauri://localhost/")).unwrap();
        assert!(!notify_native_update(app.handle()));
    }

    fn assert_waiter_registered(
        state: &NativeUpdateState,
        waiter: std::pin::Pin<&mut impl Future>,
    ) {
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(waiter.poll(&mut cx).is_pending());
        assert_eq!(state.waiter_count(), 1);
    }

    #[test]
    fn serialized_update_checks_join_in_flight_work_and_keep_ready_state() {
        let state = Arc::new(NativeUpdateState::default());
        let runs = Arc::new(AtomicUsize::new(0));
        let (gate_tx, mut gate_rx) = tauri::async_runtime::channel::<()>(1);
        let (started_tx, mut started_rx) = tauri::async_runtime::channel::<()>(1);

        let (first, second, third) = tauri::async_runtime::block_on(async {
            let s1 = state.clone();
            let r1 = runs.clone();
            let task1 = tauri::async_runtime::spawn(async move {
                s1.run_serialized(|| async {
                    r1.fetch_add(1, Ordering::SeqCst);
                    let _ = started_tx.send(()).await;
                    let _ = gate_rx.recv().await;
                    s1.set_installing("0.29.0".into());
                    NativeUpdateStatus::Ready {
                        version: "0.29.0".into(),
                    }
                })
                .await
            });

            started_rx.recv().await;
            assert_eq!(state.snapshot(), NativeUpdateStatus::Checking);

            let mut waiter = std::pin::pin!(state.run_serialized(|| async {
                runs.fetch_add(1, Ordering::SeqCst);
                NativeUpdateStatus::Idle
            }));
            assert_waiter_registered(&state, waiter.as_mut());

            let _ = gate_tx.send(()).await;
            let first = task1.await.unwrap();
            let second = waiter.await;
            assert_eq!(state.waiter_count(), 0);
            let third = state
                .run_serialized(|| async {
                    runs.fetch_add(1, Ordering::SeqCst);
                    NativeUpdateStatus::Idle
                })
                .await;
            (first, second, third)
        });

        assert_eq!(runs.load(Ordering::SeqCst), 1);
        let ready = NativeUpdateStatus::Ready {
            version: "0.29.0".into(),
        };
        assert_eq!(first, (ready.clone(), true));
        assert_eq!(second, (ready.clone(), false));
        assert_eq!(third, (ready.clone(), false));
        assert_eq!(state.snapshot(), ready);
    }

    #[test]
    fn failed_or_cancelled_update_check_wakes_waiters_and_can_be_retried() {
        let state = Arc::new(NativeUpdateState::default());
        let err_outcome = tauri::async_runtime::block_on(state.run_serialized(|| async {
            NativeUpdateStatus::Error {
                message: "offline".into(),
                code: Some(NativeUpdateErrorCode::CheckFailed),
            }
        }));
        assert_eq!(
            err_outcome,
            (
                NativeUpdateStatus::Error {
                    message: "offline".into(),
                    code: Some(NativeUpdateErrorCode::CheckFailed),
                },
                true
            )
        );

        let (started_tx, mut started_rx) = tauri::async_runtime::channel::<()>(1);
        let (_hold_tx, mut hold_rx) = tauri::async_runtime::channel::<()>(1);
        let (waiter_outcome, retry_outcome) = tauri::async_runtime::block_on(async {
            let s1 = state.clone();
            let leader = tauri::async_runtime::spawn(async move {
                s1.run_serialized(|| async {
                    s1.set_installing("0.29.0".into());
                    let _ = started_tx.send(()).await;
                    let _ = hold_rx.recv().await;
                    NativeUpdateStatus::Ready {
                        version: "0.29.0".into(),
                    }
                })
                .await
            });

            started_rx.recv().await;
            assert_eq!(
                state.snapshot(),
                NativeUpdateStatus::Installing {
                    version: "0.29.0".into()
                }
            );

            let mut waiter =
                std::pin::pin!(state.run_serialized(|| async { NativeUpdateStatus::Idle }));
            assert_waiter_registered(&state, waiter.as_mut());

            leader.abort();
            let _ = leader.await;
            let waiter_outcome = waiter.await;
            assert_eq!(state.snapshot(), NativeUpdateStatus::Idle);
            assert_eq!(state.waiter_count(), 0);

            let retry_outcome = state
                .run_serialized(|| async {
                    NativeUpdateStatus::Ready {
                        version: "0.29.0".into(),
                    }
                })
                .await;
            (waiter_outcome, retry_outcome)
        });

        assert_eq!(waiter_outcome, (NativeUpdateStatus::Idle, false));
        assert_eq!(
            retry_outcome,
            (
                NativeUpdateStatus::Ready {
                    version: "0.29.0".into()
                },
                true
            )
        );
    }

    #[test]
    fn background_update_checks_honor_ttl_error_retry_and_manual_force() {
        let state = NativeUpdateState::default();
        let runs = AtomicUsize::new(0);
        let t0 = UNIX_EPOCH + Duration::from_hours(500_000);
        let clock = std::sync::Mutex::new(t0);
        let now = || *clock.lock().unwrap();

        assert!(state.is_background_check_due_at(t0));
        let first = tauri::async_runtime::block_on(state.run_serialized_at(false, now, || async {
            runs.fetch_add(1, Ordering::SeqCst);
            NativeUpdateStatus::Idle
        }));
        assert_eq!(first, (NativeUpdateStatus::Idle, true));
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        assert!(
            !state.is_background_check_due_at(t0 + BACKGROUND_UPDATE_TTL - Duration::from_secs(1))
        );

        *clock.lock().unwrap() = t0 + BACKGROUND_UPDATE_TTL - Duration::from_secs(1);
        let skipped =
            tauri::async_runtime::block_on(state.run_serialized_at(false, now, || async {
                runs.fetch_add(1, Ordering::SeqCst);
                NativeUpdateStatus::Idle
            }));
        assert_eq!(skipped, (NativeUpdateStatus::Idle, false));
        assert_eq!(runs.load(Ordering::SeqCst), 1);

        let forced = tauri::async_runtime::block_on(state.run_serialized_at(true, now, || async {
            runs.fetch_add(1, Ordering::SeqCst);
            NativeUpdateStatus::Error {
                message: "offline".into(),
                code: None,
            }
        }));
        assert_eq!(
            forced,
            (
                NativeUpdateStatus::Error {
                    message: "offline".into(),
                    code: None,
                },
                true
            )
        );
        assert_eq!(runs.load(Ordering::SeqCst), 2);

        let err_at = now();
        assert!(!state.is_background_check_due_at(
            err_at + BACKGROUND_ERROR_RETRY_TTL - Duration::from_secs(1)
        ));
        assert!(state.is_background_check_due_at(err_at + BACKGROUND_ERROR_RETRY_TTL));

        *clock.lock().unwrap() = err_at + BACKGROUND_ERROR_RETRY_TTL;
        let retried =
            tauri::async_runtime::block_on(state.run_serialized_at(false, now, || async {
                runs.fetch_add(1, Ordering::SeqCst);
                NativeUpdateStatus::Idle
            }));
        assert_eq!(retried, (NativeUpdateStatus::Idle, true));
        assert_eq!(runs.load(Ordering::SeqCst), 3);

        let idle_at = now();
        assert!(state.is_background_check_due_at(idle_at + BACKGROUND_UPDATE_TTL));
        assert!(state.is_background_check_due_at(idle_at - Duration::from_secs(60)));

        *clock.lock().unwrap() = idle_at + BACKGROUND_UPDATE_TTL;
        let ready = tauri::async_runtime::block_on(state.run_serialized_at(false, now, || async {
            runs.fetch_add(1, Ordering::SeqCst);
            NativeUpdateStatus::Ready {
                version: "0.3.0".into(),
            }
        }));
        assert_eq!(
            ready,
            (
                NativeUpdateStatus::Ready {
                    version: "0.3.0".into()
                },
                true
            )
        );
        assert!(!state.is_background_check_due_at(idle_at + BACKGROUND_UPDATE_TTL * 10));
    }

    #[test]
    fn only_one_and_true_disable_update_checks() {
        for enabled in [
            "1",
            " 1\n",
            "true",
            " TRUE ",
            "\u{00a0}TrUe\t",
            "\u{2003}tRuE\r\n",
            &format!("{}TrUe{}", " ".repeat(256), "\t".repeat(256)),
        ] {
            assert!(is_update_check_disabled_value(Some(enabled)), "{enabled:?}");
        }
        for disabled in [
            None,
            Some(""),
            Some(&" ".repeat(4_096)),
            Some("0"),
            Some("false"),
            Some("yes"),
            Some("on"),
            Some("10"),
            Some("01"),
            Some("1\0"),
            Some("tru"),
            Some("true\0"),
            Some("true1"),
            Some("tr\0ue"),
        ] {
            assert!(!is_update_check_disabled_value(disabled), "{disabled:?}");
        }
    }

    #[test]
    fn waiter_receives_its_own_flight_result_even_if_a_retry_finishes_before_it_resumes() {
        let state = Arc::new(NativeUpdateState::default());
        let (started_tx, mut started_rx) = tauri::async_runtime::channel::<()>(1);
        let (release_tx, mut release_rx) = tauri::async_runtime::channel::<()>(1);

        let (first, retry, waiter) = tauri::async_runtime::block_on(async {
            let s1 = state.clone();
            let leader = tauri::async_runtime::spawn(async move {
                s1.run_serialized(|| async {
                    let _ = started_tx.send(()).await;
                    let _ = release_rx.recv().await;
                    NativeUpdateStatus::Error {
                        message: "offline".into(),
                        code: None,
                    }
                })
                .await
            });

            started_rx.recv().await;

            let mut waiter_fut =
                std::pin::pin!(state.run_serialized(|| async { NativeUpdateStatus::Idle }));
            assert_waiter_registered(&state, waiter_fut.as_mut());

            let _ = release_tx.send(()).await;
            let first = leader.await.unwrap();

            let retry = state
                .run_serialized(|| async { NativeUpdateStatus::Idle })
                .await;

            let waiter = waiter_fut.await;
            (first, retry, waiter)
        });

        let offline = NativeUpdateStatus::Error {
            message: "offline".into(),
            code: None,
        };
        assert_eq!(first, (offline.clone(), true));
        assert_eq!(retry, (NativeUpdateStatus::Idle, true));
        assert_eq!(waiter, (offline, false));
    }

    #[test]
    fn in_flight_guard_recovers_from_a_poisoned_mutex_while_unwinding() {
        let state = Arc::new(NativeUpdateState::default());
        let (tx, mut rx) = tokio::sync::watch::channel(None);
        let poisoned = state.clone();
        let _ = std::thread::spawn(move || {
            let mut inner = crate::lock_unpoisoned(&poisoned.inner);
            inner.in_flight = Some(tx);
            inner.status = NativeUpdateStatus::Checking;
            std::panic::resume_unwind(Box::new("poison"));
        })
        .join();
        assert!(state.inner.is_poisoned());
        let unwinding = state.clone();
        let result = std::thread::spawn(move || {
            let _guard = InFlightGuard {
                state: &unwinding,
                finished: false,
            };
            std::panic::resume_unwind(Box::new("unwind with guard"));
        })
        .join();
        assert!(result.is_err());
        assert_eq!(state.snapshot(), NativeUpdateStatus::Idle);
        assert_eq!(state.waiter_count(), 0);
        let completed = tauri::async_runtime::block_on(async {
            rx.wait_for(Option::is_some).await.unwrap().clone()
        });
        assert_eq!(completed, Some(NativeUpdateStatus::Idle));
    }

    #[test]
    fn background_check_due_boundaries() {
        let boundary_state = NativeUpdateState::default();
        let base = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        let far_future = UNIX_EPOCH
            .checked_add(Duration::from_secs(u64::MAX))
            .or_else(|| UNIX_EPOCH.checked_add(Duration::from_secs(u64::from(u32::MAX) * 1_000)))
            .unwrap_or(base + Duration::from_hours(1_000_000));
        let pre_epoch = UNIX_EPOCH
            .checked_sub(Duration::from_secs(3_600))
            .unwrap_or(UNIX_EPOCH);

        for ts in [UNIX_EPOCH, pre_epoch, base, far_future] {
            assert!(boundary_state.is_background_check_due_at(ts));
        }

        let _ = boundary_state.finish_at(NativeUpdateStatus::Idle, base);
        assert!(!boundary_state.is_background_check_due_at(base));
        assert!(!boundary_state.is_background_check_due_at(
            base + BACKGROUND_UPDATE_TTL.saturating_sub(Duration::from_nanos(1))
        ));
        assert!(boundary_state.is_background_check_due_at(base + BACKGROUND_UPDATE_TTL));
        assert!(boundary_state.is_background_check_due_at(far_future));
        assert!(boundary_state.is_background_check_due_at(base - Duration::from_nanos(1)));
        assert!(boundary_state.is_background_check_due_at(UNIX_EPOCH));
        assert!(boundary_state.is_background_check_due_at(pre_epoch));

        let _ = boundary_state.finish_at(
            NativeUpdateStatus::Error {
                message: "net".into(),
                code: Some(NativeUpdateErrorCode::CheckFailed),
            },
            base,
        );
        assert!(!boundary_state.is_background_check_due_at(
            base + BACKGROUND_ERROR_RETRY_TTL.saturating_sub(Duration::from_nanos(1))
        ));
        assert!(boundary_state.is_background_check_due_at(base + BACKGROUND_ERROR_RETRY_TTL));
        assert!(boundary_state.is_background_check_due_at(base - Duration::from_secs(1)));

        let _ = boundary_state.finish_at(
            NativeUpdateStatus::Ready {
                version: "1.0.0".into(),
            },
            base,
        );
        for ts in [UNIX_EPOCH, pre_epoch, base, far_future] {
            assert!(!boundary_state.is_background_check_due_at(ts));
        }
    }

    #[test]
    fn native_update_status_serde_roundtrip() {
        for status in [
            NativeUpdateStatus::Idle,
            NativeUpdateStatus::Checking,
            NativeUpdateStatus::Available {
                version: "0.3.0".into(),
            },
            NativeUpdateStatus::Installing {
                version: "0.3.0".into(),
            },
            NativeUpdateStatus::Ready {
                version: "0.3.1".into(),
            },
            NativeUpdateStatus::Error {
                message: "offline".into(),
                code: None,
            },
            NativeUpdateStatus::Error {
                message: "unavailable".into(),
                code: Some(NativeUpdateErrorCode::UpdaterUnavailable),
            },
            NativeUpdateStatus::Error {
                message: "check".into(),
                code: Some(NativeUpdateErrorCode::CheckFailed),
            },
            NativeUpdateStatus::Error {
                message: "install".into(),
                code: Some(NativeUpdateErrorCode::InstallFailed),
            },
        ] {
            let encoded = serde_json::to_string(&status).unwrap();
            let decoded: NativeUpdateStatus = serde_json::from_str(&encoded).unwrap();
            assert_eq!(decoded, status);
        }
    }

    #[test]
    fn fuzz_update_state_machine() {
        let mut rng = crate::tests::FuzzRng::new(0x5570_6461_7465_0002);
        let base = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        let almost_error_ttl = BACKGROUND_ERROR_RETRY_TTL.saturating_sub(Duration::from_secs(1));
        let almost_update_ttl = BACKGROUND_UPDATE_TTL.saturating_sub(Duration::from_secs(1));

        let mut leader_runs = 0usize;
        let mut skipped_runs = 0usize;
        let mut ready_hits = 0usize;

        for _ in 0..20 {
            let state = NativeUpdateState::default();
            let mut now = base;
            let mut expected_status = NativeUpdateStatus::Idle;
            let mut expected_last_checked: Option<SystemTime> = None;

            for step in 0..30 {
                now = match rng.next_usize(7) {
                    0 => now,
                    1 => now.checked_add(almost_error_ttl).unwrap_or(now),
                    2 => now.checked_add(BACKGROUND_ERROR_RETRY_TTL).unwrap_or(now),
                    3 => now.checked_add(almost_update_ttl).unwrap_or(now),
                    4 => now.checked_add(BACKGROUND_UPDATE_TTL).unwrap_or(now),
                    5 => now
                        .checked_sub(Duration::from_secs(1 + u64::from(rng.next_u8()) * 60))
                        .unwrap_or(UNIX_EPOCH),
                    _ => now
                        .checked_add(Duration::from_secs(u64::from(rng.next_u8()) * 120))
                        .unwrap_or(now),
                };

                let expected_due = if matches!(expected_status, NativeUpdateStatus::Ready { .. }) {
                    false
                } else if let Some(checked) = expected_last_checked {
                    let ttl = if matches!(expected_status, NativeUpdateStatus::Error { .. }) {
                        BACKGROUND_ERROR_RETRY_TTL
                    } else {
                        BACKGROUND_UPDATE_TTL
                    };
                    now.duration_since(checked)
                        .map_or(true, |elapsed| elapsed >= ttl)
                } else {
                    true
                };

                assert_eq!(state.is_background_check_due_at(now), expected_due);
                assert_eq!(
                    state.is_ready(),
                    matches!(expected_status, NativeUpdateStatus::Ready { .. })
                );

                let force = rng.next_bool();
                let next_outcome = match rng.next_usize(10) {
                    0 => NativeUpdateStatus::Ready {
                        version: format!("0.{step}.{}", rng.next_u8()),
                    },
                    1..=4 => NativeUpdateStatus::Error {
                        message: format!("err-{step}"),
                        code: match rng.next_usize(4) {
                            0 => None,
                            1 => Some(NativeUpdateErrorCode::UpdaterUnavailable),
                            2 => Some(NativeUpdateErrorCode::CheckFailed),
                            _ => Some(NativeUpdateErrorCode::InstallFailed),
                        },
                    },
                    _ => NativeUpdateStatus::Idle,
                };

                let ran = AtomicUsize::new(0);
                let (actual_status, is_leader) =
                    tauri::async_runtime::block_on(state.run_serialized_at(
                        force,
                        || now,
                        || async {
                            ran.fetch_add(1, Ordering::SeqCst);
                            if matches!(next_outcome, NativeUpdateStatus::Ready { .. }) {
                                state.set_installing("pending".into());
                            }
                            next_outcome.clone()
                        },
                    ));

                let should_run = !matches!(expected_status, NativeUpdateStatus::Ready { .. })
                    && (force || expected_due);
                assert_eq!(is_leader, should_run);
                assert_eq!(ran.load(Ordering::SeqCst), usize::from(should_run));
                if should_run {
                    expected_status = next_outcome;
                    expected_last_checked = Some(now);
                    leader_runs += 1;
                } else {
                    skipped_runs += 1;
                }
                if matches!(expected_status, NativeUpdateStatus::Ready { .. }) {
                    ready_hits += 1;
                }
                assert_eq!(actual_status, expected_status);
                assert_eq!(state.snapshot(), expected_status);
            }
        }

        assert!(leader_runs > 80);
        assert!(skipped_runs > 80);
        assert!(ready_hits > 15);
    }

    #[test]
    fn fuzz_native_update_status_serde_roundtrip() {
        let mut rng = crate::tests::FuzzRng::new(0x5570_6461_7465_0003);
        for _ in 0..250 {
            let raw_bytes = rng.next_bytes(64);
            let text = String::from_utf8_lossy(&raw_bytes).into_owned();
            let status = match rng.next_usize(5) {
                0 => NativeUpdateStatus::Idle,
                1 => NativeUpdateStatus::Checking,
                2 => NativeUpdateStatus::Installing { version: text },
                3 => NativeUpdateStatus::Ready { version: text },
                _ => NativeUpdateStatus::Error {
                    message: text,
                    code: match rng.next_usize(4) {
                        0 => None,
                        1 => Some(NativeUpdateErrorCode::UpdaterUnavailable),
                        2 => Some(NativeUpdateErrorCode::CheckFailed),
                        _ => Some(NativeUpdateErrorCode::InstallFailed),
                    },
                },
            };
            let encoded = serde_json::to_string(&status).unwrap();
            let decoded: NativeUpdateStatus = serde_json::from_str(&encoded).unwrap();
            assert_eq!(decoded, status);
        }
    }
}
