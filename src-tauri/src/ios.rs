#[cfg(target_os = "ios")]
use std::sync::Arc;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Runtime};
#[cfg(target_os = "ios")]
use tauri::{WebviewWindow, WebviewWindowBuilder};

use crate::{lock_unpoisoned, native, navigation, recovery};

const FOREGROUND_WAKE_DEDUP: Duration = Duration::from_millis(500);

#[derive(Default)]
struct ForegroundWakeInner {
    last_wake: Option<Instant>,
    in_flight: bool,
}

#[derive(Default)]
struct ForegroundWakeGate {
    inner: Mutex<ForegroundWakeInner>,
}

struct WakeInFlightGuard<'a> {
    inner: &'a Mutex<ForegroundWakeInner>,
    active: bool,
}

impl Drop for WakeInFlightGuard<'_> {
    fn drop(&mut self) {
        if self.active {
            lock_unpoisoned(self.inner).in_flight = false;
        }
    }
}

impl ForegroundWakeGate {
    fn try_wake_at(&self, now: Instant, dispatch: impl FnOnce() -> bool) -> bool {
        {
            let mut inner = lock_unpoisoned(&self.inner);
            if inner.in_flight
                || inner
                    .last_wake
                    .is_some_and(|prev| now.saturating_duration_since(prev) < FOREGROUND_WAKE_DEDUP)
            {
                return false;
            }
            inner.in_flight = true;
        }
        let mut guard = WakeInFlightGuard {
            inner: &self.inner,
            active: true,
        };
        let dispatched = dispatch();
        let mut inner = lock_unpoisoned(&self.inner);
        inner.in_flight = false;
        guard.active = false;
        if dispatched {
            inner.last_wake = Some(now);
        }
        dispatched
    }
}

fn dispatch_ios_wake_at<R: Runtime>(
    app: &AppHandle<R>,
    reason: navigation::NativeWakeReason,
    now: Instant,
    schedule_deferred: impl FnOnce(&tauri::Webview<R>, Duration, u64),
) -> bool {
    if app
        .state::<recovery::TerminateRecoveryGuard>()
        .has_pending()
    {
        return app.get_webview_window("main").is_some_and(|window| {
            let webview = window.as_ref();
            recovery::recover_terminated_webview_at(webview, now, |delay, generation| {
                schedule_deferred(webview, delay, generation);
            })
        });
    }
    native::notify_native_wake(app, reason)
}

#[cfg(target_os = "ios")]
fn dispatch_ios_wake(app: &AppHandle, reason: navigation::NativeWakeReason) -> bool {
    dispatch_ios_wake_at(
        app,
        reason,
        Instant::now(),
        recovery::schedule_deferred_recovery,
    )
}

#[cfg(target_os = "ios")]
fn prepare_webview(webview: tauri::webview::PlatformWebview) {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObjectProtocol};
    use objc2::{msg_send, sel};
    use objc2_ui_kit::{
        UIColor, UIScrollView, UIScrollViewContentInsetAdjustmentBehavior, UIUserInterfaceStyle,
        UIView,
    };
    let Some(view) = (unsafe { webview.inner().cast::<UIView>().as_ref() }) else {
        return;
    };
    let (red, green, blue) = crate::LAUNCH_BG_RGB;
    let bg = UIColor::colorWithRed_green_blue_alpha(red, green, blue, 1.0);
    view.setOverrideUserInterfaceStyle(UIUserInterfaceStyle::Dark);
    if let Some(window) = view.window() {
        window.setOverrideUserInterfaceStyle(UIUserInterfaceStyle::Dark);
        window.setBackgroundColor(Some(&bg));
    }
    if view.respondsToSelector(sel!(setUnderPageBackgroundColor:)) {
        let _: () = unsafe { msg_send![view, setUnderPageBackgroundColor: &*bg] };
    }
    let scroll_view: Retained<UIScrollView> = unsafe { msg_send![view, scrollView] };
    scroll_view
        .setContentInsetAdjustmentBehavior(UIScrollViewContentInsetAdjustmentBehavior::Never);
    let top: Option<Retained<AnyObject>> = if scroll_view.respondsToSelector(sel!(topEdgeEffect)) {
        unsafe { msg_send![&*scroll_view, topEdgeEffect] }
    } else {
        None
    };
    let bottom: Option<Retained<AnyObject>> =
        if scroll_view.respondsToSelector(sel!(bottomEdgeEffect)) {
            unsafe { msg_send![&*scroll_view, bottomEdgeEffect] }
        } else {
            None
        };
    for effect in [top, bottom].into_iter().flatten() {
        let hideable: bool = unsafe { msg_send![&*effect, respondsToSelector: sel!(setHidden:)] };
        if hideable {
            let _: () = unsafe { msg_send![&*effect, setHidden: true] };
        }
    }
}

#[cfg(target_os = "ios")]
pub(crate) fn configure_window_builder(
    builder: WebviewWindowBuilder<'_, tauri::Wry, AppHandle>,
) -> WebviewWindowBuilder<'_, tauri::Wry, AppHandle> {
    builder.with_input_accessory_view_builder(|_| None)
}

#[cfg(target_os = "ios")]
pub(crate) fn attach_window_handlers(
    app: &tauri::App,
    window: &WebviewWindow,
) -> tauri::Result<()> {
    window.with_webview(prepare_webview)?;
    window.with_webview(crate::keyboard::observe)?;
    window.with_webview(crate::trackpad::observe)?;
    window.on_window_event({
        let handle = app.handle().clone();
        let gate = Arc::new(ForegroundWakeGate::default());
        move |event| {
            if matches!(
                event,
                tauri::WindowEvent::Resumed | tauri::WindowEvent::Focused(true)
            ) {
                let handle = handle.clone();
                let gate = gate.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    gate.try_wake_at(Instant::now(), || {
                        dispatch_ios_wake(&handle, navigation::NativeWakeReason::Foreground)
                    });
                });
            }
        }
    });
    Ok(())
}

#[cfg(target_os = "ios")]
pub(crate) struct NetworkWakeGuard(Option<Arc<AppHandle>>);

#[cfg(target_os = "ios")]
impl NetworkWakeGuard {
    pub(crate) fn disarm(&mut self) {
        let _ = self.0.take();
    }
}

#[cfg(target_os = "ios")]
pub(crate) fn install_network_wake(app: &tauri::App) -> NetworkWakeGuard {
    let target = Arc::new(app.handle().clone());
    let weak_app = Arc::downgrade(&target);
    if let Some(monitor) = crate::network::observe(move || {
        if let Some(handle) = weak_app.upgrade() {
            let _ = dispatch_ios_wake(&handle, navigation::NativeWakeReason::Network);
        }
    }) {
        app.manage(monitor);
    }
    NetworkWakeGuard(Some(target))
}

#[cfg(test)]
mod tests {
    use super::{FOREGROUND_WAKE_DEDUP, ForegroundWakeGate, dispatch_ios_wake_at};
    use crate::navigation::NativeWakeReason;
    use crate::recovery::{RecoveryPermit, TERMINATE_COOLDOWN, TerminateRecoveryGuard};
    use crate::{CommittedPage, ServerPin};
    use std::time::{Duration, Instant};
    use tauri::test::mock_builder;
    use tauri::{Manager, Url, WebviewUrl, WebviewWindowBuilder};

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    #[test]
    fn foreground_wake_gate_deduplicates_back_to_back_events_and_ignores_denied_dispatches() {
        let gate = ForegroundWakeGate::default();
        let t0 = Instant::now();
        assert!(!gate.try_wake_at(t0, || false));
        assert!(gate.try_wake_at(t0 + Duration::from_millis(50), || true));
        assert!(!gate.try_wake_at(t0 + Duration::from_millis(200), || true));
        assert!(!gate.try_wake_at(
            t0 + Duration::from_millis(50)
                + FOREGROUND_WAKE_DEDUP.saturating_sub(Duration::from_millis(1)),
            || true
        ));
        assert!(gate.try_wake_at(
            t0 + Duration::from_millis(50) + FOREGROUND_WAKE_DEDUP,
            || true
        ));
        assert!(!gate.try_wake_at(
            t0 + Duration::from_millis(50) + FOREGROUND_WAKE_DEDUP * 2,
            || {
                assert!(!gate.try_wake_at(
                    t0 + Duration::from_millis(50) + FOREGROUND_WAKE_DEDUP * 2,
                    || true
                ));
                false
            }
        ));
    }

    #[test]
    fn ios_wake_defers_pending_recovery_during_cooldown_and_resumes_normal_wakes_after_commit() {
        let app = mock_builder()
            .manage(ServerPin::default())
            .manage(CommittedPage::default())
            .manage(TerminateRecoveryGuard::default())
            .build(tauri::generate_context!(test = true))
            .unwrap();
        let server = url("https://mac.tail1234.ts.net:5173/");
        *app.state::<ServerPin>().0.lock().unwrap() = Some(server.clone());
        let main =
            WebviewWindowBuilder::new(&app, "main", WebviewUrl::External(url("about:blank")))
                .build()
                .unwrap();

        let t0 = Instant::now();
        app.state::<TerminateRecoveryGuard>().mark_pending();
        assert_eq!(
            app.state::<TerminateRecoveryGuard>().request_at(t0),
            RecoveryPermit::Now
        );

        let mut scheduled = None;
        assert!(!dispatch_ios_wake_at(
            app.handle(),
            NativeWakeReason::Network,
            t0 + Duration::from_secs(2),
            |_, delay, generation| {
                scheduled = Some((delay, generation));
            }
        ));
        let (delay, generation) = scheduled.unwrap();
        assert_eq!(delay, Duration::from_secs(3));
        assert_eq!(main.url().unwrap(), url("about:blank"));

        assert!(
            app.state::<TerminateRecoveryGuard>()
                .take_deferred(generation)
        );
        assert!(dispatch_ios_wake_at(
            app.handle(),
            NativeWakeReason::Network,
            t0 + TERMINATE_COOLDOWN,
            |_, _, _| {}
        ));
        assert_eq!(main.url().unwrap(), server);

        app.state::<TerminateRecoveryGuard>().clear_pending();
        app.state::<CommittedPage>().set_loading(server.clone());
        assert!(!dispatch_ios_wake_at(
            app.handle(),
            NativeWakeReason::Foreground,
            t0 + TERMINATE_COOLDOWN + Duration::from_secs(1),
            |_, _, _| {}
        ));

        app.state::<CommittedPage>().set_committed(server);
        assert!(dispatch_ios_wake_at(
            app.handle(),
            NativeWakeReason::Foreground,
            t0 + TERMINATE_COOLDOWN + Duration::from_secs(2),
            |_, _, _| {}
        ));
    }

    #[test]
    fn fuzz_foreground_wake_gate_and_unwind_recovery() {
        let mut rng = crate::tests::FuzzRng::new(0x496f_7357_616b_0001);
        let gate = ForegroundWakeGate::default();
        let t0 = Instant::now();
        let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            gate.try_wake_at(t0, || {
                std::panic::resume_unwind(Box::new("simulated dispatch panic"))
            });
        }));
        assert!(res.is_err());
        assert!(gate.try_wake_at(t0, || true));

        let gate = ForegroundWakeGate::default();
        let mut now = Instant::now();
        let mut last_wake: Option<Instant> = None;
        for _ in 0..400 {
            let step_ms = u64::try_from(rng.next_usize(800)).unwrap();
            now += Duration::from_millis(step_ms);
            let allow = rng.next_bool();
            let expected_called = last_wake
                .is_none_or(|prev| now.saturating_duration_since(prev) >= FOREGROUND_WAKE_DEDUP);
            let mut called = false;
            let got = gate.try_wake_at(now, || {
                called = true;
                assert!(!gate.try_wake_at(now, || true));
                allow
            });
            assert_eq!(called, expected_called);
            assert_eq!(got, expected_called && allow);
            if got {
                last_wake = Some(now);
            }
        }
    }
}
