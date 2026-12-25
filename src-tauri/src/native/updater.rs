#![forbid(unsafe_code)]

#[cfg(any(desktop, test))]
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
#[cfg(any(desktop, test))]
use tauri::Manager;
use tauri::{Runtime, Webview};

#[cfg(any(desktop, test))]
use crate::ServerPin;
use crate::native::auth::authorize;
#[cfg(any(desktop, test))]
use crate::native::auth::caller_allowed;

pub const NO_UPDATE_READY: &str = "No app update is ready to install.";

#[cfg(any(desktop, test))]
pub const BACKGROUND_UPDATE_TTL: Duration = Duration::from_hours(4);
#[cfg(any(desktop, test))]
pub const BACKGROUND_ERROR_RETRY_TTL: Duration = Duration::from_mins(15);
#[cfg(desktop)]
pub const BACKGROUND_POLL_INTERVAL: Duration = Duration::from_mins(30);

#[cfg(any(desktop, test))]
pub const NATIVE_UPDATE_EVENT_SCRIPT: &str = "window.dispatchEvent(new Event('ren-native-update'))";

#[cfg(any(desktop, test))]
pub fn is_update_check_disabled_value(value: Option<&str>) -> bool {
    value.is_some_and(|raw| matches!(raw.trim().to_ascii_lowercase().as_str(), "1" | "true"))
}

#[cfg(desktop)]
pub fn is_update_check_disabled() -> bool {
    is_update_check_disabled_value(std::env::var("REN_NO_UPDATE_CHECK").ok().as_deref())
}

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

#[cfg(any(desktop, test))]
#[derive(Default)]
struct UpdateInner {
    status: NativeUpdateStatus,
    in_flight: Option<tokio::sync::watch::Sender<Option<NativeUpdateStatus>>>,
    last_checked_at: Option<SystemTime>,
}

#[derive(Default)]
pub struct NativeUpdateState {
    #[cfg(any(desktop, test))]
    inner: std::sync::Mutex<UpdateInner>,
}

#[cfg(any(desktop, test))]
struct InFlightGuard<'a> {
    state: &'a NativeUpdateState,
    finished: bool,
}

#[cfg(any(desktop, test))]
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

#[cfg(any(desktop, test))]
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
        if inner.in_flight.is_some() || matches!(inner.status, NativeUpdateStatus::Ready { .. }) {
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

    fn set_installing(&self, version: String) {
        crate::lock_unpoisoned(&self.inner).status = NativeUpdateStatus::Installing { version };
    }

    fn finish_at(&self, status: NativeUpdateStatus, now: SystemTime) -> NativeUpdateStatus {
        let mut inner = crate::lock_unpoisoned(&self.inner);
        inner.status = status.clone();
        inner.last_checked_at = Some(now);
        if let Some(tx) = inner.in_flight.take() {
            let _ = tx.send(Some(status.clone()));
        }
        status
    }

    async fn run_serialized_at<F, Fut, C>(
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
    async fn run_serialized<F, Fut>(&self, job: F) -> (NativeUpdateStatus, bool)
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
    fn waiter_count(&self) -> usize {
        crate::lock_unpoisoned(&self.inner)
            .in_flight
            .as_ref()
            .map_or(0, tokio::sync::watch::Sender::receiver_count)
    }
}

#[cfg(any(desktop, test))]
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
async fn execute_native_update_check<R: Runtime>(
    app: &tauri::AppHandle<R>,
    bypass_ttl: bool,
    honor_disable: bool,
) -> NativeUpdateStatus {
    use tauri_plugin_updater::UpdaterExt;
    if tauri::is_dev() || (honor_disable && is_update_check_disabled()) {
        return NativeUpdateStatus::Idle;
    }
    let state = app.state::<NativeUpdateState>();
    let (status, completed_leader) = state
        .run_serialized_at(bypass_ttl, SystemTime::now, || async {
            notify_native_update(app);
            let updater = match app.updater() {
                Ok(updater) => updater,
                Err(err) => {
                    return NativeUpdateStatus::Error {
                        message: err.to_string(),
                        code: Some(NativeUpdateErrorCode::UpdaterUnavailable),
                    };
                }
            };
            let update = match updater.check().await {
                Ok(Some(update)) => update,
                Ok(None) => return NativeUpdateStatus::Idle,
                Err(err) => {
                    return NativeUpdateStatus::Error {
                        message: err.to_string(),
                        code: Some(NativeUpdateErrorCode::CheckFailed),
                    };
                }
            };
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
        notify_native_update(app);
    }
    status
}

#[cfg(desktop)]
pub async fn run_native_update_check<R: Runtime>(
    app: &tauri::AppHandle<R>,
    automatic: bool,
) -> NativeUpdateStatus {
    execute_native_update_check(app, true, automatic).await
}

#[cfg(desktop)]
pub async fn run_background_native_update_check<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> NativeUpdateStatus {
    execute_native_update_check(app, false, true).await
}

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
        Ok(run_native_update_check(webview.app_handle(), automatic.unwrap_or(false)).await)
    }
    #[cfg(mobile)]
    {
        let _ = automatic;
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
    use super::*;
    use crate::capability;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::UNIX_EPOCH;
    use tauri::test::{MockRuntime, mock_builder};
    use tauri::{App, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    fn app() -> App<MockRuntime> {
        mock_builder()
            .manage(ServerPin::default())
            .manage(crate::CommittedPage::default())
            .manage(capability::ServerGrants::default())
            .manage(NativeUpdateState::default())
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

            let s2 = state.clone();
            let r2 = runs.clone();
            let task2 = tauri::async_runtime::spawn(async move {
                s2.run_serialized(|| async {
                    r2.fetch_add(1, Ordering::SeqCst);
                    NativeUpdateStatus::Idle
                })
                .await
            });

            for _ in 0..200 {
                if state.waiter_count() == 1 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
            assert_eq!(state.waiter_count(), 1);

            let _ = gate_tx.send(()).await;
            let first = task1.await.unwrap();
            let second = task2.await.unwrap();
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

            let s2 = state.clone();
            let waiter = tauri::async_runtime::spawn(async move {
                s2.run_serialized(|| async { NativeUpdateStatus::Idle })
                    .await
            });

            for _ in 0..200 {
                if state.waiter_count() == 1 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
            assert_eq!(state.waiter_count(), 1);

            leader.abort();
            let _ = leader.await;
            let waiter_outcome = waiter.await.unwrap();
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

        assert!(is_update_check_disabled_value(Some("1")));
        assert!(is_update_check_disabled_value(Some(" TRUE ")));
        assert!(!is_update_check_disabled_value(Some("0")));
        assert!(!is_update_check_disabled_value(None));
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
            let noop_waker = std::task::Waker::noop();
            let mut cx = std::task::Context::from_waker(noop_waker);
            assert!(waiter_fut.as_mut().poll(&mut cx).is_pending());
            assert_eq!(state.waiter_count(), 1);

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
}
